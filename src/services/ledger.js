import { PublicKey, VersionedTransaction, Transaction, SystemProgram, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { WSOL_MINT } from './config.js';

export const CURRENCIES = ['SOL', 'USDC'];
const zero = () => ({ SOL: 0, USDC: 0 });

// Ledger amounts are raw integers: lamports for SOL, micro units for USDC.
export async function getLedger(c) {
  await c.ledger.updateOne({ _id: 'jar' }, { $setOnInsert: { alloc: zero(), storage: zero(), pool: zero(), spentUploadLamports: 0, swappedUsdc: 0, swappedLamports: 0 } }, { upsert: true });
  return c.ledger.findOne({ _id: 'jar' });
}

// Pure: split a payment between the storage jar and the owner pool.
export function splitIncoming(amount, storageShare = 0.6) {
  const storage = Math.floor(amount * storageShare);
  return { storage, pool: amount - storage };
}

// Pure: whether the storage jar covers an upload.
export function uploadCheck({ storageLamports, costLamports, marginLamports }) {
  if (costLamports == null) return { ready: false, need: null, progress: 100 };
  const need = costLamports + marginLamports;
  return { ready: storageLamports >= need, need, progress: Math.min(100, need ? (storageLamports / need) * 100 : 100) };
}

export async function totalIncome(c) {
  const r = await c.payments.aggregate([{ $group: { _id: { $ifNull: ['$currency', 'SOL'] }, t: { $sum: { $ifNull: ['$amount', '$lamports'] } } } }]).toArray();
  const out = zero(); for (const x of r) if (x._id in out) out[x._id] = x.t;
  return out;
}

// Split any income not split yet. The conditional update makes it safe to run from two places at once.
export async function allocate(c, share) {
  let led = await getLedger(c);
  const income = await totalIncome(c);
  for (const cur of CURRENCIES) {
    const fresh = income[cur] - (led.alloc?.[cur] || 0);
    if (fresh <= 0) continue;
    const { storage, pool } = splitIncoming(fresh, share);
    await c.ledger.updateOne({ _id: 'jar', [`alloc.${cur}`]: led.alloc?.[cur] || 0 }, { $inc: { [`alloc.${cur}`]: fresh, [`storage.${cur}`]: storage, [`pool.${cur}`]: pool } });
    led = await getLedger(c);
  }
  return led;
}

// Owner pool that has not been handed out by an epoch yet (rolled over amounts stay in it).
export async function poolAvailable(c) {
  const led = await getLedger(c);
  const r = await c.epochs.aggregate([{ $group: { _id: null, SOL: { $sum: '$distributed.SOL' }, USDC: { $sum: '$distributed.USDC' } } }]).toArray();
  return { SOL: (led.pool?.SOL || 0) - (r[0]?.SOL || 0), USDC: (led.pool?.USDC || 0) - (r[0]?.USDC || 0) };
}

// Atomically take lamports out of the storage jar; false when it does not hold that much.
export async function takeStorage(c, cur, amount) {
  const r = await c.ledger.updateOne({ _id: 'jar', [`storage.${cur}`]: { $gte: amount } }, { $inc: { [`storage.${cur}`]: -amount } });
  return r.modifiedCount === 1;
}
export const putStorage = (c, cur, amount) => c.ledger.updateOne({ _id: 'jar' }, { $inc: { [`storage.${cur}`]: amount } });

async function confirm(connection, sig) {
  const bh = await connection.getLatestBlockhash();
  const conf = await connection.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  if (conf.value?.err) throw new Error('transaction failed ' + sig);
  return sig;
}

// USDC -> SOL through Jupiter (lite-api swap/v1). Returns the SOL amount the quote guarantees.
export async function jupiterSwap({ connection, cfg, payer, inputMint, outputMint = WSOL_MINT, amount, fetchFn = fetch }) {
  const q = new URL(cfg.jupiterBase + '/quote');
  q.search = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(cfg.slippageBps), swapMode: 'ExactIn' });
  const quote = await (await fetchFn(q)).json();
  if (!quote?.outAmount) throw new Error('quote failed: ' + JSON.stringify(quote).slice(0, 200));
  const sw = await (await fetchFn(cfg.jupiterBase + '/swap', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: payer.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 'auto' }),
  })).json();
  if (!sw?.swapTransaction) throw new Error('swap build failed: ' + JSON.stringify(sw).slice(0, 200));
  const tx = VersionedTransaction.deserialize(Buffer.from(sw.swapTransaction, 'base64'));
  tx.sign([payer]);
  const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  await confirm(connection, sig);
  return { signature: sig, outAmount: Number(quote.outAmount), minOut: Number(quote.otherAmountThreshold || quote.outAmount) };
}

export async function transferSol({ connection, from, to, lamports }) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports }));
  const sig = await connection.sendTransaction(tx, [from]);
  return confirm(connection, sig);
}

export const sol = (l) => Number((Number(l || 0) / LAMPORTS_PER_SOL).toFixed(6));
export const usdc = (raw) => Number((Number(raw || 0) / 1e6).toFixed(6));
