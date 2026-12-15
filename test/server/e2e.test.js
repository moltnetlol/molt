// Boots the real service (API, real crawler engine, real model engine in a worker thread) against a real mongod.
// The chain is an in-memory stand-in: parsed transactions, balances and record accounts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, LAMPORTS_PER_SOL, Transaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import crypto from 'node:crypto';
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMongo } from './mongo.js';
import { start } from '../../src/server/index.js';
import { uploadTick, loadCurrentModel } from '../../src/workers/upload.js';
import { runEpoch } from '../../src/services/payout.js';
import { usdcAta } from '../../src/services/payments.js';
import { solTx, usdcTx, burnTx, sig, TOKEN_2022 } from './fixtures.js';

const MODEL = new URL('../../models/level1-stories260K.ocm', import.meta.url);
let mongo;
before(async () => { mongo = await startMongo(); });
after(async () => { await mongo.stop(); });

function fakeChain(mint, holder) {
  const records = new Map(); const balances = new Map(); const txs = new Map(); const sent = [];
  const weights = {
    estimateUploadCost: async (_c, n) => ({ lamports: n * 7000, accounts: 1, txCount: Math.ceil(n / 900) + 2 }),
    uploadModel: async ({ bytes, onProgress, resumeState }) => {
      for (let i = 1; i <= 4; i++) { resumeState.step = i; onProgress({ phase: 'data', bytesDone: (bytes.length * i) / 4, totalBytes: bytes.length }); }
      const addr = Keypair.generate().publicKey.toBase58(); records.set(addr, bytes);
      return { manifestAddress: addr, accounts: [{ address: Keypair.generate().publicKey.toBase58(), length: bytes.length }], sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    },
    fetchModelFromChain: async (_c, a) => records.get(a),
  };
  const connection = {
    getBalance: async (k) => balances.get(k.toBase58()) ?? 0,
    getParsedTransaction: async (s) => txs.get(s) || null,
    getParsedTokenAccountsByOwner: async (owner, { programId }) => ({
      value: owner.toBase58() === holder && programId.toBase58() === TOKEN_2022 ? [{ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmount: 500000 } } } } } }] : [],
    }),
    getParsedAccountInfo: async () => ({ value: { owner: { toBase58: () => TOKEN_2022 }, data: { parsed: { info: { decimals: 6 } } } } }),
    getTokenAccountBalance: async () => ({ value: { amount: '100000000' } }),
    getLatestBlockhash: async () => ({ blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 100 }),
    sendRawTransaction: async (raw) => { sent.push(Transaction.from(raw)); return 'ok'; },
    sendTransaction: async (tx) => { sent.push(tx); return 'fund'; },
    confirmTransaction: async () => ({ value: { err: null } }),
    getSignatureStatuses: async (s) => ({ value: s.map(() => null) }),
    getBlockHeight: async () => 1,
  };
  return { weights, connection, balances, txs, sent };
}

async function boot(env, chain) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'molt-e2e-'));
  copyFileSync(MODEL, path.join(dir, 'molt-v1.ocm'));
  const bytes = readFileSync(MODEL);
  writeFileSync(path.join(dir, 'versions.json'), JSON.stringify([{ version: 1, file: 'molt-v1.ocm', params: 260000, dim: 64, layers: 5, vocab: 512, tokensTrained: 1000, pages: 10, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, trainedAt: new Date().toISOString() }]));
  const logs = [];
  const orig = console.log; console.log = (m) => logs.push(String(m));
  try {
    const app = await start({ MONGO_URI: mongo.uri, MONGO_DB: 'molt_e2e_' + Date.now(), HELIUS_API_KEY: 'test', PORT: '0', VERSIONS_FILE: path.join(dir, 'versions.json'), MODEL_CACHE_DIR: path.join(dir, 'cache'), HOUSE_CRAWLERS: '3', STATE_CACHE_MS: '0', ...env }, { loops: false, connection: chain.connection, weights: chain.weights });
    app.ctx.log = (m) => logs.push(String(m));
    return { app, logs, base: `http://127.0.0.1:${app.srv.address().port}` };
  } finally { console.log = orig; }
}

