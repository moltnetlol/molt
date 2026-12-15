export const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

// Atomically consume one free chat; returns remaining count or -1 when exhausted.
export async function consumeFree(c, wallet, limit, now = new Date()) {
  const day = dayKey(now);
  await c.quota.updateOne({ wallet, day }, { $setOnInsert: { used: 0 } }, { upsert: true });
  const r = await c.quota.findOneAndUpdate({ wallet, day, used: { $lt: limit } }, { $inc: { used: 1 } }, { returnDocument: 'after' });
  return r ? limit - r.used : -1;
}

export async function refundFree(c, wallet, now = new Date()) {
  await c.quota.updateOne({ wallet, day: dayKey(now), used: { $gt: 0 } }, { $inc: { used: -1 } });
}

export async function freeLeft(c, wallet, limit, now = new Date()) {
  const q = await c.quota.findOne({ wallet, day: dayKey(now) });
  return Math.max(0, limit - (q?.used || 0));
}
