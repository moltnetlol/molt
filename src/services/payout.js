import crypto from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { poolAvailable, CURRENCIES, sol, usdc } from './ledger.js';
import { USDC_DECIMALS } from './payments.js';

/* ---------- the clock ---------- */
// The first epoch ends 24h after the app first runs with TOKEN_CA set (or at FIRST_PAYOUT_AT). Stored in Mongo.
export async function ensureClock(c, cfg, now = Date.now()) {
  const doc = await c.clock.findOne({ _id: 'epoch' });
  if (doc) return doc;
  if (!cfg.tokenCa) return null;
  const first = cfg.firstPayoutAt > now ? cfg.firstPayoutAt : now + cfg.epochMs;
  try { await c.clock.insertOne({ _id: 'epoch', nextEpochAt: first, startedAt: now, createdAt: new Date(now) }); } catch (e) { if (e.code !== 11000) throw e; }
  return c.clock.findOne({ _id: 'epoch' });
}

/* ---------- the split ---------- */
// Pure: equal split per currency between winners, remainder rolls over.
export function splitPool(pool, n) {
  const each = {}; const distributed = {}; const rolled = {};
  for (const cur of CURRENCIES) {
    const p = Math.max(0, Math.floor(pool[cur] || 0));
    each[cur] = n > 0 ? Math.floor(p / n) : 0;
    distributed[cur] = each[cur] * n;
    rolled[cur] = p - distributed[cur];
  }
  return { each, distributed, rolled };
}

// Normalises what the crawlers report into [{ name, pages }].
export function normaliseCredits(raw) {
  if (!raw) return [];
  if (raw instanceof Map) return [...raw.entries()].map(([name, v]) => ({ name, pages: Number(typeof v === 'object' ? v.pages : v) || 0 }));
  if (Array.isArray(raw)) return raw.map((r) => ({ name: r.name, pages: Number(r.pages ?? r.count ?? r.credits ?? 0) || 0 })).filter((r) => r.name);
  if (typeof raw === 'object') return Object.entries(raw).map(([name, v]) => ({ name, pages: Number(typeof v === 'object' ? v?.pages : v) || 0 }));
  return [];
}

// Only crawlers hatched by a verified burn can earn. House crawlers have no hatch record, so they never do.
export async function qualifiers(c, cfg, credits) {
  const list = normaliseCredits(credits).filter((r) => r.pages >= cfg.pagesToQualify);
  if (!list.length) return [];
  const hatched = await c.hatches.find({ name: { $in: list.map((r) => r.name) }, status: 'hatched' }).toArray();
  const owner = new Map(hatched.map((h) => [h.name, h.owner]));
  return list.filter((r) => owner.has(r.name)).map((r) => ({ name: r.name, owner: owner.get(r.name), pages: r.pages }));
}

async function writeCredits(c, ep) {
  const per = new Map();
  for (const w of ep.winners) per.set(w.owner, (per.get(w.owner) || 0) + 1);
  for (const [owner, n] of per) {
    for (const cur of CURRENCIES) {
      const amount = (ep.each?.[cur] || 0) * n;
      if (amount <= 0) continue;
      await c.credits.updateOne({ epoch: ep._id, owner, currency: cur }, { $setOnInsert: { epoch: ep._id, owner, currency: cur, amount, crawlers: n, createdAt: new Date() } }, { upsert: true });
    }
  }
  await c.epochs.updateOne({ _id: ep._id }, { $set: { credited: true } });
}