const call = (base) => async (p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, cc: r.headers.get('cache-control'), headers: r.headers, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};

test('full service: every endpoint, hatch, chat in SOL and USDC, payouts', { timeout: 120_000 }, async () => {
  const mint = Keypair.generate().publicKey.toBase58();
  const holderKp = Keypair.generate(); const payerKp = Keypair.generate(); const ownerKp = Keypair.generate();
  const chain = fakeChain(mint, holderKp.publicKey.toBase58());
  const { app, logs, base } = await boot({ TOKEN_CA: mint, TICKER: 'MOLT', MIN_PAYOUT_SOL: '0.0005' }, chain);
  const { ctx } = app; const j = call(base);
  try {
    assert.ok(ctx.crawl, 'real crawler engine loaded');
    assert.ok(logs.some((l) => /Jar wallet .*: \w{32,}/.test(l)));
    assert.ok(logs.some((l) => /Uploader wallet .*: \w{32,}/.test(l)));
    assert.ok(logs.some((l) => /Model versions: v1/.test(l)));

    let r = await j('/api/health');
    assert.equal(r.status, 200); assert.equal(r.cc, 'no-store'); assert.equal(r.body.modelReady, false);
    assert.equal((await j('/api/model/manifest')).status, 404);

    // v1: funding log, then upload once funded, then load from chain into the worker thread
    assert.equal((await uploadTick(ctx)).state, 'waiting');
    assert.ok(logs.some((l) => /FUNDING NEEDED: uploader wallet \w+ needs [\d.]+ SOL to put model v1 on chain/.test(l)));
    chain.balances.set(ctx.wallets.uploader.publicKey.toBase58(), 100 * LAMPORTS_PER_SOL);
    assert.equal((await uploadTick(ctx)).state, 'uploaded');
    assert.equal(ctx.host.info.version, 1);

    r = await j('/api/model/manifest'); assert.equal(r.status, 200); assert.equal(r.body.version, 1); assert.ok(r.body.manifestAddress);
    r = await j('/api/versions'); assert.equal(r.body.current, 1); assert.equal(r.body.versions[0].onChain, true); assert.equal(r.body.versions[0].file, 'molt-v1.ocm');
    r = await j('/model/v/1'); assert.equal(r.status, 200); assert.equal(crypto.createHash('sha256').update(r.body).digest('hex'), ctx.host.info.sha256);
    assert.equal((await j('/model/v/9')).status, 404);

    // hatch: Token-2022 burn with the name in a memo
    r = await j('/api/name/Spider-1'); assert.deepEqual([r.body.name, r.body.ok], ['spider-1', true]);
    assert.equal((await j('/api/name/x')).body.ok, false);
    assert.equal((await j('/api/name/instar')).body.ok, false, 'house crawler names are taken');
    const owner = ownerKp.publicKey.toBase58();
    const hs = sig(); chain.txs.set(hs, burnTx({ owner, mint, raw: 200000n * 10n ** 6n, program: TOKEN_2022, memo: 'spider-1' }));
    r = await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: hs, site: 'docs.anza.xyz' }) });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.name, 'spider-1'); assert.equal(r.body.owner, owner);
    const n = r.body.n;
    assert.ok(ctx.crawl.list().some((x) => x.name === 'spider-1' && x.owner === owner && x.seedUrl.includes('docs.anza.xyz')), JSON.stringify(ctx.crawl.list()));
    assert.equal((await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: hs }) })).status, 409, 'one burn, one crawler');
    assert.equal((await j('/api/name/spider-1')).body.ok, false);
    const low = sig(); chain.txs.set(low, burnTx({ owner, mint, raw: 1000n, program: TOKEN_2022 }));
    r = await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: low }) });
    assert.equal(r.status, 400); assert.match(r.body.error, /did not burn 200,000 \$MOLT/);
    // same name again from another burn gets a suffix instead of failing
    const hs2 = sig(); chain.txs.set(hs2, burnTx({ owner, mint, raw: 200000n * 10n ** 6n, memo: 'spider-1' }));
    r = await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: hs2 }) });
    assert.equal(r.status, 200); assert.match(r.body.name, /^spider-1-[a-z0-9]{4}$/);
    assert.equal((await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: 'nope' }) })).status, 400);
    r = await j(`/api/crawler/${n}`); assert.equal(r.status, 200); assert.equal(r.body.name, 'spider-1');
    assert.equal((await j('/api/crawler/9999')).status, 404);

    // chat
    const login = async (kp) => {
      const nn = (await j('/api/auth/nonce', { method: 'POST', body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) })).body;
      const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(nn.message), kp.secretKey));
      return (await j('/api/auth/verify', { method: 'POST', body: JSON.stringify({ wallet: kp.publicKey.toBase58(), nonce: nn.nonce, signature }) })).body.token;
    };
    const ht = await login(holderKp);
    r = await j('/api/me', { headers: { authorization: 'Bearer ' + ht } });
    assert.equal(r.body.holder, true, JSON.stringify(r.body)); assert.equal(r.body.freeLeft, 20);
    r = await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + ht }, body: JSON.stringify({ prompt: 'Once upon a time', seed: 7 }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.text.length > 0); assert.equal(r.body.version, 1); assert.match(r.body.hash, /^[0-9a-f]{64}$/); assert.equal(r.body.modelSha256, ctx.host.info.sha256); assert.ok(r.body.manifestAddress);

    const pt = await login(payerKp); const payer = payerKp.publicKey.toBase58(); const jar = ctx.wallets.jar.publicKey.toBase58();
    r = await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + pt }, body: JSON.stringify({ prompt: 'Hi' }) });
    assert.equal(r.status, 402); assert.equal(r.body.payTo, jar); assert.equal(r.body.usdcPayTo, usdcAta(ctx.cfg, jar)); assert.equal(r.body.lamports, 2_000_000); assert.equal(r.body.usdcRaw, 100_000);
    const s1 = sig(); chain.txs.set(s1, solTx(payer, jar, 2_000_000));
    r = await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + pt }, body: JSON.stringify({ prompt: 'Hi', paymentSignature: s1 }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + pt }, body: JSON.stringify({ prompt: 'Hi', paymentSignature: s1 }) })).status, 402, 'payment used once');
    const s2 = sig(); chain.txs.set(s2, usdcTx(payer, usdcAta(ctx.cfg, payer), usdcAta(ctx.cfg, jar), 100_000));
    r = await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + pt }, body: JSON.stringify({ prompt: 'The dog', paymentSignature: s2 }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await j('/api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + pt }, body: JSON.stringify({ prompt: 'x'.repeat(5000) }) })).status, 400);
    assert.equal((await j('/api/chat', { method: 'POST', body: '{}' })).status, 401);

    // state snapshot
    r = await j('/api/state');
    assert.equal(r.cc, 'no-store');
    const st = r.body;
    for (const k of ['now', 'config', 'crawl', 'crawlers', 'recent', 'model', 'versions', 'storage', 'pool', 'chats', 'payouts', 'hatches']) assert.ok(k in st, k);
    assert.equal(st.config.name, 'Molt'); assert.equal(st.config.ticker, 'MOLT'); assert.equal(st.config.ca, mint);
    assert.equal(st.config.buyUrl, `https://pump.fun/coin/${mint}`); assert.equal(st.config.xUrl, 'https://x.com/moltnetlol'); assert.equal(st.config.explorer, 'https://solscan.io'); assert.equal(st.config.hatching, true);
    assert.equal(st.crawl.totals.crawlers, 5); assert.equal(st.crawl.ladder.next.version, 2);
    assert.equal(st.crawlers.length, 5);
    assert.equal(st.model.version, 1); assert.equal(st.model.live, true); assert.ok(st.model.manifestAddress); assert.equal(st.model.accounts.length, 1);
    assert.equal(st.versions.length, 1); assert.equal(st.storage.next, null);
    assert.equal(st.chats.length, 3); assert.match(st.chats[0].wallet, /^\w{4}\.\.\.\w{4}$/); assert.equal(st.chats[0].prompt, 'The dog');
    assert.equal(st.hatches.length, 2); assert.ok(st.pool.nextPayoutAt > Date.now());

    // daily payout from the real crawler credits: 50 kept pages by spider-1 qualifies its owner
    const { allocate } = await import('../../src/services/ledger.js');
    await allocate(ctx.c, ctx.cfg.storageShare);
    const pages = ctx.db.collection('molt_pages');
    const clock = await ctx.c.clock.findOne({ _id: 'epoch' });
    const t = clock.nextEpochAt - 1000;
    await pages.insertMany(Array.from({ length: 50 }, (_, i) => ({ th: 'test' + i, crawler: 'spider-1', owner, at: t, tokens: 100 })));
    chain.balances.set(jar, 10 * LAMPORTS_PER_SOL);
    const ep = await runEpoch(ctx, clock.nextEpochAt + 1);
    assert.equal(ep.state, 'split'); assert.deepEqual(ep.epoch.winners.map((w) => w.name), ['spider-1']);
    assert.equal(ep.epoch.each.SOL, 800_000); assert.equal(ep.epoch.each.USDC, 40_000);
    r = await j('/api/state');
    assert.equal(r.body.payouts.length, 1, 'SOL paid, USDC under the minimum stays owed'); assert.equal(r.body.payouts[0].amount, 0.0008);
    assert.equal(r.body.pool.sol, 0); assert.equal(r.body.pool.totalPaidSol, 0.0008);

    // a newer version shows as the next upload target with its cost and progress
    const dir = path.dirname(ctx.versions.file);
    const list = JSON.parse(readFileSync(ctx.versions.file, 'utf8'));
    copyFileSync(MODEL, path.join(dir, 'molt-v2.ocm'));
    writeFileSync(ctx.versions.file, JSON.stringify([...list, { ...list[0], version: 2, file: 'molt-v2.ocm' }]));
    ctx.versions.mtime = -1;
    r = await j('/api/state');
    assert.equal(r.body.storage.next.version, 2); assert.ok(r.body.storage.next.costSol > 0); assert.ok(r.body.storage.next.progressPct > 0);
    console.log('sample /api/state keys:', Object.keys(r.body).join(', '));
    console.log('sample reply:', JSON.stringify((await ctx.c.chats.findOne({ mode: 'free' })).text.slice(0, 100)));
  } finally {
    await ctx.db.dropDatabase();
    await app.close();
  }
});

test('without TOKEN_CA: no hatching, no holder perks, no buy link, paid chat still works', { timeout: 60_000 }, async () => {
  const chain = fakeChain(Keypair.generate().publicKey.toBase58(), 'nobody');
  const { app, logs, base } = await boot({}, chain);
  const { ctx } = app; const j = call(base);
  try {
    assert.ok(logs.some((l) => /TOKEN_CA not set/.test(l)));
    const r = await j('/api/hatch', { method: 'POST', body: JSON.stringify({ signature: sig() }) });
    assert.equal(r.status, 403); assert.match(r.body.error, /Hatching opens when the token is live/);
    const st = (await j('/api/state')).body;
    assert.equal(st.config.ca, null); assert.equal(st.config.buyUrl, null); assert.equal(st.config.hatching, false); assert.equal(st.config.holderMin, null);
    assert.equal(st.pool.nextPayoutAt, null);
    for (const e of ['/api/health', '/api/versions', '/api/state']) assert.equal((await j(e)).status, 200, e);
    assert.equal((await j('/api/nothing')).status, 404);
  } finally {
    await ctx.db.dropDatabase();
    await app.close();
  }
});
