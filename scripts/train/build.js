// Trains the next molt from the pages in Mongo.
// node scripts/train/build.js --uri mongodb://127.0.0.1:27017 --db molt --version 1 [--minutes 20] [--python /path/to/python]
import { MongoClient } from 'mongodb';
import { createCrawlers } from '../../src/crawl/index.js';
import { trainVersion } from '../../src/train/pipeline.js';
import { readVersions } from '../../src/train/versions.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const client = new MongoClient(arg('uri', process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'));
await client.connect();
try {
  const db = client.db(arg('db', process.env.MONGO_DB || 'molt'));
  const version = Number(arg('version', 0)) || (await readVersions()).reduce((m, v) => Math.max(m, v.version), 0) + 1;
  const pages = createCrawlers({ db }).dataset();
  const { entry, samples } = await trainVersion({ version, pages, python: arg('python', process.env.MOLT_PYTHON || 'python3'), minutes: Number(arg('minutes', 20)) });
  console.log(JSON.stringify(entry, null, 2));
  for (const s of samples) console.log(`\n> ${s.prompt}\n${s.text}`);
} finally { await client.close(); }
