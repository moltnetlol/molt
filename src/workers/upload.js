import { weightsApi } from '../services/chainModel.js';
import { sol, uploadCheck, takeStorage, putStorage, transferSol } from '../services/ledger.js';

export async function currentVersionDoc(c) {
  return c.versions.find().sort({ version: -1 }).limit(1).next();
}

const costCache = new Map();
export async function versionCost(ctx, version) {
  const v = ctx.versions.get(version);
  if (!v) return null;
  const bytes = ctx.versions.bytes(version);
  if (!bytes) return null;
  const key = `${version}:${bytes.length}:${v.sha256 || ''}`;
  if (costCache.has(key)) return costCache.get(key);
  const w = ctx.weights || await weightsApi();
  const est = await w.estimateUploadCost(ctx.connection, bytes.length);
  const out = { ...est, lamports: Number(est.lamports), totalBytes: bytes.length, version };
  costCache.set(key, out);
  return out;
}

// The version that should be on chain next: the newest one in versions.json, if it is newer than what is on chain.
export async function nextTarget(ctx) {
  const latest = ctx.versions.latest();
  if (!latest) return null;
  const cur = await currentVersionDoc(ctx.c);
  if (cur && cur.version >= latest.version) return null;
  return latest;
}

let uploading = false;
export const isUploading = () => uploading;

// Resumable upload; resume state lives in Mongo (molt_uploads), finished manifests in molt_versions.
export async function uploadVersion(ctx, version) {
  if (uploading) return null;
  uploading = true;
  const { c, log } = ctx;
  try {
    const done = await c.versions.findOne({ version });
    if (done) return done;
    const V = ctx.versions.get(version);
    const bytes = ctx.versions.bytes(version);
    if (!V || !bytes) { log(`Model v${version} file is missing, it will upload once the file is there`); return null; }
    const up = await c.uploads.findOneAndUpdate({ version }, { $setOnInsert: { version, startedAt: new Date(), resumeState: null } }, { upsert: true, returnDocument: 'after' });
    log(`Uploading model v${version} (${bytes.length} bytes)${up.resumeState ? ', resuming' : ''}`);
    const w = ctx.weights || await weightsApi();
    let lastPct = -1; let lastSave = 0;
    const resumeState = up.resumeState || {};
    let chain = Promise.resolve();
    const save = () => (chain = chain.then(() => c.uploads.updateOne({ version }, { $set: { resumeState: JSON.parse(JSON.stringify(resumeState)), updatedAt: new Date() } })).catch(() => {}));
    let res;
    try {
      res = await w.uploadModel({
        connection: ctx.connection, payer: ctx.wallets.uploader, bytes, level: version, name: `molt-v${version}`,
        params: { params: V.params ?? null, dim: V.dim ?? null, layers: V.layers ?? null, vocab: V.vocab ?? null, tokensTrained: V.tokensTrained ?? null, pages: V.pages ?? null },
        resumeState,
        onProgress: (p) => {
          if (Date.now() - lastSave > 3000 || p?.phase !== 'data') { lastSave = Date.now(); save(); }
          if (p?.bytesDone != null && p?.totalBytes) {
            const pct = Math.floor((p.bytesDone / p.totalBytes) * 100);
            if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; log(`Model v${version} upload ${pct}%`); c.uploads.updateOne({ version }, { $set: { progressPct: pct } }).catch(() => {}); }
          } else if (p?.phase === 'verified') log(`Model v${version} upload verified`);
        },
      });
    } finally { await save(); }
    const doc = {
      version, params: V.params ?? null, dim: V.dim ?? null, layers: V.layers ?? null, vocab: V.vocab ?? null, tokensTrained: V.tokensTrained ?? null, pages: V.pages ?? null,
      manifestAddress: String(res.manifestAddress), accounts: (res.accounts || []).map((a) => String(a.address || a)), sha256: res.sha256, bytes: bytes.length, uploadedAt: new Date(),
    };
    await c.versions.insertOne(doc);
    await c.uploads.updateOne({ version }, { $set: { finishedAt: new Date(), progressPct: 100, manifestAddress: doc.manifestAddress } });
    log(`Model v${version} is on chain. Manifest ${doc.manifestAddress}`);
    return doc;
  } finally { uploading = false; }
}

