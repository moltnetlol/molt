import { esc, int, countdown, hhmmss, modelPanel, readerPanel, crawlersPanel, logPanel, footerPanel, chatFeed, answerItem, txLink } from '/render.js';

const $ = (id) => document.getElementById(id);
let S = JSON.parse($('boot').textContent);
const cfg = () => S.config || {};

/* ---------- live state ---------- */
function paint() {
  $('model').innerHTML = modelPanel(S);
  const sc = $('crawlers').querySelector('.scroll'); const top = sc ? sc.scrollTop : 0;
  $('crawlers').innerHTML = crawlersPanel(S);
  const sc2 = $('crawlers').querySelector('.scroll'); if (sc2) sc2.scrollTop = top;
  $('live').innerHTML = logPanel(S);
  $('live').querySelectorAll('.ln').forEach((el) => { const k = el.dataset.k; if (seenLog.size && !seenLog.has(k)) el.classList.add('new'); seenLog.add(k); });
  $('crawlers').querySelectorAll('tr[data-n]').forEach((tr) => { const c = crawlerList().find((x) => String(x.n) === tr.dataset.n); if (!c) return; if (c.n === readN) tr.classList.add('on'); const was = lastPages.get(c.n); if (was != null && c.pages > was) tr.classList.add('up'); lastPages.set(c.n, c.pages); });
  $('foot').innerHTML = footerPanel(S);
  if (!mine.length) { const feed = chatFeed(S); if (feed !== lastFeed) { lastFeed = feed; $('chat').innerHTML = feed; scrollChat(); } }
}
let lastFeed = null;
const seenLog = new Set(); const lastPages = new Map();
async function poll() {
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (r.ok) { S = await r.json(); paint(); syncReader(); }
  } catch { /* next tick */ }
  setTimeout(poll, 2000);
}
setInterval(() => {
  const c = $('clock'); if (c) c.textContent = hhmmss(Date.now()) + ' UTC';
  const d = $('cd'); if (d) d.textContent = countdown(Number(d.dataset.at) - Date.now());
}, 1000);

/* ---------- reader ---------- */
const crawlerList = () => S.crawlers || [];
let readN = null;
{
  const b = document.querySelector('#read .rhead b');
  const name = b && b.textContent; const c = crawlerList().find((x) => x.name === name);
  readN = c ? c.n : crawlerList()[0]?.n ?? null;
}
async function loadReader() {
  if (readN == null) return;
  try {
    const r = await fetch('/api/crawler/' + readN, { cache: 'no-store' });
    if (!r.ok) return;
    const v = await r.json();
    const list = crawlerList(); const pos = Math.max(0, list.findIndex((x) => x.n === readN));
    $('read').innerHTML = readerPanel(v, pos, list.length);
    const rd = $('read').querySelector('.reader'); if (rd) rd.classList.add('swap');
    walkAt = 0; walkStep();
  } catch { /* keep the last page */ }
}
let readerAt = 0; let walkAt = 0; let hold = 0;
function syncReader() { if (!readerAt) { readerAt = Date.now(); loadReader(); } }
// the crawler marker moves down the page block by block, then the reader moves on to the next crawler
function walkStep() {
  const rd = $('read').querySelector('.reader'); const pg = rd && rd.querySelector('.pg'); const mk = rd && rd.querySelector('.crawl');
  if (!pg || !mk) return;
  const blocks = [...pg.querySelectorAll('.rb')]; if (!blocks.length) return;
  const b = blocks[Math.min(blocks.length - 1, walkAt)];
  pg.querySelectorAll('.hl').forEach((x) => x.classList.remove('hl'));
  const top = b.offsetTop; const maxUp = Math.min(0, rd.clientHeight - pg.scrollHeight - 40);
  const ty = Math.max(maxUp, Math.min(0, rd.clientHeight * 0.38 - top));
  pg.style.transform = `translateY(${ty}px)`;
  const x = Math.min(rd.clientWidth - 40, 14 + Math.min(b.offsetWidth * 0.55, 380) * Math.random());
  mk.style.transform = `translate(${x}px, ${top + ty + 2}px)`;
  setTimeout(() => { if (b.isConnected) b.classList.add('hl'); }, 900);
  walkAt++;
  return walkAt > 5 || walkAt >= blocks.length;
}
setInterval(() => {
  const done = walkStep();
  if (done && Date.now() > hold) { const list = crawlerList(); if (list.length) step(1); }
}, 2300);
function step(d, user) {
  if (user) hold = Date.now() + 30000;
  const list = crawlerList(); if (!list.length) return;
  const i = Math.max(0, list.findIndex((x) => x.n === readN));
  readN = list[(i + d + list.length) % list.length].n; readerAt = Date.now(); loadReader();
}
document.addEventListener('click', (e) => {
  const s = e.target.closest('[data-step]'); if (s) return step(Number(s.dataset.step), true);
  const c = e.target.closest('[data-crawler]'); if (c) { hold = Date.now() + 30000; readN = Number(c.dataset.crawler); readerAt = Date.now(); loadReader(); if (innerWidth < 900) $('read').scrollIntoView({ behavior: 'smooth' }); return; }
  const v = e.target.closest('.vf'); if (v) return verifyAnswer(v);
});

