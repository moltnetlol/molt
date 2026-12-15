import path from 'node:path';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_VERSIONS_FILE = path.join(ROOT, 'models/versions.json');

// models/versions.json is written by the training pipeline. Re-read whenever its mtime changes, so new versions show up live.
export class VersionsList {
  constructor(file = DEFAULT_VERSIONS_FILE, log = () => {}) {
    this.file = file || DEFAULT_VERSIONS_FILE; this.log = log; this.mtime = -1; this.items = [];
  }

  resolveFile(f) {
    if (!f) return null;
    if (path.isAbsolute(f)) return f;
    for (const base of [path.dirname(this.file), ROOT]) { const p = path.join(base, f); if (existsSync(p)) return p; }
    return path.join(path.dirname(this.file), f);
  }

  list() {
    let st;
    try { st = statSync(this.file); } catch { if (this.mtime !== 0) { this.mtime = 0; this.items = []; } return this.items; }
    if (st.mtimeMs === this.mtime) return this.items;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.versions) ? raw.versions : [];
      this.items = arr.filter((v) => Number.isInteger(Number(v?.version)) && v.file)
        .map((v) => ({ ...v, version: Number(v.version), path: this.resolveFile(v.file) }))
        .sort((a, b) => a.version - b.version);
      this.mtime = st.mtimeMs;
      this.log(`Model versions: ${this.items.map((v) => 'v' + v.version).join(', ') || 'none yet'}`);
    } catch (e) {
      // half-written file while training saves it: keep the last good list and try again next time
      this.log('versions.json not readable yet: ' + e.message);
    }
    return this.items;
  }

  get(version) { return this.list().find((v) => v.version === Number(version)) || null; }
  latest() { const l = this.list(); return l.length ? l[l.length - 1] : null; }

  bytes(version) {
    const v = this.get(version);
    if (!v || !v.path || !existsSync(v.path)) return null;
    return new Uint8Array(readFileSync(v.path));
  }

  // public view, no local paths
  publicList() {
    return this.list().map(({ path: _p, file, ...rest }) => ({ ...rest, file: path.basename(String(file)) }));
  }
}
