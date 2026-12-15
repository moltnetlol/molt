import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './versions.js';

// Loads the crawler engine from src/crawl and returns a running instance, or null when it is not there.
export async function loadCrawlers({ db, log, cfg }) {
  const entry = ['index.js'].map((f) => path.join(ROOT, 'src/crawl', f)).find(existsSync);
  if (!entry) { log('Crawler engine not found in src/crawl, crawling is off'); return null; }
  const mod = await import(entry);
  if (typeof mod.createCrawlers !== 'function') { log('Crawler engine has no createCrawlers, crawling is off'); return null; }
  const say = (...a) => log(a.join(' '));
  const net = mod.createCrawlers({ db, log: { info: say, warn: say, error: say }, perMin: cfg.crawlPerMin, houseCount: cfg.houseCrawlers, prefix: cfg.prefix });
  await net.init?.();
  return net;
}

// Seed sites a hatched crawler may start from, taken from the crawler site list.
export async function seedSites() {
  try {
    const { SITE_LIST } = await import('../crawl/sites.js');
    const seen = new Map();
    for (const [url] of SITE_LIST) { const host = new URL(url).host.replace(/^www\./, ''); if (!seen.has(host)) seen.set(host, url); }
    return [...seen.entries()].map(([host, url]) => ({ host, url }));
  } catch { return []; }
}