/* ---------- contract copy ---------- */
$('ca')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('ca').dataset.ca); $('ca').classList.add('copied'); setTimeout(() => $('ca').classList.remove('copied'), 1200); } catch { /* ignore */ }
});

/* ---------- chain helpers ---------- */
let W3; let B58;
const web3 = async () => (W3 ||= await import('https://esm.sh/@solana/web3.js@1.98.0?bundle'));
const bs58 = async () => (B58 ||= (await import('https://esm.sh/bs58@6.0.0')).default);
async function conn() { const { Connection } = await web3(); return new Connection(location.origin + '/api/rpc', { commitment: 'confirmed', disableRetryOnRateLimit: true }); }
async function rpc(method, params) {
  const r = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message || 'Chain read failed'); return j.result;
}
async function waitConfirmed(sig, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const st = (await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }]).catch(() => null))?.value?.[0];
    if (st?.err) throw new Error('The transaction failed on chain');
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('The transaction was not confirmed in time');
}

/* ---------- wallet ---------- */
let wallet = null; let token = null; let walletAddr = null;
const WALLETS = [
  { id: 'phantom', name: 'Phantom', get: () => window.phantom?.solana, site: 'https://phantom.app/', open: (u) => `https://phantom.app/ul/browse/${encodeURIComponent(u)}?ref=${encodeURIComponent(location.origin)}` },
  { id: 'solflare', name: 'Solflare', get: () => window.solflare, site: 'https://solflare.com/', open: (u) => `https://solflare.com/ul/v1/browse/${encodeURIComponent(u)}?ref=${encodeURIComponent(location.origin)}` },
  { id: 'backpack', name: 'Backpack', get: () => window.backpack, site: 'https://backpack.app/' },
];
let picked = null;
function provider() { return picked || null; }
const mobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
function pickWallet() {
  return new Promise((resolve, reject) => {
    const rows = WALLETS.map((w) => {
      const p = w.get();
      if (p) return `<button class="btn wl" data-w="${w.id}">${w.name}<em>detected</em></button>`;
      const href = mobile() && w.open ? w.open(location.href) : w.site;
      return `<a class="btn wl ghost" href="${href}" target="_blank" rel="noopener">${w.name}<em>${mobile() && w.open ? 'open in app' : 'install'}</em></a>`;
    }).join('');
    $('box').innerHTML = `<div class="mh"><b>Connect a wallet</b><button class="x" data-close aria-label="Close">&times;</button></div><div class="wls">${rows}</div>`;
    $('modal').hidden = false;
    const onClick = (e) => {
      const b = e.target.closest('[data-w]');
      if (b) { $('box').removeEventListener('click', onClick); closeModal(); resolve(WALLETS.find((w) => w.id === b.dataset.w).get()); return; }
      if (e.target.closest('[data-close]')) { $('box').removeEventListener('click', onClick); closeModal(); reject(new Error('')); }
    };
    $('box').addEventListener('click', onClick);
  });
}
async function connect() {
  const p = picked || await pickWallet();
  picked = p;
  const res = await p.connect();
  const pk = (res && res.publicKey) || p.publicKey;
  walletAddr = pk.toString(); wallet = p;
  const saved = JSON.parse(localStorage.getItem('molt.session') || 'null');
  if (saved && saved.wallet === walletAddr && new Date(saved.expiresAt) > new Date()) token = saved.token;
  else {
    const n = await post('/api/auth/nonce', { wallet: walletAddr });
    if (!n.ok) throw new Error(n.body.error || 'Could not sign in');
    const signed = await p.signMessage(new TextEncoder().encode(n.body.message), 'utf8');
    const sigBytes = signed?.signature || signed;
    const v = await post('/api/auth/verify', { wallet: walletAddr, nonce: n.body.nonce, signature: (await bs58()).encode(sigBytes) });
    if (!v.ok) throw new Error(v.body.error || 'Could not sign in');
    token = v.body.token; localStorage.setItem('molt.session', JSON.stringify(v.body));
  }
  $('connect').textContent = walletAddr.slice(0, 4) + '...' + walletAddr.slice(-4);
  return walletAddr;
}
$('connect').addEventListener('click', () => connect().catch((e) => { picked = null; if (e.message) sayError(e.message); }));
async function post(url, body, auth) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth && token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* empty */ }
  return { ok: r.ok, status: r.status, body: j };
}
async function sendTx(tx) {
  const c = await conn();
  const { blockhash } = await c.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash; tx.feePayer = wallet.publicKey;
  let sig;
  if (wallet.signAndSendTransaction) { const r = await wallet.signAndSendTransaction(tx); sig = r?.signature || r; }
  else throw new Error('This wallet cannot send transactions');
  if (typeof sig !== 'string') sig = (await bs58()).encode(sig);
  await waitConfirmed(sig);
  return sig;
}