let lastFundingLog = '';
// One step of the storage loop: resume a started upload, or fund and start the next one when it is paid for.
export async function uploadTick(ctx) {
  const { c, cfg, connection, wallets, log } = ctx;
  if (uploading) return { state: 'uploading' };
  const pending = await c.uploads.findOne({ finishedAt: { $exists: false } }, { sort: { version: -1 } });
  if (pending && !(await c.versions.findOne({ version: pending.version }))) {
    if (ctx.versions.get(pending.version)) {
      await uploadVersion(ctx, pending.version); await loadCurrentModel(ctx);
      return { state: 'resumed', version: pending.version };
    }
  }
  const target = await nextTarget(ctx);
  if (!target) return { state: 'idle' };
  const cost = await versionCost(ctx, target.version).catch((e) => { log('Upload cost estimate unavailable: ' + e.message); return null; });
  if (!cost) return { state: 'no-cost' };
  const need = cost.lamports + cfg.uploadMarginLamports;
  const upBal = await connection.getBalance(wallets.uploader.publicKey);
  if (upBal >= need) {
    await uploadVersion(ctx, target.version); await loadCurrentModel(ctx);
    return { state: 'uploaded', version: target.version };
  }
  const gap = need - upBal;
  const led = await c.ledger.findOne({ _id: 'jar' });
  const chk = uploadCheck({ storageLamports: led?.storage?.SOL || 0, costLamports: gap, marginLamports: 0 });
  const jarBal = await connection.getBalance(wallets.jar.publicKey);
  if (chk.ready && jarBal - cfg.reserveLamports >= gap && await takeStorage(c, 'SOL', gap)) {
    log(`Storage jar covers model v${target.version}. Moving ${sol(gap)} SOL to the uploader wallet`);
    let sig;
    try { sig = await transferSol({ connection, from: wallets.jar, to: wallets.uploader.publicKey, lamports: gap }); }
    catch (e) { await putStorage(c, 'SOL', gap); log('Uploader funding retry later: ' + e.message); return { state: 'fund-failed' }; }
    await c.ledger.updateOne({ _id: 'jar' }, { $inc: { spentUploadLamports: gap } });
    await c.uploads.updateOne({ version: target.version }, { $setOnInsert: { version: target.version, startedAt: new Date(), resumeState: null }, $set: { fundingSignature: sig, fundedLamports: gap } }, { upsert: true });
    await uploadVersion(ctx, target.version); await loadCurrentModel(ctx);
    return { state: 'funded', version: target.version, signature: sig };
  }
  if (!(await currentVersionDoc(c))) fundingLine(ctx, target, cost, need, upBal, true);
  return { state: 'waiting', need, gap };
}

function fundingLine(ctx, target, cost, need, upBal, once) {
  const line = `FUNDING NEEDED: uploader wallet ${ctx.wallets.uploader.publicKey.toBase58()} needs ${sol(need)} SOL to put model v${target.version} on chain (${cost.accounts} accounts, ${cost.txCount} txs, ${cost.totalBytes} bytes). Balance ${sol(upBal)} SOL, send ${sol(need - upBal)} SOL.`;
  if (once && line === lastFundingLog) return;
  lastFundingLog = line; ctx.log(line);
}

// Boot report: what the next upload costs and whether the uploader can pay for it. Sends nothing.
export async function fundingReport(ctx) {
  const target = await nextTarget(ctx);
  if (!target) { const cur = await currentVersionDoc(ctx.c); ctx.log(cur ? `Model v${cur.version} is on chain, nothing to upload` : 'No model version to upload yet (models/versions.json is empty)'); return null; }
  const cost = await versionCost(ctx, target.version);
  if (!cost) { ctx.log(`Model v${target.version} file is missing, it will upload once the file is there`); return null; }
  const need = cost.lamports + ctx.cfg.uploadMarginLamports;
  const upBal = await ctx.connection.getBalance(ctx.wallets.uploader.publicKey);
  if (upBal >= need) ctx.log(`Uploader wallet holds ${sol(upBal)} SOL, model v${target.version} upload (${sol(need)} SOL) starts now`);
  else fundingLine(ctx, target, cost, need, upBal, false);
  return { version: target.version, need, balance: upBal };
}

export async function loadCurrentModel(ctx) {
  const doc = await currentVersionDoc(ctx.c);
  if (!doc) return null;
  if (ctx.host.info?.version === doc.version) return ctx.host.info;
  let bytes = ctx.host.cachedBytes(doc.version, doc.sha256);
  if (!bytes) {
    const w = ctx.weights || await weightsApi();
    bytes = await w.fetchModelFromChain(ctx.connection, doc.manifestAddress);
  }
  const info = await ctx.host.load({ bytes, version: doc.version, manifestAddress: doc.manifestAddress, expectedSha: doc.sha256 });
  ctx.log(`Model v${doc.version} loaded from chain (${info.bytes} bytes, sha ${info.sha256.slice(0, 12)})`);
  return info;
}
