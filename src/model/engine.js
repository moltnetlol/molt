// Deterministic llama2-style inference over OCM1 Q8 models. Pure JS, works in Node and browsers.
// Determinism: matmuls are int8 x int8 integer dot products per group (exact), then float64 scaling
// in a fixed order. Only IEEE-exact ops (+ - * / Math.sqrt Math.round) are used; exp is our own
// polynomial and RoPE tables ship inside the model file.
import { sha256, utf8 } from './sha256.js';
export { sha256 };

// ---- deterministic exp ----
const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;
const POW2 = new Float64Array(2100); { let v = 1; for (let i = 0; i <= 1023; i++) { POW2[1050 + i] = v; v *= 2; } v = 1; for (let i = 0; i <= 1049; i++) { POW2[1050 - i] = v; v /= 2; } }
export function dexp(x) {
  if (x > 709) return Infinity; if (x < -745) return 0; if (x !== x) return x;
  const n = Math.round(x * INV_LN2);
  const r = (x - n * LN2_HI) - n * LN2_LO; // |r| <= ~0.35
  // Taylor to degree 13: error < 1e-17 on |r|<0.35
  let p = 1 / 6227020800;
  p = p * r + 1 / 479001600; p = p * r + 1 / 39916800; p = p * r + 1 / 3628800; p = p * r + 1 / 362880;
  p = p * r + 1 / 40320; p = p * r + 1 / 5040; p = p * r + 1 / 720; p = p * r + 1 / 120; p = p * r + 1 / 24;
  p = p * r + 1 / 6; p = p * r + 0.5; p = p * r + 1; p = p * r + 1;
  return p * POW2[1050 + n];
}

// ---- model loading ----
export function loadModel(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes[0] !== 0x4f || bytes[1] !== 0x43 || bytes[2] !== 0x4d || bytes[3] !== 0x31) throw new Error('not an OCM1 model');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hlen = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hlen)));
  const base = 8 + hlen;
  const buf = Uint8Array.prototype.slice.call(bytes, base).buffer; // aligned copy (Buffer.slice would be a view)
  const T = {};
  for (const [k, t] of Object.entries(header.tensors)) {
    const n = t.rows * t.cols;
    if (t.type === 'q8') {
      const gpr = Math.ceil(t.cols / header.group);
      T[k] = { rows: t.rows, cols: t.cols, gpr, q: new Int8Array(buf, t.offset, n), s: new Float32Array(buf, t.scalesOffset, t.rows * gpr) };
    } else T[k] = { rows: t.rows, cols: t.cols, f: new Float32Array(buf, t.offset, n) };
  }
  const tok = parseTokenizer(new Uint8Array(buf, header.tokenizer.offset, header.tokenizer.length), header.config.vocab_size);
  return { header, config: header.config, group: header.group, T, tok, sha256: sha256(bytes), bytes: bytes.length };
}

function parseTokenizer(b, vocab) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const dec = new TextDecoder('utf-8', { fatal: false });
  let p = 4; const vocabBytes = [], scores = new Float32Array(vocab), map = new Map();
  for (let i = 0; i < vocab; i++) {
    scores[i] = dv.getFloat32(p, true); const len = dv.getInt32(p + 4, true); p += 8;
    const raw = b.slice(p, p + len); p += len; vocabBytes.push(raw);
    const key = bytesKey(raw); if (!map.has(key)) map.set(key, i);
  }
  return { vocabBytes, scores, map, dec };
}
function bytesKey(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return s; }

// llama2.c-compatible BPE encode (BOS + dummy prefix space + byte fallback)
export function encode(model, text, bos = true) {
  const { map, scores } = model.tok; const out = [];
  if (bos) out.push(1);
  if (text.length > 0) { const sp = map.get(' '); if (sp !== undefined) out.push(sp); }
  const bytes = utf8(text); let i = 0;
  while (i < bytes.length) {
    let j = i + 1; while (j < bytes.length && (bytes[j] & 0xc0) === 0x80 && j - i < 4) j++;
    const id = map.get(bytesKey(bytes.subarray(i, j)));
    if (id !== undefined) out.push(id); else for (let k = i; k < j; k++) out.push(bytes[k] + 3);
    i = j;
  }
  const start = bos ? 1 : 0;
  for (;;) {
    let best = -1e10, bi = -1, bid = -1;
    for (let k = start; k < out.length - 1; k++) {
      const a = model.tok.vocabBytes[out[k]], b = model.tok.vocabBytes[out[k + 1]];
      const m = new Uint8Array(a.length + b.length); m.set(a); m.set(b, a.length);
      const id = map.get(bytesKey(m));
      if (id !== undefined && scores[id] > best) { best = scores[id]; bi = k; bid = id; }
    }
    if (bi < 0) break;
    out.splice(bi, 2, bid);
  }
  return out;
}