/* ---------- chat ---------- */
const mine = [];
function scrollChat() { const c = $('chat'); c.scrollTop = c.scrollHeight; }
function renderMine(extra = '') { $('chat').innerHTML = mine.map((m) => m.html).join('') + extra; scrollChat(); }
function sayError(msg) { renderMine(`<div class="err">${esc(msg)}</div>`); if (!mine.length) setTimeout(() => { lastFeed = null; paint(); }, 4000); }

$('ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('prompt'); const prompt = input.value.replace(/\s+/g, ' ').trim();
  if (!prompt) return;
  const btn = $('ask').querySelector('button'); btn.disabled = true;
  try {
    if (!token) await connect();
    input.value = '';
    await ask(prompt, null);
  } catch (err) { sayError(err.message); }
  finally { btn.disabled = false; }
});

async function ask(prompt, paymentSignature) {
  const q = { html: `<div class="q">${esc(prompt)}</div>` };
  if (!paymentSignature) mine.push(q);
  renderMine('<div class="ans"><span class="cursor"></span></div>');
  const r = await post('/api/chat', { prompt, ...(paymentSignature ? { paymentSignature } : {}) }, true);
  if (r.status === 401) { token = null; localStorage.removeItem('molt.session'); await connect(); return ask(prompt, paymentSignature); }
  if (r.status === 402) return payStep(prompt, r.body);
  if (!r.ok) { renderMine(`<div class="err">${esc(r.body.error || 'Try again')}</div>`); return; }
  const a = r.body;
  mine.push({ html: answerItem(S, { prompt, text: a.text, hash: a.hash, seed: a.seed, version: a.version }) });
  renderMine();
}

function payStep(prompt, info) {
  const sol = info.priceSol ?? cfg().chatPriceSol; const usdc = info.priceUsdc ?? cfg().chatPriceUsdc;
  renderMine(`<div class="pay"><span>One more step to send this to Molt.</span>${info.error && info.error !== 'Payment required' ? `<span class="err">${esc(info.error)}</span>` : ''}<div><button class="btn pri" id="paySol">Pay ${esc(sol)} SOL</button><button class="btn" id="payUsdc">Pay ${esc(usdc)} USDC</button></div></div>`);
  const go = (fn) => async () => {
    try {
      renderMine('<div class="note">Waiting for your wallet...</div>');
      const sig = await fn(info);
      await ask(prompt, sig);
    } catch (e) { renderMine(`<div class="err">${esc(e.message || 'Payment did not go through')}</div>`); setTimeout(() => payStep(prompt, info), 2500); }
  };
  $('paySol').onclick = go(paySol); $('payUsdc').onclick = go(payUsdc);
}

