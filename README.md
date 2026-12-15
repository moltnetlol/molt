# Molt

Molt is a language model that lives fully on chain on Solana, trained on what its crawlers read.

- **Crawlers** read crypto and Solana sites around the clock and keep the pages worth learning from.
- **Training** turns the kept pages into a new model version each time the dataset passes a rung on the ladder (`src/train/ladder.js`). Every version is listed in `models/versions.json`.
- **On chain**: each version's weights are written into SPL Record accounts with a manifest (`src/chain/weights`, format in `src/model/FORMAT.md`). The app loads the model back from chain, checks its sha256 and answers chats with it. Anyone can fetch the same bytes from chain and reproduce an answer from its hash.
- **Hatching**: anyone can burn `HATCH_BURN` tokens to hatch their own crawler. Crawlers that keep enough pages in a day share the owner pool.

One Node.js service runs everything: the HTTP API, the crawlers, the storage loop that puts new versions on chain, and the daily payout.

## How the money moves

Chats are free for holders (up to `FREE_CHATS_PER_DAY`) and paid per chat in SOL or USDC by everyone else, straight to the app's jar wallet. Every payment is split:

- **60% storage jar.** Pays for writing the next model version on chain. When `models/versions.json` has a version newer than the one on chain and the storage jar covers its upload cost plus a margin, the jar funds the uploader wallet, the upload runs (resumable across restarts) and the live model hot swaps. USDC that lands in the storage jar is swapped to SOL through Jupiter first.
- **40% owner pool.** Every 24 hours the pool is split equally between hatched crawlers that kept at least `PAGES_TO_QUALIFY` new pages that day. House crawlers never earn. If nobody qualifies, the pool rolls over to the next day. Owners are paid in SOL, and in USDC when the pool holds USDC. Amounts under the minimum stay owed and are paid once they add up.

The first payout happens 24 hours after the app first runs with `TOKEN_CA` set (or at `FIRST_PAYOUT_AT`). Every epoch is recorded once in Mongo, and every payout is recorded before it is sent, so an owner is never paid twice.

## Hatching a crawler

1. Burn at least `HATCH_BURN` tokens of `TOKEN_CA` from your wallet (SPL `Burn` or `BurnChecked`, Token or Token-2022), with an SPL Memo in the same transaction carrying the crawler name, e.g. `spider-1`.
2. `POST /api/hatch { signature, name?, site? }`. The app checks the burn on chain (confirmed, right mint, enough tokens, burned by the signer, never used before) and hatches the crawler.

Names are 3 to 24 lowercase letters, numbers or dashes. `GET /api/name/:name` checks if one is free. One burn hatches one crawler.

## Run locally

Requires Node.js 20 or newer and a MongoDB.

```
npm install
cp .env.example .env    # fill in MONGO_URI and HELIUS_API_KEY
npm start
```

On first boot the app creates two wallets and stores them in Mongo (insert only, with a second copy in a backup collection; keys are never overwritten):

- **jar wallet**: receives chat payments, holds the storage jar and the owner pool, sends payouts.
- **uploader wallet**: pays for writing model versions on chain.

The boot log prints both addresses, the jar's USDC account, the next payout time and exactly what needs funding, for example:

```
FUNDING NEEDED: uploader wallet <address> needs 0.881556 SOL to put model v1 on chain (2 accounts, 361 txs, 321423 bytes). Balance 0 SOL, send 0.881556 SOL.
```

Once the uploader holds that much, version 1 goes on chain and the model loads from it. Later versions are paid for by the storage jar.

Without `TOKEN_CA`, hatching, holder perks and buy links stay off; crawling, paid chat and everything else run.

## Environment

`.env.example` lists the only values without a default:

| Var | |
| --- | --- |
| `MONGO_URI` | MongoDB connection string |
| `HELIUS_API_KEY` | Solana RPC (Helius mainnet) |
| `TOKEN_CA` | Token mint. Optional until the token is live |

Every collection the app uses starts with `molt_`, so it can share a cluster with other apps.

