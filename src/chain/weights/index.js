// Stores model bytes in SPL Record program accounts (no custom program). Works with @solana/web3.js v1.
// Record program: https://github.com/solana-program/record  (id recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5)
// Account layout: [version u8 = 1][authority 32 bytes][data ...]  -> data starts at byte 33.
import {
  PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram,
} from '@solana/web3.js';
import { sha256 } from '../../model/sha256.js';

export const RECORD_PROGRAM_ID = new PublicKey('recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5');
export const RECORD_HEADER = 33;
export const MAX_ACCOUNT_DATA = 10 * 1024 * 1024; // system program MAX_PERMITTED_DATA_LENGTH
export const MAX_RECORD_PAYLOAD = MAX_ACCOUNT_DATA - RECORD_HEADER;
export const CHUNK = 900;
export const MANIFEST_FORMAT = 'OCM-MANIFEST-1';
const SIG_FEE = 5000;

// ---- instruction encoding (matches program/src/instruction.rs pack()) ----
export function ixInitialize(record, authority) {
  return new TransactionInstruction({ programId: RECORD_PROGRAM_ID, keys: [
    { pubkey: record, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: false, isWritable: false }], data: Buffer.from([0]) });
}
export function encodeWrite(offset, data) {
  const b = Buffer.alloc(13 + data.length); b[0] = 1;
  b.writeBigUInt64LE(BigInt(offset), 1); b.writeUInt32LE(data.length, 9); b.set(data, 13); return b;
}
export function ixWrite(record, authority, offset, data) {
  return new TransactionInstruction({ programId: RECORD_PROGRAM_ID, keys: [
    { pubkey: record, isSigner: false, isWritable: true }, { pubkey: authority, isSigner: true, isWritable: false }], data: encodeWrite(offset, data) });
}

// ---- layout planning ----
function split(totalBytes) { const out = []; for (let o = 0; o < totalBytes; o += MAX_RECORD_PAYLOAD) out.push(Math.min(MAX_RECORD_PAYLOAD, totalBytes - o)); return out; }
function manifestSizeGuess(nAccounts) { return 4 + 400 + nAccounts * 80; }
const seedFor = (level, sha, i) => `ocm${level}-${sha.slice(0, 16)}-${i}`; // <= 32 chars

export async function estimateUploadCost(connection, totalBytes, { priorityMicroLamports = 1000, computeUnits = 30000 } = {}) {
  const sizes = split(totalBytes); sizes.push(manifestSizeGuess(sizes.length));
  let lamports = 0, txCount = 0;
  for (const s of sizes) {
    lamports += await connection.getMinimumBalanceForRentExemption(RECORD_HEADER + s);
    const writes = Math.ceil(s / CHUNK); txCount += 1 + writes;
  }
  const prio = Math.ceil((priorityMicroLamports * computeUnits) / 1e6);
  lamports += txCount * (SIG_FEE + prio);
  return { lamports, sol: lamports / 1e9, accounts: sizes.length, txCount };
}

async function sendTx(connection, payer, ixs, { priorityMicroLamports, computeUnits }, retries = 4) {
  let lastErr;
  for (let a = 0; a < retries; a++) {
    try {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight });
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }));
      if (priorityMicroLamports) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports }));
      tx.add(...ixs); tx.sign(payer);
      const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 5 });
      const res = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
      if (res.value.err) throw new Error('tx failed ' + JSON.stringify(res.value.err));
      return sig;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function pool(items, n, fn) { let i = 0; const errs = []; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) { errs.push(e); } } })); return errs; }

// create (if missing) + fill one record account with `data`; verifies by reading back each round
async function putRecord(connection, payer, seed, data, opts, progress) {
  const addr = await PublicKey.createWithSeed(payer.publicKey, seed, RECORD_PROGRAM_ID);
  let info = await connection.getAccountInfo(addr, 'confirmed');
  if (!info) {
    const space = RECORD_HEADER + data.length;
    const lamports = await connection.getMinimumBalanceForRentExemption(space);
    await sendTx(connection, payer, [
      SystemProgram.createAccountWithSeed({ fromPubkey: payer.publicKey, newAccountPubkey: addr, basePubkey: payer.publicKey, seed, lamports, space, programId: RECORD_PROGRAM_ID }),
      ixInitialize(addr, payer.publicKey)], { ...opts, computeUnits: 50000 });
    // a fresh account can take a moment to show up on every RPC node
    for (let i = 0; i < 30 && !info; i++) {
      info = await connection.getAccountInfo(addr, 'confirmed');
      if (!info) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!info) throw new Error(`${addr} was created but is not visible yet; it will resume on the next try`);
  }
  if (!info.owner.equals(RECORD_PROGRAM_ID)) throw new Error(`${addr} not owned by record program`);
  if (info.data.length !== RECORD_HEADER + data.length) throw new Error(`${addr} has unexpected size ${info.data.length}`);
  if (!new PublicKey(info.data.subarray(1, 33)).equals(payer.publicKey)) throw new Error(`${addr} authority is not the payer`);
  const nChunks = Math.ceil(data.length / CHUNK);
  for (let round = 0; round < 8; round++) {
    const cur = info.data.subarray(RECORD_HEADER);
    const todo = [];
    for (let c = 0; c < nChunks; c++) { const a = c * CHUNK, b = Math.min(a + CHUNK, data.length); if (Buffer.compare(cur.subarray(a, b), Buffer.from(data.subarray(a, b))) !== 0) todo.push(c); }
    progress(nChunks - todo.length, nChunks, addr);
    if (!todo.length) return addr;
    let done = nChunks - todo.length;
    await pool(todo, opts.concurrency, async (c) => {
      const a = c * CHUNK, b = Math.min(a + CHUNK, data.length);
      await sendTx(connection, payer, [ixWrite(addr, payer.publicKey, a, data.subarray(a, b))], opts);
      progress(++done, nChunks, addr);
    });
    info = await connection.getAccountInfo(addr, 'confirmed');
  }
  throw new Error(`could not finish writing ${addr}; call uploadModel again to resume`);
}

