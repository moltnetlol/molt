// Panel renderers shared by the page (first paint) and the browser (live updates).
// Every function takes the /api/state body and returns an HTML string.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
export const int = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
export function compact(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return int(n);
}
export const shortAddr = (a) => (a && a.length > 10 ? `${a.slice(0, 4)}...${a.slice(-4)}` : a || '');
export const hhmmss = (t) => new Date(t).toISOString().slice(11, 19);
export function bytesText(b) { b = Number(b) || 0; return b >= 1e6 ? (b / 1e6).toFixed(2) + ' MB' : b >= 1e3 ? (b / 1e3).toFixed(1) + ' KB' : b + ' B'; }
export function countdown(ms) {
  if (!(ms > 0)) return '';
  const s = Math.floor(ms / 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}
// The model text puts a space after each newline; drop it.
export const cleanAnswer = (t) => String(t || '').replace(/\n /g, '\n').trim();

const explorer = (s) => s.config?.explorer || 'https://solscan.io';
export const acctLink = (s, a, label) => `<a href="${esc(explorer(s))}/account/${esc(a)}" target="_blank" rel="noopener">${esc(label || shortAddr(a))}</a>`;
export const txLink = (s, sig, label) => `<a href="${esc(explorer(s))}/tx/${esc(sig)}" target="_blank" rel="noopener">${esc(label || shortAddr(sig))}</a>`;

export function currentVersion(s) {
  const list = s.versions || [];
  if (s.model) return { ...(list.find((v) => v.version === s.model.version) || {}), ...s.model, onChain: true };
  return list.length ? list[list.length - 1] : null;
}

export function modelPanel(s) {
  const t = s.crawl?.totals || {};
  const lad = s.crawl?.ladder;
  const v = currentVersion(s);
  const out = [];
  out.push(`<h3>The model${v ? ` <em class="mono">v${esc(v.version)}${v.params ? ` · ${compact(v.params)} weights` : ''}</em>` : ''}</h3>`);
  if (t.tokens > 0) {
    out.push(`<div class="big">${compact(t.tokens)}<small>tokens read</small></div>`);
    if (lad?.next?.tokens) {
      const pct = Math.max(0.6, Math.min(100, (lad.progress ?? t.tokens / lad.next.tokens) * 100));
      out.push(`<div class="bar"><i style="width:${pct.toFixed(2)}%"></i></div><div class="sub">Next molt at ${compact(lad.next.tokens)} tokens</div>`);
    }
  }
  const stats = [['Pages kept', t.pages], ['Sites', t.sites], ['Crawlers', t.crawlers], ['Pages a minute', t.ratePerMin]].filter(([, n]) => n > 0);
  if (stats.length) out.push(`<div class="stats">${stats.map(([k, n]) => `<div class="stat"><div>${k}</div><b class="mono">${int(n)}</b></div>`).join('')}</div>`);

  if (v) {
    const facts = [['Layers', v.layers], ['Width', v.dim], ['Vocab', v.vocab], ['Trained on', v.pages ? `${int(v.pages)} pages` : null]].filter(([, x]) => x);
    if (facts.length) out.push(`<div class="facts mono">${facts.map(([k, x]) => `<span>${k} <b>${esc(typeof x === 'number' ? int(x) : x)}</b></span>`).join('')}</div>`);
  }

  const m = s.model;
  const up = s.storage?.next?.uploading;
  if (m?.manifestAddress) {
    out.push(`<h3 class="gap">Weights on Solana <em class="mono">${bytesText(m.bytes)}</em></h3>`);
    out.push(cells(72, 1));
    (m.accounts || []).forEach((a, i, all) => { const addr = typeof a === 'string' ? a : a.address; const size = all.length === 1 && m.bytes ? ` · ${(m.bytes / 1048576).toFixed(2)} MB` : ''; out.push(`<div class="acct mono"><span>weights${all.length > 1 ? ' ' + (i + 1) : ''}${size}</span>${acctLink(s, addr)}</div>`); });
    out.push(`<div class="acct mono"><span>manifest</span>${acctLink(s, m.manifestAddress)}</div>`);
    if (m.sha256) out.push(`<div class="acct mono"><span>sha256</span>${acctLink(s, m.manifestAddress, m.sha256.slice(0, 6) + '...' + m.sha256.slice(-4))}</div>`);
  } else if (up && up.progressPct > 0) {
    out.push(`<h3 class="gap">Writing v${esc(up.version)} to Solana <em class="mono">${Math.floor(up.progressPct)}%</em></h3>`);
    out.push(cells(72, up.progressPct / 100, true));
  }
  const nx = s.storage?.next;
  if (nx && !nx.uploading && nx.progressPct > 0 && (!m || nx.version > m.version)) {
    out.push(`<h3 class="gap">Storage for v${esc(nx.version)} <em class="mono">${Math.floor(nx.progressPct)}%</em></h3><div class="bar o"><i style="width:${Math.min(100, nx.progressPct)}%"></i></div>`);
  }
  return out.join('');
}

function cells(n, filled, writing) {
  const on = Math.round(n * filled);
  let h = '<div class="cells">';
  for (let i = 0; i < n; i++) h += i < on ? '<i></i>' : i === on && writing ? '<i class="n"></i>' : '<i class="w"></i>';
  return h + '</div>';
}

export function readerPanel(view, pos, total) {
  const nav = total > 0 ? `<div class="tabs"><button class="tab" data-step="-1" aria-label="Previous crawler">&#8249;</button><span class="tab on">${pos + 1} / ${total}</span><button class="tab" data-step="1" aria-label="Next crawler">&#8250;</button></div>` : '';
  if (!view) return `<div class="rhead mono">${nav}</div><div class="reader"></div>`;
  const p = view.page;
  const where = p ? `${p.host}${p.path}` : view.host ? `${view.host}${view.path || ''}` : '';
  let body = '';
  if (p) {
    const blocks = (p.blocks && p.blocks.length ? p.blocks : String(p.excerpt || '').split('\n').map((t) => ({ k: 'p', t }))).filter((b) => b.t).slice(0, 24);
    body = `<div class="url mono"><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url)}</a>${p.tokens ? ` · ${int(p.tokens)} tokens kept` : ''}</div>`
      + (p.title ? `<h2>${esc(p.title)}</h2>` : '')
      + blocks.map((b) => (/^h[1-6]$/.test(b.k) ? `<h4 class="rb">${esc(b.t)}</h4>` : b.k === 'li' ? `<p class="li rb">${esc(b.t)}</p>` : `<p class="rb">${esc(b.t)}</p>`)).join('');
  }
  return `<div class="rhead mono">${nav}<b>${esc(view.name)}</b>${where ? `<span class="where">${esc(where)}</span>` : ''}</div><div class="reader"><div class="pg">${body}</div>${p ? '<i class="crawl" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M16 3c6 4 9 9 9 14a9 9 0 0 1-18 0c0-5 3-10 9-14z" fill="#0b0d0a" stroke="#c6f432" stroke-width="3"/><path d="M16 10c3 2.5 4.5 5 4.5 7.5a4.5 4.5 0 0 1-9 0c0-2.5 1.5-5 4.5-7.5z" fill="#c6f432"/></svg></i>' : ''}</div>`;
}

export function crawlersPanel(s) {
  const list = (s.crawlers || []).slice().sort((a, b) => (b.today || 0) - (a.today || 0) || a.n - b.n);
  const house = list.filter((c) => c.house).length;
  const reading = list.filter((c) => c.status === 'reading').length;
  const sub = [reading && `${reading} reading`, house && `${house} house`, list.length - house && `${list.length - house} hatched`].filter(Boolean).join(' · ');
  const n0 = (n) => (n > 0 ? int(n) : '');
  const rows = list.map((c) => `<tr data-n="${esc(c.n)}"><td class="mu">${String(c.n).padStart(2, '0')}</td><td class="n"><button class="lk" data-crawler="${esc(c.n)}">${esc(c.name)}</button></td><td class="${c.house ? 'mu' : 'o'}">${c.house ? 'house' : c.owner ? acctLink(s, c.owner) : ''}</td><td class="site">${esc(c.host || '')}</td><td class="mu">${esc(c.status || '')}</td><td>${n0(c.today)}</td><td>${n0(c.pages)}</td><td>${c.tokens > 0 ? compact(c.tokens) : ''}</td></tr>`).join('');
  return `<h3>Crawlers${sub ? ` <em class="mono">${sub}</em>` : ''}</h3><div class="scroll"><table class="mono"><thead><tr><th>#</th><th>Crawler</th><th>Owner</th><th>Site</th><th>Now</th><th>Pages today</th><th>Total</th><th>Tokens</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function logPanel(s) {
  const lines = (s.recent || []).slice(0, 60).map((r) => {
    const ok = r.note === 'kept';
    const code = r.status ? `<span class="${r.status >= 200 && r.status < 300 ? 'ok' : 'bad'}">${esc(r.status)}</span>` : '';
    const tail = ok && r.tokens > 0 ? `<span class="k">${int(r.tokens)}</span>` : r.note ? `<span class="k">${esc(r.note)}</span>` : '';
    return `<div class="ln" data-k="${esc(r.at + ':' + r.n)}"><span class="t">${hhmmss(r.at)}</span><span class="c">${esc(r.name)}</span>${code}<span class="u">${esc((r.host || '') + (r.path || ''))}</span>${tail}</div>`;
  }).join('');
  return `<h3>Live <em class="mono">pages coming in</em></h3><div class="log mono">${lines}</div>`;
}

export function footerPanel(s) {
  const left = Math.max(0, (s.pool?.nextPayoutAt || 0) - Date.now());
  const h = (s.hatches || [])[0];
  return `<span><b>Molt</b> moltnet.lol</span>`
    + (left > 0 ? `<span>next payout to crawler owners in <b id="cd" data-at="${esc(s.pool.nextPayoutAt)}">${countdown(left)}</b></span>` : '')
    + (h ? `<span>last hatch <b>${esc(h.name)}</b></span>` : '')
    + `<div class="sp"></div><span id="clock">${hhmmss(Date.now())} UTC</span>`;
}

export function chatItem(s, c) {
  return `<div class="q">${esc(c.prompt)}</div>` + answerItem(s, c);
}

export function answerItem(s, c) {
  const verify = c.hash && c.seed != null ? ` · <button class="lk vf" data-prompt="${esc(c.prompt)}" data-seed="${esc(c.seed)}" data-hash="${esc(c.hash)}" data-version="${esc(c.version)}">verify in your browser</button>` : '';
  return `<div class="ans">${esc(cleanAnswer(c.text))}${c.hash ? `<span class="h mono">hash ${esc(c.hash.slice(0, 6))}...${esc(c.hash.slice(-4))}${verify}<span class="vr"></span></span>` : ''}</div>`;
}

export function chatFeed(s) {
  const list = (s.chats || []).slice(0, 8).reverse();
  if (!list.length) return '<div class="intro">Molt learns from every page its crawlers keep. Every answer carries a hash you can rerun in your browser.</div>';
  return list.map((c) => chatItem(s, c)).join('');
}
