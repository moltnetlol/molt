import { PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';

const cache = new Map();

export async function mintInfo(connection, mint) {
  const info = await connection.getParsedAccountInfo(new PublicKey(mint));
  const owner = info.value?.owner?.toBase58();
  const programId = owner === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  return { programId, decimals: info.value?.data?.parsed?.info?.decimals ?? 6 };
}

// Sums balances across both Token and Token-2022 accounts for the mint.
export async function tokenBalance(connection, owner, mint) {
  const ownerPk = new PublicKey(owner);
  const mintPk = new PublicKey(mint);
  let total = 0;
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const r = await connection.getParsedTokenAccountsByOwner(ownerPk, { programId });
    for (const a of r.value) {
      const i = a.account.data.parsed?.info;
      if (i?.mint === mintPk.toBase58()) total += Number(i.tokenAmount.uiAmount || 0);
    }
  }
  return total;
}

export async function isHolder(connection, cfg, wallet) {
  if (!cfg.tokenCa) return { holder: false, balance: 0 };
  const hit = cache.get(wallet);
  if (hit && Date.now() - hit.at < cfg.holderCacheMs) return hit.v;
  const balance = await tokenBalance(connection, wallet, cfg.tokenCa);
  const v = { holder: balance >= cfg.holderMin, balance };
  cache.set(wallet, { at: Date.now(), v });
  return v;
}
