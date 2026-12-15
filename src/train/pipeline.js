// Full training run for one molt: export pages -> train tokenizer + model (PyTorch) -> OCM1 -> verify -> versions.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { writeCorpus } from './corpus.js';
import { LADDER } from './ladder.js';
import { ROOT, saveVersion } from './versions.js';
import { convert } from '../../scripts/model/convert.js';
import { loadModel, generate, sha256 } from '../model/engine.js';

export const SAMPLE_PROMPTS = ['Solana is', 'A validator', 'The token program', 'Liquidity providers', 'Smart contracts'];

function run(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit', ...opts });
    p.on('error', reject);
    p.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

// pages: async iterable of { title, text } (e.g. crawlers.dataset()).
export async function trainVersion({ version, pages, python = 'python3', minutes = 20, model = {}, workDir, modelsDir = path.join(ROOT, 'models'), maxSteps = 0, log = console.log }) {
  const rung = LADDER.find(r => r.version === version) || LADDER[LADDER.length - 1];
  const m = { ...rung.model, ...model };
  workDir = workDir || path.join(ROOT, 'data', 'train', `v${version}`);
  await mkdir(workDir, { recursive: true }); await mkdir(modelsDir, { recursive: true });

  const corpus = path.join(workDir, 'corpus.txt');
  const ex = await writeCorpus(pages, corpus);
  log(`corpus: ${ex.pages} pages, ${ex.chars} characters`);
  if (ex.pages < 2) throw new Error('not enough pages to train on');

  await run(python, [path.join(ROOT, 'scripts/train/train.py'), '--corpus', corpus, '--out', workDir, '--vocab', m.vocab, '--dim', m.dim, '--layers', m.layers,
    '--heads', m.heads, '--seq', m.seq, '--minutes', minutes, ...(m.batch ? ['--batch', m.batch] : []), ...(m.lr ? ['--lr', m.lr] : []),
    ...(maxSteps ? ['--max-steps', maxSteps] : [])].map(String), { cwd: path.join(ROOT, 'scripts/train') });

  const meta = JSON.parse(await readFile(path.join(workDir, 'train.json'), 'utf8'));
  const bytes = convert(new Uint8Array(await readFile(path.join(workDir, 'model.bin'))), new Uint8Array(await readFile(path.join(workDir, 'tokenizer.bin'))),
    { level: version, name: `molt-v${version}` });
  const file = `molt-v${version}.ocm`;
  await writeFile(path.join(modelsDir, file), bytes);

  // the engine must load it, produce text, and give the same answer twice
  const loaded = loadModel(bytes);
  const samples = SAMPLE_PROMPTS.map(prompt => {
    const a = generate(loaded, prompt, { maxTokens: 40, seed: 7, temperature: 0.8 });
    const b = generate(loaded, prompt, { maxTokens: 40, seed: 7, temperature: 0.8 });
    if (a.hash !== b.hash) throw new Error('engine output is not deterministic');
    return { prompt, text: a.text };
  });
  const entry = { version, file, params: meta.params, dim: meta.dim, layers: meta.layers, heads: meta.heads, hidden: meta.hidden_dim, vocab: meta.vocab, seqLen: meta.seq_len,
    tokensTrained: meta.tokensTrained, datasetTokens: meta.datasetTokens, pages: meta.pages, valLoss: meta.valLoss,
    sha256: sha256(bytes), bytes: bytes.length, trainedAt: new Date().toISOString() };
  if (modelsDir === path.join(ROOT, 'models')) await saveVersion(entry);
  return { entry, samples };
}
