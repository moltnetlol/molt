import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { loadModel, generate, dexp, encode } from '../../src/model/engine.js';
import { sha256 } from '../../src/model/sha256.js';
import { createHash } from 'node:crypto';
const M1 = new URL('../../models/level1-stories260K.ocm', import.meta.url);
const M2 = new URL('../../models/level2-stories15M.ocm', import.meta.url);

test('sha256 matches node crypto', () => {
  for (const s of ['', 'abc', 'x'.repeat(1000)]) assert.equal(sha256(s), createHash('sha256').update(s).digest('hex'));
});
test('dexp accurate', () => { for (let x = -40; x < 40; x += 0.37) assert.ok(Math.abs(dexp(x) / Math.exp(x) - 1) < 1e-14); });
test('level1 determinism: same hash twice, seeded sampling reproducible', () => {
  const m = loadModel(readFileSync(M1));
  const a = generate(m, 'Once upon a time', { maxTokens: 80 }), b = generate(m, 'Once upon a time', { maxTokens: 80 });
  assert.equal(a.hash, b.hash); assert.deepEqual(a.tokens, b.tokens);
  const s1 = generate(m, 'The cat', { seed: 42, temperature: 0.8, maxTokens: 60 }), s2 = generate(m, 'The cat', { seed: 42, temperature: 0.8, maxTokens: 60 });
  assert.equal(s1.hash, s2.hash);
  const s3 = generate(m, 'The cat', { seed: 43, temperature: 0.8, maxTokens: 60 });
  assert.notEqual(s1.hash, s3.hash);
});
test('level2 quality smoke (stories15M greedy)', { skip: !existsSync(M2) }, () => {
  const m = loadModel(readFileSync(M2));
  const r = generate(m, 'Once upon a time', { maxTokens: 60 });
  assert.match(r.text, /^, there was a little girl named Lily/);
  assert.ok(r.text.split(' ').length > 30);
  assert.deepEqual(encode(m, 'Hello world'), [1, 15043, 3186]); // llama2.c tokenizer reference
});
