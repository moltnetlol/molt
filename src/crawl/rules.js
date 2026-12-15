// Pure page rules: which addresses the crawlers may read, how a page is cleaned, and which pages are kept.
// No network, no database, so every rule here is tested against local fixture pages.
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

export const baseHost = h => String(h).toLowerCase().replace(/^www\./, '');
export const sha = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// Translated copies of a page are skipped, the dataset is English.
export const OTHER_LANG = /^(af|am|az|be|ca|et|eu|gl|gu|ha|hy|ig|ka|kk|km|kn|lo|lv|mk|ml|mn|mr|ne|pa|ps|si|sl|sq|ta|te|tl|uz|yo|zu|ar|bg|bn|cs|da|de|el|es|fa|fi|fil|fr|he|hi|hr|hu|id|it|ja|jp|ko|kr|lt|ms|nl|no|pl|pt|pt-br|ro|ru|sk|sr|sv|sw|th|tr|uk|ur|vi|zh|zh-cn|zh-tw|zh-hans|zh-hant|cn|tw)([-_][a-z]{2,4})?$/i;
export const KEYWORDS = /\b(blockchain|crypto\w*|tokens?|tokeni[sz]\w*|wallets?|validators?|staking|stake[sd]?|defi|smart contracts?|solana|sol|lamports?|spl|anchor|pda|rpc|ethereum|eth|bitcoin|btc|bnb|gas|liquidity|protocols?|governance|dao|swaps?|consensus|ledger|hash\w*|mainnet|devnet|testnet|on-?chain|off-?chain|airdrop|bridges?|oracles?|rollups?|nodes?|blocks?|transactions?|nft|yield|lending|collateral|stablecoins?|merkle|evm|svm|solidity|erc-?\d+|eip-?\d+|signatures?|keypairs?|epoch|slot|mint\w*|vaults?|perps?|amm|dex|lst|restaking)\b/gi;
export const SKIP_EXT = /\.(png|jpe?g|gif|svg|webp|avif|pdf|zip|gz|tgz|mp4|webm|mp3|wav|css|js|mjs|json|xml|rss|atom|ico|woff2?|ttf|dmg|exe|apk|txt|csv|wasm)(\?|$)/i;

// Builds the reading rules from a site list: host -> path prefixes (null = whole site)
export function makeRules(siteList) {
  const rules = new Map();
  for (const [url, parts] of siteList) {
    const h = baseHost(new URL(url).host);
    const p = parts && !parts.includes('/') ? parts.map(x => x.toLowerCase()) : null;
    if (!rules.has(h)) rules.set(h, p);
    else if (rules.get(h) && p) rules.get(h).push(...p);
    else rules.set(h, null);
  }
  const inBounds = (u) => {
    if (typeof u === 'string') { try { u = new URL(u); } catch { return false; } }
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = baseHost(u.host);
    if (!rules.has(h)) return false;
    const parts = rules.get(h), path = decodeSafe(u.pathname).toLowerCase();
    if (parts && !parts.some(p => path.startsWith(p))) return false;
    if (/\/(login|signin|signup|register|logout|cart|checkout|search|tag|tags|author|authors|users?|u|print|edit|history|share|feed)(\/|$)/.test(path) && !/\/guides\/tags\//.test(path)) return false;
    if (/[?&](action|diff|oldid|replytocom|page=\d{3,}|sort|filter|lang|locale)=/i.test(u.search)) return false;
    return !path.split('/').filter(Boolean).slice(0, 2).some(seg => OTHER_LANG.test(seg));
  };
  return { rules, inBounds, hosts: [...rules.keys()] };
}
const decodeSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };

export function norm(raw, base) {
  try {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|ref_|fbclid|gclid|source$|via$)/i.test(k)) u.searchParams.delete(k);
    if (u.search.length > 60) u.search = '';
    let s = u.toString();
    if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
    return s;
  } catch { return null; }
}

// Share of letters that are plain English letters; low means another script (translated page)
export function latinShare(text) {
  let latin = 0, letters = 0;
  for (const ch of text) {
    if (/\p{L}/u.test(ch)) { letters++; if (/[A-Za-z]/.test(ch)) latin++; }
    if (letters > 4000) break;
  }
  return letters ? latin / letters : 0;
}