let epochBusy = false;
// Runs the split when the epoch is due. Safe to call often and from more than one place:
// the epoch record is inserted once (unique _id), credits are upserts, and the clock moves with a conditional update.
export async function runEpoch(ctx, now = Date.now()) {
  const { c, cfg, crawl, log } = ctx;
  if (epochBusy) return { state: 'busy' };
  epochBusy = true;
  try {
    for (const ep of await c.epochs.find({ credited: { $ne: true } }).toArray()) await writeCredits(c, ep);
    const clock = await ensureClock(c, cfg, now);
    if (!clock) return { state: 'off' };
    if (now < clock.nextEpochAt) return { state: 'waiting', nextEpochAt: clock.nextEpochAt };
    const end = clock.nextEpochAt;
    const start = clock.lastEpochEnd || end - cfg.epochMs;
    let next = end; while (next <= now) next += cfg.epochMs;
    const credits = crawl ? await crawl.creditsSince(start, end) : [];
    const winners = await qualifiers(c, cfg, credits);
    const pool = await poolAvailable(c);
    const sp = splitPool(pool, winners.length);
    const ep = { _id: end, start, end, winners, pool, each: sp.each, distributed: sp.distributed, rolledOver: sp.rolled, credited: false, createdAt: new Date(now) };
    try { await c.epochs.insertOne(ep); }
    catch (e) { if (e.code !== 11000) throw e; await c.clock.updateOne({ _id: 'epoch', nextEpochAt: end }, { $set: { nextEpochAt: next, lastEpochEnd: end } }); return { state: 'done-before' }; }
    await writeCredits(c, ep);
    await c.clock.updateOne({ _id: 'epoch', nextEpochAt: end }, { $set: { nextEpochAt: next, lastEpochEnd: end } });
    if (winners.length) log(`Epoch split: ${sol(sp.distributed.SOL)} SOL and ${usdc(sp.distributed.USDC)} USDC between ${winners.length} crawlers`);
    else log(`Epoch: no crawler kept ${cfg.pagesToQualify} pages, ${sol(sp.rolled.SOL)} SOL and ${usdc(sp.rolled.USDC)} USDC roll over`);
    await payOwed(ctx);
    return { state: 'split', epoch: ep };
  } finally { epochBusy = false; }
}

/* ---------- owed and payouts ---------- */
// owed = credits - payouts that are sent, pending or unknown. Failed sends count as never sent.
export async function owedByOwner(c) {
  const cr = await c.credits.aggregate([{ $group: { _id: { owner: '$owner', currency: '$currency' }, t: { $sum: '$amount' } } }]).toArray();
  const pd = await c.payouts.aggregate([{ $match: { status: { $ne: 'failed' } } }, { $group: { _id: { owner: '$owner', currency: '$currency' }, t: { $sum: '$amount' } } }]).toArray();
  const m = new Map();
  for (const x of cr) m.set(`${x._id.owner}|${x._id.currency}`, { owner: x._id.owner, currency: x._id.currency, amount: x.t });
  for (const x of pd) { const k = `${x._id.owner}|${x._id.currency}`; const e = m.get(k) || { owner: x._id.owner, currency: x._id.currency, amount: 0 }; e.amount -= x.t; m.set(k, e); }
  return [...m.values()];
}

export const minPayoutRaw = (cfg, cur) => (cur === 'SOL' ? Math.round(cfg.minPayoutSol * LAMPORTS_PER_SOL) : Math.round(cfg.minPayoutUsdc * 10 ** USDC_DECIMALS));

function buildBatchTx(ctx, cur, rows, blockhash, lastValidBlockHeight) {
  const { cfg, wallets } = ctx;
  const jar = wallets.jar.publicKey;
  const tx = new Transaction({ feePayer: jar, blockhash, lastValidBlockHeight });
  if (cur === 'SOL') {
    for (const r of rows) tx.add(SystemProgram.transfer({ fromPubkey: jar, toPubkey: new PublicKey(r.owner), lamports: r.amount }));
  } else {
    const mint = new PublicKey(cfg.usdcMint);
    const src = getAssociatedTokenAddressSync(mint, jar, true, TOKEN_PROGRAM_ID);
    for (const r of rows) {
      const owner = new PublicKey(r.owner);
      const dst = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);
      tx.add(createAssociatedTokenAccountIdempotentInstruction(jar, dst, owner, mint, TOKEN_PROGRAM_ID));
      tx.add(createTransferCheckedInstruction(src, mint, dst, jar, BigInt(r.amount), USDC_DECIMALS, [], TOKEN_PROGRAM_ID));
    }
  }
  tx.sign(wallets.jar);
  return tx;
}

