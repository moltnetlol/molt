import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPage } from '../../src/server/page.js';

const base = () => ({
  now: Date.now(),
  config: { name: 'Molt', ticker: 'MOLT', ca: null, buyUrl: null, xUrl: 'https://x.com/moltnetlol', explorer: 'https://solscan.io', hatching: false, maxPromptChars: 400, maxTokens: 128 },
  crawl: { totals: { pages: 1234, tokens: 4820000, sites: 122, crawlers: 12, reading: 12, ratePerMin: 40 }, ladder: { tokens: 4820000, next: { version: 2, tokens: 20000000 }, progress: 0.241 } },
  crawlers: [{ n: 1, name: 'instar', house: true, status: 'reading', host: 'docs.solana.com', path: '/', pages: 9, today: 9, tokens: 5000 }],
  recent: [{ at: Date.now(), n: 1, name: 'instar', status: 200, host: 'docs.solana.com', path: '/consensus/turbine', tokens: 2214, note: 'kept' }],
  model: { version: 1, params: 1066112, bytes: 1263782, sha256: 'fa5d2890149a68b741c45699e2b5a175d290107449372a3d081b7e04e580dc18', manifestAddress: '9pLrQ8c2V3nKx7JmTq1sYwZ4bH6dF5gR2aE8uLcQ2ccQ', accounts: [{ address: 'Fq9dN3kX4mP7rT2vW8yZ1bC5gH6jK9LQ3sU4eA7x3KxA', length: 1263782 }] },
  versions: [{ version: 1, params: 1066112, layers: 4, dim: 128, vocab: 2048, pages: 4938, onChain: true }],
  storage: { next: null }, pool: { nextPayoutAt: Date.now() + 3600_000 },
  chats: [], payouts: [], hatches: [],
});
const visible = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');

test('page renders real values without the token', () => {
  const html = renderPage(base());
  assert.match(html, /4\.82M/); assert.match(html, /1,234/); assert.match(html, /instar/); assert.match(html, /docs\.solana\.com\/consensus\/turbine/);
  assert.match(html, /solscan\.io\/account\/9pLrQ8c2V3nKx7JmTq1sYwZ4bH6dF5gR2aE8uLcQ2ccQ/);
  assert.match(html, /x\.com\/moltnetlol/);
  assert.doesNotMatch(html, /Buy \$/); assert.doesNotMatch(html, /id="ca"/); assert.doesNotMatch(html, /id="hatch"/);
  assert.doesNotMatch(visible(html), /TICKER|soon|loading|not deployed|TBA|server|indexer|database/i);
});

test('page shows contract, buy and hatch once the token is set', () => {
  const s = base(); s.config.ca = '7Hk2mQx9sLrTnVb3eWpZcY4uJdF8aGqKoP1iRtBvpump'; s.config.buyUrl = `https://pump.fun/coin/${s.config.ca}`; s.config.hatching = true;
  const html = renderPage(s);
  assert.match(html, /Buy \$MOLT/); assert.match(html, /pump\.fun\/coin\/7Hk2mQx9sLrTnVb3eWpZcY4uJdF8aGqKoP1iRtBvpump/); assert.match(html, /data-ca="7Hk2/); assert.match(html, /Hatch a crawler/);
});