### Overrides

All of these have defaults in code.

| Var | Default | |
| --- | --- | --- |
| `PORT` | 3000 | |
| `RPC_URL` | Helius mainnet from `HELIUS_API_KEY` | |
| `MONGO_DB` | molt | |
| `COLLECTION_PREFIX` | molt_ | |
| `TICKER` | MOLT | Shown on the site |
| `BUY_URL` | `https://pump.fun/coin/<TOKEN_CA>` | |
| `X_URL` | https://x.com/moltnetlol | X link |
| `EXPLORER` | https://solscan.io | |
| `HATCH_BURN` | 200000 | Tokens burned per crawler |
| `HATCH_TOLERANCE` | 0.001 | A burn this share under `HATCH_BURN` still counts |
| `HATCH_MAX_AGE_SEC` | 604800 | Oldest burn that can hatch |
| `MAX_CRAWLERS` | 1000 | |
| `HOUSE_CRAWLERS` | 12 | Crawlers the app runs itself |
| `CRAWL_PER_MIN` | 40 | Pages all crawlers read per minute together |
| `HOLDER_MIN` | 100000 | Tokens needed for free chats |
| `FREE_CHATS_PER_DAY` | 20 | |
| `CHAT_PRICE_SOL` | 0.002 | |
| `CHAT_PRICE_USDC` | 0.1 | |
| `USDC_MINT` | EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v | |
| `STORAGE_SHARE` | 0.6 | Share of each payment for the storage jar; the rest goes to the owner pool |
| `PAGES_TO_QUALIFY` | 50 | Pages a crawler must keep in an epoch to earn |
| `FIRST_PAYOUT_AT` | 24h after first boot with `TOKEN_CA` | ISO time, e.g. 2027-01-05T16:00:00Z |
| `EPOCH_MS` | 86400000 | |
| `MIN_PAYOUT_SOL` | 0.001 | Smaller amounts stay owed |
| `MIN_PAYOUT_USDC` | 0.5 | |
| `PAYOUT_BATCH` | 8 | Owners paid per transaction (half for USDC) |
| `JAR_RESERVE_LAMPORTS` | 10000000 | Kept in the jar for fees |
| `UPLOAD_MARGIN_LAMPORTS` | 50000000 | Added on top of the upload cost estimate |
| `MIN_SWAP_USDC` | 1 | Storage USDC swapped to SOL once it reaches this |
| `SLIPPAGE_BPS` | 100 | |
| `JUPITER_BASE` | https://lite-api.jup.ag/swap/v1 | |
| `JAR_INTERVAL_MS` | 180000 | Storage loop |
| `EPOCH_CHECK_MS` | 30000 | |
| `MAX_PROMPT_CHARS` | 400 | |
| `MAX_TOKENS` | 128 | |
| `SESSION_TTL_MS` | 21600000 | |
| `NONCE_TTL_MS` | 300000 | |
| `PAYMENT_MAX_AGE_SEC` | 3600 | |
| `HOLDER_CACHE_MS` | 60000 | |
| `RATE_LIMIT_PER_MIN` | 20 | Per IP, sign in and chat |
| `HATCH_RATE_LIMIT_PER_MIN` | 8 | |
| `RPC_RATE_LIMIT_PER_MIN` | 240 | Per IP, chain reads relayed for the page |
| `STATE_CACHE_MS` | 1500 | How often `/api/state` is rebuilt at most |
| `MODEL_CACHE_DIR` | /tmp/molt-model-cache | |
| `VERSIONS_FILE` | models/versions.json | |

## API

All `/api` responses send `Cache-Control: no-store`.

