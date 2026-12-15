# OCM1 model format (on-chain model, Q8)

One file per level, e.g. `models/level1-stories260K.ocm`. All integers little endian.

```
offset 0   4 bytes   magic "OCM1"
offset 4   u32       H = header length (JSON, UTF-8, space padded so 8+H is a multiple of 4)
offset 8   H bytes   JSON header
offset 8+H ...       data section; every offset in the header is relative to here, 4-byte aligned
```

Header:
```json
{ "format":"OCM1", "level":1, "name":"stories260K", "group":32,
  "config":{ "dim","hidden_dim","n_layers","n_heads","n_kv_heads","vocab_size","seq_len","shared_classifier" },
  "tokenizer":{ "offset","length" },
  "tensors":{ "<name>":{ "type":"q8"|"f32", "rows","cols","offset", "scalesOffset" (q8 only) } },
  "dataLength": N }
```

Tensors (llama2.c layout, row-major, matmul is `out[r] = sum_c W[r][c] * x[c]`):
`tok_emb` (q8, vocab x dim, also the classifier when shared), `rms_att` / `rms_ffn` (f32, n_layers x dim),
`rms_final` (f32, 1 x dim), per layer `l{i}.wq wk wv wo w1 w2 w3` (q8), optional `wcls` (q8),
`rope_cos` / `rope_sin` (f32, seq_len x head_size/2, precomputed at conversion so no engine calls Math.cos/sin).

q8 tensor: `int8[rows*cols]` at `offset`, then `float32[rows*ceil(cols/group)]` scales at `scalesOffset`.
Each row is split into groups of 32 columns (last group may be shorter); `w = q * scale`, `scale = maxabs/127`.

Tokenizer: the llama2.c `tokenizer.bin` bytes verbatim (`i32 max_len`, then per token `f32 score, i32 len, bytes`).

## Determinism rules (engine.js)
- Activations are quantized to int8 per 32-group (`scale = maxabs/127`, `Math.round`) and multiplied by int8 weights as exact integer sums; group sums are scaled and accumulated in float64 in fixed order.
- Only IEEE-exact ops are used: `+ - * /`, `Math.sqrt`, `Math.round`. `exp` is our own range-reduced degree-13 polynomial (`dexp`). RoPE comes from the shipped tables.
- Greedy decode when `temperature=0` (ties pick the lowest id). Sampling uses xorshift32 seeded with `seed`.
- Generation stops at BOS/EOS, `maxTokens`, or `seq_len`. `text` is the continuation only (prompt not repeated).

## Answer hash
`hash = sha256_hex(utf8(modelSha256 + "|" + prompt + "|" + seed + "|" + tokens.join(",")))`
where `modelSha256` is the sha256 of the whole .ocm file and `tokens` are the generated token ids.

## On-chain storage (src/chain/weights)
SPL Record program `recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5`. Record account = `[u8 version=1][32 authority][payload]`.
The .ocm bytes are split across record accounts of at most 10 MiB - 33 bytes, each at
`createWithSeed(payer, "ocm<level>-<sha256[0..16]>-<i>", recordProgram)`. Written in 900-byte `Write` txs.
Manifest record at seed `ocm<level>-<sha256[0..16]>-m`: payload = `u32 len` + JSON
`{format:"OCM-MANIFEST-1", level, name, params, totalBytes, sha256, accounts:[{address,length}]}`. The manifest is written last.
