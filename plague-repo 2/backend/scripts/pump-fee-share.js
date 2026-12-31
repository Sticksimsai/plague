// One-time, run on YOUR computer (not the server) with the coin creator's key, after launch:
// sets up pump.fun creator fee sharing so 100% of creator fees go to PRIZE_WALLET. The server can then
// distribute them to the prize wallet without ever holding the creator key.
//
//   DEV_KEYPAIR=~/dev-keypair.json node scripts/pump-fee-share.js            preview
//   DEV_KEYPAIR=~/dev-keypair.json node scripts/pump-fee-share.js --execute  do it
//
// WARNING: pump.fun locks fee sharing after it is first set. Check PRIZE_WALLET before using --execute.
import { createRequire } from 'node:module';
import { Connection, PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { cfg } from '../src/config.js';
import { loadKeypair } from '../src/fees.js';

const require = createRequire(import.meta.url);
const sdk = require('@pump-fun/pump-sdk');
const execute = process.argv.includes('--execute');
const dev = loadKeypair(process.env.DEV_KEYPAIR);
if (!cfg.prizeWallet) { console.error('Set PRIZE_WALLET in .env first.'); process.exit(1); }
const conn = new Connection(cfg.rpcUrl, 'confirmed');
const online = new sdk.OnlinePumpSdk(conn);
const mint = new PublicKey(cfg.mint), prize = new PublicKey(cfg.prizeWallet), sharingPda = sdk.feeSharingConfigPda(mint);
const send = (ixs) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [dev], { commitment: 'confirmed' });
const sweepIf = async (bc, creator) => (Number(bc.creatorFee?.toString?.() ?? 0) > 0 ? [await sdk.PUMP_SDK.sweepCreatorFeeInstruction({ payer: dev.publicKey, mint, creator, quoteMint: sdk.normalizeQuoteMint(bc.quoteMint) })] : []);

let bc = await online.fetchBondingCurve(mint);
console.log(`Coin:          ${mint.toBase58()} (${bc.complete ? 'graduated to PumpSwap' : 'on the bonding curve'})`);
console.log(`Creator:       ${bc.creator.toBase58()}`);
console.log(`Prize wallet:  ${prize.toBase58()}  ← will receive 100% of creator fees\n`);
if (sdk.normalizeQuoteMint(bc.quoteMint).toBase58() !== 'So11111111111111111111111111111111111111112') { console.error('Only SOL-quoted coins are supported.'); process.exit(1); }

const readConfig = async () => { const i = await conn.getAccountInfo(sharingPda); return i ? sdk.PUMP_SDK.decodeSharingConfig(i) : null; };
let config = bc.creator.equals(sharingPda) ? await readConfig() : null;
if (config) {
  const shares = config.shareholders.map((s) => `${s.address.toBase58()} ${s.shareBps / 100}%`).join(', ');
  console.log(`Fee sharing already set up: ${shares}`);
  if (config.shareholders.length === 1 && config.shareholders[0].address.equals(prize)) { console.log('Done: the prize wallet already gets 100%.'); process.exit(0); }
  if (!sdk.isSharingConfigEditable({ sharingConfig: config })) { console.error('Fee sharing is locked and does not pay 100% to the prize wallet. It cannot be changed.'); process.exit(1); }
} else if (!bc.creator.equals(dev.publicKey)) { console.error('DEV_KEYPAIR is not the coin creator.'); process.exit(1); }

console.log('Plan:');
if (!config) console.log('  1. Create the fee-sharing config (sweeping any pending creator fees to you first)');
console.log(`  ${config ? 1 : 2}. Set shareholders to: prize wallet 100%  (locked after this)`);
if (!execute) { console.log('\nPreview only. Re-run with --execute.'); process.exit(0); }

if (!config) {
  const pool = bc.complete ? sdk.canonicalPumpPoolPda(mint) : null;
  console.log('create:', await send([...await sweepIf(bc, dev.publicKey), await sdk.PUMP_SDK.createFeeSharingConfig({ creator: dev.publicKey, mint, pool })]));
  bc = await online.fetchBondingCurve(mint); config = await readConfig();
}
const update = await sdk.PUMP_SDK.updateFeeShares({
  authority: dev.publicKey, mint,
  currentShareholders: config.shareholders.map((s) => s.address),
  newShareholders: [{ address: prize, shareBps: 10000 }],
  bondingCurveComplete: bc.complete,
});
console.log('shares:', await send([...await sweepIf(bc, sharingPda), update]));
console.log('\nDone. The server will now move creator fees to the prize wallet on its schedule.');
