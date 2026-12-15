import crypto from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';

export const nonceMessage = (wallet, nonce) => `Sign in to chat with the model.\nWallet: ${wallet}\nNonce: ${nonce}`;

export async function createNonce(c, wallet, ttlMs) {
  new PublicKey(wallet);
  const nonce = crypto.randomBytes(16).toString('hex');
  await c.nonces.insertOne({ wallet, nonce, expiresAt: new Date(Date.now() + ttlMs) });
  return { nonce, message: nonceMessage(wallet, nonce) };
}

export function verifySignature(wallet, message, signatureB58) {
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(message), bs58.decode(signatureB58), new PublicKey(wallet).toBytes());
  } catch { return false; }
}

export async function signIn(c, { wallet, nonce, signature }, ttlMs) {
  const n = await c.nonces.findOneAndDelete({ wallet, nonce });
  if (!n || n.expiresAt < new Date()) return null;
  if (!verifySignature(wallet, nonceMessage(wallet, nonce), signature)) return null;
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ttlMs);
  await c.sessions.insertOne({ token, wallet, expiresAt });
  return { token, wallet, expiresAt };
}

export async function getSession(c, token) {
  if (!token) return null;
  const s = await c.sessions.findOne({ token });
  return s && s.expiresAt > new Date() ? s : null;
}