export function parse(html, url, inBounds) {
  const $ = cheerio.load(html);
  const lang = ($('html').attr('lang') || '').trim().toLowerCase();
  // links first: menus and sidebars are where most of a site's pages are linked from
  const links = [], names = [], seenL = new Set();
  $('a[href]').each((_, el) => {
    const href = norm($(el).attr('href'), url);
    if (!href || SKIP_EXT.test(href) || seenL.has(href)) return;
    if (inBounds && !inBounds(href)) return;
    seenL.add(href); links.push(href);
    const name = $(el).text().replace(/\s+/g, ' ').trim();
    if (name.length > 3 && name.length < 48 && names.length < 9 && !names.includes(name)) names.push(name);
  });
  $('script,style,noscript,svg,form,iframe,nav,footer,header,aside,button,select,[aria-hidden="true"],[role="navigation"],.sidebar,.toc,.table-of-contents,.breadcrumbs,.cookie,.cookies').remove();
  const root = $('main').length ? $('main').first() : $('article').length ? $('article').first() : $('body');
  const title = ($('h1').first().text() || $('title').text() || '').replace(/\s+/g, ' ').replace(/\s*[#¶]$/, '').trim().slice(0, 140);
  const blocks = [];
  root.find('h1,h2,h3,h4,p,li,pre,blockquote,td').each((_, el) => {
    const k = el.tagName.toLowerCase();
    if (k !== 'pre' && $(el).parents('pre').length) return;
    if ((k === 'p' || k === 'li' || k === 'td') && $(el).parents('li,td,blockquote').length && k !== 'td') return; // nested items: parent already holds the text
    let t = k === 'pre' ? $(el).text().replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim() : $(el).text().replace(/\s+/g, ' ').replace(/\s*[#¶]$/, '').trim();
    if (!t) return;
    if ((k === 'p' || k === 'li' || k === 'td' || k === 'blockquote') && t.length < 40) return;
    if (k === 'pre' && t.length > 1500) t = t.slice(0, 1500);
    blocks.push({ k: /^h[1-4]$/.test(k) ? 'h2' : k === 'pre' ? 'code' : 'p', t });
  });
  // drop exact repeats inside one page (menus that slipped through)
  const seenB = new Set(), clean = [];
  for (const b of blocks) { if (seenB.has(b.t)) continue; seenB.add(b.t); clean.push(b); }
  const text = clean.map(b => b.t).join('\n');
  const words = text.split(/\s+/).filter(Boolean).length;
  const hits = (text.match(KEYWORDS) || []).length;
  return { title, lang, blocks: clean, text, links, names, words, hits };
}

// Why a page is not kept, in plain words. null means keep it.
export function verdict(page, { minWords = 120, minHits = 5, minDensity = 0.006 } = {}) {
  if (page.lang && !/^en\b/.test(page.lang) && page.lang.length >= 2) return 'other language';
  if (page.words < minWords) return 'too short';
  if (latinShare(page.text) < 0.9) return 'other language';
  if (page.hits < minHits || page.hits / page.words < minDensity) return 'off topic';
  return null;
}

export const textHash = text => sha(text.toLowerCase().replace(/\s+/g, ' ').slice(0, 6000));
export const estTokens = words => Math.round(words * 1.33);

// Very small robots.txt reader: groups for * and our bot, longest match between Allow and Disallow wins.
export function parseRobots(txt, agent = 'moltbot') {
  const groups = []; let cur = null, lastWasAgent = false;
  for (const line of String(txt).split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2];
    if (k === 'user-agent') { if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (!cur) continue;
    if (k === 'disallow' || k === 'allow') cur.rules.push({ allow: k === 'allow', path: v });
  }
  const mine = groups.filter(g => g.agents.some(a => a !== '*' && agent.toLowerCase().includes(a)));
  const use = mine.length ? mine : groups.filter(g => g.agents.includes('*'));
  return use.flatMap(g => g.rules).filter(r => r.path);
}
export function robotsAllows(rules, pathAndQuery) {
  let best = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(pathAndQuery) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}