function tokenBytes(model, prev, t) {
  let b = model.tok.vocabBytes[t];
  if (prev === 1 && b[0] === 0x20) b = b.subarray(1);
  if (b.length === 6 && b[0] === 0x3c && b[1] === 0x30 && b[2] === 0x78 && b[5] === 0x3e) {
    const v = parseInt(String.fromCharCode(b[3], b[4]), 16); if (v === v) return new Uint8Array([v]);
  }
  return b;
}

// ---- forward pass ----
function makeState(m) {
  const c = m.config, kv = (c.dim / c.n_heads) * c.n_kv_heads, G = m.group;
  const maxCols = Math.max(c.dim, c.hidden_dim);
  return {
    x: new Float64Array(c.dim), xb: new Float64Array(c.dim), xb2: new Float64Array(c.dim),
    hb: new Float64Array(c.hidden_dim), hb2: new Float64Array(c.hidden_dim),
    q: new Float64Array(c.dim), k: new Float64Array(kv), v: new Float64Array(kv),
    att: new Float64Array(c.seq_len), logits: new Float64Array(c.vocab_size),
    kc: new Float64Array(c.n_layers * c.seq_len * kv), vc: new Float64Array(c.n_layers * c.seq_len * kv),
    xq: new Int8Array(maxCols), xs: new Float64Array(Math.ceil(maxCols / G) + 1),
  };
}
function quantAct(s, x, n, G) {
  const gpr = Math.ceil(n / G), xq = s.xq, xs = s.xs;
  for (let g = 0; g < gpr; g++) {
    const a = g * G, b = Math.min(a + G, n); let m = 0;
    for (let i = a; i < b; i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > m) m = v; }
    const sc = m / 127; xs[g] = sc;
    if (sc === 0) for (let i = a; i < b; i++) xq[i] = 0;
    else for (let i = a; i < b; i++) xq[i] = Math.round(x[i] / sc);
  }
}
// out[r] = sum_g (sum_i Wq*xq) * ws * xs  ; x must already be quantized into s.xq/s.xs
function matmulQ(s, out, W, G) {
  const { rows, cols, gpr, q, s: ws } = W, xq = s.xq, xs = s.xs;
  for (let r = 0; r < rows; r++) {
    const ro = r * cols, so = r * gpr; let acc = 0;
    for (let g = 0; g < gpr; g++) {
      const a = g * G, b = Math.min(a + G, cols); let is = 0;
      for (let i = a; i < b; i++) is += q[ro + i] * xq[i];
      acc += is * ws[so + g] * xs[g];
    }
    out[r] = acc;
  }
}
function rmsnorm(o, x, w, wo, n) {
  let ss = 0; for (let i = 0; i < n; i++) ss += x[i] * x[i];
  ss = 1 / Math.sqrt(ss / n + 1e-5);
  for (let i = 0; i < n; i++) o[i] = w[wo + i] * (ss * x[i]);
}
function softmax(x, n) {
  let m = x[0]; for (let i = 1; i < n; i++) if (x[i] > m) m = x[i];
  let s = 0; for (let i = 0; i < n; i++) { x[i] = dexp(x[i] - m); s += x[i]; }
  for (let i = 0; i < n; i++) x[i] /= s;
}

