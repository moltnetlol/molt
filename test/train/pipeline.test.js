// End to end smoke run of the trainer on a tiny corpus. Needs Python with torch + sentencepiece:
// set MOLT_PYTHON to that interpreter (skipped when it is not available).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trainVersion } from '../../src/train/pipeline.js';
import { loadModel } from '../../src/model/engine.js';

const python = process.env.MOLT_PYTHON || 'python3';
const ready = spawnSync(python, ['-c', 'import torch, sentencepiece'], { stdio: 'ignore' }).status === 0;

const TOPICS = ['Validators vote on blocks every slot and stake weights each vote.', 'A mint account records the supply and decimals of a token.',
  'Programs own accounts and only the owner can change their data.', 'Liquidity pools let traders swap one token for another at a price set by reserves.',
  'Rent exempt accounts hold a minimum balance of lamports for their size.', 'Bridges move tokens between chains by locking them on one side.'];
async function* pages() {
  for (let i = 0; i < 60; i++) yield { title: `Page ${i}`, text: Array.from({ length: 12 }, (_, j) => TOPICS[(i + j) % TOPICS.length] + ` Note ${i * 12 + j}.`).join('\n') };
}

test('trains a tiny model from pages to a loadable OCM1 file', { skip: !ready && 'no python with torch', timeout: 300000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'molt-train-'));
  const { entry, samples } = await trainVersion({ version: 1, pages: pages(), python, maxSteps: 20, minutes: 1, workDir: path.join(dir, 'work'), modelsDir: path.join(dir, 'models'),
    model: { vocab: 320, dim: 32, layers: 2, heads: 2, seq: 64, batch: 4 }, log: () => {} });
  assert.equal(entry.version, 1); assert.equal(entry.vocab, 320); assert.equal(entry.dim, 32);
  assert.equal(entry.tokensTrained, 20 * 4 * 64);
  const m = loadModel(readFileSync(path.join(dir, 'models', entry.file)));
  assert.equal(m.sha256, entry.sha256);
  assert.equal(samples.length, 5);
});
