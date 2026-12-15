// Turns stored pages into one training corpus: plain text, documents separated by \x1e.
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

export const DOC_SEP = '\x1e';

// Plain punctuation keeps the tokenizer small; anything else outside ASCII is left for byte fallback.
export function cleanText(s) {
  return String(s).normalize('NFKC')
    .replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"')
    .replace(/[–—―−]/g, '-').replace(/…/g, '...').replace(/[  -​  　]/g, ' ')
    .replace(/[‌-‏﻿­]/g, '').replace(new RegExp(DOC_SEP, 'g'), ' ')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// pages: async iterable of { title, text }. Returns { pages, chars }.
export async function writeCorpus(pages, file) {
  const out = createWriteStream(file, { encoding: 'utf8' });
  let n = 0, chars = 0;
  for await (const p of pages) {
    const body = cleanText(p.text || '');
    if (body.length < 200) continue;
    const title = cleanText(p.title || '');
    const doc = (title && !body.startsWith(title) ? title + '\n' : '') + body;
    if (n && !out.write(DOC_SEP)) await once(out, 'drain');
    if (!out.write(doc)) await once(out, 'drain');
    n++; chars += doc.length;
  }
  out.end(); await once(out, 'finish');
  return { pages: n, chars };
}
