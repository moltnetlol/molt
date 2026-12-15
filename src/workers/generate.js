import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';

const engine = await import(workerData.enginePath);
let model = engine.loadModel(new Uint8Array(readFileSync(workerData.modelPath)));
if (model && typeof model.then === 'function') model = await model;

parentPort.on('message', async ({ id, prompt, opts }) => {
  try {
    let r = engine.generate(model, prompt, opts);
    if (r && typeof r.then === 'function') r = await r;
    parentPort.postMessage({ id, ok: true, result: { text: r.text, hash: r.hash, tokens: Array.isArray(r.tokens) ? r.tokens.length : r.tokens } });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String(e?.message || e) });
  }
});
parentPort.postMessage({ ready: true });
