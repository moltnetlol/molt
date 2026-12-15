import { allIxs, pid, TOKEN, TOKEN_2022 } from './payments.js';
import { mintInfo } from './holder.js';

export const MEMO_PROGRAMS = ['MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'];
export const NAME_RE = /^[a-z0-9-]{3,24}$/;
export const cleanName = (s) => String(s || '').trim().toLowerCase().replace(/^molt:/, '').trim();

function signers(tx) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  return new Set(keys.filter((k) => k.signer).map((k) => k.pubkey?.toString?.() || k.pubkey));
}

function decimalsFromTx(tx, mint) {
  for (const b of [...(tx?.meta?.preTokenBalances || []), ...(tx?.meta?.postTokenBalances || [])]) {
    if (b.mint === mint && Number.isInteger(b.uiTokenAmount?.decimals)) return b.uiTokenAmount.decimals;
  }
  return null;
}

// Pure: reads a jsonParsed tx and returns { ok, owner, raw, decimals, memo } or { ok:false, reason }.
// Counts SPL Burn / BurnChecked of `mint` (Token or Token-2022) whose authority signed the tx.
export function readBurn(tx, { mint, decimals = null }) {
  if (!tx) return { ok: false, reason: 'That transaction is not confirmed yet. Wait a few seconds and try again.' };
  if (tx.meta?.err) return { ok: false, reason: 'That transaction failed, so nothing was burned.' };
  const sign = signers(tx);
  let owner = ''; let raw = 0n; let dec = decimals; let memo = '';
  for (const ix of allIxs(tx)) {
    const p = pid(ix);
    if (MEMO_PROGRAMS.includes(p)) {
      const m = typeof ix.parsed === 'string' ? ix.parsed : (ix.parsed?.memo ?? '');
      if (!memo && m) memo = String(m);
      continue;
    }
    if ((p !== TOKEN && p !== TOKEN_2022) || !ix.parsed) continue;
    const { type, info } = ix.parsed;
    if (type !== 'burn' && type !== 'burnChecked') continue;
    if (info.mint !== mint) continue;
    const auth = info.authority || info.multisigAuthority;
    if (!auth || !sign.has(auth)) continue;
    if (owner && owner !== auth) continue; // one owner per hatch
    owner = auth;
    raw += BigInt(type === 'burnChecked' ? info.tokenAmount?.amount || '0' : info.amount || '0');
    if (type === 'burnChecked' && Number.isInteger(info.tokenAmount?.decimals)) dec = info.tokenAmount.decimals;
  }
  if (!owner || raw === 0n) return { ok: false, reason: 'That transaction did not burn the token from your wallet.' };
  if (dec == null) dec = decimalsFromTx(tx, mint);
  return { ok: true, owner, raw, decimals: dec, memo };
}

export function burnEnough(raw, decimals, need, tolerance) {
  const scale = 10n ** BigInt(decimals);
  const min = (BigInt(Math.round(need * 1e6)) * scale * BigInt(Math.round((1 - tolerance) * 1e6))) / 10n ** 12n;
  return BigInt(raw) >= min;
}

// Full check against chain. Returns { ok, owner, amount, name } or { ok:false, status, reason }.
export async function verifyHatchBurn({ connection, cfg, signature, nowSec = Math.floor(Date.now() / 1000) }) {
  const tx = await connection.getParsedTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  const r = readBurn(tx, { mint: cfg.tokenCa });
  if (!r.ok) return { ...r, status: 400 };
  if (tx.blockTime && cfg.hatchMaxAgeSec && nowSec - tx.blockTime > cfg.hatchMaxAgeSec) return { ok: false, status: 400, reason: 'That burn is too old to hatch a crawler.' };
  let dec = r.decimals;
  if (dec == null) dec = (await mintInfo(connection, cfg.tokenCa)).decimals;
  if (!burnEnough(r.raw, dec, cfg.hatchBurn, cfg.hatchTolerance)) {
    return { ok: false, status: 400, reason: `That transaction did not burn ${Number(cfg.hatchBurn).toLocaleString('en-US')} ${cfg.ticker ? '$' + cfg.ticker : 'tokens'}.` };
  }
  return { ok: true, owner: r.owner, raw: r.raw.toString(), decimals: dec, amount: Number(r.raw) / 10 ** dec, name: cleanName(r.memo) };
}
