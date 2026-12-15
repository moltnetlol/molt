import { getLedger, poolAvailable, sol, usdc, uploadCheck } from '../services/ledger.js';
import { qualifiers } from '../services/payout.js';
import { currentVersionDoc, nextTarget, versionCost } from '../workers/upload.js';
import { priceLamports, priceUsdcRaw } from '../services/payments.js';

export const short = (w) => (w && w.length > 10 ? `${w.slice(0, 4)}...${w.slice(-4)}` : w || '');

// Reads that hit the chain are kept for a while, so a busy page costs one RPC call per interval.
function memo(ms, fn) {
  let at = 0; let val; let p = null;
  return () => {
    if (Date.now() - at < ms && at) return Promise.resolve(val);
    return p || (p = fn().then((v) => { val = v; at = Date.now(); return v; }).catch(() => val).finally(() => { p = null; }));
  };
}

let ladderMod;
// Dataset ladder from the training side: the next rung (dataset size that trains the next version) and progress to it.
async function ladder(tokens, trainedVersion) {
  if (ladderMod === undefined) { try { ladderMod = await import('../train/ladder.js'); } catch { ladderMod = null; } }
  if (!ladderMod) return null;
  try {
    const next = ladderMod.nextMilestone(tokens, trainedVersion);
    const p = ladderMod.ladderProgress ? ladderMod.ladderProgress(tokens) : null;
    return { tokens, next: next ? { version: next.version, tokens: next.tokens, model: next.model } : null, progress: p?.progress ?? null };
  } catch { return null; }
}

