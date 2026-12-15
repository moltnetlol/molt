import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, LAMPORTS_PER_SOL, Transaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { mkdtempSync, writeFileSync, copyFileSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startMongo } from './mongo.js';
import { connectDb } from '../../src/db/index.js';
import { ensureWallet, ensureWallets } from '../../src/services/wallets.js';
import { createNonce, signIn, getSession } from '../../src/services/auth.js';
import { consumeFree, refundFree } from '../../src/services/quota.js';
import { verifyAndRecordPayment, usdcAta } from '../../src/services/payments.js';
import { allocate, poolAvailable, getLedger } from '../../src/services/ledger.js';
import { runEpoch, payOwed, owedByOwner, reconcile, ensureClock } from '../../src/services/payout.js';
import { VersionsList } from '../../src/services/versions.js';
import { uploadTick, nextTarget } from '../../src/workers/upload.js';
import { swapStorageUsdc } from '../../src/workers/loops.js';
import { loadConfig } from '../../src/services/config.js';
import { solTx, usdcTx, sig } from './fixtures.js';

let mongo; let h;
const DAY = 86400_000;
before(async () => { mongo = await startMongo(); h = await connectDb(mongo.uri, 'molt_test_' + Date.now(), 'molt_'); });
after(async () => { await h.db.dropDatabase(); await h.close(); await mongo.stop(); });
const pk = () => Keypair.generate().publicKey.toBase58();

test('only molt_ collections are touched', async () => {
  await ensureWallet(h.c, 'jar');
  const names = (await h.db.listCollections().toArray()).map((x) => x.name);
  assert.ok(names.length > 0 && names.every((n) => n.startsWith('molt_')), names.join(','));
});

test('wallets are insert only with a backup copy', async () => {
  const a = await ensureWallet(h.c, 'jar'); const b = await ensureWallet(h.c, 'jar');
  assert.equal(a.publicKey.toBase58(), b.publicKey.toBase58());
  assert.equal(await h.c.wallets.countDocuments({ role: 'jar' }), 1);
  assert.equal((await h.c.key_backups.findOne({ role: 'jar' })).secretKey, bs58.encode(a.secretKey));
  await assert.rejects(h.c.wallets.insertOne({ role: 'jar', publicKey: 'x', secretKey: 'y' }));
});

test('sign in and free quota', async () => {
  const kp = Keypair.generate(); const w = kp.publicKey.toBase58();
  const n = await createNonce(h.c, w, 60_000);
  const s = await signIn(h.c, { wallet: w, nonce: n.nonce, signature: bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.message), kp.secretKey)) }, 60_000);
  assert.equal((await getSession(h.c, s.token)).wallet, w);
  assert.equal(await signIn(h.c, { wallet: w, nonce: n.nonce, signature: 'x' }, 60_000), null, 'nonce used once');
  for (let i = 0; i < 2; i++) assert.equal(await consumeFree(h.c, w, 2), 1 - i);
  assert.equal(await consumeFree(h.c, w, 2), -1);
  await refundFree(h.c, w);
  assert.equal(await consumeFree(h.c, w, 2), 0);
});

test('SOL and USDC chat payments recorded once, split 60/40', async () => {
  const cfg = loadConfig({});
  const jar = pk(); const from = pk();
  const txs = new Map();
  const conn = { getParsedTransaction: async (s) => txs.get(s) || null };
  const s1 = sig(); txs.set(s1, solTx(from, jar, 2_000_000));
  const s2 = sig(); txs.set(s2, usdcTx(from, usdcAta(cfg, from), usdcAta(cfg, jar), 100_000));
  const s3 = sig(); txs.set(s3, usdcTx(from, usdcAta(cfg, from), usdcAta(cfg, jar), 10));
  const r1 = await verifyAndRecordPayment({ c: h.c, connection: conn, cfg, signature: s1, from, to: jar });
  assert.deepEqual([r1.ok, r1.currency, r1.amount], [true, 'SOL', 2_000_000]);
  const r2 = await verifyAndRecordPayment({ c: h.c, connection: conn, cfg, signature: s2, from, to: jar });
  assert.deepEqual([r2.ok, r2.currency, r2.amount], [true, 'USDC', 100_000]);
  assert.match((await verifyAndRecordPayment({ c: h.c, connection: conn, cfg, signature: s2, from, to: jar })).reason, /already used/);
  assert.equal((await verifyAndRecordPayment({ c: h.c, connection: conn, cfg, signature: s3, from, to: jar })).ok, false);
  assert.equal((await verifyAndRecordPayment({ c: h.c, connection: conn, cfg, signature: s1, from: pk(), to: jar })).ok, false, 'someone else cannot reuse it');

  let led = await allocate(h.c, 0.6);
  assert.deepEqual(led.storage, { SOL: 1_200_000, USDC: 60_000 });
  assert.deepEqual(led.pool, { SOL: 800_000, USDC: 40_000 });
  led = await allocate(h.c, 0.6);
  assert.deepEqual(led.alloc, { SOL: 2_000_000, USDC: 100_000 }, 'no double split');
  await h.c.payments.insertOne({ signature: 'x1', currency: 'SOL', amount: 1_000_000 });
  led = await allocate(h.c, 0.6);
  assert.equal(led.storage.SOL + led.pool.SOL, 3_000_000);
  assert.equal(led.pool.SOL, 1_200_000);
});