async function paySol(info) {
  const { Transaction, SystemProgram, PublicKey } = await web3();
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: new PublicKey(info.payTo), lamports: Number(info.lamports) }));
  return sendTx(tx);
}

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
async function ata(owner, mint, program) {
  const { PublicKey } = await web3();
  return PublicKey.findProgramAddressSync([owner.toBytes(), new PublicKey(program).toBytes(), mint.toBytes()], new PublicKey(ATA_PROGRAM))[0];
}
async function payUsdc(info) {
  const { Transaction, TransactionInstruction, PublicKey, SystemProgram } = await web3();
  const mint = new PublicKey(info.usdcMint); const prog = new PublicKey(TOKEN_PROGRAM);
  const from = await ata(wallet.publicKey, mint, TOKEN_PROGRAM);
  const toOwner = new PublicKey(info.payTo); const to = new PublicKey(info.usdcPayTo);
  const create = new TransactionInstruction({ programId: new PublicKey(ATA_PROGRAM), data: new Uint8Array([1]), keys: [
    { pubkey: wallet.publicKey, isSigner: true, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }, { pubkey: toOwner, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: prog, isSigner: false, isWritable: false }] });
  const data = new Uint8Array(10); data[0] = 12; data.set(u64(info.usdcRaw), 1); data[9] = 6;
  const xfer = new TransactionInstruction({ programId: prog, data, keys: [
    { pubkey: from, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: to, isSigner: false, isWritable: true }, { pubkey: wallet.publicKey, isSigner: true, isWritable: false }] });
  return sendTx(new Transaction().add(create, xfer));
}

/* ---------- verify an answer in the browser ---------- */
const models = new Map();
const b64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
async function accountData(addr) {
  const v = (await rpc('getAccountInfo', [addr, { encoding: 'base64', commitment: 'confirmed' }]))?.value;
  if (!v) throw new Error('Account missing');
  return { owner: v.owner, data: b64(v.data[0]) };
}
const RECORD_PROGRAM = 'recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5'; const RECORD_HEADER = 33;
async function modelFromChain(manifestAddress, sha256) {
  const m = await accountData(manifestAddress);
  if (m.owner !== RECORD_PROGRAM) throw new Error('Not a weights manifest');
  const d = m.data.subarray(RECORD_HEADER);
  const len = new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(0, true);
  const man = JSON.parse(new TextDecoder().decode(d.subarray(4, 4 + len)));
  const out = new Uint8Array(man.totalBytes); let off = 0;
  for (const a of man.accounts) {
    const acc = await accountData(a.address);
    if (acc.owner !== RECORD_PROGRAM) throw new Error('Weights account missing');
    out.set(acc.data.subarray(RECORD_HEADER, RECORD_HEADER + a.length), off); off += a.length;
  }
  if (sha256(out) !== man.sha256) throw new Error('Weights do not match their manifest');
  return out;
}
async function getModel(version, label) {
  if (models.has(version)) return models.get(version);
  const eng = await import('/engine.js');
  const onChain = (S.versions || []).find((v) => v.version === version && v.manifestAddress);
  let bytes = null; let from = 'Solana';
  if (onChain) { label('reading weights from Solana'); bytes = await modelFromChain(onChain.manifestAddress, eng.sha256).catch(() => null); }
  if (!bytes) {
    from = 'the model file'; label('downloading the model');
    const r = await fetch('/model/v/' + version); if (!r.ok) throw new Error('Model not found');
    bytes = new Uint8Array(await r.arrayBuffer());
  }
  label('opening the model');
  const m = { eng, model: eng.loadModel(bytes), from };
  models.set(version, m); return m;
}
async function verifyAnswer(btn) {
  const out = btn.parentElement.querySelector('.vr');
  const label = (t) => { out.className = 'vr'; out.textContent = ' · ' + t; };
  btn.disabled = true;
  try {
    const { eng, model, from } = await getModel(Number(btn.dataset.version), label);
    label('rerunning');
    await new Promise((r) => setTimeout(r, 30));
    const res = eng.generate(model, btn.dataset.prompt, { maxTokens: cfg().maxTokens || 128, seed: Number(btn.dataset.seed), temperature: 0.8 });
    const ok = res.hash === btn.dataset.hash;
    out.className = 'vr ' + (ok ? 'ok' : 'bad');
    out.textContent = ok ? ` · match, rebuilt from ${from}` : ' · hash differs';
  } catch (e) { out.className = 'vr bad'; out.textContent = ' · ' + e.message; }
  finally { btn.disabled = false; }
}

