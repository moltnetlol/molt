import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

export const ROLES = ['jar', 'uploader'];

// Insert only. Existing key documents are never updated or replaced.
export async function ensureWallet(c, role) {
  const existing = await c.wallets.findOne({ role });
  if (existing) return Keypair.fromSecretKey(bs58.decode(existing.secretKey));
  const kp = Keypair.generate();
  const doc = { role, publicKey: kp.publicKey.toBase58(), secretKey: bs58.encode(kp.secretKey), createdAt: new Date() };
  // backup first so a key never exists without its copy
  await c.key_backups.insertOne({ ...doc });
  try {
    await c.wallets.insertOne(doc);
  } catch (e) {
    if (e.code === 11000) {
      const winner = await c.wallets.findOne({ role });
      return Keypair.fromSecretKey(bs58.decode(winner.secretKey));
    }
    throw e;
  }
  return kp;
}

export async function ensureWallets(c) {
  const out = {};
  for (const r of ROLES) out[r] = await ensureWallet(c, r);
  return out;
}
