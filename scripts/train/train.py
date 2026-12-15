"""Trains one Molt version from scratch on an exported corpus (CPU is fine).

  python scripts/train/train.py --corpus data/train/corpus.txt --out data/train/v1 \
      --vocab 2048 --dim 128 --layers 4 --heads 4 --seq 256 --minutes 20

Writes to --out: tokenizer.model (sentencepiece), tokenizer.bin (engine format), model.bin
(float32 checkpoint for scripts/model/convert.js) and train.json (numbers for versions.json).
The corpus is plain text, documents separated by the \x1e character.
"""
import argparse
import json
import math
import os
import struct
import time

import numpy as np
import sentencepiece as spm
import torch

from model import Config, Transformer

DOC_SEP = '\x1e'


def train_tokenizer(corpus, out_dir, vocab):
    lines_path = os.path.join(out_dir, 'tokenizer-input.txt')
    with open(corpus, encoding='utf-8') as f, open(lines_path, 'w', encoding='utf-8') as g:
        for line in f.read().replace(DOC_SEP, '\n').split('\n'):
            line = line.strip()
            if line:
                g.write(line + '\n')
    prefix = os.path.join(out_dir, 'tokenizer')
    spm.SentencePieceTrainer.train(
        input=lines_path, model_prefix=prefix, model_type='bpe', vocab_size=vocab,
        byte_fallback=True, character_coverage=0.9995, normalization_rule_name='identity',
        split_digits=True, allow_whitespace_only_pieces=True, max_sentence_length=16384,
        input_sentence_size=2_000_000, shuffle_input_sentence=True, num_threads=os.cpu_count() or 2,
        unk_id=0, bos_id=1, eos_id=2, pad_id=-1, minloglevel=2, seed_sentencepiece_size=200_000)
    os.remove(lines_path)
    return spm.SentencePieceProcessor(model_file=prefix + '.model')


def export_tokenizer_bin(sp, path):
    """Engine tokenizer layout: i32 max_len, then per token f32 score, i32 len, bytes."""
    toks, scores = [], []
    for i in range(sp.vocab_size()):
        t = sp.id_to_piece(i)
        if i == sp.bos_id():
            t = '\n<s>\n'
        elif i == sp.eos_id():
            t = '\n</s>\n'
        toks.append(t.replace('▁', ' ').encode('utf-8'))
        scores.append(sp.get_score(i))
    with open(path, 'wb') as f:
        f.write(struct.pack('I', max(len(t) for t in toks)))
        for b, s in zip(toks, scores):
            f.write(struct.pack('fI', s, len(b)))
            f.write(b)