test('storage USDC swaps to SOL, owner USDC stays', async () => {
  const cfg = loadConfig({ MIN_SWAP_USDC: '0.01' });
  const jar = Keypair.generate();
  const { VersionedTransaction, TransactionMessage, SystemProgram } = await import('@solana/web3.js');
  const msg = new TransactionMessage({ payerKey: jar.publicKey, recentBlockhash: '11111111111111111111111111111111', instructions: [SystemProgram.transfer({ fromPubkey: jar.publicKey, toPubkey: jar.publicKey, lamports: 1 })] }).compileToV0Message();
  const swapTx = Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64');
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return { json: async () => (String(url).includes('/quote') ? { outAmount: '1100000', otherAmountThreshold: '1090000' } : { swapTransaction: swapTx }) }; };
  const connection = { sendRawTransaction: async () => 'swapSig', getLatestBlockhash: async () => ({ blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }), confirmTransaction: async () => ({ value: { err: null } }) };
  const before = await getLedger(h.c);
  const r = await swapStorageUsdc({ c: h.c, cfg, connection, wallets: { jar }, log: () => {}, fetchFn });
  assert.equal(r.signature, 'swapSig');
  assert.match(calls[0], /lite-api\.jup\.ag\/swap\/v1\/quote\?inputMint=EPjF.*outputMint=So111.*amount=60000/);
  const led = await getLedger(h.c);
  assert.equal(led.storage.USDC, 0); assert.equal(led.storage.SOL, before.storage.SOL + 1_090_000);
  assert.equal(led.pool.USDC, before.pool.USDC, 'owner USDC untouched');
});

function payConn({ solBal = 100 * LAMPORTS_PER_SOL, usdcBal = 10_000_000, landed = true } = {}) {
  const sent = [];
  return {
    sent,
    getBalance: async () => solBal,
    getTokenAccountBalance: async () => ({ value: { amount: String(usdcBal) } }),
    getLatestBlockhash: async () => ({ blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 100 }),
    sendRawTransaction: async (raw) => { if (!landed) throw new Error('node busy'); sent.push(Transaction.from(raw)); return 'ok'; },
    confirmTransaction: async () => ({ value: { err: null } }),
    getSignatureStatuses: async (sigs) => ({ value: sigs.map(() => null) }),
    getBlockHeight: async () => 1000,
  };
}

