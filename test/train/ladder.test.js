import test from 'node:test';
import assert from 'node:assert/strict';
import { LADDER, nextMilestone, dueMilestone, ladderProgress } from '../../src/train/ladder.js';
import { cleanText, writeCorpus, DOC_SEP } from '../../src/train/corpus.js';
import { readFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('ladder rungs grow in data and model size', () => {
  for (let i = 1; i < LADDER.length; i++) {
    assert.ok(LADDER[i].tokens > LADDER[i - 1].tokens);
    assert.ok(LADDER[i].model.dim >= LADDER[i - 1].model.dim);
    assert.equal(LADDER[i].version, LADDER[i - 1].version + 1);
  }
});

test('nextMilestone / dueMilestone', () => {
  assert.equal(nextMilestone(0).version, 2);
  assert.equal(nextMilestone(5e6, 1).version, 2);
  assert.equal(nextMilestone(25e6, 1).version, 3);
  assert.equal(nextMilestone(1e12, 4), null);
  assert.equal(dueMilestone(0, 0).version, 1);
  assert.equal(dueMilestone(5e6, 1), null);
  assert.equal(dueMilestone(150e6, 1).version, 3, 'skips straight to the highest rung reached');
  assert.equal(dueMilestone(150e6, 3), null);
  const p = ladderProgress(10e6);
  assert.equal(p.next, 2); assert.equal(p.progress, 0.5);
});

test('corpus export cleans text and separates pages', async () => {
  assert.equal(cleanText('It’s “fast” — really… ok'), 'It\'s "fast" - really... ok');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'molt-corpus-'));
  const file = path.join(dir, 'c.txt');
  const long = 'Validators stake SOL and vote on blocks. '.repeat(10);
  const r = await writeCorpus((async function* () { yield { title: 'One', text: long }; yield { title: 'Short', text: 'too short' }; yield { title: 'Two', text: long + '\u001e' }; })(), file);
  assert.equal(r.pages, 2);
  const docs = readFileSync(file, 'utf8').split(DOC_SEP);
  assert.equal(docs.length, 2); assert.ok(docs[0].startsWith('One\nValidators'));
});
