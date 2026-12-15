import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { readBurn, burnEnough, verifyHatchBurn, cleanName } from '../../src/services/hatch.js';
import { checkTransfer, checkUsdcTransfer, usdcAta } from '../../src/services/payments.js';
import { splitIncoming, uploadCheck } from '../../src/services/ledger.js';
import { splitPool, normaliseCredits } from '../../src/services/payout.js';
import { loadConfig } from '../../src/services/config.js';
import { burnTx, solTx, usdcTx, TOKEN, TOKEN_2022 } from './fixtures.js';

const pk = () => Keypair.generate().publicKey.toBase58();

for (const program of [TOKEN, TOKEN_2022]) {
  for (const checked of [true, false]) {
    test(`hatch burn ${program.slice(0, 6)} ${checked ? 'burnChecked' : 'burn'} with memo`, async () => {
      const owner = pk(); const mint = pk();
      const raw = 200000n * 10n ** 6n;
      const tx = burnTx({ owner, mint, raw, program, checked, memo: 'molt:Gizmo-7' });
      const r = readBurn(tx, { mint });
      assert.equal(r.ok, true); assert.equal(r.owner, owner); assert.equal(r.raw, raw); assert.equal(r.decimals, 6);
      assert.equal(cleanName(r.memo), 'gizmo-7');
      const cfg = loadConfig({ TOKEN_CA: mint, MONGO_URI: 'x', HELIUS_API_KEY: 'x' });
      const conn = { getParsedTransaction: async () => tx, getParsedAccountInfo: async () => { throw new Error('not needed'); } };
      const v = await verifyHatchBurn({ connection: conn, cfg, signature: 's' });
      assert.equal(v.ok, true); assert.equal(v.name, 'gizmo-7'); assert.equal(v.amount, 200000);
    });
  }
}

test('hatch burn rejections', async () => {
  const owner = pk(); const mint = pk();
  const raw = 200000n * 10n ** 6n;
  assert.equal(readBurn(burnTx({ owner, mint: pk(), raw }), { mint }).ok, false, 'wrong mint');
  assert.equal(readBurn(burnTx({ owner, mint, raw, signer: pk() }), { mint }).ok, false, 'authority did not sign');
  assert.equal(readBurn(burnTx({ owner, mint, raw, err: { x: 1 } }), { mint }).ok, false, 'failed tx');
  assert.equal(readBurn(null, { mint }).ok, false);
  const cfg = loadConfig({ TOKEN_CA: mint });
  const small = burnTx({ owner, mint, raw: 199000n * 10n ** 6n });
  const v = await verifyHatchBurn({ connection: { getParsedTransaction: async () => small }, cfg, signature: 's' });
  assert.equal(v.ok, false); assert.match(v.reason, /did not burn 200,000/);
  // tiny tolerance: 0.05% short still counts, 1% short does not
  assert.equal(burnEnough(199_900n * 10n ** 6n, 6, 200000, 0.001), true);
  assert.equal(burnEnough(198_000n * 10n ** 6n, 6, 200000, 0.001), false);
  assert.equal(burnEnough(200_000n * 10n ** 9n, 9, 200000, 0), true);
  const old = burnTx({ owner, mint, raw }); old.blockTime = 1;
  assert.equal((await verifyHatchBurn({ connection: { getParsedTransaction: async () => old }, cfg, signature: 's' })).ok, false, 'too old');
  // decimals fetched from the mint when the tx does not carry them
  const plain = burnTx({ owner, mint, raw: 200000n * 10n ** 9n, checked: false }); plain.meta.preTokenBalances = [];
  const conn = { getParsedTransaction: async () => plain, getParsedAccountInfo: async () => ({ value: { owner: { toBase58: () => TOKEN }, data: { parsed: { info: { decimals: 9 } } } } }) };
  assert.equal((await verifyHatchBurn({ connection: conn, cfg, signature: 's' })).ok, true);
});

test('SOL and USDC payment checks', () => {
  const from = pk(); const to = pk();
  assert.equal(checkTransfer(solTx(from, to, 2_000_000), { from, to, minLamports: 2_000_000 }).ok, true);
  assert.equal(checkTransfer(solTx(from, to, 1_999_999), { from, to, minLamports: 2_000_000 }).ok, false);
  assert.equal(checkTransfer(solTx(to, from, 2_000_000), { from, to, minLamports: 2_000_000 }).ok, false);
  assert.equal(checkTransfer(solTx(from, to, 2_000_000, { blockTime: 1 }), { from, to, minLamports: 1, maxAgeSec: 60 }).ok, false);
  const cfg = loadConfig({});
  const toAta = usdcAta(cfg, to); const fromAta = usdcAta(cfg, from);
  const ok = checkUsdcTransfer(usdcTx(from, fromAta, toAta, 100_000), { from, toAta, mint: cfg.usdcMint, minRaw: 100_000 });
  assert.deepEqual(ok, { ok: true, currency: 'USDC', amount: 100_000 });
  assert.equal(checkUsdcTransfer(usdcTx(from, fromAta, toAta, 100_000, { checked: false }), { from, toAta, mint: cfg.usdcMint, minRaw: 100_000 }).ok, true);
  assert.equal(checkUsdcTransfer(usdcTx(from, fromAta, toAta, 99_999), { from, toAta, mint: cfg.usdcMint, minRaw: 100_000 }).ok, false);
  assert.equal(checkUsdcTransfer(usdcTx(from, fromAta, toAta, 100_000, { mint: pk() }), { from, toAta, mint: cfg.usdcMint, minRaw: 1 }).ok, false, 'other mint');
  assert.equal(checkUsdcTransfer(usdcTx(pk(), fromAta, toAta, 100_000), { from, toAta, mint: cfg.usdcMint, minRaw: 1 }).ok, false, 'other sender');
  assert.equal(checkUsdcTransfer(usdcTx(from, fromAta, pk(), 100_000), { from, toAta, mint: cfg.usdcMint, minRaw: 1 }).ok, false, 'other destination');
});

test('split math', () => {
  assert.deepEqual(splitIncoming(1001, 0.6), { storage: 600, pool: 401 });
  assert.deepEqual(splitIncoming(2_000_000, 0.6), { storage: 1_200_000, pool: 800_000 });
  assert.deepEqual(uploadCheck({ storageLamports: 100, costLamports: 80, marginLamports: 20 }), { ready: true, need: 100, progress: 100 });
  assert.equal(uploadCheck({ storageLamports: 50, costLamports: 80, marginLamports: 20 }).progress, 50);
  assert.deepEqual(splitPool({ SOL: 1000, USDC: 7 }, 3), { each: { SOL: 333, USDC: 2 }, distributed: { SOL: 999, USDC: 6 }, rolled: { SOL: 1, USDC: 1 } });
  assert.deepEqual(splitPool({ SOL: 1000, USDC: 0 }, 0).rolled, { SOL: 1000, USDC: 0 });
  assert.deepEqual(normaliseCredits([{ name: 'a', pages: 3 }]), [{ name: 'a', pages: 3 }]);
  assert.deepEqual(normaliseCredits({ a: 3 }), [{ name: 'a', pages: 3 }]);
});
