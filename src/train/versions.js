// models/versions.json: one entry per trained molt of the model.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const VERSIONS_FILE = path.join(ROOT, 'models', 'versions.json');

export async function readVersions(file = VERSIONS_FILE) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
export async function latestVersion(file = VERSIONS_FILE) {
  const all = await readVersions(file);
  return all.length ? all.reduce((a, b) => (b.version > a.version ? b : a)) : null;
}
// Adds or replaces the entry for entry.version, keeps the list sorted.
export async function saveVersion(entry, file = VERSIONS_FILE) {
  const all = (await readVersions(file)).filter(v => v.version !== entry.version);
  all.push(entry); all.sort((a, b) => a.version - b.version);
  await writeFile(file, JSON.stringify(all, null, 2) + '\n');
  return all;
}
