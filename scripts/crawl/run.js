// Runs the crawlers on their own (no site), for collecting a dataset locally.
// node scripts/crawl/run.js --uri mongodb://127.0.0.1:27991 --db molt_dev --perMin 240 --minutes 40 [--house 12]
import { MongoClient } from 'mongodb';
import { createCrawlers } from '../../src/crawl/index.js';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const uri = arg('uri', process.env.MONGO_URI || 'mongodb://127.0.0.1:27017');
const client = new MongoClient(uri);
await client.connect();
const db = client.db(arg('db', process.env.MONGO_DB || 'molt'));
const net = createCrawlers({ db, perMin: Number(arg('perMin', 60)), houseCount: Number(arg('house', 12)), hostGapMs: Number(arg('hostGapMs', 4000)),
  minGapSec: Number(arg('minGapSec', 6)), maxConcurrent: Number(arg('concurrent', 24)) });
await net.start();
const minutes = Number(arg('minutes', 0));
const show = () => { const t = net.totals(); console.log(new Date().toISOString(), JSON.stringify(t), 'top', JSON.stringify(net.domains(6))); };
const iv = setInterval(show, 30000);
const finish = async () => { clearInterval(iv); await net.stop(); show(); await client.close(); process.exit(0); };
process.on('SIGINT', finish); process.on('SIGTERM', finish);
process.on('unhandledRejection', e => console.error('unhandled', e?.message));
if (minutes) setTimeout(finish, minutes * 60000);