async function spendable(ctx, cur) {
  const { connection, wallets, cfg } = ctx;
  if (cur === 'SOL') return (await connection.getBalance(wallets.jar.publicKey)) - cfg.reserveLamports;
  const ata = getAssociatedTokenAddressSync(new PublicKey(cfg.usdcMint), wallets.jar.publicKey, true, TOKEN_PROGRAM_ID);
  const b = await connection.getTokenAccountBalance(ata).catch(() => null);
  return Number(b?.value?.amount || 0);
}

// Settles sends whose outcome was not known: landed ones become sent, expired ones become failed (owed again).
export async function reconcile(ctx) {
  const { c, connection } = ctx;
  const open = await c.payouts.find({ status: { $in: ['pending', 'unknown'] } }).toArray();
  if (!open.length) return 0;
  const sigs = [...new Set(open.map((p) => p.signature))];
  const st = await connection.getSignatureStatuses(sigs, { searchTransactionHistory: true });
  const height = await connection.getBlockHeight('confirmed');
  let n = 0;
  for (let i = 0; i < sigs.length; i++) {
    const s = st.value[i]; const sample = open.find((p) => p.signature === sigs[i]);
    let status = null;
    if (s && !s.err && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) status = 'sent';
    else if (s && s.err) status = 'failed';
    else if (!s && sample.lastValidBlockHeight && height > sample.lastValidBlockHeight + 150) status = 'failed';
    if (status) { await c.payouts.updateMany({ signature: sigs[i], status: { $in: ['pending', 'unknown'] } }, { $set: { status, settledAt: new Date() } }); n++; }
  }
  return n;
}

let paying = false;
// Pays every owner whose balance is at least the minimum. Dust under it stays owed for a later round.
// A payout row is written before the transaction is sent, so a crash can leave someone short but never paid twice.
export async function payOwed(ctx) {
  const { c, cfg, connection, log } = ctx;
  if (paying) return { paid: [] };
  paying = true;
  const paid = [];
  try {
    await reconcile(ctx).catch((e) => log('Payout check retry later: ' + e.message));
    const owed = await owedByOwner(c);
    for (const cur of CURRENCIES) {
      const due = owed.filter((o) => o.currency === cur && o.amount >= minPayoutRaw(cfg, cur));
      const size = cur === 'SOL' ? cfg.payoutBatch : Math.max(1, Math.floor(cfg.payoutBatch / 2));
      for (let i = 0; i < due.length; i += size) {
        const rows = due.slice(i, i + size);
        const total = rows.reduce((a, r) => a + r.amount, 0);
        const have = await spendable(ctx, cur).catch(() => 0);
        if (have < total) { log(`Owner payouts wait: jar holds ${cur === 'SOL' ? sol(have) + ' SOL' : usdc(have) + ' USDC'}, needs ${cur === 'SOL' ? sol(total) + ' SOL' : usdc(total) + ' USDC'}`); break; }
        const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
        const tx = buildBatchTx(ctx, cur, rows, blockhash, lastValidBlockHeight);
        const signature = bs58.encode(tx.signature);
        const batch = crypto.randomBytes(8).toString('hex');
        await c.payouts.insertMany(rows.map((r) => ({ batch, owner: r.owner, currency: cur, amount: r.amount, signature, lastValidBlockHeight, status: 'pending', createdAt: new Date() })));
        let status = 'unknown';
        try {
          await connection.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
          const conf = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
          status = conf.value?.err ? 'failed' : 'sent';
        } catch (e) {
          log(`Payout batch ${signature} not confirmed yet, it will be checked again: ${e.message}`);
        }
        await c.payouts.updateMany({ batch }, { $set: { status, settledAt: status === 'unknown' ? null : new Date() } });
        if (status === 'sent') { paid.push(...rows.map((r) => ({ ...r, signature }))); log(`Paid ${rows.length} owners ${cur === 'SOL' ? sol(total) + ' SOL' : usdc(total) + ' USDC'} in ${signature}`); }
      }
    }
  } finally { paying = false; }
  return { paid };
}
