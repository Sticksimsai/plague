// Moves $PLAGUE's pump.fun creator fees into the prize wallet.
//
// Two setups work:
//  1. Creator collects directly: FEE_CLAIM_KEYPAIR is the coin creator's key (the dev wallet). The server
//     collects as the creator and, in the same transaction, sends exactly what it collected to PRIZE_WALLET.
//     If the creator is the prize wallet itself, nothing needs forwarding.
//  2. Fee sharing: the creator set up pump.fun fee sharing paying PRIZE_WALLET (scripts/pump-fee-share.js).
//     Distributing is open to anyone, so the server only needs a key that pays the network fee.
//
// Uses the official pump.fun SDK (@pump-fun/pump-sdk) for every account and instruction.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey, Transaction, SystemProgram, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';

const require = createRequire(import.meta.url);
const NATIVE_MINT = 'So11111111111111111111111111111111111111112';

export function loadKeypair(path) {
  if (!path || !fs.existsSync(path)) throw new Error(`Keypair file not found: ${path}. Put the JSON keypair there (see README).`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
}

const lamportsToSol = (bn) => Number(bn?.toString?.() ?? 0) / 1e9;

export async function claimFees(cfg, { execute = false, log = console, signer, conn, sdk, send } = {}) {
  conn ||= new Connection(cfg.rpcUrl, 'confirmed');
  signer ||= loadKeypair(cfg.feeClaimKeypair);
  sdk ||= require('@pump-fun/pump-sdk');
  send ||= (tx) => {
    if (cfg.priorityMicroLamports > 0) tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priorityMicroLamports }));
    return sendAndConfirmTransaction(conn, tx, [signer], { commitment: 'confirmed' });
  };
  const payer = signer.publicKey;
  const prize = new PublicKey(cfg.prizeWallet || payer.toBase58());
  const mint = new PublicKey(cfg.mint);
  const online = new sdk.OnlinePumpSdk(conn);
  const out = (r) => { log.info?.(`[fees] ${r.mode || 'pump.fun'}: ${r.status}${r.quote != null ? ` ${r.quote.toFixed(4)} SOL` : ''}${r.note ? ' - ' + r.note : ''}${r.sig ? ' ' + r.sig : ''}`); return [r]; };

  let bc;
  try { bc = await online.fetchBondingCurve(mint); }
  catch (e) { return out({ source: 'pump.fun', status: 'none', note: `Coin not found on pump.fun yet (${e.message})` }); }
  const quoteMint = sdk.normalizeQuoteMint(bc.quoteMint);
  if (quoteMint.toBase58() !== NATIVE_MINT) return out({ source: 'pump.fun', status: 'skipped', note: 'Coin is not quoted in SOL; only SOL coins are supported' });
  const venue = bc.complete ? 'PumpSwap' : 'bonding curve';
  const sharingPda = sdk.feeSharingConfigPda(mint);
  const base = { source: 'pump.fun', pool: venue, quoteSymbol: 'SOL', base: 0 };

  try {
    /* ---- 1. fee sharing ---- */
    if (bc.creator.equals(sharingPda)) {
      const info = await conn.getAccountInfo(sharingPda);
      const config = info ? sdk.PUMP_SDK.decodeSharingConfig(info) : null;
      const mine = config?.shareholders?.find((s) => s.address.equals(prize));
      if (!mine) return out({ ...base, mode: 'fee sharing', status: 'skipped', note: 'Fee sharing is set up but does not pay the prize wallet' });
      const m = await online.getMinimumDistributableFee(mint, payer, { payer });
      const total = lamportsToSol(m.distributableFees), share = total * mine.shareBps / 10000;
      const r = { ...base, mode: 'fee sharing', quote: share, note: mine.shareBps < 10000 ? `prize wallet gets ${mine.shareBps / 100}%` : undefined };
      if (!m.canDistribute || share < cfg.minClaimQuote) return out({ ...r, status: 'below minimum' });
      if (!execute) return out({ ...r, status: 'ready' });
      const built = await online.buildDistributeCreatorFeesInstructions(mint, { payer });
      return out({ ...r, status: 'claimed', sig: await send(new Transaction().add(...built.instructions)) });
    }

    /* ---- 2. the claim key is the creator (dev wallet, or the prize wallet itself) ---- */
    if (bc.creator.equals(payer)) {
      const vaultLamports = BigInt((await online.getCreatorVaultBalanceBothPrograms(payer)).toString());
      const bucketLamports = BigInt(bc.creatorFee?.toString?.() ?? '0');
      const total = vaultLamports + bucketLamports;
      const forward = !prize.equals(payer);
      const r = { ...base, mode: forward ? 'dev collect → prize' : 'creator', quote: Number(total) / 1e9 };
      if (r.quote < cfg.minClaimQuote) return out({ ...r, status: 'below minimum' });
      if (!execute) return out({ ...r, status: 'ready' });
      const ixs = [];
      if (bucketLamports > 0n) ixs.push(await sdk.PUMP_SDK.sweepCreatorFeeInstruction({ payer, mint, creator: payer, quoteMint }));
      ixs.push(...await online.collectCoinCreatorFeeInstructions(payer, payer));
      // Same transaction: if the collect brings in less than expected, the whole thing fails and nothing moves.
      if (forward) ixs.push(SystemProgram.transfer({ fromPubkey: payer, toPubkey: prize, lamports: total }));
      return out({ ...r, status: 'claimed', sig: await send(new Transaction().add(...ixs)) });
    }

    return out({ ...base, status: 'skipped', note: `Creator is ${bc.creator.toBase58()}, but the claim key is ${payer.toBase58()}. Set FEE_CLAIM_KEYPAIR to the creator's key, or set up fee sharing to the prize wallet` });
  } catch (e) {
    return out({ ...base, status: 'error', note: e.message });
  }
}