test('epoch payouts: threshold, house crawlers, rollover, idempotency, dust', async () => {
  const c = h.c;
  await c.payments.deleteMany({}); await c.ledger.deleteMany({}); await c.epochs.deleteMany({}); await c.credits.deleteMany({}); await c.payouts.deleteMany({}); await c.clock.deleteMany({});
  const cfg = loadConfig({ TOKEN_CA: pk(), PAGES_TO_QUALIFY: '50', MIN_PAYOUT_SOL: '0.001', MIN_PAYOUT_USDC: '0.5' });
  const alice = pk(); const bob = pk();
  await c.hatches.insertMany([
    { signature: 'h1', name: 'alpha', owner: alice, status: 'hatched' },
    { signature: 'h2', name: 'beta', owner: bob, status: 'hatched' },
    { signature: 'h3', name: 'gamma', owner: alice, status: 'hatched' },
  ]);
  let credits = [];
  const crawl = { creditsSince: async () => credits };
  const conn = payConn();
  const ctx = { c, cfg, crawl, connection: conn, wallets: { jar: Keypair.generate() }, log: () => {} };
  const t0 = Date.UTC(2026, 0, 1);

  // no token: clock stays off
  assert.equal(await ensureClock(c, loadConfig({}), t0), null);
  const clock = await ensureClock(c, cfg, t0);
  assert.equal(clock.nextEpochAt, t0 + DAY);
  assert.equal((await runEpoch(ctx, t0 + 1000)).state, 'waiting');

  // epoch 1: nobody qualifies (house crawler with lots of pages, hatched one below threshold) -> rolls over
  await c.payments.insertOne({ signature: 'p1', currency: 'SOL', amount: 1_000_000_000 });
  await allocate(c, 0.6);
  credits = [{ name: 'instar', pages: 900 }, { name: 'alpha', pages: 49 }];
  let r = await runEpoch(ctx, t0 + DAY + 5);
  assert.equal(r.state, 'split'); assert.equal(r.epoch.winners.length, 0);
  assert.equal((await poolAvailable(c)).SOL, 400_000_000);
  assert.equal(conn.sent.length, 0);

  // epoch 2: more income, alpha + beta + gamma qualify; alice owns two crawlers
  await c.payments.insertOne({ signature: 'p2', currency: 'SOL', amount: 500_000_000 });
  await c.payments.insertOne({ signature: 'p3', currency: 'USDC', amount: 3_000_000 });
  await allocate(c, 0.6);
  credits = [{ name: 'alpha', pages: 50 }, { name: 'beta', pages: 80 }, { name: 'gamma', pages: 51 }, { name: 'instar', pages: 999 }];
  r = await runEpoch(ctx, t0 + 2 * DAY + 5);
  assert.equal(r.state, 'split'); assert.equal(r.epoch.winners.length, 3);
  assert.equal(r.epoch.each.SOL, 200_000_000, '(400M rollover + 200M) / 3');
  assert.equal(r.epoch.each.USDC, 400_000, '1.2 USDC / 3');
  // payouts sent: SOL batch alice 400M + bob 200M; USDC under 0.5 min each... alice 0.8 USDC paid, bob 0.4 is dust
  const owed = await owedByOwner(c);
  assert.equal(owed.find((o) => o.owner === bob && o.currency === 'USDC').amount, 400_000, 'bob dust stays owed');
  assert.equal(owed.find((o) => o.owner === alice && o.currency === 'SOL').amount, 0);
  const paid = await c.payouts.find({ status: 'sent' }).toArray();
  assert.equal(paid.length, 3);
  assert.equal(paid.find((p) => p.owner === alice && p.currency === 'SOL').amount, 400_000_000);
  assert.equal(paid.find((p) => p.owner === alice && p.currency === 'USDC').amount, 800_000);
  assert.equal(conn.sent.length, 2, 'one SOL batch, one USDC batch');
  assert.equal(conn.sent[0].instructions.length, 2);

  // running the same epoch again pays nobody twice
  await c.clock.updateOne({ _id: 'epoch' }, { $set: { nextEpochAt: t0 + 2 * DAY } });
  r = await runEpoch(ctx, t0 + 2 * DAY + 10);
  assert.equal(r.state, 'done-before');
  await payOwed(ctx);
  assert.equal(conn.sent.length, 2);
  assert.equal((await c.clock.findOne({ _id: 'epoch' })).nextEpochAt, t0 + 3 * DAY);

  // epoch 3: bob earns again and his dust adds up past the minimum
  await c.payments.insertOne({ signature: 'p4', currency: 'USDC', amount: 500_000 });
  await allocate(c, 0.6);
  credits = [{ name: 'beta', pages: 60 }];
  r = await runEpoch(ctx, t0 + 3 * DAY + 1);
  assert.equal(r.epoch.each.USDC, 200_000);
  const bobUsdc = await c.payouts.findOne({ owner: bob, currency: 'USDC', status: 'sent' });
  assert.equal(bobUsdc.amount, 600_000, 'dust paid once it crossed the minimum');
});

test('a send with unknown outcome is never paid twice, and is owed again once it expired', async () => {
  const c = h.c;
  await c.credits.deleteMany({}); await c.payouts.deleteMany({});
  const owner = pk();
  await c.credits.insertOne({ epoch: 1, owner, currency: 'SOL', amount: 50_000_000 });
  const cfg = loadConfig({});
  const conn = payConn({ landed: false });
  const ctx = { c, cfg, connection: conn, wallets: { jar: Keypair.generate() }, log: () => {} };
  await payOwed(ctx);
  assert.equal((await c.payouts.findOne({ owner })).status, 'unknown');
  conn.getBlockHeight = async () => 50; // blockhash still valid
  await payOwed(ctx);
  assert.equal(await c.payouts.countDocuments({ owner }), 1, 'not sent again while the first may land');
  conn.getBlockHeight = async () => 10_000; // expired, never landed
  assert.equal(await reconcile(ctx), 1);
  assert.equal((await c.payouts.findOne({ owner })).status, 'failed');
  const ok = payConn();
  await payOwed({ ...ctx, connection: ok });
  assert.equal(await c.payouts.countDocuments({ owner, status: 'sent' }), 1);
  assert.equal((await owedByOwner(c)).find((o) => o.owner === owner).amount, 0);
});

