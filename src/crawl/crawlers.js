// Crawlers that read crypto sites around the clock and keep the pages worth learning from.
// createCrawlers({ db, ... }) -> net. Everything that must survive a restart lives in Mongo under molt_*.
import zlib from 'node:zlib';
import { SITE_LIST } from './sites.js';
import { makeRules, norm, parse, verdict, textHash, estTokens, sha, baseHost, SKIP_EXT, parseRobots, robotsAllows } from './rules.js';

export const HOUSE_NAMES = ['instar', 'chitin', 'exuvia', 'cuticle', 'carapace', 'ecdysis', 'husk', 'scute', 'pincer', 'mantle', 'tergite', 'nymph',
  'chela', 'sclerite', 'larva', 'pupa', 'imago', 'telson', 'antenna', 'mandible'];
export const NAME_RE = /^[a-z0-9-]{3,24}$/;
export const STATUS = { reading: 'reading', waiting: 'waiting', resting: 'resting' };

const DEFAULTS = {
  prefix: 'molt_', perMin: 60, houseCount: 12, hostGapMs: 4000, minGapSec: 6, fetchTimeoutMs: 15000, maxPageBytes: 2_500_000,
  maxConcurrent: 24, userAgent: 'Mozilla/5.0 (compatible; moltbot/1.0)', maxCrawlers: 2000, queueCap: 120000, perHostCap: 4000, seenCap: 400000,
  textCap: 60000, recentCap: 200, sitemapEveryMs: 6 * 3600e3, saveEveryMs: 30000,
};
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const rand = a => a[Math.floor(Math.random() * a.length)];
const quietLog = { info() { }, warn() { }, error() { } };

/* ---------- network helpers ---------- */
async function readCapped(res, cap, keepStart) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader(), parts = [];
  let size = 0, over = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > cap) { over = true; if (keepStart) parts.push(value.subarray(0, cap - size)); break; }
      size += value.length; parts.push(value);
    }
  } finally { reader.cancel().catch(() => { }); }
  return over && !keepStart ? null : Buffer.concat(parts);
}
const drop = res => { try { res.body?.cancel().catch(() => { }); } catch { /* nothing */ } };

