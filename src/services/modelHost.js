import { Worker } from 'node:worker_threads';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = new URL('../model/engine.js', import.meta.url).href;

export const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Runs generation in a worker thread; one model at a time, hot swappable.
export class ModelHost {
  constructor({ cacheDir, enginePath = ENGINE }) {
    this.cacheDir = cacheDir; this.enginePath = enginePath;
    this.worker = null; this.info = null; this.pending = new Map(); this.seq = 0; this.queue = Promise.resolve();
  }

  // bytes come from chain; cached to tmp keyed by sha for fast restarts
  async load({ bytes, version, manifestAddress, expectedSha }) {
    const sha = sha256(bytes);
    if (expectedSha && sha !== expectedSha) throw new Error(`model sha mismatch for v${version}`);
    mkdirSync(this.cacheDir, { recursive: true });
    const file = path.join(this.cacheDir, `v${version}-${sha.slice(0, 16)}.bin`);
    if (!existsSync(file)) writeFileSync(file, bytes);
    const w = new Worker(path.join(here, '../workers/generate.js'), { workerData: { enginePath: this.enginePath, modelPath: file } });
    await new Promise((res, rej) => {
      w.once('error', rej);
      w.once('message', (m) => (m.ready ? res() : rej(new Error('worker did not start'))));
    });
    w.on('message', (m) => {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id); m.ok ? p.res(m.result) : p.rej(new Error(m.error));
    });
    w.on('error', (e) => { for (const p of this.pending.values()) p.rej(e); this.pending.clear(); });
    const old = this.worker;
    this.worker = w;
    this.info = { version, manifestAddress, sha256: sha, bytes: bytes.length, loadedAt: new Date() };
    if (old) { this.retired = [...(this.retired || []), old]; setTimeout(() => old.terminate(), 30_000).unref(); }
    return this.info;
  }

  cachedBytes(version, sha) {
    const f = path.join(this.cacheDir, `v${version}-${sha.slice(0, 16)}.bin`);
    if (!existsSync(f)) return null;
    const b = new Uint8Array(readFileSync(f));
    return sha256(b) === sha ? b : null;
  }

  ready() { return !!this.worker; }

  generate(prompt, opts) {
    if (!this.worker) return Promise.reject(new Error('The model is still loading'));
    const run = () => new Promise((res, rej) => {
      const id = ++this.seq; this.pending.set(id, { res, rej });
      this.worker.postMessage({ id, prompt, opts });
      setTimeout(() => { if (this.pending.delete(id)) rej(new Error('Generation timed out')); }, 60_000).unref();
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async stop() {
    for (const w of [this.worker, ...(this.retired || [])]) if (w) await w.terminate();
    this.worker = null; this.retired = [];
  }
}
