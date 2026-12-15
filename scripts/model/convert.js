// Converts a llama2.c float32 checkpoint + tokenizer into the OCM1 Q8 format (see src/model/FORMAT.md).
import { readFile, writeFile } from 'node:fs/promises';
import { sha256 } from '../../src/model/sha256.js';
export const GROUP = 32;

function quantize(f32, rows, cols) {
  const gpr = Math.ceil(cols / GROUP);
  const q = new Int8Array(rows * cols), s = new Float32Array(rows * gpr);
  for (let r = 0; r < rows; r++) for (let g = 0; g < gpr; g++) {
    const a = r * cols + g * GROUP, b = Math.min(a + GROUP, r * cols + cols);
    let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(f32[i]));
    const sc = Math.fround(m / 127); s[r * gpr + g] = sc;
    for (let i = a; i < b; i++) q[i] = sc === 0 ? 0 : Math.max(-127, Math.min(127, Math.round(f32[i] / sc)));
  }
  return { q, s };
}

export function convert(ckpt, tok, { level, name }) {
  const dv = new DataView(ckpt.buffer, ckpt.byteOffset, ckpt.byteLength);
  const c = []; for (let i = 0; i < 7; i++) c.push(dv.getInt32(i * 4, true));
  let [dim, hidden_dim, n_layers, n_heads, n_kv_heads, vocab_size, seq_len] = c;
  const shared = vocab_size > 0; vocab_size = Math.abs(vocab_size);
  const f = new Float32Array(ckpt.buffer.slice(ckpt.byteOffset + 28, ckpt.byteOffset + ckpt.byteLength));
  const hs = dim / n_heads, kv_dim = n_kv_heads * hs;
  let p = 0; const take = (n) => { const v = f.subarray(p, p + n); p += n; return v; };
  const T = {};
  T.tok_emb = [take(vocab_size * dim), vocab_size, dim, 'q8'];
  T.rms_att = [take(n_layers * dim), n_layers, dim, 'f32'];
  const wq = take(n_layers * dim * dim), wk = take(n_layers * kv_dim * dim), wv = take(n_layers * kv_dim * dim), wo = take(n_layers * dim * dim);
  T.rms_ffn = [take(n_layers * dim), n_layers, dim, 'f32'];
  const w1 = take(n_layers * hidden_dim * dim), w2 = take(n_layers * dim * hidden_dim), w3 = take(n_layers * hidden_dim * dim);
  T.rms_final = [take(dim), 1, dim, 'f32'];
  p += seq_len * hs; // skip llama2.c freq_cis_real + freq_cis_imag (2 x seq_len*hs/2); our own RoPE tables are stored below
  for (let l = 0; l < n_layers; l++) {
    T[`l${l}.wq`] = [wq.subarray(l * dim * dim, (l + 1) * dim * dim), dim, dim, 'q8'];
    T[`l${l}.wk`] = [wk.subarray(l * kv_dim * dim, (l + 1) * kv_dim * dim), kv_dim, dim, 'q8'];
    T[`l${l}.wv`] = [wv.subarray(l * kv_dim * dim, (l + 1) * kv_dim * dim), kv_dim, dim, 'q8'];
    T[`l${l}.wo`] = [wo.subarray(l * dim * dim, (l + 1) * dim * dim), dim, dim, 'q8'];
    T[`l${l}.w1`] = [w1.subarray(l * hidden_dim * dim, (l + 1) * hidden_dim * dim), hidden_dim, dim, 'q8'];
    T[`l${l}.w2`] = [w2.subarray(l * dim * hidden_dim, (l + 1) * dim * hidden_dim), dim, hidden_dim, 'q8'];
    T[`l${l}.w3`] = [w3.subarray(l * hidden_dim * dim, (l + 1) * hidden_dim * dim), hidden_dim, dim, 'q8'];
  }
  if (!shared) T.wcls = [take(vocab_size * dim), vocab_size, dim, 'q8'];
  // RoPE tables computed once here (Math.cos/sin are not cross-engine deterministic, so they ship in the file)
  const half = hs / 2, cos = new Float32Array(seq_len * half), sin = new Float32Array(seq_len * half);
  for (let pos = 0; pos < seq_len; pos++) for (let i = 0; i < half; i++) {
    const fr = 1 / Math.pow(10000, (2 * i) / hs), v = pos * fr;
    cos[pos * half + i] = Math.cos(v); sin[pos * half + i] = Math.sin(v);
  }
  T.rope_cos = [cos, seq_len, half, 'f32']; T.rope_sin = [sin, seq_len, half, 'f32'];

  const parts = []; let off = 0; const tensors = {};
  const push = (u8) => { const pad = (4 - (off % 4)) % 4; if (pad) { parts.push(new Uint8Array(pad)); off += pad; } const o = off; parts.push(u8); off += u8.length; return o; };
  for (const [k, [data, rows, cols, type]] of Object.entries(T)) {
    if (type === 'q8') {
      const { q, s } = quantize(data, rows, cols);
      const qo = push(new Uint8Array(q.buffer)); const so = push(new Uint8Array(s.buffer));
      tensors[k] = { type, rows, cols, offset: qo, scalesOffset: so };
    } else {
      const c2 = new Float32Array(data); tensors[k] = { type, rows, cols, offset: push(new Uint8Array(c2.buffer)) };
    }
  }
  const tokOffset = push(tok);
  const header = { format: 'OCM1', level, name, group: GROUP,
    config: { dim, hidden_dim, n_layers, n_heads, n_kv_heads, vocab_size, seq_len, shared_classifier: shared },
    tokenizer: { offset: tokOffset, length: tok.length }, tensors, dataLength: off };
  let hj = new TextEncoder().encode(JSON.stringify(header));
  const hpad = (4 - ((8 + hj.length) % 4)) % 4;
  const hb = new Uint8Array(hj.length + hpad).fill(0x20); hb.set(hj);
  const out = new Uint8Array(8 + hb.length + off);
  out.set([0x4f, 0x43, 0x4d, 0x31]); new DataView(out.buffer).setUint32(4, hb.length, true);
  out.set(hb, 8); let o = 8 + hb.length; for (const pt of parts) { out.set(pt, o); o += pt.length; }
  return out;
}

export async function convertFile(ckptPath, tokPath, outPath, meta) {
  const out = convert(new Uint8Array(await readFile(ckptPath)), new Uint8Array(await readFile(tokPath)), meta);
  await writeFile(outPath, out);
  return { bytes: out.length, sha256: sha256(out) };
}