| Method | Path | |
| --- | --- | --- |
| GET | `/api/health` | `{ ok, modelReady, version, crawling }` |
| GET | `/api/state` | Everything the site shows, in one snapshot (below) |
| GET | `/api/crawler/:n` | What crawler `n` is reading right now |
| GET | `/api/name/:name` | `{ name, ok, reason }` |
| POST | `/api/hatch` | `{ signature, name?, site? }` -> `{ ok, n, name, owner }` |
| POST | `/api/auth/nonce` | `{ wallet }` -> `{ nonce, message }` to sign |
| POST | `/api/auth/verify` | `{ wallet, nonce, signature }` (bs58 ed25519) -> `{ token }` |
| GET | `/api/me` | Bearer token. Holder status, free chats left, where to pay |
| POST | `/api/chat` | Bearer token. `{ prompt, seed?, paymentSignature? }` -> `{ text, hash, seed, version, modelSha256, manifestAddress }`. Answers 402 with the payment details when a payment is needed |
| GET | `/api/versions` | Every version and whether it is on chain |
| GET | `/api/model/manifest` | The live version's manifest and accounts |
| GET | `/model/v/:version` | Raw model bytes, to compare with what is on chain |
| GET | `/api/sites` | Starting sites a hatched crawler can pick |
| POST | `/api/rpc` | Relays a few read only Solana RPC calls for the page (`getLatestBlockhash`, `getAccountInfo`, `getSignatureStatuses`, ...) so the RPC key stays private |

To pay for a chat, send `lamports` SOL to `payTo`, or `usdcRaw` USDC to `usdcPayTo` (the jar's USDC account), then call `/api/chat` again with the transaction signature. Each payment works once.

### `/api/state`

```
{
  now,
  config:   { name, ticker, ca, buyUrl, xUrl, explorer, hatchBurn, holderMin, freeChatsPerDay,
              chatPriceSol, chatPriceLamports, chatPriceUsdc, chatPriceUsdcRaw, usdcMint, payTo, uploader,
              storageShare, ownerShare, pagesToQualify, maxPromptChars, maxTokens, hatching },
  crawl:    { totals: { pages, tokens, domains, sites, crawlers, reading, ratePerMin, waiting },
              ladder: { tokens, next: { version, tokens, model }, progress } },
  crawlers: [ { n, name, owner, house, seedUrl, status, host, path, pages, tokens, today, bornAt, lastAt } ],
  recent:   [ latest pages read ],
  model:    { version, params, dim, layers, vocab, tokensTrained, pages, bytes, sha256, manifestAddress, accounts, uploadedAt, live } | null,
  versions: [ { version, file, params, dim, layers, vocab, tokensTrained, pages, sha256, bytes, trainedAt, onChain, manifestAddress } ],
  storage:  { sol, usdcWaitingSwap, spentOnUploadsSol, next: { version, costSol, progressPct, uploading } | null },
  pool:     { sol, usdc, nextPayoutAt, qualified, totalPaidSol, totalPaidUsdc },
  chats:    [ { wallet, prompt, text, hash, seed, version, at } ],
  payouts:  [ { owner, wallet, currency, amount, signature, at } ],
  hatches:  [ { name, n, owner, wallet, signature, at } ],
  jarSol
}
```

## Deploy

One service, started with `npm start` from the repo root. On Railway: connect the repo, add a MongoDB, set `MONGO_URI`, `HELIUS_API_KEY` and (once live) `TOKEN_CA`, deploy, then fund the wallets named in the logs.

## Tests

```
npm test
```

Runs every test under `test/`. Tests that need MongoDB download the MongoDB server once into `/tmp/mongo` and start a throwaway instance (or use `TEST_MONGO_URI`). They only create and drop their own `molt_*` test databases. The on-chain upload test in `test/model` runs when a local `solana-test-validator` with the SPL Record program is up (see the top of that file) and is skipped otherwise.

## Layout

```
src/server     HTTP API, boot and the server rendered page
public         page styles and browser code (live updates, wallet, chat, hatching, answer checks)
src/services   wallets, sign in, payments, hatching, ledger, payouts, model host
src/workers    storage loop (swaps, uploads, hot swap), payout loop, generation thread
src/db         Mongo collections
src/crawl      crawlers
src/train      dataset ladder and corpus
src/model      model format and engine
src/chain      on-chain weights storage
scripts        model conversion, training and upload tools
```
