import { allocate, jupiterSwap, takeStorage, putStorage, sol, usdc } from '../services/ledger.js';
import { uploadTick, loadCurrentModel } from './upload.js';
import { runEpoch, payOwed } from '../services/payout.js';

let running = false;

// USDC in the storage jar becomes SOL, because uploads are paid in SOL. The owner share stays in the currency it came in.
export async function swapStorageUsdc(ctx) {
  const { c, cfg, connection, wallets, log } = ctx;
  const led = await c.ledger.findOne({ _id: 'jar' });
  const amt = led?.storage?.USDC || 0;
  if (amt < Math.round(cfg.minSwapUsdc * 1e6)) return null;
  if (!(await takeStorage(c, 'USDC', amt))) return null;
  try {
    const r = await jupiterSwap({ connection, cfg, payer: wallets.jar, inputMint: cfg.usdcMint, amount: amt, fetchFn: ctx.fetchFn || fetch });
    await putStorage(c, 'SOL', r.minOut);
    await c.ledger.updateOne({ _id: 'jar' }, { $inc: { swappedUsdc: amt, swappedLamports: r.minOut } });
    await c.swaps.insertOne({ usdc: amt, lamports: r.minOut, quotedLamports: r.outAmount, signature: r.signature, createdAt: new Date() });
    log(`Swapped ${usdc(amt)} USDC from the storage jar to ${sol(r.minOut)} SOL (${r.signature})`);
    return r;
  } catch (e) {
    await putStorage(c, 'USDC', amt);
    log('Storage swap retry later: ' + e.message);
    return null;
  }
}

export async function jarTick(ctx) {
  if (running) return; running = true;
  try {
    await allocate(ctx.c, ctx.cfg.storageShare);
    await swapStorageUsdc(ctx);
    await uploadTick(ctx);
  } catch (e) { ctx.log('Storage check error: ' + e.message); } finally { running = false; }
}

export function startLoops(ctx) {
  const timers = [];
  const every = (fn, ms) => { const t = setInterval(fn, ms); t.unref(); timers.push(t); };
  const boot = async () => {
    try { await loadCurrentModel(ctx); } catch (e) { ctx.log('Model load: ' + e.message); }
    await jarTick(ctx);
  };
  boot();
  every(() => loadCurrentModel(ctx).catch((e) => ctx.log('Model load: ' + e.message)), 120_000);
  every(() => jarTick(ctx), ctx.cfg.jarIntervalMs);
  every(() => runEpoch(ctx).catch((e) => ctx.log('Epoch error: ' + e.message)), ctx.cfg.epochCheckMs);
  every(() => payOwed(ctx).catch((e) => ctx.log('Payout error: ' + e.message)), 5 * 60_000);
  return () => timers.forEach(clearInterval);
}
