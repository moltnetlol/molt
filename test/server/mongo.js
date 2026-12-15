// Test helper: a real mongod in /tmp. Uses TEST_MONGO_URI when given, otherwise downloads the
// MongoDB server tarball once into /tmp/mongo and starts a throwaway instance per test file.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const VERSION = 'mongodb-linux-x86_64-ubuntu2204-7.0.14';
const DIR = process.env.TEST_MONGO_DIR || '/tmp/mongo';
const BIN = path.join(DIR, VERSION, 'bin/mongod');

async function ensureBinary() {
  if (existsSync(BIN)) return BIN;
  mkdirSync(DIR, { recursive: true });
  const tgz = path.join(DIR, 'm.tgz');
  const res = await fetch(`https://fastdl.mongodb.org/linux/${VERSION}.tgz`);
  if (!res.ok) throw new Error('mongod download failed: ' + res.status);
  writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', tgz, '-C', DIR]);
  return BIN;
}

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

export async function startMongo() {
  if (process.env.TEST_MONGO_URI) return { uri: process.env.TEST_MONGO_URI, stop: async () => {} };
  const bin = await ensureBinary();
  const port = await freePort();
  const dbpath = mkdtempSync(path.join(os.tmpdir(), 'molt-mongo-'));
  const proc = spawn(bin, ['--dbpath', dbpath, '--port', String(port), '--bind_ip', '127.0.0.1', '--quiet'], { stdio: 'ignore' });
  const uri = `mongodb://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    const ok = await new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.end(); r(true); }); s.on('error', () => r(false)); });
    if (ok) break;
    if (Date.now() > deadline) { proc.kill('SIGKILL'); throw new Error('mongod did not start'); }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { uri, stop: async () => { proc.kill('SIGTERM'); await new Promise((r) => proc.once('exit', r)); rmSync(dbpath, { recursive: true, force: true }); } };
}
