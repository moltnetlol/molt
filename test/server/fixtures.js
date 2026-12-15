// Shapes of jsonParsed transactions as Solana RPC returns them, for verifying burns and payments without a network.
import crypto from 'node:crypto';
import bs58 from 'bs58';

export const SYS = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const sig = () => bs58.encode(crypto.randomBytes(64));

const wrap = (instructions, signers, extra = {}) => ({
  slot: 1, blockTime: Math.floor(Date.now() / 1000), meta: { err: null, innerInstructions: [], preTokenBalances: [], postTokenBalances: [] },
  transaction: { message: { accountKeys: signers.map((pubkey) => ({ pubkey, signer: true, writable: true })), instructions } }, ...extra,
});

export const solTx = (from, to, lamports, extra) => wrap([{ programId: SYS, program: 'system', parsed: { type: 'transfer', info: { source: from, destination: to, lamports } } }], [from], extra);

export const usdcTx = (from, fromAta, toAta, raw, { checked = true, mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' } = {}) => wrap([
  checked
    ? { programId: TOKEN, program: 'spl-token', parsed: { type: 'transferChecked', info: { source: fromAta, destination: toAta, authority: from, mint, tokenAmount: { amount: String(raw), decimals: 6 } } } }
    : { programId: TOKEN, program: 'spl-token', parsed: { type: 'transfer', info: { source: fromAta, destination: toAta, authority: from, amount: String(raw) } } },
], [from]);

// burn: { program: TOKEN | TOKEN_2022, checked, raw, decimals, memo, signer }
export function burnTx({ owner, mint, raw, decimals = 6, program = TOKEN, checked = true, memo = null, signer = owner, err = null }) {
  const ixs = [];
  const info = checked
    ? { account: 'Acct111111111111111111111111111111111111111', mint, authority: owner, tokenAmount: { amount: String(raw), decimals, uiAmount: Number(raw) / 10 ** decimals } }
    : { account: 'Acct111111111111111111111111111111111111111', mint, authority: owner, amount: String(raw) };
  ixs.push({ programId: program, program: 'spl-token', parsed: { type: checked ? 'burnChecked' : 'burn', info } });
  if (memo != null) ixs.push({ programId: MEMO, program: 'spl-memo', parsed: memo });
  const tx = wrap(ixs, [signer]);
  tx.meta.err = err;
  tx.meta.preTokenBalances = [{ mint, owner, uiTokenAmount: { amount: String(raw), decimals } }];
  return tx;
}