export function createCrawlers({ db, log = console, sites = SITE_LIST, fetchImpl = globalThis.fetch, ...opts } = {}) {
  if (!db) throw new Error('createCrawlers needs a db handle');
  const cfg = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) };
  log = log || quietLog;
  const P = cfg.prefix;
  const C = { crawlers: db.collection(P + 'crawlers'), pages: db.collection(P + 'pages'), meta: db.collection(P + 'meta') };
  const { inBounds, hosts } = makeRules(sites);
  const SEEDS = sites.map(s => s[0]).filter(u => inBounds(u));
  const SITES = [...new Map(SEEDS.map(u => [baseHost(new URL(u).host), u])).entries()].map(([host, url]) => ({ host, url }));

  // live state (memory). Counters are mirrored to Mongo as they change.
  const crawlers = [];                 // { n, name, owner, seedUrl, house, pages, tokens, today, day, bornAt, lastAt, status, host, path, view, frontier, hub, busy, nextAt }
  const byName = new Map();
  const piles = new Map();             // host -> urls nobody has read yet
  let qCount = 0;
  const queued = new Set();
  const seen = new Set();              // url hashes already read (and text hashes already kept)
  const recent = [];                   // newest first
  const domains = new Map();           // host -> pages kept
  const totals = { pages: 0, tokens: 0 };
  const robots = new Map(), hostNext = new Map();
  const fetchTimes = [];               // timestamps of fetches in the last minute, for the live rate
  let nextN = 1, running = false, ticker = null, mapsTimer = null, saveTimer = null, mapsAt = 0, mapsBusy = false, busy = 0, idleWaiters = [];

  const remember = (key) => {
    if (seen.size >= cfg.seenCap) { let i = 0; for (const k of seen) { seen.delete(k); if (++i >= cfg.seenCap / 4) break; } }
    seen.add(key);
  };
  const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

  async function get(url, accept = 'text/html,application/xhtml+xml') {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), cfg.fetchTimeoutMs);
    try {
      const res = await fetchImpl(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': cfg.userAgent, accept, 'accept-language': 'en' } });
      const type = res.headers.get('content-type') || '';
      const len = Number(res.headers.get('content-length') || 0);
      if (!res.ok || len > cfg.maxPageBytes) { drop(res); return { ok: false, status: res.status, type, url: res.url || url }; }
      const buf = await readCapped(res, cfg.maxPageBytes, true);
      return { ok: true, status: res.status, type, text: buf.toString('utf8'), url: res.url || url };
    } catch (e) { return { ok: false, status: 0, type: '', error: e.name, url }; } finally { clearTimeout(t); }
  }
  async function getBig(url) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(25000), redirect: 'follow', headers: { 'user-agent': cfg.userAgent, accept: 'application/xml,text/xml,text/plain,*/*' } });
      if (!res.ok) { drop(res); return ''; }
      let buf = await readCapped(res, 12e6, false);
      if (!buf) return '';
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: 40e6 });
      return buf.toString('utf8');
    } catch { return ''; }
  }
  async function allowed(url) {
    const u = new URL(url);
    let r = robots.get(u.host);
    if (!r || Date.now() - r.at > 6 * 3600e3) {
      const res = await get(`${u.protocol}//${u.host}/robots.txt`, 'text/plain');
      r = { at: Date.now(), rules: res.ok && /text\/plain/i.test(res.type) ? parseRobots(res.text) : [] };
      robots.set(u.host, r);
      if (robots.size > 2000) robots.delete(robots.keys().next().value);
    }
    return robotsAllows(r.rules, u.pathname + u.search);
  }

  /* ---------- the waiting pile ---------- */
  // One pile per site, so turns are spread across sites instead of following whichever site map is biggest.
  function enqueue(urls) {
    let n = 0;
    for (const u of urls) {
      if (qCount >= cfg.queueCap) break;
      const h = sha(u);
      if (queued.has(h) || seen.has('u:' + h)) continue;
      let host; try { host = new URL(u).host; } catch { continue; }
      let pile = piles.get(host);
      if (!pile) { pile = []; piles.set(host, pile); }
      if (pile.length >= cfg.perHostCap) continue;
      queued.add(h); pile.push(u); qCount++; n++;
    }
    return n;
  }
  function take(count) {
    const now = Date.now(), out = [];
    const open = shuffle([...piles.keys()].filter(h => piles.get(h).length && (hostNext.get(h) || 0) <= now));
    for (const host of open) {
      const pile = piles.get(host);
      while (pile.length) {
        const i = Math.floor(Math.random() * pile.length), u = pile[i];
        pile[i] = pile[pile.length - 1]; pile.pop(); qCount--;
        queued.delete(sha(u));
        if (!seen.has('u:' + sha(u))) { out.push(u); break; }
      }
      if (!pile.length) piles.delete(host);
      if (out.length >= count) break;
    }
    return out;
  }
  const queueList = (max) => { const all = []; for (const p of piles.values()) all.push(...p.slice(-Math.ceil(max / Math.max(1, piles.size)))); return all.slice(-max); };
  const locs = xml => [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)].map(m => m[1].replace(/&amp;/g, '&'));
  async function siteLinks(origin) {
    let maps = [];
    const rb = await get(origin + '/robots.txt', 'text/plain');
    if (rb.ok) for (const m of rb.text.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)) maps.push(m[1]);
    if (!maps.length) maps = [origin + '/sitemap.xml'];
    const urls = [], todo = maps.slice(0, 30);
    for (let fetched = 0; todo.length && fetched < 30 && urls.length < 40000 && running; fetched++) {
      const xml = await getBig(todo.shift());
      if (!xml) continue;
      const found = locs(xml);
      if (/<sitemapindex/i.test(xml)) todo.push(...found.filter(u => !/\/(zh|ja|ko|es|fr|de|ru|pt|tr|vi)[-/_.]/i.test(u)).slice(0, 30)); else urls.push(...found);
    }
    return urls;
  }
  async function loadSitemaps() {
    if (mapsBusy || !running) return;
    mapsBusy = true; mapsAt = Date.now();
    let total = 0, i = 0;
    const origins = shuffle([...new Set(SEEDS.map(u => new URL(u).origin))]);
    try {
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (i < origins.length && running) {
          const origin = origins[i++];
          try {
            const all = (await siteLinks(origin)).map(u => norm(u)).filter(u => u && !SKIP_EXT.test(u) && inBounds(u));
            total += enqueue(shuffle(all).slice(0, cfg.perHostCap));
          } catch { /* one site failing must not stop the rest */ }
        }
      }));
    } finally {
      mapsBusy = false;
      log.info?.(`[crawl] site maps read: ${total} new pages lined up, ${qCount} waiting`);
    }
  }

  function refill(c) {
    const got = take(2);
    if (got.length) { c.frontier.push(...got); return; }
    if (Date.now() - mapsAt > 20 * 60e3) loadSitemaps().catch(() => { });
    const rich = crawlers.filter(x => x !== c && x.frontier.length > 10).sort((x, y) => y.frontier.length - x.frontier.length)[0];
    if (rich) { c.frontier.push(...rich.frontier.splice(-6)); return; }
    c.hub = c.seedUrl && Math.random() < 0.5 ? c.seedUrl : rand(SEEDS);
    c.frontier.push(c.hub);
  }

  function addRecent(entry) {
    recent.unshift(entry);
    if (recent.length > cfg.recentCap) recent.length = cfg.recentCap;
  }

  // Reads one page. Returns false when the crawler had nothing it could read right now.
  async function step(c) {
    if (!c.frontier.length) refill(c);
    let url = null;
    for (let tries = 0; tries < 12 && c.frontier.length; tries++) {
      const cand = c.frontier.shift();
      let host; try { host = new URL(cand).host; } catch { continue; }
      if (seen.has('u:' + sha(cand)) && cand !== c.hub) continue;
      if ((hostNext.get(host) || 0) > Date.now()) { c.frontier.push(cand); continue; }
      url = cand; break;
    }
    if (!url) { c.status = STATUS.waiting; if (c.frontier.length < 3) refill(c); return false; }
    const u = new URL(url);
    hostNext.set(u.host, Date.now() + cfg.hostGapMs);
    c.status = STATUS.reading; c.host = baseHost(u.host); c.path = (u.pathname + u.search).slice(0, 200);
    const again = seen.has('u:' + sha(url));
    if (url === c.hub) c.hub = '';
    remember('u:' + sha(url));
    if (!(await allowed(url))) { addRecent({ at: Date.now(), n: c.n, name: c.name, status: 0, host: c.host, path: c.path, tokens: 0, note: 'site asks us to skip it' }); return true; }
    hostNext.set(u.host, Date.now() + cfg.hostGapMs);
    const res = await get(url);
    fetchTimes.push(Date.now());
    const entry = { at: Date.now(), n: c.n, name: c.name, status: res.status, host: c.host, path: c.path, tokens: 0, note: '' };
    if (!res.ok) { entry.note = res.status === 0 ? 'no answer' : 'could not open'; addRecent(entry); return true; }
    if (!/html/i.test(res.type)) { entry.note = 'not a page'; addRecent(entry); return true; }
    if (res.url && res.url !== url) { const f = norm(res.url); if (f) { if (!inBounds(f)) { entry.note = 'left the site'; addRecent(entry); return true; } remember('u:' + sha(f)); } }
    let page;
    try { page = parse(res.text, res.url || url, inBounds); } catch { entry.note = 'could not read'; addRecent(entry); return true; }
    res.text = null;
    const fresh = shuffle(page.links.filter(l => !seen.has('u:' + sha(l))));
    enqueue(fresh.slice(0, 300));
    if (c.frontier.length > 20) enqueue(c.frontier.splice(0, c.frontier.length - 20));
    if (again) { entry.note = 'looking for links'; addRecent(entry); return true; }
    const why = verdict(page);
    if (why) { entry.note = why; addRecent(entry); return true; }
    const th = textHash(page.text);
    if (seen.has('t:' + th)) { entry.note = 'seen before'; addRecent(entry); return true; }
    remember('t:' + th);
    const tokens = estTokens(page.words), at = Date.now();
    const finalUrl = norm(res.url || url) || url;
    const doc = { _id: sha(finalUrl), url: finalUrl, host: c.host, path: c.path, title: page.title || c.host, text: page.text.slice(0, cfg.textCap),
      words: page.words, tokens, th, crawler: c.name, owner: c.owner, at };
    try { await C.pages.insertOne(doc); }
    catch (e) { if (e.code === 11000) { entry.note = 'seen before'; addRecent(entry); return true; } throw e; }
    const day = utcDay(at);
    if (c.day !== day) { c.day = day; c.today = 0; }
    c.pages++; c.tokens += tokens; c.today++; c.lastAt = at;
    totals.pages++; totals.tokens += tokens;
    domains.set(c.host, (domains.get(c.host) || 0) + 1);
    c.view = { at, url: finalUrl, host: c.host, path: c.path, title: doc.title, tokens,
      excerpt: page.text.slice(0, 600), blocks: page.blocks.slice(0, 16).map(b => ({ k: b.k, t: b.t.slice(0, 420) })), links: page.names };
    entry.tokens = tokens; entry.note = 'kept'; addRecent(entry);
    C.crawlers.updateOne({ name: c.name }, { $inc: { pages: 1, tokens }, $set: { lastAt: at, day: c.day, today: c.today } }).catch(e => log.error?.('[crawl] count save failed:', e.message));
    return true;
  }

  const pace = () => Math.max(cfg.minGapSec, crawlers.length * 60 / cfg.perMin) * 1000;

  function tick() {
    if (!running) return;
    const now = Date.now();
    const due = crawlers.filter(c => !c.busy && c.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt);
    for (const c of due) {
      if (busy >= cfg.maxConcurrent) break;
      c.busy = true; busy++;
      c.nextAt = now + pace() * (0.7 + Math.random() * 0.6);
      step(c).then(read => { if (!read) c.nextAt = Date.now() + 3000 + Math.random() * 3000; })
        .catch(e => { log.error?.(`[crawl] ${c.name}: ${e.message}`); c.status = STATUS.waiting; })
        .finally(() => { c.busy = false; busy--; if (busy === 0 && idleWaiters.length) { idleWaiters.forEach(r => r()); idleWaiters = []; } });
    }
  }

  async function saveSnapshot() {
    const frontiers = Object.fromEntries(crawlers.map(c => [c.name, c.frontier.slice(0, 60)]));
    try {
      await C.meta.replaceOne({ _id: 'queue' }, { _id: 'queue', savedAt: Date.now(), urls: queueList(30000), frontiers, nextN }, { upsert: true });
      await C.meta.replaceOne({ _id: 'recent' }, { _id: 'recent', savedAt: Date.now(), recent: recent.slice(0, 100) }, { upsert: true });
    } catch (e) { log.error?.('[crawl] snapshot save failed:', e.message); }
  }

  function pub(c) {
    return { n: c.n, name: c.name, owner: c.owner, house: c.house, seedUrl: c.seedUrl, status: running ? c.status : STATUS.resting, host: c.host, path: c.path,
      pages: c.pages, tokens: c.tokens, today: c.day === utcDay() ? c.today : 0, bornAt: c.bornAt, lastAt: c.lastAt };
  }

  async function insertCrawler({ name, owner = null, seedUrl = '', house = false }) {
    const c = { n: nextN++, name, owner: owner || null, seedUrl: seedUrl || '', house, pages: 0, tokens: 0, today: 0, day: utcDay(), bornAt: Date.now(), lastAt: 0 };
    await C.crawlers.insertOne({ ...c });
    return attach(c);
  }
  function attach(d) {
    const c = { n: d.n, name: d.name, owner: d.owner ?? null, seedUrl: d.seedUrl || '', house: !!d.house, pages: d.pages || 0, tokens: d.tokens || 0, today: d.today || 0, day: d.day || '',
      bornAt: d.bornAt || Date.now(), lastAt: d.lastAt || 0, status: STATUS.waiting, host: '', path: '', view: null,
      frontier: d.seedUrl ? [d.seedUrl] : [], hub: d.seedUrl || '', busy: false, nextAt: Date.now() + Math.random() * Math.min(pace(), 20000) };
    crawlers.push(c); byName.set(c.name, c);
    if (c.n >= nextN) nextN = c.n + 1;
    return c;
  }

  const net = {
    sites: SITES,
    inBounds,
    async init() {
      await C.crawlers.createIndex({ name: 1 }, { unique: true });
      await C.crawlers.createIndex({ n: 1 }, { unique: true });
      await C.pages.createIndex({ th: 1 }, { unique: true });
      await C.pages.createIndex({ at: 1 });
      await C.pages.createIndex({ owner: 1, at: 1 });
      if (!crawlers.length) for (const d of await C.crawlers.find({}).sort({ n: 1 }).toArray()) attach(d);
      for (const name of HOUSE_NAMES.slice(0, cfg.houseCount)) if (!byName.has(name)) {
        try { await insertCrawler({ name, house: true, seedUrl: '' }); } catch (e) { if (e.code !== 11000) throw e; }
      }
      // totals and domains from what is stored
      totals.pages = 0; totals.tokens = 0; domains.clear();
      for (const r of await C.pages.aggregate([{ $group: { _id: '$host', pages: { $sum: 1 }, tokens: { $sum: '$tokens' } } }]).toArray()) {
        domains.set(r._id, r.pages); totals.pages += r.pages; totals.tokens += r.tokens;
      }
      // what has been read already
      const cur = C.pages.find({}, { projection: { _id: 1, th: 1 } }).sort({ at: -1 }).limit(Math.floor(cfg.seenCap / 2));
      for await (const p of cur) { seen.add('u:' + p._id); seen.add('t:' + p.th); }
      const q = await C.meta.findOne({ _id: 'queue' });
      if (q) {
        enqueue(q.urls || []);
        for (const c of crawlers) if (q.frontiers?.[c.name]) c.frontier.push(...q.frontiers[c.name]);
        if (q.nextN > nextN) nextN = q.nextN;
      }
      const r = await C.meta.findOne({ _id: 'recent' });
      if (r?.recent) recent.push(...r.recent.slice(0, cfg.recentCap));
      this.ready = true;
      return this;
    },
    async start() {
      if (running) return;
      if (!this.ready) await this.init();
      running = true;
      enqueue(shuffle([...SEEDS]));
      const boot = Date.now();
      for (const c of crawlers) { c.busy = false; c.nextAt = boot + Math.random() * Math.min(pace(), 20000); }
      ticker = setInterval(() => { try { tick(); } catch (e) { log.error?.('[crawl] tick:', e.message); } }, 500);
      setTimeout(() => loadSitemaps().catch(() => { }), 1000);
      mapsTimer = setInterval(() => { if (Date.now() - mapsAt > cfg.sitemapEveryMs || (qCount < 2000 && Date.now() - mapsAt > 30 * 60e3)) loadSitemaps().catch(() => { }); }, 60000);
      saveTimer = setInterval(() => saveSnapshot(), cfg.saveEveryMs);
      log.info?.(`[crawl] ${crawlers.length} crawlers awake, reading ${SITES.length} sites`);
    },
    async stop() {
      if (!running) return;
      running = false;
      clearInterval(ticker); clearInterval(mapsTimer); clearInterval(saveTimer);
      if (busy > 0) await new Promise(r => { idleWaiters.push(r); setTimeout(r, cfg.fetchTimeoutMs + 5000).unref?.(); });
      await saveSnapshot();
      for (const c of crawlers) c.status = STATUS.resting;
    },
    async addCrawler({ name, owner = null, seedUrl = '' } = {}) {
      name = String(name || '').trim().toLowerCase();
      if (!NAME_RE.test(name)) throw Object.assign(new Error('Names use 3 to 24 letters, numbers or dashes.'), { code: 'BAD_NAME' });
      if (byName.has(name)) throw Object.assign(new Error('That name is taken.'), { code: 'NAME_TAKEN' });
      if (crawlers.length >= cfg.maxCrawlers) throw Object.assign(new Error('All crawler spots are taken right now.'), { code: 'FULL' });
      if (seedUrl) {
        const s = norm(seedUrl);
        if (!s || !inBounds(s)) throw Object.assign(new Error('Pick a starting site from the list.'), { code: 'BAD_SEED' });
        seedUrl = s;
      } else seedUrl = rand(SEEDS);
      if (!this.ready) await this.init();
      try { return pub(await insertCrawler({ name, owner: owner ? String(owner) : null, seedUrl })); }
      catch (e) { if (e.code === 11000) throw Object.assign(new Error('That name is taken.'), { code: 'NAME_TAKEN' }); throw e; }
    },
    get(name) { const c = byName.get(String(name).toLowerCase()); return c ? pub(c) : null; },
    list() { return crawlers.map(pub); },
    recent(n = 50) { return recent.slice(0, Math.max(0, Math.min(n, cfg.recentCap))).map(e => ({ ...e })); },
    view(n) {
      const c = typeof n === 'string' ? byName.get(n) : crawlers.find(x => x.n === Number(n));
      if (!c) return null;
      return { n: c.n, name: c.name, status: running ? c.status : STATUS.resting, host: c.host, path: c.path, page: c.view ? { ...c.view } : null };
    },
    totals() {
      const cut = Date.now() - 60000;
      while (fetchTimes.length && fetchTimes[0] < cut) fetchTimes.shift();
      return { pages: totals.pages, tokens: totals.tokens, domains: domains.size, sites: SITES.length, crawlers: crawlers.length,
        reading: crawlers.filter(c => running && c.status === STATUS.reading).length, ratePerMin: fetchTimes.length, waiting: qCount };
    },
    domains(limit = 50) { return [...domains.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([host, pages]) => ({ host, pages })); },
    // pages kept per owned crawler since ts (ms), for daily payouts
    async creditsSince(ts, until = Date.now()) {
      const rows = await C.pages.aggregate([
        { $match: { at: { $gte: Number(ts), $lt: Number(until) }, owner: { $ne: null } } },
        { $group: { _id: '$crawler', owner: { $first: '$owner' }, pages: { $sum: 1 }, tokens: { $sum: '$tokens' } } },
        { $sort: { _id: 1 } }]).toArray();
      return rows.map(r => ({ name: r._id, owner: r.owner, pages: r.pages, tokens: r.tokens }));
    },
    // every kept page, oldest first: { title, text, host, at }
    async *dataset({ since = 0, batchSize = 500 } = {}) {
      const cur = C.pages.find({ at: { $gte: since } }, { projection: { title: 1, text: 1, host: 1, at: 1, url: 1 } }).sort({ at: 1 }).batchSize(batchSize);
      for await (const p of cur) yield { title: p.title, text: p.text, host: p.host, url: p.url, at: p.at };
    },
    async pageCount() { return C.pages.countDocuments(); },
  };
  return net;
}
