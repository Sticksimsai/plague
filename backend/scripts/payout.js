// Pays out a round's prizes from the prize wallet. With AUTO_PAYOUT=1 the server does this by itself.
//
//   node scripts/payout.js                 preview for the round that just ended
//   node scripts/payout.js --epoch 12      preview for a specific round
//   node scripts/payout.js --execute       actually send SOL
//
// Safe to re-run: a round that already has sent payouts is refused.
import { cfg, epochOf } from '../src/config.js';
import { openDb } from '../src/db.js';
import { planEpoch, sendPayouts, alreadyPaid, epochById } from '../src/payouts.js';

const args = process.argv.slice(2);
const execute = args.includes('--execute');
const ei = args.indexOf('--epoch');
const id = ei >= 0 ? Number(args[ei + 1]) : epochOf(Math.floor(Date.now() / 1000)).id - 1;
const epoch = epochById(cfg, id);
if (epoch.end > Date.now() / 1000) { console.error(`Round ${id} has not ended yet (ends ${new Date(epoch.end * 1000).toISOString()}).`); process.exit(1); }
if (!cfg.prizeWallet) { console.error('Set PRIZE_WALLET first.'); process.exit(1); }
const db = openDb(cfg);
if (alreadyPaid(db, id)) { console.error(`Round ${id} was already paid. See /api/payouts.`); process.exit(1); }

const plan = await planEpoch(db, cfg, id);
console.log(`Round ${id}: ${new Date(epoch.start * 1000).toISOString()} → ${new Date(epoch.end * 1000).toISOString()}`);
console.log(`Prize wallet ${cfg.prizeWallet}: ${(plan.balance / 1e9).toFixed(4)} SOL, paying out ${(plan.pot / 1e9).toFixed(4)} SOL\n`);
for (const s of plan.skipped) console.log('skipped:', s);
console.table(plan.payable.map((p) => ({ ...p, sol: (p.lamports / 1e9).toFixed(4) })));
if (!plan.payable.length) { console.log('Nothing to pay.'); process.exit(0); }
if (!execute) { console.log('\nPreview only. Re-run with --execute to send.'); process.exit(0); }
const sent = await sendPayouts(db, cfg, plan);
console.log(`Sent ${sent} of ${plan.payable.length} payouts.`);
