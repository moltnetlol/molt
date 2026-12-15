import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { RECORD_PROGRAM_ID } from '../chain/weights/index.js';

const FEE = 5000;

// Record program CloseAccount (tag 3): record, authority (signer), receiver.
export function closeRecordIx(record, authority, receiver) {
  return new TransactionInstruction({
    programId: RECORD_PROGRAM_ID,
    keys: [
      { pubkey: record, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([3]),
  });
}

async function send(connection, payer, ixs) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  const sig = await connection.sendTransaction(tx, { maxRetries: 5 });
  await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  return sig;
}

// Every record account the app ever wrote: finished versions plus any half done upload.
async function recordAccounts(c) {
  const out = new Set();
  for await (const v of c.versions.find()) {
    if (v.manifestAddress) out.add(String(v.manifestAddress));
    for (const a of v.accounts || []) out.add(String(a));
  }
  for await (const u of c.uploads.find()) {
    const s = u.resumeState || {};
    for (const a of Object.values(s.accounts || {})) if (a?.address || typeof a === 'string') out.add(String(a.address || a));
    if (s.manifestAddress) out.add(String(s.manifestAddress));
  }
  return [...out];
}

// Closes every model account the uploader owns and sends all SOL from the uploader and jar wallets to `to`.
// Safe to run again: closed accounts and empty wallets are skipped.
export async function windDown({ connection, c, wallets, to, log }) {
  const dest = new PublicKey(to);
  const up = wallets.uploader;
  log(`Wind down: sending everything to ${dest.toBase58()}`);

  for (const a of await recordAccounts(c)) {
    const addr = new PublicKey(a);
    const info = await connection.getAccountInfo(addr, 'confirmed');
    if (!info) { log(`Wind down: ${a} already closed`); continue; }
    if (!info.owner.equals(RECORD_PROGRAM_ID)) { log(`Wind down: ${a} is not a record account, skipped`); continue; }
    const auth = new PublicKey(info.data.subarray(1, 33));
    if (!auth.equals(up.publicKey)) { log(`Wind down: ${a} has another authority, skipped`); continue; }
    const sig = await send(connection, up, [closeRecordIx(addr, up.publicKey, up.publicKey)]);
    log(`Wind down: closed ${a}, got back ${(info.lamports / 1e9).toFixed(6)} SOL (${sig})`);
  }

  for (const [role, kp] of [['uploader', up], ['jar', wallets.jar]]) {
    // a node can still show the balance from before the closes, so read it fresh and retry
    for (let tries = 1; ; tries++) {
      await new Promise((r) => setTimeout(r, 3000));
      const bal = await connection.getBalance(kp.publicKey, 'finalized');
      if (bal <= FEE) { log(`Wind down: ${role} wallet is empty`); break; }
      try {
        const sig = await send(connection, kp, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: dest, lamports: bal - FEE })]);
        log(`Wind down: sent ${((bal - FEE) / 1e9).toFixed(6)} SOL from ${role} wallet to ${dest.toBase58()} (${sig})`);
        break;
      } catch (e) {
        if (tries >= 10) throw e;
        log(`Wind down: ${role} send try ${tries} failed (${e.message}), trying again`);
      }
    }
  }
  log('Wind down: done');
}
