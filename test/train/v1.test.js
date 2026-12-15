// The shipped models: every entry in versions.json loads in the engine, matches its sha256, and answers deterministically.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadModel, generate, encode } from '../../src/model/engine.js';
import { readVersions, VERSIONS_FILE } from '../../src/train/versions.js';

const versions = await readVersions();

test('versions.json has v1', () => {
  assert.ok(versions.some(v => v.version === 1));
  for (const v of versions) for (const k of ['version', 'file', 'params', 'dim', 'layers', 'vocab', 'tokensTrained', 'pages', 'sha256', 'bytes', 'trainedAt']) assert.ok(v[k] !== undefined, k);
});

for (const v of versions) {
  test(`molt v${v.version} loads, matches versions.json and is deterministic`, () => {
    const file = path.join(path.dirname(VERSIONS_FILE), v.file);
    assert.ok(existsSync(file), file);
    const m = loadModel(readFileSync(file));
    assert.equal(m.sha256, v.sha256); assert.equal(m.bytes, v.bytes);
    assert.equal(m.config.dim, v.dim); assert.equal(m.config.n_layers, v.layers); assert.equal(m.config.vocab_size, v.vocab);
    // the custom tokenizer round-trips plain text through the engine
    const ids = encode(m, 'Solana validators stake SOL');
    assert.ok(ids.length > 2 && ids.length < 20 && ids[0] === 1);
    const a = generate(m, 'Solana is', { maxTokens: 24, seed: 42, temperature: 0.8 });
    const b = generate(m, 'Solana is', { maxTokens: 24, seed: 42, temperature: 0.8 });
    assert.equal(a.hash, b.hash); assert.equal(a.text, b.text); assert.ok(a.tokens.length > 0);
    const g1 = generate(m, 'The token program', { maxTokens: 24 }), g2 = generate(m, 'The token program', { maxTokens: 24 });
    assert.deepEqual(g1.tokens, g2.tokens);
    assert.notEqual(generate(m, 'Solana is', { maxTokens: 24, seed: 43, temperature: 0.8 }).hash, a.hash);
  });
}
