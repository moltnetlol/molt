// The console page, rendered with real values so the first byte already shows live numbers.
import { esc, shortAddr, currentVersion, modelPanel, readerPanel, crawlersPanel, logPanel, footerPanel, chatFeed } from '../../public/render.js';

export const LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3c6 4 9 9 9 14a9 9 0 0 1-18 0c0-5 3-10 9-14z" fill="none" stroke="#c6f432" stroke-width="2.2"/><path d="M16 10c3 2.5 4.5 5 4.5 7.5a4.5 4.5 0 0 1-9 0c0-2.5 1.5-5 4.5-7.5z" fill="#c6f432"/></svg>';

export function renderPage(s, { view = null, viewPos = 0 } = {}) {
  const cfg = s.config || {};
  const v = currentVersion(s);
  const tick = cfg.ticker ? `$${cfg.ticker}` : '';
  const ca = cfg.ca && cfg.ticker
    ? `<button class="ca mono" id="ca" data-ca="${esc(cfg.ca)}" title="Copy contract"><span>${esc(tick)}</span><b>${esc(shortAddr(cfg.ca))}</b></button>`
    : '';
  const buy = cfg.ca && cfg.ticker && cfg.buyUrl ? `<a class="btn pri" href="${esc(cfg.buyUrl)}" target="_blank" rel="noopener">Buy ${esc(tick)}</a>` : '';
  const x = cfg.xUrl ? `<a class="btn" href="${esc(cfg.xUrl)}" target="_blank" rel="noopener" aria-label="Molt on X">X</a>` : '';
  const hatch = cfg.hatching ? '<button class="btn" id="hatch">Hatch a crawler</button>' : '';
  const ver = v ? `v${v.version}${v.onChain ? ' on Solana' : ''}` : '';
  const desc = 'Molt is a language model that lives on Solana and learns from what its crawlers read.';
  const boot = JSON.stringify(s).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Molt</title><meta name="description" content="${esc(desc)}">
<meta property="og:title" content="Molt"><meta property="og:description" content="${esc(desc)}"><meta name="theme-color" content="#0b0d0a">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">
</head><body>
<header>
 <div class="logo">${LOGO}Molt${ver ? ` <span class="ver mono" id="ver">${esc(ver)}</span>` : ''}</div>
 <div class="sp"></div>
 ${ca}${x}<button class="btn" id="connect">Connect</button>${hatch}${buy}
</header>
<main>
 <section id="model">${modelPanel(s)}</section>
 <section id="read">${readerPanel(view, viewPos, (s.crawlers || []).length)}</section>
 <section id="talk">
  <h3>Talk to Molt${v ? ` <em class="mono">v${esc(v.version)}</em>` : ''}</h3>
  <div class="chat" id="chat">${chatFeed(s)}</div>
  <form class="input" id="ask" autocomplete="off"><input id="prompt" maxlength="${esc(cfg.maxPromptChars || 400)}" placeholder="Ask Molt anything" aria-label="Ask Molt"><button type="submit">Send</button></form>
 </section>
 <section id="crawlers">${crawlersPanel(s)}</section>
 <section id="live">${logPanel(s)}</section>
</main>
<footer class="mono" id="foot">${footerPanel(s)}</footer>
<div class="modal" id="modal" hidden><div class="box" id="box"></div></div>
<script id="boot" type="application/json">${boot}</script>
<script type="module" src="/app.js"></script>
</body></html>`;
}