def tokenize(sp, corpus):
    nl = sp.piece_to_id('<0x0A>')
    ids, docs = [], 0
    with open(corpus, encoding='utf-8') as f:
        text = f.read()
    for doc in text.split(DOC_SEP):
        lines = [l for l in doc.split('\n') if l.strip()]
        if not lines:
            continue
        docs += 1
        ids.append(sp.bos_id())
        for j, enc in enumerate(sp.encode(lines)):
            if j:
                ids.append(nl)
            ids.extend(enc)
    return np.array(ids, dtype=np.uint16), docs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--corpus', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--vocab', type=int, default=2048)
    ap.add_argument('--dim', type=int, default=128)
    ap.add_argument('--layers', type=int, default=4)
    ap.add_argument('--heads', type=int, default=4)
    ap.add_argument('--kv-heads', type=int, default=0)
    ap.add_argument('--seq', type=int, default=256)
    ap.add_argument('--batch', type=int, default=32)
    ap.add_argument('--lr', type=float, default=2e-3)
    ap.add_argument('--minutes', type=float, default=20)
    ap.add_argument('--max-steps', type=int, default=0)
    ap.add_argument('--seed', type=int, default=1337)
    ap.add_argument('--threads', type=int, default=os.cpu_count() or 2)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    torch.manual_seed(a.seed)
    np.random.seed(a.seed)
    torch.set_num_threads(a.threads)

    t0 = time.time()
    sp = train_tokenizer(a.corpus, a.out, a.vocab)
    export_tokenizer_bin(sp, os.path.join(a.out, 'tokenizer.bin'))
    data, docs = tokenize(sp, a.corpus)
    print(f'tokenizer ready: vocab {sp.vocab_size()}, dataset {len(data):,} tokens in {docs:,} pages ({time.time() - t0:.0f}s)', flush=True)

    n_val = max(a.seq * 64, len(data) // 50)
    train_ids = torch.from_numpy(data[:-n_val].astype(np.int64))
    val_ids = torch.from_numpy(data[-n_val:].astype(np.int64))

    c = Config(dim=a.dim, n_layers=a.layers, n_heads=a.heads, n_kv_heads=a.kv_heads or a.heads, vocab_size=sp.vocab_size(), seq_len=a.seq)
    model = Transformer(c)
    print(f'model: {model.n_params():,} params, dim {c.dim}, hidden {c.hidden_dim}, layers {c.n_layers}, heads {c.n_heads}', flush=True)

    def batch(src, bs):
        ix = torch.randint(len(src) - a.seq - 1, (bs,))
        x = torch.stack([src[i:i + a.seq] for i in ix])
        y = torch.stack([src[i + 1:i + 1 + a.seq] for i in ix])
        return x, y

    @torch.no_grad()
    def val_loss(iters=20):
        model.eval()
        g = torch.Generator().manual_seed(0)
        losses = []
        for _ in range(iters):
            ix = torch.randint(len(val_ids) - a.seq - 1, (a.batch,), generator=g)
            x = torch.stack([val_ids[i:i + a.seq] for i in ix])
            y = torch.stack([val_ids[i + 1:i + 1 + a.seq] for i in ix])
            losses.append(model(x, y)[1].item())
        model.train()
        return sum(losses) / len(losses)

    decay = [p for n, p in model.named_parameters() if p.dim() >= 2]
    no_decay = [p for n, p in model.named_parameters() if p.dim() < 2]
    opt = torch.optim.AdamW([{'params': decay, 'weight_decay': 0.1}, {'params': no_decay, 'weight_decay': 0.0}], lr=a.lr, betas=(0.9, 0.95))

    budget = a.minutes * 60
    total, warm = a.max_steps or 10_000_000, 100
    start, step, seen = time.time(), 0, 0
    while step < total:
        if step == 30 and not a.max_steps:  # size the schedule to the time budget
            per = (time.time() - start) / 30
            total = max(60, int(budget / per))
            print(f'{per:.2f}s per step, planning {total} steps', flush=True)
        lr = a.lr * (step + 1) / warm if step < warm else a.lr * (0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * min(1.0, (step - warm) / max(1, total - warm)))))
        for g in opt.param_groups:
            g['lr'] = lr
        x, y = batch(train_ids, a.batch)
        _, loss = model(x, y)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        step += 1
        seen += x.numel()
        if step % 50 == 0 or step == total:
            print(f'step {step}/{total} loss {loss.item():.3f} lr {lr:.2e} {time.time() - start:.0f}s', flush=True)
        if step % 500 == 0:
            print(f'  val loss {val_loss():.3f}', flush=True)

    vl = val_loss(40)
    print(f'done: val loss {vl:.3f}, {seen:,} tokens trained', flush=True)
    model.export_checkpoint(os.path.join(a.out, 'model.bin'))
    meta = {'params': model.n_params(), 'dim': c.dim, 'hidden_dim': c.hidden_dim, 'layers': c.n_layers, 'heads': c.n_heads, 'kv_heads': c.n_kv_heads,
            'vocab': c.vocab_size, 'seq_len': c.seq_len, 'tokensTrained': seen, 'datasetTokens': int(len(data)), 'pages': docs, 'steps': step,
            'valLoss': round(vl, 4), 'seconds': round(time.time() - t0)}
    with open(os.path.join(a.out, 'train.json'), 'w') as f:
        json.dump(meta, f, indent=2)
    print(json.dumps(meta), flush=True)


if __name__ == '__main__':
    main()