function forward(m, s, token, pos) {
  const c = m.config, T = m.T, G = m.group, dim = c.dim, hs = dim / c.n_heads, kvDim = hs * c.n_kv_heads;
  const kvMul = c.n_heads / c.n_kv_heads, half = hs / 2, sl = c.seq_len;
  const E = T.tok_emb; { const ro = token * dim, so = token * E.gpr; for (let i = 0; i < dim; i++) s.x[i] = E.q[ro + i] * E.s[so + ((i / G) | 0)]; }
  const cos = T.rope_cos.f, sin = T.rope_sin.f, sqrtHs = Math.sqrt(hs);
  for (let l = 0; l < c.n_layers; l++) {
    rmsnorm(s.xb, s.x, T.rms_att.f, l * dim, dim);
    quantAct(s, s.xb, dim, G);
    matmulQ(s, s.q, T[`l${l}.wq`], G); matmulQ(s, s.k, T[`l${l}.wk`], G); matmulQ(s, s.v, T[`l${l}.wv`], G);
    for (let i = 0; i < dim; i += 2) {
      const pi = (i % hs) >> 1, fc = cos[pos * half + pi], fs = sin[pos * half + pi];
      let a = s.q[i], b = s.q[i + 1]; s.q[i] = a * fc - b * fs; s.q[i + 1] = a * fs + b * fc;
      if (i < kvDim) { a = s.k[i]; b = s.k[i + 1]; s.k[i] = a * fc - b * fs; s.k[i + 1] = a * fs + b * fc; }
    }
    const lo = l * sl * kvDim; s.kc.set(s.k, lo + pos * kvDim); s.vc.set(s.v, lo + pos * kvDim);
    for (let h = 0; h < c.n_heads; h++) {
      const qo = h * hs, ko = ((h / kvMul) | 0) * hs;
      for (let t = 0; t <= pos; t++) {
        const kb = lo + t * kvDim + ko; let sc = 0;
        for (let i = 0; i < hs; i++) sc += s.q[qo + i] * s.kc[kb + i];
        s.att[t] = sc / sqrtHs;
      }
      softmax(s.att, pos + 1);
      for (let i = 0; i < hs; i++) s.xb[qo + i] = 0;
      for (let t = 0; t <= pos; t++) { const vb = lo + t * kvDim + ko, a = s.att[t]; for (let i = 0; i < hs; i++) s.xb[qo + i] += a * s.vc[vb + i]; }
    }
    quantAct(s, s.xb, dim, G); matmulQ(s, s.xb2, T[`l${l}.wo`], G);
    for (let i = 0; i < dim; i++) s.x[i] += s.xb2[i];
    rmsnorm(s.xb, s.x, T.rms_ffn.f, l * dim, dim);
    quantAct(s, s.xb, dim, G); matmulQ(s, s.hb, T[`l${l}.w1`], G); matmulQ(s, s.hb2, T[`l${l}.w3`], G);
    for (let i = 0; i < c.hidden_dim; i++) { const v = s.hb[i]; s.hb[i] = (v / (1 + dexp(-v))) * s.hb2[i]; }
    quantAct(s, s.hb, c.hidden_dim, G); matmulQ(s, s.xb, T[`l${l}.w2`], G);
    for (let i = 0; i < dim; i++) s.x[i] += s.xb[i];
  }
  rmsnorm(s.xb, s.x, T.rms_final.f, 0, dim);
  quantAct(s, s.xb, dim, G); matmulQ(s, s.logits, T.wcls || T.tok_emb, G);
  return s.logits;
}

// xorshift32 PRNG -> [0,1)
function rng(seed) { let x = (seed >>> 0) ^ 0x9e3779b9; if (x === 0) x = 0x2545f491; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return (x >>> 8) / 16777216; }; }
function argmax(v, n) { let bi = 0, b = v[0]; for (let i = 1; i < n; i++) if (v[i] > b) { b = v[i]; bi = i; } return bi; }

export function answerHash(modelSha256, prompt, seed, tokens) {
  return sha256(`${modelSha256}|${prompt}|${seed}|${tokens.join(',')}`);
}

export function generate(model, prompt, { maxTokens = 200, seed = 0, temperature = 0, onToken } = {}) {
  const c = model.config, s = makeState(model), rand = rng(seed);
  const inp = encode(model, prompt, true);
  const limit = Math.min(c.seq_len, inp.length + maxTokens);
  const outTokens = [], chunks = []; let tok = inp[0], pos = 0;
  while (pos < limit - 1) {
    const logits = forward(model, s, tok, pos);
    let next;
    if (pos < inp.length - 1) next = inp[pos + 1];
    else {
      if (!temperature) next = argmax(logits, c.vocab_size);
      else {
        for (let i = 0; i < c.vocab_size; i++) logits[i] /= temperature;
        softmax(logits, c.vocab_size);
        const r = rand(); let cdf = 0; next = c.vocab_size - 1;
        for (let i = 0; i < c.vocab_size; i++) { cdf += logits[i]; if (r < cdf) { next = i; break; } }
      }
      if (next === 1 || next === 2) break; // BOS/EOS ends the story
      outTokens.push(next);
      const b = tokenBytes(model, tok, next); chunks.push(b); if (onToken) onToken(next);
    }
    tok = next; pos++;
  }
  let n = 0; for (const b of chunks) n += b.length;
  const all = new Uint8Array(n); n = 0; for (const b of chunks) { all.set(b, n); n += b.length; }
  const text = model.tok.dec.decode(all);
  return { text, tokens: outTokens, promptTokens: inp, hash: answerHash(model.sha256, prompt, seed, outTokens), modelSha256: model.sha256 };
}
