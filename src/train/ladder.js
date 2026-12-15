// Dataset ladder: a new molt (model version) is trained each time the dataset passes a rung.
// Sizes are dataset tokens. Bigger rungs get a bigger model, so each molt is a real step up.
export const LADDER = [
  { version: 1, tokens: 0, model: { vocab: 2048, dim: 128, layers: 4, heads: 4, seq: 256 } },          // first crawl, ~1M params
  { version: 2, tokens: 20e6, model: { vocab: 4096, dim: 256, layers: 6, heads: 8, seq: 256 } },        // ~5.8M params
  { version: 3, tokens: 100e6, model: { vocab: 4096, dim: 384, layers: 8, heads: 8, seq: 512 } },       // ~16M params
  { version: 4, tokens: 500e6, model: { vocab: 8192, dim: 512, layers: 10, heads: 8, seq: 512 } },      // ~36M params
];

// The next rung above `tokens` the dataset has not reached yet, or null at the top.
export function nextMilestone(tokens, trainedVersion = 0) {
  return LADDER.find(r => r.version > trainedVersion && r.tokens > tokens) || null;
}

// The rung that should be trained now: the highest one reached that is newer than the last trained version.
export function dueMilestone(tokens, trainedVersion = 0) {
  const reached = LADDER.filter(r => r.version > trainedVersion && r.tokens <= tokens);
  return reached.length ? reached[reached.length - 1] : null;
}

// 0..1 progress from the last reached rung to the next one, for a progress bar.
export function ladderProgress(tokens) {
  const next = LADDER.find(r => r.tokens > tokens);
  if (!next) return { next: null, progress: 1 };
  const prev = [...LADDER].reverse().find(r => r.tokens <= tokens) || { tokens: 0 };
  return { next: next.version, nextTokens: next.tokens, progress: Math.min(1, (tokens - prev.tokens) / (next.tokens - prev.tokens)) };
}
