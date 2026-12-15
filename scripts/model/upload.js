// Usage: node scripts/model/upload.js <rpcUrl> <payerKeypair.json> <level> [stateFile]
// Uploads models/level<N>-*.ocm to SPL Record accounts; resumable via stateFile (JSON, written after every progress tick).
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { Connection, Keypair } from '@solana/web3.js';
import { uploadModel, estimateUploadCost } from '../../src/chain/weights/index.js';
import { loadModel } from '../../src/model/engine.js';
const [rpc, keyPath, levelArg, stateFile = `upload-state-level${levelArg}.json`, conc = "16"] = process.argv.slice(2);
if (!rpc || !keyPath || !levelArg) { console.error('usage: node scripts/model/upload.js <rpcUrl> <payer.json> <level> [stateFile]'); process.exit(1); }
const dir = new URL('../../models/', import.meta.url);
const file = readdirSync(dir).find((f) => f.startsWith(`level${levelArg}-`) && f.endsWith('.ocm'));
if (!file) throw new Error('no model file for level ' + levelArg + ' (run scripts/model/fetch.js)');
const bytes = new Uint8Array(readFileSync(new URL(file, dir)));
const model = loadModel(bytes);
const conn = new Connection(rpc, 'confirmed');
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, 'utf8'))));
const est = await estimateUploadCost(conn, bytes.length);
console.log(`${file}: ${bytes.length} bytes, ~${est.sol} SOL, ${est.accounts} accounts, ${est.txCount} txs`);
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
let last = 0;
const r = await uploadModel({ connection: conn, payer, bytes, level: Number(levelArg), name: model.header.name, params: model.config, resumeState: state, concurrency: Number(conc),
  onProgress: (p) => { const now = Date.now(); if (now - last > 2000 || p.phase !== 'data') { last = now; writeFileSync(stateFile, JSON.stringify(state)); console.log(JSON.stringify(p)); } } });
writeFileSync(stateFile, JSON.stringify(state));
console.log('manifest', r.manifestAddress, 'sha256', r.sha256);
