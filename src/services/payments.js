import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';

export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const USDC_DECIMALS = 6;

export const pid = (ix) => ix.programId?.toString?.() || ix.programId;
export function allIxs(tx) {
  const ixs = [...(tx?.transaction?.message?.instructions || [])];
  for (const inner of tx?.meta?.innerInstructions || []) ixs.push(...inner.instructions);
  return ixs;
}

function baseChecks(tx, maxAgeSec, nowSec) {
  if (!tx) return { ok: false, reason: 'Payment not found yet, try again in a few seconds' };
  if (tx.meta?.err) return { ok: false, reason: 'Payment transaction failed' };
  if (tx.blockTime && maxAgeSec && nowSec - tx.blockTime > maxAgeSec) return { ok: false, reason: 'Payment is too old' };
  return null;
}

// Pure check over a jsonParsed transaction: SOL sent from `from` to `to`.
export function checkTransfer(tx, { from, to, minLamports, maxAgeSec, nowSec = Math.floor(Date.now() / 1000) }) {
  const bad = baseChecks(tx, maxAgeSec, nowSec); if (bad) return bad;
  let lamports = 0;
  for (const ix of allIxs(tx)) {
    if (pid(ix) !== SYSTEM || !ix.parsed) continue;
    const { type, info } = ix.parsed;
    if ((type === 'transfer' || type === 'transferWithSeed') && info.source === from && info.destination === to) lamports += Number(info.lamports);
  }
  if (lamports < minLamports) return { ok: false, reason: 'Payment amount too low or wrong wallet' };
  return { ok: true, currency: 'SOL', amount: lamports, lamports };
}

// Pure check: USDC (SPL Token) sent by `from` into the jar's USDC account `toAta`.
export function checkUsdcTransfer(tx, { from, toAta, mint, minRaw, maxAgeSec, nowSec = Math.floor(Date.now() / 1000) }) {
  const bad = baseChecks(tx, maxAgeSec, nowSec); if (bad) return bad;
  let raw = 0n;
  for (const ix of allIxs(tx)) {
    const p = pid(ix);
    if ((p !== TOKEN && p !== TOKEN_2022) || !ix.parsed) continue;
    const { type, info } = ix.parsed;
    if (info?.destination !== toAta) continue;
    const auth = info.authority || info.multisigAuthority;
    if (auth !== from) continue;
    if (type === 'transferChecked') {
      if (info.mint !== mint) continue;
      raw += BigInt(info.tokenAmount?.amount || '0');
    } else if (type === 'transfer') {
      // a plain transfer has no mint field; the destination is the jar's ATA for this mint, so only that mint can land there
      raw += BigInt(info.amount || '0');
    }
  }
  if (raw < BigInt(minRaw)) return { ok: false, reason: 'Payment amount too low or wrong wallet' };
  return { ok: true, currency: 'USDC', amount: Number(raw) };
}

export const priceLamports = (cfg) => Math.round(cfg.chatPriceSol * LAMPORTS_PER_SOL);
export const priceUsdcRaw = (cfg) => Math.round(cfg.chatPriceUsdc * 10 ** USDC_DECIMALS);
export const usdcAta = (cfg, owner) => getAssociatedTokenAddressSync(new PublicKey(cfg.usdcMint), new PublicKey(owner), true, TOKEN_PROGRAM_ID).toBase58();

// Verifies a chat payment in SOL or USDC and records it once (unique signature index).
export async function verifyAndRecordPayment({ c, connection, cfg, signature, from, to }) {
  if (typeof signature !== 'string' || signature.length < 60 || signature.length > 100) return { ok: false, reason: 'Invalid payment signature' };
  if (await c.payments.findOne({ signature })) return { ok: false, reason: 'Payment already used' };
  const tx = await connection.getParsedTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  let r = checkTransfer(tx, { from, to, minLamports: priceLamports(cfg), maxAgeSec: cfg.paymentMaxAgeSec });
  if (!r.ok && tx && !tx.meta?.err) {
    const u = checkUsdcTransfer(tx, { from, toAta: usdcAta(cfg, to), mint: cfg.usdcMint, minRaw: priceUsdcRaw(cfg), maxAgeSec: cfg.paymentMaxAgeSec });
    if (u.ok) r = u;
  }
  if (!r.ok) return r;
  try {
    await c.payments.insertOne({ signature, wallet: from, currency: r.currency, amount: r.amount, slot: tx.slot, createdAt: new Date() });
  } catch (e) {
    if (e.code === 11000) return { ok: false, reason: 'Payment already used' };
    throw e;
  }
  return r;
}
