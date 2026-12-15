import { Connection } from '@solana/web3.js';
import { loadConfig } from '../services/config.js';
import { connectDb } from '../db/index.js';
import { ensureWallets } from '../services/wallets.js';
import { ModelHost } from '../services/modelHost.js';
import { VersionsList } from '../services/versions.js';
import { loadCrawlers } from '../services/crawl.js';
import { usdcAta } from '../services/payments.js';
import { sol } from '../services/ledger.js';
import { createApp } from './app.js';
import { startLoops } from '../workers/loops.js';
import { fundingReport } from '../workers/upload.js';
import { ensureClock } from '../services/payout.js';
import { windDown } from '../workers/winddown.js';

// Boots the whole service: API, crawlers, storage and payout loops, in one process.
// `opts` lets tests swap the chain connection, the weights module and the crawler engine.
export async function start(env = process.env, { loops = true, connection: connOverride, weights, crawl, fetchFn } = {}) {
  const cfg = loadConfig(env);
  const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);
  if (!cfg.mongoUri) throw new Error('MONGO_URI is required');
  if (!cfg.rpcUrl) throw new Error('HELIUS_API_KEY is required');
  const dbh = await connectDb(cfg.mongoUri, cfg.mongoDb, cfg.prefix);
  const wallets = await ensureWallets(dbh.c);
  const connection = connOverride || new Connection(cfg.rpcUrl, 'confirmed');
  const host = new ModelHost({ cacheDir: cfg.cacheDir });
  const versions = new VersionsList(cfg.versionsFile || undefined, log);
  const ctx = { cfg, c: dbh.c, db: dbh.db, connection, wallets, host, log, weights, versions, fetchFn, crawl: null };

  // WIND_DOWN_TO=<address>: close the model accounts, send all SOL there, and run nothing else.
  if (env.WIND_DOWN_TO) {
    await windDown({ connection, c: dbh.c, wallets, to: env.WIND_DOWN_TO, log }).catch((e) => log('Wind down failed: ' + e.message));
    return { ctx, srv: null, close: async () => { await dbh.close(); } };
  }

  const jar = wallets.jar.publicKey.toBase58();
  log(`Jar wallet (chat payments, storage jar, owner pool): ${jar}`);
  log(`Jar USDC account: ${usdcAta(cfg, jar)}`);
  log(`Uploader wallet (pays for model uploads): ${wallets.uploader.publicKey.toBase58()}`);
  if (!cfg.tokenCa) log('TOKEN_CA not set: hatching, holder perks and buy links are off until it is set');
  versions.list();
  const clock = await ensureClock(dbh.c, cfg);
  if (clock) log(`Next owner payout at ${new Date(clock.nextEpochAt).toISOString()}`);

  ctx.crawl = crawl !== undefined ? crawl : await loadCrawlers({ db: dbh.db, log, cfg }).catch((e) => { log('Crawlers could not start: ' + e.message); return null; });
  if (ctx.crawl && loops) await ctx.crawl.start();

  const app = createApp(ctx);
  const srv = await new Promise((r) => { const s = app.listen(cfg.port, () => r(s)); });
  log(`Listening on ${srv.address().port}`);

  // Say exactly what needs funding right away, instead of waiting for the first loop.
  if (loops) {
    await fundingReport(ctx).catch((e) => log('Upload check: ' + e.message));
    const jb = await connection.getBalance(wallets.jar.publicKey).catch(() => null);
    if (jb != null && jb < cfg.reserveLamports) log(`FUNDING NEEDED: jar wallet ${jar} needs ${sol(cfg.reserveLamports - jb)} SOL kept for fees (payouts and swaps)`);
  }
  const stopLoops = loops ? startLoops(ctx) : () => {};
  return {
    ctx, srv,
    close: async () => { stopLoops(); await ctx.crawl?.stop?.(); await new Promise((r) => srv.close(r)); await host.stop(); await dbh.close(); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.on('unhandledRejection', (e) => console.error('unhandled:', e?.stack || e));
  start().then(({ close }) => {
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => close().finally(() => process.exit(0)));
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