/* ---------- hatching ---------- */
let sites = null;
function closeModal() { $('modal').hidden = true; }
$('modal').addEventListener('click', (e) => { if (e.target === $('modal') || e.target.closest('.x')) closeModal(); });
$('hatch')?.addEventListener('click', async () => {
  sites ||= await fetch('/api/sites').then((r) => r.json()).catch(() => []);
  const burn = cfg().hatchBurn; const tick = cfg().ticker ? '$' + cfg().ticker : '';
  $('box').innerHTML = `<h2>Hatch a crawler <button class="x" aria-label="Close">&times;</button></h2>
  <label>Name<input id="hName" maxlength="24" placeholder="night-shed" autocomplete="off"></label><span id="hNameMsg"></span>
  <label>Starting site<select id="hSite">${sites.map((s) => `<option value="${esc(s.host)}">${esc(s.host)}</option>`).join('')}</select></label>
  <span class="note">Your crawler reads around the clock. Burns ${esc(int(burn))} ${esc(tick)}.</span>
  <button class="btn pri" id="hGo">Hatch</button><span id="hMsg"></span>`;
  $('modal').hidden = false;
  let t;
  $('hName').addEventListener('input', () => {
    clearTimeout(t); const v = $('hName').value.trim().toLowerCase();
    if (!v) { $('hNameMsg').textContent = ''; return; }
    t = setTimeout(async () => {
      const r = await fetch('/api/name/' + encodeURIComponent(v)).then((x) => x.json()).catch(() => null);
      if (r) { $('hNameMsg').className = r.ok ? 'ok' : 'no'; $('hNameMsg').textContent = r.ok ? `${r.name} is free` : r.reason; }
    }, 300);
  });
  $('hGo').addEventListener('click', hatch);
});
async function hatch() {
  const msg = (t, cls = 'note') => { $('hMsg').className = cls; $('hMsg').textContent = t; };
  const name = $('hName').value.trim().toLowerCase(); const site = $('hSite').value;
  const chk = await fetch('/api/name/' + encodeURIComponent(name)).then((x) => x.json()).catch(() => null);
  if (!chk?.ok) return msg(chk?.reason || 'Pick a name', 'no');
  $('hGo').disabled = true;
  try {
    if (!wallet) await connect();
    msg('Waiting for your wallet...');
    const { Transaction, TransactionInstruction, PublicKey } = await web3();
    const mint = new PublicKey(cfg().ca);
    const mi = await accountData(mint.toBase58());
    const prog = mi.owner === TOKEN_2022 ? TOKEN_2022 : TOKEN_PROGRAM;
    const decimals = mi.data[44];
    const acct = await ata(wallet.publicKey, mint, prog);
    const raw = BigInt(Math.round(Number(cfg().hatchBurn))) * 10n ** BigInt(decimals);
    const data = new Uint8Array(10); data[0] = 15; data.set(u64(raw), 1); data[9] = decimals;
    const burnIx = new TransactionInstruction({ programId: new PublicKey(prog), data, keys: [
      { pubkey: acct, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: wallet.publicKey, isSigner: true, isWritable: false }] });
    const memoIx = new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), data: new TextEncoder().encode(chk.name), keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: false }] });
    const sig = await sendTx(new Transaction().add(burnIx, memoIx));
    msg('Hatching...');
    let r;
    for (let i = 0; i < 5; i++) { r = await post('/api/hatch', { signature: sig, name: chk.name, site }); if (r.status !== 404) break; await new Promise((x) => setTimeout(x, 3000)); }
    if (!r.ok) throw new Error(r.body.error || 'Could not hatch');
    $('box').innerHTML = `<h2>${esc(r.body.name)} hatched <button class="x" aria-label="Close">&times;</button></h2><span class="note">It is reading now. Burn ${txLink(S, sig)}.</span>`;
    if (r.body.n != null) { readN = r.body.n; readerAt = 0; }
  } catch (e) { msg(e.message || 'Could not hatch', 'no'); }
  finally { const b = $('hGo'); if (b) b.disabled = false; }
}

/* ---------- start ---------- */
lastFeed = $('chat').innerHTML; scrollChat();
setTimeout(poll, 2000);
setTimeout(loadReader, 3000);
