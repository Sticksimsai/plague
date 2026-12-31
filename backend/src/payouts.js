// Works out and sends a round's prizes from the prize wallet. Used by the server (AUTO_PAYOUT=1)
// and by scripts/payout.js. A round is never paid twice.
import fs from 'node:fs';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { epochOf } from './config.js';
import { computeEpoch } from './graph.js';

export function epochById(cfg, id) {
  const len = cfg.epochHours * 3600;
  return { id, start: cfg.epochStart + id * len, end: cfg.epochStart + (id + 1) * len };
}
export const alreadyPaid = (db, id) => !!db.prepare(`SELECT 1 FROM payouts WHERE epoch=? AND status='sent'`).get(id);

export async function planEpoch(db, cfg, id, { conn } = {}) {
  const epoch = epochById(cfg, id);
  conn ||= new Connection(cfg.rpcUrl, 'confirmed');
  const balance = await conn.getBalance(new PublicKey(cfg.prizeWallet));
  let pot = Math.max(0, balance - Math.round(cfg.prizeReserveSol * LAMPORTS_PER_SOL));
  if (cfg.maxPayoutSol > 0) pot = Math.min(pot, Math.round(cfg.maxPayoutSol * LAMPORTS_PER_SOL));

  const r = computeEpoch(db, cfg, epoch), rows = r.rows, plan = [], skipped = [];
  const oldEnough = (row) => row.infected_at <= epoch.end - cfg.minWinnerAgeMin * 60;
  const top = r.leaders[0];
  if (top !== undefined) {
    const row = rows[top];
    if (r.score[top] < cfg.minWinnerScore) skipped.push(`super-spreader ${row.address}: score ${r.score[top]} is below ${cfg.minWinnerScore}`);
    else if (!oldEnough(row)) skipped.push(`super-spreader ${row.address}: infected less than ${cfg.minWinnerAgeMin} min before the round ended`);
    else plan.push({ category: 'super-spreader', address: row.address, lamports: Math.floor(pot * cfg.split.spreader), note: `score ${r.score[top]}` });
  }
  if (r.deepest >= 0) {
    const row = rows[r.deepest];
    if (!oldEnough(row)) skipped.push(`deepest-strain ${row.address}: infected less than ${cfg.minWinnerAgeMin} min before the round ended`);
    else plan.push({ category: 'deepest-strain', address: row.address, lamports: Math.floor(pot * cfg.split.deepest), note: `gen ${row.gen}` });
  }
  const totalBurn = r.cure.reduce((s, c) => s + c.burned, 0);
  for (const c of r.cure) plan.push({ category: 'cure-fund', address: c.address, lamports: Math.floor(pot * cfg.split.cure * (c.burned / totalBurn)), note: `burned ${Math.round(c.burned)}` });
  // 0.001 SOL minimum so a transfer to an empty account still covers rent
  const payable = plan.filter((p) => p.lamports >= 1_000_000 && p.address !== cfg.prizeWallet);
  return { epoch, balance, pot, payable, skipped };
}

export function loadPayer(cfg) {
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(cfg.prizeKeypairPath, 'utf8'))));
  if (kp.publicKey.toBase58() !== cfg.prizeWallet) throw new Error('PRIZE_KEYPAIR does not match PRIZE_WALLET');
  return kp;
}

export async function sendPayouts(db, cfg, plan, { conn, payer, log = console } = {}) {
  conn ||= new Connection(cfg.rpcUrl, 'confirmed');
  payer ||= loadPayer(cfg);
  const ins = db.prepare(`INSERT INTO payouts(epoch,category,address,lamports,sig,status,created_at) VALUES(?,?,?,?,?,?,?)`);
  let sent = 0;
  for (let i = 0; i < plan.payable.length; i += 10) {
    const chunk = plan.payable.slice(i, i + 10);
    const tx = new Transaction();
    if (cfg.priorityMicroLamports > 0) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priorityMicroLamports }));
    for (const p of chunk) tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new PublicKey(p.address), lamports: p.lamports }));
    const t = Math.floor(Date.now() / 1000);
    try {
      const sig = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: 'confirmed' });
      for (const p of chunk) ins.run(plan.epoch.id, p.category, p.address, p.lamports, sig, 'sent', t);
      sent += chunk.length; log.info?.(`[payout] round ${plan.epoch.id}: sent ${sig}`);
    } catch (e) {
      for (const p of chunk) ins.run(plan.epoch.id, p.category, p.address, p.lamports, null, 'failed', t);
      log.error?.(`[payout] round ${plan.epoch.id}: chunk failed: ${e.message}`);
    }
  }
  return sent;
}

// Server job: pays the round that just ended, once. Retries a failed round up to 3 times.
export function makePayoutJob({ db, cfg, kv, onChange, log = console }) {
  return async function run() {
    const id = epochOf(Math.floor(Date.now() / 1000)).id - 1;
    if (id < 0 || alreadyPaid(db, id)) return;
    const state = kv.get(`payout:${id}`, { tries: 0 });
    if (state.done || state.tries >= 3) return;
    // Only pay a round once every transaction up to its end has been counted, so nobody is paid on partial data.
    const synced = kv.get('synced_through', 0), end = epochById(cfg, id).end;
    if (synced < end) { if (!state.waiting) { kv.set(`payout:${id}`, { ...state, waiting: true }); log.warn?.(`[payout] round ${id}: waiting, indexer is ${Math.round((end - synced) / 60)} min behind the end of the round`); } return; }
    try {
      const plan = await planEpoch(db, cfg, id);
      for (const s of plan.skipped) log.warn?.(`[payout] round ${id}: skipped ${s}`);
      if (!plan.payable.length) { kv.set(`payout:${id}`, { done: true, note: 'nothing to pay' }); log.info?.(`[payout] round ${id}: nothing to pay`); return; }
      const sent = await sendPayouts(db, cfg, plan, { log });
      kv.set(`payout:${id}`, sent === plan.payable.length ? { done: true } : { tries: state.tries + 1 });
      onChange?.();
    } catch (e) {
      kv.set(`payout:${id}`, { tries: state.tries + 1 });
      log.error?.(`[payout] round ${id}:`, e.message);
    }
  };
}