// resumeState: plain object the caller persists (JSON). It is updated in place; chain contents are the source of truth.
export async function uploadModel({ connection, payer, bytes, level, name, params = {}, onProgress = () => {}, resumeState = {}, priorityMicroLamports = 1000, concurrency = 16 }) {
  const opts = { priorityMicroLamports, computeUnits: 30000, concurrency };
  const sha = sha256(bytes);
  if (resumeState.sha256 && resumeState.sha256 !== sha) throw new Error('resumeState belongs to different bytes');
  Object.assign(resumeState, { sha256: sha, level, name, totalBytes: bytes.length });
  resumeState.accounts ||= [];
  const sizes = split(bytes.length); const accounts = []; let off = 0;
  for (let i = 0; i < sizes.length; i++) {
    const part = bytes.subarray(off, off + sizes[i]); const o = off; off += sizes[i];
    const addr = await putRecord(connection, payer, seedFor(level, sha, i), part, opts, (d, n, a) => {
      resumeState.accounts[i] = { address: a.toBase58(), length: sizes[i], chunksDone: d, chunks: n };
      onProgress({ phase: 'data', account: i, accounts: sizes.length, chunksDone: d, chunks: n, bytesDone: o + Math.min(d * CHUNK, sizes[i]), totalBytes: bytes.length });
    });
    accounts.push({ address: addr.toBase58(), length: sizes[i] });
  }
  const manifest = { format: MANIFEST_FORMAT, level, name, params, totalBytes: bytes.length, sha256: sha, accounts };
  const mj = new TextEncoder().encode(JSON.stringify(manifest));
  const mb = new Uint8Array(4 + mj.length); new DataView(mb.buffer).setUint32(0, mj.length, true); mb.set(mj, 4);
  const maddr = await putRecord(connection, payer, seedFor(level, sha, 'm'), mb, opts, (d, n) => onProgress({ phase: 'manifest', chunksDone: d, chunks: n }));
  resumeState.manifestAddress = maddr.toBase58();
  const back = await fetchModelFromChain(connection, maddr); // throws on sha mismatch
  resumeState.verified = back.length === bytes.length;
  onProgress({ phase: 'verified', manifestAddress: maddr.toBase58() });
  return { manifestAddress: maddr.toBase58(), accounts, sha256: sha };
}

export async function fetchManifest(connection, manifestAddress) {
  const info = await connection.getAccountInfo(new PublicKey(manifestAddress), 'confirmed');
  if (!info) throw new Error('manifest account not found');
  if (!info.owner.equals(RECORD_PROGRAM_ID)) throw new Error('manifest not owned by record program');
  const d = info.data.subarray(RECORD_HEADER);
  const len = new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(0, true);
  const m = JSON.parse(new TextDecoder().decode(d.subarray(4, 4 + len)));
  if (m.format !== MANIFEST_FORMAT) throw new Error('unknown manifest format');
  m.authority = new PublicKey(info.data.subarray(1, 33)).toBase58();
  return m;
}

export async function fetchModelFromChain(connection, manifestAddress, { onProgress = () => {} } = {}) {
  const m = await fetchManifest(connection, manifestAddress);
  const out = new Uint8Array(m.totalBytes); let off = 0;
  for (let i = 0; i < m.accounts.length; i++) {
    const a = m.accounts[i];
    const info = await connection.getAccountInfo(new PublicKey(a.address), 'confirmed');
    if (!info || !info.owner.equals(RECORD_PROGRAM_ID)) throw new Error(`weights account ${a.address} missing`);
    out.set(info.data.subarray(RECORD_HEADER, RECORD_HEADER + a.length), off); off += a.length;
    onProgress({ account: i + 1, accounts: m.accounts.length, bytes: off, totalBytes: m.totalBytes });
  }
  if (off !== m.totalBytes) throw new Error('size mismatch');
  const h = sha256(out);
  if (h !== m.sha256) throw new Error(`sha256 mismatch: got ${h} expected ${m.sha256}`);
  return out;
}