test('a new version in versions.json triggers funding, upload and is picked up live', async () => {
  const c = h.c;
  await c.ledger.deleteMany({}); await c.payments.deleteMany({});
  const dir = mkdtempSync(path.join(os.tmpdir(), 'molt-versions-'));
  const file = path.join(dir, 'versions.json');
  const fake = (n) => { const b = crypto.randomBytes(n); writeFileSync(path.join(dir, `v${n}.bin`), b); return { file: `v${n}.bin`, sha256: crypto.createHash('sha256').update(b).digest('hex') }; };
  writeFileSync(file, JSON.stringify([{ version: 1, ...fake(1000), params: 1 }]));
  const versions = new VersionsList(file);
  const wallets = await ensureWallets(c);
  const chain = new Map(); const balances = new Map(); const transfers = [];
  const weights = {
    estimateUploadCost: async (_c, n) => ({ lamports: n * 1000, accounts: 1, txCount: 2 }),
    uploadModel: async ({ bytes, level }) => { const a = pk(); chain.set(a, bytes); return { manifestAddress: a, accounts: [{ address: pk() }], sha256: crypto.createHash('sha256').update(bytes).digest('hex'), level }; },
    fetchModelFromChain: async (_c, a) => chain.get(a),
  };
  const loads = [];
  const host = { info: null, cachedBytes: () => null, load: async ({ version }) => { loads.push(version); host.info = { version }; return { bytes: 1, sha256: 'x', version }; } };
  const connection = {
    getBalance: async (k) => balances.get(k.toBase58()) ?? 0,
    sendTransaction: async (tx) => { transfers.push(tx); return 'fundSig'; },
    getLatestBlockhash: async () => ({ blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }),
    confirmTransaction: async () => ({ value: { err: null } }),
  };
  const logs = [];
  const cfg = loadConfig({ UPLOAD_MARGIN_LAMPORTS: '1000' });
  const ctx = { c, cfg, connection, wallets, versions, weights, host, log: (m) => logs.push(m) };
  // nothing funded: says what to fund
  assert.equal((await uploadTick(ctx)).state, 'waiting');
  assert.ok(logs.some((l) => /FUNDING NEEDED: uploader wallet \w+ needs 0\.001001 SOL to put model v1 on chain/.test(l)), logs.join('\n'));
  // uploader funded by hand: v1 goes up
  balances.set(wallets.uploader.publicKey.toBase58(), 2_000_000);
  assert.equal((await uploadTick(ctx)).state, 'uploaded');
  assert.equal(host.info.version, 1);
  assert.equal(await nextTarget(ctx), null);
  // v2 lands in versions.json; storage jar is short, then covers it
  writeFileSync(file, JSON.stringify([{ version: 1, ...fake(1000) }, { version: 2, ...fake(5000) }]));
  const t = Date.now() / 1000 + 5; utimesSync(file, t, t);
  assert.equal((await nextTarget(ctx)).version, 2);
  balances.set(wallets.uploader.publicKey.toBase58(), 0);
  balances.set(wallets.jar.publicKey.toBase58(), 10 * LAMPORTS_PER_SOL);
  await c.payments.insertOne({ signature: 'v2a', currency: 'SOL', amount: 1000 });
  await allocate(c, 0.6);
  assert.equal((await uploadTick(ctx)).state, 'waiting');
  assert.equal(transfers.length, 0);
  await c.payments.insertOne({ signature: 'v2b', currency: 'SOL', amount: 20_000_000 });
  await allocate(c, 0.6);
  const r = await uploadTick(ctx);
  assert.equal(r.state, 'funded'); assert.equal(transfers.length, 1);
  assert.equal(transfers[0].instructions[0].data.readBigUInt64LE(4), 5_001_000n, 'moves exactly cost + margin');
  assert.equal((await getLedger(c)).storage.SOL, 12_000_600 - 5_001_000);
  assert.ok(await c.versions.findOne({ version: 2 }));
  assert.deepEqual(loads, [1, 2], 'hot swapped to v2');
  assert.equal((await c.uploads.findOne({ version: 2 })).fundingSignature, 'fundSig');
});
