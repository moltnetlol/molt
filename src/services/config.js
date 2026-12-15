const num = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const str = (v, d = '') => (v === undefined || String(v).trim() === '' ? d : String(v).trim());

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const DAY_MS = 24 * 3600_000;

export function loadConfig(env = process.env) {
  const heliusKey = str(env.HELIUS_API_KEY);
  const tokenCa = str(env.TOKEN_CA);
  return {
    port: num(env.PORT, 3000),
    mongoUri: str(env.MONGO_URI),
    mongoDb: str(env.MONGO_DB, 'molt'),
    prefix: str(env.COLLECTION_PREFIX, 'molt_'),
    rpcUrl: str(env.RPC_URL, heliusKey ? `https://mainnet.helius-rpc.com/?api-key=${heliusKey}` : ''),
    // token
    tokenCa,
    ticker: str(env.TICKER, 'MOLT').replace(/^\$/, ''),
    buyUrl: str(env.BUY_URL, tokenCa ? `https://pump.fun/coin/${tokenCa}` : ''),
    xUrl: str(env.X_URL, 'https://x.com/moltnetlol'),
    explorer: str(env.EXPLORER, 'https://solscan.io'),
    holderMin: num(env.HOLDER_MIN, 100000),
    freeChatsPerDay: num(env.FREE_CHATS_PER_DAY, 20),
    // hatching
    hatchBurn: num(env.HATCH_BURN, 200000),
    hatchTolerance: num(env.HATCH_TOLERANCE, 0.001),
    hatchMaxAgeSec: num(env.HATCH_MAX_AGE_SEC, 7 * 86400),
    maxCrawlers: num(env.MAX_CRAWLERS, 1000),
    // crawlers
    houseCrawlers: num(env.HOUSE_CRAWLERS, 12),
    crawlPerMin: num(env.CRAWL_PER_MIN, 40),
    // chat prices
    chatPriceSol: num(env.CHAT_PRICE_SOL, 0.002),
    chatPriceUsdc: num(env.CHAT_PRICE_USDC, 0.1),
    usdcMint: str(env.USDC_MINT, USDC_MINT),
    // money split
    storageShare: num(env.STORAGE_SHARE, 0.6),
    pagesToQualify: num(env.PAGES_TO_QUALIFY, 50),
    firstPayoutAt: Date.parse(str(env.FIRST_PAYOUT_AT)) || 0,
    epochMs: num(env.EPOCH_MS, DAY_MS),
    minPayoutSol: num(env.MIN_PAYOUT_SOL, 0.001),
    minPayoutUsdc: num(env.MIN_PAYOUT_USDC, 0.5),
    payoutBatch: num(env.PAYOUT_BATCH, 8),
    reserveLamports: num(env.JAR_RESERVE_LAMPORTS, 10_000_000),
    uploadMarginLamports: num(env.UPLOAD_MARGIN_LAMPORTS, 50_000_000),
    minSwapUsdc: num(env.MIN_SWAP_USDC, 1),
    jarIntervalMs: num(env.JAR_INTERVAL_MS, 180_000),
    epochCheckMs: num(env.EPOCH_CHECK_MS, 30_000),
    slippageBps: num(env.SLIPPAGE_BPS, 100),
    jupiterBase: str(env.JUPITER_BASE, 'https://lite-api.jup.ag/swap/v1'),
    // chat
    maxPromptChars: num(env.MAX_PROMPT_CHARS, 400),
    maxTokens: num(env.MAX_TOKENS, 128),
    sessionTtlMs: num(env.SESSION_TTL_MS, 6 * 3600_000),
    nonceTtlMs: num(env.NONCE_TTL_MS, 5 * 60_000),
    paymentMaxAgeSec: num(env.PAYMENT_MAX_AGE_SEC, 3600),
    holderCacheMs: num(env.HOLDER_CACHE_MS, 60_000),
    rateLimitPerMin: num(env.RATE_LIMIT_PER_MIN, 20),
    rpcRateLimitPerMin: num(env.RPC_RATE_LIMIT_PER_MIN, 240),
    hatchRateLimitPerMin: num(env.HATCH_RATE_LIMIT_PER_MIN, 8),
    stateCacheMs: num(env.STATE_CACHE_MS, 1500),
    cacheDir: str(env.MODEL_CACHE_DIR, '/tmp/molt-model-cache'),
    versionsFile: str(env.VERSIONS_FILE, ''),
  };
}
