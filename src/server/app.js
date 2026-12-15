import express from 'express';
import path from 'node:path';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { createNonce, signIn, getSession } from '../services/auth.js';
import { isHolder } from '../services/holder.js';
import { consumeFree, refundFree, freeLeft } from '../services/quota.js';
import { verifyAndRecordPayment, priceLamports, priceUsdcRaw, usdcAta } from '../services/payments.js';
import { verifyHatchBurn, cleanName, NAME_RE } from '../services/hatch.js';
import { seedSites } from '../services/crawl.js';
import { ROOT } from '../services/versions.js';
import { currentVersionDoc } from '../workers/upload.js';
import { createState } from './state.js';
import { renderPage } from './page.js';

const clientIp = (req) => String(req.headers['cf-connecting-ip'] || req.ip || '');

function rateLimiter(perMin) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000).unref();
  return (req, res, next) => {
    const k = clientIp(req);
    const n = (hits.get(k) || 0) + 1; hits.set(k, n);
    if (n > perMin) return res.status(429).json({ error: 'Too many requests. Wait a minute.' });
    next();
  };
}

const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export function createApp(ctx) {
  const { c, cfg, connection, wallets, host } = ctx;
  const state = createState(ctx);
  ctx.state = state;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { ctx.log('request error: ' + e.message); if (!res.headersSent) res.status(500).json({ error: 'Something went wrong, try again' }); });
  const session = async (req) => getSession(c, (req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  const payInfo = () => ({ payTo: wallets.jar.publicKey.toBase58(), priceSol: cfg.chatPriceSol, lamports: priceLamports(cfg), priceUsdc: cfg.chatPriceUsdc, usdcRaw: priceUsdcRaw(cfg), usdcMint: cfg.usdcMint, usdcPayTo: usdcAta(cfg, wallets.jar.publicKey.toBase58()) });

  app.get('/api/health', (req, res) => res.json({ ok: true, modelReady: host.ready(), version: host.info?.version ?? null, crawling: !!ctx.crawl }));

  app.get('/api/state', wrap(async (req, res) => { res.type('application/json').send((await state.snapshot()).text); }));

  /* ---------- sign in ---------- */
  app.post('/api/auth/nonce', rateLimiter(cfg.rateLimitPerMin), wrap(async (req, res) => {
    try { res.json(await createNonce(c, String(req.body?.wallet || ''), cfg.nonceTtlMs)); }
    catch { res.status(400).json({ error: 'Invalid wallet address' }); }
  }));

  app.post('/api/auth/verify', rateLimiter(cfg.rateLimitPerMin), wrap(async (req, res) => {
    const { wallet, nonce, signature } = req.body || {};
    const s = await signIn(c, { wallet: String(wallet), nonce: String(nonce), signature: String(signature) }, cfg.sessionTtlMs);
    if (!s) return res.status(401).json({ error: 'Signature check failed' });
    res.json(s);
  }));

  app.get('/api/me', wrap(async (req, res) => {
    const s = await session(req);
    if (!s) return res.status(401).json({ error: 'Sign in first' });
    const h = await isHolder(connection, cfg, s.wallet).catch(() => ({ holder: false, balance: 0 }));
    res.json({ wallet: s.wallet, holder: h.holder, balance: h.balance, freeLeft: h.holder ? await freeLeft(c, s.wallet, cfg.freeChatsPerDay) : 0, ...payInfo() });
  }));

  /* ---------- chat ---------- */
  app.post('/api/chat', rateLimiter(cfg.rateLimitPerMin), wrap(async (req, res) => {
    const s = await session(req);
    if (!s) return res.status(401).json({ error: 'Sign in first' });
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!prompt) return res.status(400).json({ error: 'Write something first' });
    if (prompt.length > cfg.maxPromptChars) return res.status(400).json({ error: `Keep it under ${cfg.maxPromptChars} characters` });
    if (!host.ready()) return res.status(503).json({ error: 'The model is waking up, try again in a minute' });
    const seed = Number.isInteger(req.body?.seed) ? req.body.seed : Math.floor(Math.random() * 2 ** 31);

    let mode = null; let paymentSignature = null; let payment = null;
    const h = await isHolder(connection, cfg, s.wallet).catch(() => ({ holder: false }));
    if (h.holder && (await consumeFree(c, s.wallet, cfg.freeChatsPerDay)) >= 0) mode = 'free';
    if (!mode) {
      paymentSignature = req.body?.paymentSignature;
      if (!paymentSignature) return res.status(402).json({ error: 'Payment required', ...payInfo() });
      payment = await verifyAndRecordPayment({ c, connection, cfg, signature: String(paymentSignature), from: s.wallet, to: wallets.jar.publicKey.toBase58() });
      if (!payment.ok) return res.status(402).json({ error: payment.reason, ...payInfo() });
      mode = 'paid';
    }
    let out;
    try {
      out = await host.generate(prompt, { maxTokens: cfg.maxTokens, seed, temperature: 0.8 });
    } catch {
      if (mode === 'free') await refundFree(c, s.wallet);
      if (mode === 'paid') await c.payments.updateOne({ signature: paymentSignature }, { $set: { failedChat: true } });
      return res.status(503).json({ error: 'The model could not answer, try again' });
    }
    const info = host.info;
    await c.chats.insertOne({ wallet: s.wallet, prompt, text: out.text, hash: out.hash, seed, version: info.version, modelSha256: info.sha256, manifestAddress: info.manifestAddress, mode, currency: payment?.currency || null, paymentSignature, createdAt: new Date() });
    state.invalidate();
    res.json({ text: out.text, hash: out.hash, seed, version: info.version, modelSha256: info.sha256, manifestAddress: info.manifestAddress });
  }));

  /* ---------- hatching ---------- */
  const pending = new Set();
  app.get('/api/name/:name', wrap(async (req, res) => {
    const name = cleanName(req.params.name);
    if (!NAME_RE.test(name)) return res.json({ name, ok: false, reason: 'Use 3 to 24 lowercase letters, numbers or dashes' });
    const taken = (await c.hatches.findOne({ name })) || (ctx.crawl ? (await ctx.crawl.list()).some((x) => x.name === name) : false);
    res.json({ name, ok: !taken, reason: taken ? 'That name is taken' : null });
  }));

  app.post('/api/hatch', rateLimiter(cfg.hatchRateLimitPerMin), wrap(async (req, res) => {
    if (!cfg.tokenCa) return res.status(403).json({ error: 'Hatching opens when the token is live.' });
    if (!ctx.crawl) return res.status(503).json({ error: 'Hatching is paused for a moment, try again in a minute.' });
    const signature = String(req.body?.signature || '').trim();
    if (!SIG_RE.test(signature)) return res.status(400).json({ error: 'That is not a transaction signature.' });
    if (pending.has(signature) || (await c.hatches.findOne({ signature }))) return res.status(409).json({ error: 'That burn has already hatched a crawler.' });
    const list = await ctx.crawl.list();
    if (list.length >= cfg.maxCrawlers) return res.status(409).json({ error: 'The crawler swarm is full right now.' });
    pending.add(signature);
    try {
      const burn = await verifyHatchBurn({ connection, cfg, signature });
      if (!burn.ok) return res.status(burn.status || 400).json({ error: burn.reason });
      if (burn.owner === wallets.jar.publicKey.toBase58() || burn.owner === wallets.uploader.publicKey.toBase58()) return res.status(400).json({ error: 'That burn cannot hatch a crawler.' });
      let name = NAME_RE.test(burn.name) ? burn.name : cleanName(req.body?.name);
      if (!NAME_RE.test(name)) name = 'crawler-' + signature.slice(0, 6).toLowerCase();
      const names = new Set(list.map((x) => x.name));
      if (names.has(name) || (await c.hatches.findOne({ name }))) name = name.slice(0, 19) + '-' + signature.slice(-4).toLowerCase();
      const sites = await seedSites();
      const site = sites.find((x) => x.host === String(req.body?.site || '').replace(/^www\./, ''));
      const doc = { signature, name, owner: burn.owner, burnedRaw: burn.raw, amount: burn.amount, seedUrl: site?.url || '', status: 'pending', createdAt: new Date() };
      try { await c.hatches.insertOne(doc); }
      catch (e) {
        if (e.code !== 11000) throw e;
        if (await c.hatches.findOne({ signature })) return res.status(409).json({ error: 'That burn has already hatched a crawler.' });
        return res.status(409).json({ error: 'That name was just taken, try again with another one.' });
      }
      let crawler;
      try { crawler = await ctx.crawl.addCrawler({ name, owner: burn.owner, seedUrl: doc.seedUrl }); }
      catch (e) {
        await c.hatches.deleteOne({ signature, status: 'pending' });
        ctx.log('hatch failed: ' + e.message);
        if (['NAME_TAKEN', 'BAD_NAME', 'BAD_SEED', 'FULL'].includes(e.code)) return res.status(409).json({ error: e.message });
        return res.status(503).json({ error: 'Could not hatch right now, try again.' });
      }
      const n = crawler?.n ?? null;
      await c.hatches.updateOne({ signature }, { $set: { status: 'hatched', n, hatchedAt: new Date() } });
      state.invalidate();
      ctx.log(`Hatched ${name} for ${burn.owner} (${burn.amount} burned)`);
      res.json({ ok: true, n, name, owner: burn.owner });
    } finally { pending.delete(signature); }
  }));

  /* ---------- crawlers ---------- */
  app.get('/api/crawler/:n', wrap(async (req, res) => {
    const v = ctx.crawl ? await ctx.crawl.view(Number(req.params.n)) : null;
    if (!v) return res.status(404).json({ error: 'No crawler with that number.' });
    res.json(v);
  }));

  /* ---------- model ---------- */
  app.get('/api/versions', wrap(async (req, res) => {
    const on = new Map((await c.versions.find({}, { projection: { _id: 0 } }).toArray()).map((d) => [d.version, d]));
    res.json({ current: host.info?.version ?? null, versions: ctx.versions.publicList().map((v) => ({ ...v, onChain: on.has(v.version), manifestAddress: on.get(v.version)?.manifestAddress ?? null, accounts: on.get(v.version)?.accounts ?? [] })) });
  }));

  app.get('/api/model/manifest', wrap(async (req, res) => {
    const cur = await currentVersionDoc(c);
    if (!cur) return res.status(404).json({ error: 'No model on chain yet' });
    const { _id, ...rest } = cur;
    res.json(rest);
  }));

  // Raw model bytes, so a browser can compare them with what it reads from chain.
  app.get('/model/v/:version', (req, res) => {
    const v = ctx.versions.get(Number(req.params.version));
    if (!v || !v.path || !existsSync(v.path)) return res.status(404).json({ error: 'No model with that version' });
    res.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(statSync(v.path).size), 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
    if (v.sha256) res.set('X-Model-Sha256', v.sha256);
    createReadStream(v.path).pipe(res);
  });

  /* ---------- chain reads for the browser ---------- */
  const RPC_METHODS = new Set(['getLatestBlockhash', 'getAccountInfo', 'getMultipleAccounts', 'getSignatureStatuses', 'getTokenAccountBalance', 'getBalance', 'getMinimumBalanceForRentExemption', 'getFeeForMessage']);
  app.post('/api/rpc', rateLimiter(cfg.rpcRateLimitPerMin), wrap(async (req, res) => {
    const b = req.body;
    if (!b || Array.isArray(b) || !RPC_METHODS.has(b.method)) return res.status(400).json({ jsonrpc: '2.0', id: b?.id ?? null, error: { code: -32601, message: 'Method not allowed' } });
    const r = await fetch(cfg.rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id ?? 1, method: b.method, params: b.params ?? [] }) });
    res.status(r.status).type('application/json').send(await r.text());
  }));

  app.get('/api/sites', wrap(async (req, res) => { res.json(await seedSites()); }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // The console page and its browser files.
  const pub = path.join(ROOT, 'public');
  const modelDir = path.join(ROOT, 'src', 'model');
  const sendFile = (file, type) => (req, res) => res.set({ 'Content-Type': type, 'Cache-Control': 'no-cache' }).sendFile(file);
  for (const f of ['app.js', 'render.js']) app.get('/' + f, sendFile(path.join(pub, f), 'text/javascript; charset=utf-8'));
  app.get('/style.css', sendFile(path.join(pub, 'style.css'), 'text/css; charset=utf-8'));
  app.get('/icon.svg', sendFile(path.join(pub, 'icon.svg'), 'image/svg+xml'));
  for (const f of ['engine.js', 'sha256.js']) app.get('/' + f, sendFile(path.join(modelDir, f), 'text/javascript; charset=utf-8'));

  app.get('/', wrap(async (req, res) => {
    const snap = await state.snapshot();
    const body = snap.body || JSON.parse(snap.text);
    const list = body.crawlers || [];
    const first = list.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).find((x) => x.status === 'reading') || list[0];
    const view = first && ctx.crawl ? await Promise.resolve().then(() => ctx.crawl.view(first.n)).catch(() => null) : null;
    const pos = first ? list.findIndex((x) => x.n === first.n) : 0;
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' }).send(renderPage(body, { view, viewPos: Math.max(0, pos) }));
  }));
  app.get('*', (req, res) => res.redirect(302, '/'));
  return app;
}
