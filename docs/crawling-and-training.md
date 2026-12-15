# Crawling and training

Molt is a small language model that is trained only on pages its crawlers read. This page covers how the
crawlers work and how to train a new version (a "molt") of the model yourself.

## Crawlers (`src/crawl/`)

| File | What it does |
| --- | --- |
| `sites.js` | The sites crawlers may read. A second value limits a site to some path prefixes. |
| `rules.js` | Pure rules: link normalising, in-bounds check, page cleaning, keep/drop verdict, robots.txt. |
| `crawlers.js` | `createCrawlers()`: scheduling, politeness, Mongo storage, live views. |

How a page is read:

1. A crawler takes the next address from a per-site pile (so turns spread across sites), or from its starting page.
2. Each site gets at least `hostGapMs` between requests, and `robots.txt` is respected (`moltbot` group, else `*`).
3. Replies are read up to `maxPageBytes`; site maps are read up to 12 MB.
4. The page is cleaned (menus, footers, scripts dropped) and links that stay inside the site list are queued.
5. The page is kept only if it is English, at least 120 words, on topic (crypto keyword count and density), and its
   text has not been kept before under another address.

All crawlers share one budget of `perMin` pages per minute, so adding crawlers spreads turns instead of hammering sites.

Storage (all collections start with `molt_`):

- `molt_crawlers`: one document per crawler (`name`, `n`, `owner`, `seedUrl`, `house`, `pages`, `tokens`, `today`, `bornAt`, `lastAt`).
- `molt_pages`: kept pages (`_id` = url hash, `url`, `host`, `title`, `text`, `words`, `tokens`, `th` text hash, `crawler`, `owner`, `at`).
- `molt_meta`: the waiting pile and the recent log, saved every 30 seconds.

### Interface

```js
import { createCrawlers } from './src/crawl/index.js';
const net = createCrawlers({ db, perMin: 60, houseCount: 12 });   // db = a mongodb Db handle
await net.start();               // loads state, creates missing house crawlers, starts reading
net.list();                      // [{ n, name, owner, house, seedUrl, status, host, path, pages, tokens, today, bornAt, lastAt }]
net.get(name);                   // one crawler or null
net.recent(50);                  // newest first: { at, n, name, status, host, path, tokens, note }
net.view(n | name);              // { n, name, status, host, path, page: { url, title, excerpt, blocks, links, tokens, at } | null }
net.totals();                    // { pages, tokens, domains, sites, crawlers, reading, ratePerMin, waiting }
net.domains(20);                 // [{ host, pages }]
net.sites;                       // [{ host, url }] starting sites to pick from
await net.addCrawler({ name, owner, seedUrl });   // throws code BAD_NAME | NAME_TAKEN | BAD_SEED | FULL
await net.creditsSince(ts);      // [{ name, owner, pages, tokens }] pages kept by owned crawlers since ts
for await (const p of net.dataset()) {}           // { title, text, host, url, at }, oldest first
await net.stop();
```

Statuses are `reading`, `waiting` and `resting`. Log notes are plain words such as `kept`, `too short`, `off topic`,
`other language`, `seen before`, `site asks us to skip it`.

Crawl on your own machine without the app:

```
node scripts/crawl/run.js --uri mongodb://127.0.0.1:27017 --db molt --perMin 120 --minutes 60
```

## Training a molt (`src/train/`, `scripts/train/`)

The model is a llama-style transformer (RMSNorm, rotary positions, SwiGLU, tied embeddings), the same
architecture `src/model/engine.js` runs. Each version gets its own byte-fallback BPE tokenizer trained on the dataset.

`src/train/ladder.js` sets when a new molt is due (`nextMilestone(tokens)`, `dueMilestone(tokens, lastVersion)`):

| Version | Dataset tokens | Model |
| --- | --- | --- |
| 1 | first crawl | vocab 2048, dim 128, 4 layers (~1.07M params) |
| 2 | 20M | vocab 4096, dim 256, 6 layers |
| 3 | 100M | vocab 4096, dim 384, 8 layers |
| 4 | 500M | vocab 8192, dim 512, 10 layers |

Steps (CPU only is fine for the small versions):

```
python3 -m venv .venv && .venv/bin/pip install -r scripts/train/requirements.txt
node scripts/train/build.js --uri mongodb://127.0.0.1:27017 --db molt --version 1 --minutes 25 --python .venv/bin/python
```

`build.js` runs `src/train/pipeline.js`, which:

1. exports every kept page to `data/train/v<N>/corpus.txt` (pages separated by `\x1e`),
2. runs `scripts/train/train.py`: trains the tokenizer, tokenizes the corpus, trains the model for the time budget
   (cosine schedule sized to the measured step time), writes `model.bin`, `tokenizer.bin` and `train.json`,
3. converts to the int8 OCM1 format with `scripts/model/convert.js` into `models/molt-v<N>.ocm`,
4. loads the file in the engine, generates sample answers twice and checks they match,
5. writes the entry to `models/versions.json`:
   `{ version, file, params, dim, layers, heads, hidden, vocab, seqLen, tokensTrained, datasetTokens, pages, valLoss, sha256, bytes, trainedAt }`.

Training is seeded, but floating point on different CPUs can differ, so a retrain gives a close model, not the same
bytes. The shipped `.ocm` file and its `sha256` are what the app serves and stores onchain, and engine output for a given
file, prompt and seed is exact on every machine.

## Winding down

Set `WIND_DOWN_TO=<solana address>` and restart. On boot the app closes every model account the uploader wallet
owns (their rent comes back to the uploader), sends all SOL from the uploader and jar wallets to that address, logs
each step and runs nothing else. Running it again is safe.
