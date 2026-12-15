import { MongoClient } from 'mongodb';

// Every collection this app touches carries the prefix (default molt_). The cluster is shared, nothing else is read or written.
export const NAMES = ['wallets', 'key_backups', 'nonces', 'sessions', 'chats', 'payments', 'hatches', 'versions', 'uploads', 'ledger', 'quota', 'clock', 'epochs', 'credits', 'payouts', 'swaps'];

export async function connectDb(uri, dbName, prefix = 'molt_') {
  if (!prefix) throw new Error('collection prefix is required');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);
  const c = {};
  for (const n of NAMES) c[n] = db.collection(prefix + n);
  await Promise.all([
    c.wallets.createIndex({ role: 1 }, { unique: true }),
    c.key_backups.createIndex({ role: 1, publicKey: 1 }),
    c.nonces.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.sessions.createIndex({ token: 1 }, { unique: true }),
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.payments.createIndex({ signature: 1 }, { unique: true }),
    c.chats.createIndex({ createdAt: -1 }),
    c.hatches.createIndex({ signature: 1 }, { unique: true }),
    c.hatches.createIndex({ name: 1 }, { unique: true }),
    c.hatches.createIndex({ createdAt: -1 }),
    c.versions.createIndex({ version: 1 }, { unique: true }),
    c.uploads.createIndex({ version: 1 }, { unique: true }),
    c.quota.createIndex({ wallet: 1, day: 1 }, { unique: true }),
    c.credits.createIndex({ epoch: 1, owner: 1, currency: 1 }, { unique: true }),
    c.credits.createIndex({ owner: 1 }),
    c.payouts.createIndex({ owner: 1, currency: 1 }),
    c.payouts.createIndex({ createdAt: -1 }),
    c.swaps.createIndex({ createdAt: -1 }),
  ]);
  return { client, db, c, prefix, close: () => client.close() };
}
