// Full upload + fetch round trip against a local solana-test-validator with the SPL Record program loaded:
//   solana-test-validator --reset --bpf-program recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5 test/model/fixtures/spl_record.so
// (spl_record.so was dumped from mainnet with `solana program dump`). Skips when no validator answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Connection, Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { uploadModel, fetchModelFromChain, estimateUploadCost, fetchManifest, encodeWrite } from '../../src/chain/weights/index.js';
import { loadModel, generate } from '../../src/model/engine.js';

const RPC = process.env.TEST_RPC_URL || 'http://127.0.0.1:8899';
const KEY = new URL('./fixtures/test-payer.json', import.meta.url);
const conn = new Connection(RPC, 'confirmed');
let up = false; try { await conn.getVersion(); up = true; } catch {}

test('write instruction encoding', () => {
  const b = encodeWrite(0x0102, new Uint8Array([9, 8]));
  assert.deepEqual([...b], [1, 2, 1, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 9, 8]);
});

test('upload level1 to local validator, resume, fetch, run', { skip: !up && 'no local validator', timeout: 600000 }, async () => {
  if (!existsSync(KEY)) writeFileSync(KEY, JSON.stringify([...Keypair.generate().secretKey]), { flag: 'wx' }); // never overwrite
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY))));
  const sig = await conn.requestAirdrop(payer.publicKey, 50 * LAMPORTS_PER_SOL); await conn.confirmTransaction(sig, 'confirmed');
  const bytes = new Uint8Array(readFileSync(new URL('../../models/level1-stories260K.ocm', import.meta.url)));
  const est = await estimateUploadCost(conn, bytes.length);
  console.log('estimate', est);
  const before = await conn.getBalance(payer.publicKey);
  const state = {}; let t0 = Date.now();
  const r = await uploadModel({ connection: conn, payer, bytes, level: 1, name: 'stories260K', resumeState: state, concurrency: 32 });
  console.log('upload s', (Date.now() - t0) / 1000, 'spent SOL', (before - await conn.getBalance(payer.publicKey)) / 1e9, r.manifestAddress);
  assert.equal(state.verified, true);
  // resume: second call must find everything written and send no write txs
  const spentBefore = await conn.getBalance(payer.publicKey);
  const r2 = await uploadModel({ connection: conn, payer, bytes, level: 1, name: 'stories260K', resumeState: state });
  assert.equal(r2.manifestAddress, r.manifestAddress);
  assert.equal(await conn.getBalance(payer.publicKey), spentBefore);
  const m = await fetchManifest(conn, r.manifestAddress); assert.equal(m.sha256, r.sha256);
  const back = await fetchModelFromChain(conn, r.manifestAddress);
  assert.deepEqual(back, bytes);
  const local = generate(loadModel(bytes), 'Once upon a time', { maxTokens: 40 });
  const chain = generate(loadModel(back), 'Once upon a time', { maxTokens: 40 });
  assert.equal(chain.hash, local.hash);
});
