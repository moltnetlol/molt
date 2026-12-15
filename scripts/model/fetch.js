// Downloads llama2.c TinyStories checkpoints + tokenizers into models/, then converts to OCM1 (.ocm).
import { writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { convertFile } from './convert.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(root, 'models');
const HF = 'https://huggingface.co/karpathy/tinyllamas/resolve/main/';
const GH = 'https://raw.githubusercontent.com/karpathy/llama2.c/master/';
const FILES = [
  ['stories260K.bin', [HF + 'stories260K/stories260K.bin']],
  ['tok512.bin', [HF + 'stories260K/tok512.bin', GH + 'tok512.bin']],
  ['stories15M.bin', [HF + 'stories15M.bin']],
  ['tokenizer.bin', [GH + 'tokenizer.bin']],
];
export const LEVELS = [
  { level: 1, name: 'stories260K', ckpt: 'stories260K.bin', tok: 'tok512.bin', out: 'level1-stories260K.ocm' },
  { level: 2, name: 'stories15M', ckpt: 'stories15M.bin', tok: 'tokenizer.bin', out: 'level2-stories15M.ocm' },
];
async function dl(name, urls) {
  const dest = path.join(dir, name);
  if (existsSync(dest) && (await stat(dest)).size > 0) return console.log('have', name);
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      await writeFile(dest, new Uint8Array(await r.arrayBuffer()));
      return console.log('downloaded', name, 'from', u);
    } catch (e) { console.warn('failed', u, e.message); }
  }
  throw new Error('could not download ' + name);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(dir, { recursive: true });
  for (const [n, u] of FILES) await dl(n, u);
  for (const L of LEVELS) {
    const info = await convertFile(path.join(dir, L.ckpt), path.join(dir, L.tok), path.join(dir, L.out), L);
    console.log(`level ${L.level} ${L.name}: ${info.bytes} bytes sha256 ${info.sha256}`);
  }
}
