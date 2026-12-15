import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeRules, norm, parse, verdict, textHash, parseRobots, robotsAllows } from '../../src/crawl/rules.js';
import { SITE_LIST } from '../../src/crawl/sites.js';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SITES = [['https://docs.example.org/docs', ['/docs']], ['https://www.whole.example/']];
const { inBounds } = makeRules(SITES);
const BASE = 'https://docs.example.org/docs/accounts';

test('in-bounds: only listed sites and listed parts', () => {
  assert.equal(inBounds('https://docs.example.org/docs/intro'), true);
  assert.equal(inBounds('https://docs.example.org/blog/post'), false);
  assert.equal(inBounds('https://whole.example/anything/here'), true, 'www. is ignored and null parts allow the whole site');
  assert.equal(inBounds('https://other.example/docs/intro'), false);
  assert.equal(inBounds('ftp://docs.example.org/docs/x'), false);
});

test('in-bounds: translated copies and account pages are skipped', () => {
  assert.equal(inBounds('https://whole.example/es/docs/intro'), false);
  assert.equal(inBounds('https://whole.example/zh-cn/intro'), false);
  assert.equal(inBounds('https://whole.example/mr/2026/post'), false);
  assert.equal(inBounds('https://whole.example/login'), false);
  assert.equal(inBounds('https://whole.example/wiki/Page?action=edit'), false);
});

test('norm drops tracking params, fragments and trailing slashes', () => {
  assert.equal(norm('/docs/tokens?utm_source=a#top', BASE), 'https://docs.example.org/docs/tokens');
  assert.equal(norm('https://docs.example.org/docs/'), 'https://docs.example.org/docs');
  assert.equal(norm('mailto:a@b.c'), null);
  assert.equal(norm('javascript:void(0)'), null);
});

test('parse keeps the article, drops menus and footers, keeps only in-bounds links', () => {
  const p = parse(fx('good.html'), BASE, inBounds);
  assert.equal(p.title, 'Solana accounts');
  assert.equal(p.lang, 'en');
  assert.ok(!p.text.includes('footer text'));
  assert.ok(p.text.includes('program derived addresses'));
  assert.deepEqual(p.links.sort(), ['https://docs.example.org/docs/accounts', 'https://docs.example.org/docs/intro', 'https://docs.example.org/docs/tokens']);
  assert.equal(verdict(p), null);
});

test('thin, off-topic and translated pages are dropped with a plain reason', () => {
  assert.equal(verdict(parse(fx('thin.html'), BASE, inBounds)), 'too short');
  assert.equal(verdict(parse(fx('offtopic.html'), BASE, inBounds)), 'off topic');
  assert.equal(verdict(parse(fx('spanish.html'), BASE, inBounds)), 'other language');
});

test('duplicate text under another address has the same text hash', () => {
  const a = parse(fx('good.html'), BASE, inBounds), b = parse(fx('dupe.html'), 'https://docs.example.org/docs/copy', inBounds);
  assert.equal(textHash(a.text), textHash(b.text));
  assert.notEqual(textHash(a.text), textHash(parse(fx('offtopic.html'), BASE, inBounds).text));
});

test('robots.txt: our group wins over *, longest rule wins, Allow beats Disallow on ties', () => {
  const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: moltbot\nDisallow: /private\nAllow: /private/open\nDisallow: /*.json$\n';
  const rules = parseRobots(txt);
  assert.equal(robotsAllows(rules, '/docs/a'), true);
  assert.equal(robotsAllows(rules, '/private/x'), false);
  assert.equal(robotsAllows(rules, '/private/open/y'), true);
  assert.equal(robotsAllows(rules, '/data.json'), false);
  assert.equal(robotsAllows(parseRobots('User-agent: *\nDisallow: /admin'), '/admin/x'), false);
  assert.equal(robotsAllows(parseRobots(''), '/x'), true);
});

test('site list: every seed is in bounds of its own rules', () => {
  const { inBounds: real } = makeRules(SITE_LIST);
  for (const [url] of SITE_LIST) assert.equal(real(url), true, url);
  assert.ok(SITE_LIST.length >= 100);
});
