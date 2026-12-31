// pump.fun fee logic tests with a stubbed SDK: node scripts/test-fees.js
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';

const SOL = new PublicKey('So11111111111111111111111111111111111111112');
const mint = Keypair.generate().publicKey, prize = Keypair.generate(), sharing = Keypair.generate().publicKey;
Object.assign(process.env, { RPC_URL: 'http://127.0.0.1:1', MINT: mint.toBase58(), DEV_WALLET: Keypair.generate().publicKey.toBase58(), PRIZE_WALLET: prize.publicKey.toBase58(), DB_PATH: ':memory:', MIN_CLAIM_QUOTE: '0.02' });
const { cfg } = await import('../src/config.js');
const { claimFees } = await import('../src/fees.js');

const bn = (n) => ({ toString: () => String(n) });
const ix = (tag) => ({ programId: SOL, keys: [], data: Buffer.from(tag) });
let calls;
function stub({ creator, distributable = 0.5e9, canDistribute = true, shareholders, vault = 0.3e9, bucket = 0, complete = false }) {
  calls = [];
  return {
    normalizeQuoteMint: (q) => q || SOL,
    feeSharingConfigPda: () => sharing,
    PUMP_SDK: {
      decodeSharingConfig: () => ({ shareholders }),
      sweepCreatorFeeInstruction: async (p) => { calls.push(['sweep', p]); return ix('sweep'); },
    },
    OnlinePumpSdk: class {
      async fetchBondingCurve() { return { creator, quoteMint: SOL, complete, creatorFee: bn(bucket) }; }
      async getMinimumDistributableFee() { return { distributableFees: bn(distributable), canDistribute, minimumRequired: bn(0) }; }
      async buildDistributeCreatorFeesInstructions(m, o) { calls.push(['distribute', o]); return { instructions: [ix('dist')], sweepCount: 0 }; }
      async getCreatorVaultBalanceBothPrograms() { return bn(vault); }
      async collectCoinCreatorFeeInstructions(c, p) { calls.push(['collect', c, p]); return [ix('collect')]; }
    },
  };
}
const conn = { getAccountInfo: async () => ({ data: Buffer.alloc(0) }) };
let lastTx; const send = async (tx) => { lastTx = tx; return 'SIG'; }, log = { info: () => {} };
const run = (s, execute = false, signer = prize) => claimFees(cfg, { execute, signer, conn, sdk: s, send, log });

// fee sharing, 100% to prize: preview, then distribute
let [r] = await run(stub({ creator: sharing, shareholders: [{ address: prize.publicKey, shareBps: 10000 }] }));
assert.equal(r.status, 'ready'); assert.equal(r.mode, 'fee sharing'); assert.equal(r.quote, 0.5); assert.equal(calls.length, 0);
[r] = await run(stub({ creator: sharing, shareholders: [{ address: prize.publicKey, shareBps: 10000 }] }), true);
assert.equal(r.status, 'claimed'); assert.equal(r.sig, 'SIG'); assert.equal(calls[0][0], 'distribute'); assert.ok(calls[0][1].payer.equals(prize.publicKey));

// fee sharing that leaves out the prize wallet is skipped
[r] = await run(stub({ creator: sharing, shareholders: [{ address: Keypair.generate().publicKey, shareBps: 10000 }] }), true);
assert.equal(r.status, 'skipped');

// half share and below the minimum
[r] = await run(stub({ creator: sharing, distributable: 0.03e9, shareholders: [{ address: prize.publicKey, shareBps: 5000 }] }), true);
assert.equal(r.status, 'below minimum'); assert.equal(r.quote, 0.015);

// prize wallet is the creator: sweep the curve bucket, then collect
[r] = await run(stub({ creator: prize.publicKey, bucket: 0.01e9 }), true);
assert.equal(r.status, 'claimed'); assert.equal(r.mode, 'creator'); assert.equal(r.quote, 0.31);
assert.deepEqual(calls.map((c) => c[0]), ['sweep', 'collect']);

// dev wallet is the creator: collect and forward exactly the collected amount to the prize wallet, in one transaction
const dev = Keypair.generate();
[r] = await run(stub({ creator: dev.publicKey, vault: 0.25e9, bucket: 0.05e9 }), true, dev);
assert.equal(r.status, 'claimed'); assert.equal(r.mode, 'dev collect → prize'); assert.equal(r.quote, 0.3);
assert.deepEqual(calls.map((c) => c[0]), ['sweep', 'collect']);
const transfer = lastTx.instructions[lastTx.instructions.length - 1];
assert.equal(transfer.programId.toBase58(), '11111111111111111111111111111111');
assert.ok(transfer.keys[0].pubkey.equals(dev.publicKey)); assert.ok(transfer.keys[1].pubkey.equals(prize.publicKey));
assert.equal(transfer.data.readBigUInt64LE(4), 300000000n);
// dev wallet below the minimum: nothing sent
[r] = await run(stub({ creator: dev.publicKey, vault: 0.01e9 }), true, dev);
assert.equal(r.status, 'below minimum');

// someone else is the creator, with no fee sharing
[r] = await run(stub({ creator: Keypair.generate().publicKey }), true);
assert.equal(r.status, 'skipped'); assert.match(r.note, /FEE_CLAIM_KEYPAIR/);
console.log('All pump.fun fee tests passed ✔');
