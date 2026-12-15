// Crawls a local fixture site into a real mongod, then checks that a fresh instance restores everything.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { startMongo } from '../server/mongo.js';
import { createCrawlers, HOUSE_NAMES } from '../../src/crawl/index.js';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const good = fx('good.html');
// a small site: an index linking to good pages, a thin one, an off-topic one, a copy, and a page robots.txt forbids
const variant = (i) => good.replace('<h1>Solana accounts</h1>', `<h1>Solana accounts part ${i}</h1><p>Part ${i} covers validator stake, token mints and the account model in more depth for builders.</p>`);
const PAGES = {
  '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /docs/secret\n'],
  '/docs': ['text/html', '<html lang="en"><body><main>' + [1, 2, 3, 4].map(i => `<a href="/docs/p${i}">p${i}</a>`).join('') +
    '<a href="/docs/thin">t</a><a href="/docs/off">o</a><a href="/docs/copy">c</a><a href="/docs/secret">s</a><a href="/other/x">x</a></main></body></html>'],
  '/docs/thin': ['text/html', fx('thin.html')], '/docs/off': ['text/html', fx('offtopic.html')], '/docs/copy': ['text/html', variant(1)],
  '/docs/secret': ['text/html', variant(9)],
};
for (const i of [1, 2, 3, 4]) PAGES[`/docs/p${i}`] = ['text/html', variant(i)];
const hits = new Map();

let mongo, client, server, base;
test.before(async () => {
  mongo = await startMongo();
  client = new MongoClient(mongo.uri); await client.connect();
  server = http.createServer((req, res) => {
    const path = req.url.split('?')[0]; hits.set(path, (hits.get(path) || 0) + 1);
    const p = PAGES[path];
    if (!p) { res.writeHead(404); return res.end('nope'); }
    res.writeHead(200, { 'content-type': p[0] + '; charset=utf-8' }); res.end(p[1]);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await client?.close(); server?.close(); await mongo?.stop(); });

const opts = () => ({ sites: [[`${base}/docs`, ['/docs']]], perMin: 6000, minGapSec: 0.05, hostGapMs: 0, houseCount: 3, log: null, sitemapEveryMs: 1e9 });
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)); } };

test('crawls, filters, persists and restores', async () => {
  const db = client.db('molt_test_crawl');
  await db.dropDatabase();
  const net = createCrawlers({ db, ...opts() });
  await net.init();
  assert.deepEqual(net.list().map(c => c.name), HOUSE_NAMES.slice(0, 3));
  assert.ok(net.list().every(c => c.owner === null && c.house));

  const mine = await net.addCrawler({ name: 'Alice-1', owner: 'OwnerWallet111', seedUrl: `${base}/docs` });
  assert.equal(mine.name, 'alice-1');
  await assert.rejects(net.addCrawler({ name: 'alice-1' }), { code: 'NAME_TAKEN' });
  await assert.rejects(net.addCrawler({ name: 'ab' }), { code: 'BAD_NAME' });
  await assert.rejects(net.addCrawler({ name: 'has space' }), { code: 'BAD_NAME' });
  await assert.rejects(net.addCrawler({ name: 'x'.repeat(25) }), { code: 'BAD_NAME' });
  await assert.rejects(net.addCrawler({ name: 'good-name', seedUrl: 'https://elsewhere.example/' }), { code: 'BAD_SEED' });

  const t0 = Date.now();
  await net.start();
  await until(() => net.totals().pages >= 4 && hits.get('/docs/thin') && hits.get('/docs/off'));
  await net.stop();

  const pages = await db.collection('molt_pages').find().toArray();
  const paths = pages.map(p => p.path).sort();
  // the five near-identical part pages: p1 and copy share text, so only one of them is kept
  assert.equal(pages.length, 4, paths.join(','));
  assert.ok(!paths.includes('/docs/thin') && !paths.includes('/docs/off'));
  assert.ok(!hits.get('/docs/secret'), 'robots.txt was ignored');
  assert.ok(!hits.get('/other/x'), 'left the allowed part of the site');

  const t = net.totals();
  assert.equal(t.pages, 4); assert.ok(t.tokens > 0); assert.equal(t.domains, 1); assert.equal(t.crawlers, 4);
  const log = net.recent(100);
  assert.ok(log.some(e => e.note === 'kept' && e.tokens > 0 && e.status === 200));
  assert.ok(log.some(e => e.note === 'too short') && log.some(e => e.note === 'off topic'));
  const busy = net.list().find(c => c.pages > 0);
  const v = net.view(busy.n);
  assert.equal(v.name, busy.name); assert.ok(v.page.title && v.page.excerpt.length > 50);
  assert.equal(net.view(busy.name).n, busy.n);

  const ownerPages = pages.filter(p => p.owner === 'OwnerWallet111').length;
  const credits = await net.creditsSince(t0);
  assert.deepEqual(credits, ownerPages ? [{ name: 'alice-1', owner: 'OwnerWallet111', pages: ownerPages, tokens: credits[0].tokens }] : []);
  assert.deepEqual(await net.creditsSince(Date.now() + 1000), []);

  const texts = []; for await (const p of net.dataset()) texts.push(p.text);
  assert.equal(texts.length, 4); assert.ok(texts.every(s => s.includes('lamports')));

  // a fresh instance on the same db restores crawlers, counters and totals, and does not re-read kept pages
  const before = net.list().map(({ name, owner, pages, tokens, n }) => ({ name, owner, pages, tokens, n }));
  const again = createCrawlers({ db, ...opts() });
  await again.init();
  assert.deepEqual(again.list().map(({ name, owner, pages, tokens, n }) => ({ name, owner, pages, tokens, n })), before);
  assert.deepEqual(again.totals().pages, 4);
  assert.equal((await again.addCrawler({ name: 'bob-2' })).n, 5);
  assert.ok(again.list().every(c => c.status === 'resting'));
  await db.dropDatabase();
});