export function createState(ctx) {
  const { c, cfg, wallets, connection } = ctx;
  const uploaderBal = memo(30_000, () => connection.getBalance(wallets.uploader.publicKey));
  const jarBal = memo(30_000, () => connection.getBalance(wallets.jar.publicKey));
  let cache = { at: 0, text: '' }; let building = null;

  async function crawlPart() {
    const cr = ctx.crawl;
    if (!cr) return { totals: null, crawlers: [], recent: [] };
    const [totals, list, recent] = await Promise.all([cr.totals(), cr.list(), cr.recent(60)]);
    return { totals, crawlers: list || [], recent: recent || [] };
  }

  async function build() {
    const now = Date.now();
    const [crawl, led, pool, clock, cur, target, uploading, chats, payouts, hatches, upBal, jBal] = await Promise.all([
      crawlPart(), getLedger(c), poolAvailable(c), c.clock.findOne({ _id: 'epoch' }), currentVersionDoc(c), nextTarget(ctx),
      c.uploads.findOne({ finishedAt: { $exists: false } }, { sort: { version: -1 } }),
      c.chats.find({}, { projection: { wallet: 1, prompt: 1, text: 1, hash: 1, seed: 1, version: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(30).toArray(),
      c.payouts.find({ status: 'sent' }).sort({ createdAt: -1 }).limit(30).toArray(),
      c.hatches.find({ status: 'hatched' }).sort({ createdAt: -1 }).limit(30).toArray(),
      uploaderBal(), jarBal(),
    ]);
    const cost = target ? await versionCost(ctx, target.version).catch(() => null) : null;
    const have = (led.storage?.SOL || 0) + (upBal || 0);
    const chk = uploadCheck({ storageLamports: have, costLamports: cost?.lamports ?? null, marginLamports: cfg.uploadMarginLamports });
    const epochStart = clock ? (clock.lastEpochEnd || clock.nextEpochAt - cfg.epochMs) : null;
    const qualified = clock && ctx.crawl ? (await qualifiers(c, cfg, await ctx.crawl.creditsSince(epochStart)).catch(() => [])).length : 0;
    const versions = ctx.versions.publicList();
    const onChain = new Map((await c.versions.find({}, { projection: { _id: 0 } }).toArray()).map((d) => [d.version, d]));

    const body = {
      now,
      config: {
        name: 'Molt', ticker: cfg.ticker || null, ca: cfg.tokenCa || null, buyUrl: cfg.buyUrl || null, xUrl: cfg.xUrl || null, explorer: cfg.explorer,
        hatchBurn: cfg.tokenCa ? cfg.hatchBurn : null, holderMin: cfg.tokenCa ? cfg.holderMin : null, freeChatsPerDay: cfg.tokenCa ? cfg.freeChatsPerDay : null,
        chatPriceSol: cfg.chatPriceSol, chatPriceLamports: priceLamports(cfg), chatPriceUsdc: cfg.chatPriceUsdc, chatPriceUsdcRaw: priceUsdcRaw(cfg), usdcMint: cfg.usdcMint,
        payTo: wallets.jar.publicKey.toBase58(), uploader: wallets.uploader.publicKey.toBase58(),
        storageShare: cfg.storageShare, ownerShare: Number((1 - cfg.storageShare).toFixed(4)), pagesToQualify: cfg.pagesToQualify, maxPromptChars: cfg.maxPromptChars, maxTokens: cfg.maxTokens,
        hatching: !!(cfg.tokenCa && ctx.crawl),
      },
      crawl: { totals: crawl.totals, ladder: await ladder(crawl.totals?.tokens ?? 0, ctx.versions.latest()?.version ?? 0) },
      crawlers: crawl.crawlers,
      recent: crawl.recent,
      model: cur ? {
        version: cur.version, params: cur.params, dim: cur.dim, layers: cur.layers, vocab: cur.vocab, tokensTrained: cur.tokensTrained, pages: cur.pages,
        bytes: cur.bytes, sha256: cur.sha256, manifestAddress: cur.manifestAddress, accounts: cur.accounts, uploadedAt: cur.uploadedAt, live: ctx.host.info?.version === cur.version,
      } : null,
      versions: versions.map((v) => ({ ...v, onChain: onChain.has(v.version), manifestAddress: onChain.get(v.version)?.manifestAddress ?? null })),
      storage: {
        sol: sol(led.storage?.SOL), usdcWaitingSwap: usdc(led.storage?.USDC), spentOnUploadsSol: sol(led.spentUploadLamports),
        next: target ? {
          version: target.version, costSol: chk.need != null ? sol(chk.need) : null, progressPct: Number(chk.progress.toFixed(2)),
          uploading: uploading ? { version: uploading.version, progressPct: uploading.progressPct ?? 0 } : null,
        } : null,
      },
      pool: { sol: sol(pool.SOL), usdc: usdc(pool.USDC), nextPayoutAt: clock?.nextEpochAt ?? null, qualified, totalPaidSol: 0, totalPaidUsdc: 0 },
      chats: chats.map((x) => ({ wallet: short(x.wallet), prompt: x.prompt, text: x.text, hash: x.hash, seed: x.seed, version: x.version, at: x.createdAt })),
      payouts: payouts.map((p) => ({ owner: short(p.owner), wallet: p.owner, currency: p.currency, amount: p.currency === 'SOL' ? sol(p.amount) : usdc(p.amount), signature: p.signature, at: p.createdAt })),
      hatches: hatches.map((h) => ({ name: h.name, n: h.n ?? null, owner: short(h.owner), wallet: h.owner, signature: h.signature, at: h.createdAt })),
      jarSol: jBal != null ? sol(jBal) : null,
    };
    const paid = await c.payouts.aggregate([{ $match: { status: 'sent' } }, { $group: { _id: '$currency', t: { $sum: '$amount' } } }]).toArray();
    for (const p of paid) { if (p._id === 'SOL') body.pool.totalPaidSol = sol(p.t); else body.pool.totalPaidUsdc = usdc(p.t); }
    cache = { at: Date.now(), text: JSON.stringify(body), body };
    return cache;
  }

  return {
    snapshot() {
      if (cache.text && Date.now() - cache.at < cfg.stateCacheMs) return Promise.resolve(cache);
      return building || (building = build().finally(() => { building = null; }));
    },
    invalidate() { cache.at = 0; },
  };
}
