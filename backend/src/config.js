import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';

const list = (k) => (process.env[k] || '').split(',').map((s) => s.trim()).filter(Boolean);
const num = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
const req = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing required env var ${k}. Copy .env.example to .env and fill it in.`);
  return v;
};

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PE9ZpLHP7S4EFp';
// pump.fun programs: the bonding curve and its AMM (PumpSwap), where coins go when they graduate.
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_AMM_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';

export const cfg = {
  port: num('PORT', 8080),
  // Without RPC_URL the public Solana endpoint is used: fine to get started, too rate-limited for a busy coin.
  rpcUrl: process.env.RPC_URL || 'https://api.mainnet-beta.solana.com',
  mint: req('MINT'),
  devWallet: req('DEV_WALLET'),
  // Owners of the pool token vaults. Tokens leaving one of these = a buy. The pump.fun bonding curve and the
  // coin's PumpSwap pool are added automatically (src/pools.js); POOL_OWNERS adds any others.
  poolOwners: list('POOL_OWNERS'),
  poolSet: new Set(list('POOL_OWNERS')),
  // Extra addresses whose transaction history is polled (e.g. the pool addresses). The mint is always polled.
  extraWatch: list('EXTRA_WATCH'),
  // Detected from the mint on start (pump.fun create_v2 coins are Token-2022); TOKEN_PROGRAM=spl|token2022 forces it.
  tokenProgram: process.env.TOKEN_PROGRAM === 'token2022' ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM,
  tokenProgramForced: !!process.env.TOKEN_PROGRAM,
  prizeWallet: process.env.PRIZE_WALLET || '',  // 'auto' = a wallet the server creates and keeps (see below)
  prizeKeypairPath: process.env.PRIZE_KEYPAIR || './secrets/prize-keypair.json',
  prizeReserveSol: num('PRIZE_RESERVE_SOL', 0.05),

  // Fee claiming (src/fees.js). FEE_CLAIM_KEYPAIR is the coin creator's key (dev wallet) to collect directly,
  // or the prize keypair when fee sharing pays the prize wallet. Collected fees are forwarded to PRIZE_WALLET.
  feeClaimKeypair: process.env.FEE_CLAIM_KEYPAIR || process.env.PRIZE_KEYPAIR || './secrets/prize-keypair.json',

  // Automatic payouts when each round ends (scripts/payout.js does the same by hand).
  autoPayout: process.env.AUTO_PAYOUT === '1',
  minWinnerScore: num('MIN_WINNER_SCORE', 3),        // the top spreader needs at least this score to be paid
  minWinnerAgeMin: num('MIN_WINNER_AGE_MIN', 30),    // winners must have been infected this long before the round ended
  maxPayoutSol: num('MAX_PAYOUT_SOL', 0),            // cap per round, 0 = no cap
  // How often to check: FEE_CLAIM_SECONDS wins over FEE_CLAIM_HOURS. 0 = off.
  feeClaimMs: num('FEE_CLAIM_SECONDS', 0) > 0 ? Math.max(3, num('FEE_CLAIM_SECONDS', 0)) * 1000 : num('FEE_CLAIM_HOURS', 0) * 3600_000,
  minClaimQuote: num('MIN_CLAIM_QUOTE', 0.02),   // skip claims smaller than this many SOL
  priorityMicroLamports: num('PRIORITY_MICROLAMPORTS', 50000),

  minInfect: num('MIN_INFECT', 1000),        // tokens a wallet must receive to be infected
  minActiveHold: num('MIN_ACTIVE_HOLD', 1000), // descendants must still hold this much to count for score
  vaxBurn: num('VAX_BURN', 25000),           // cumulative burn needed to be vaccinated

  epochStart: Math.floor(Date.parse(process.env.EPOCH_START || '2026-10-01T00:00:00Z') / 1000),
  epochHours: num('EPOCH_HOURS', 24),
  split: {
    spreader: num('SPLIT_SPREADER', 0.5),
    deepest: num('SPLIT_DEEPEST', 0.25),
    cure: num('SPLIT_CURE', 0.25),
  },

  dbPath: process.env.DB_PATH || './data/plague.db',
  worker: process.env.WORKER !== '0',
  pollMs: num('POLL_MS', 4000),
  pollBatch: Math.max(1, num('POLL_BATCH', 12)),   // transactions fetched at once; lower it if the RPC rate-limits
  reconcileMs: num('RECONCILE_MS', 10 * 60 * 1000),
  statsMs: num('STATS_MS', 60 * 1000),
  snapshotMs: num('SNAPSHOT_MS', 3000),
  webhookSecret: process.env.WEBHOOK_SECRET || '',
  corsOrigins: list('CORS_ORIGINS'),
  namesEnabled: process.env.NAMES !== '0',
};

// PRIZE_WALLET=auto: the server creates the prize wallet itself on first start and keeps its key on the
// persistent disk, so the private key never has to be typed, pasted or sent anywhere. Its address is shown
// at /api/health and in the logs: send fees there.
if (cfg.prizeWallet === 'auto') {
  const file = cfg.prizeKeypairPath;
  let kp;
  if (fs.existsSync(file)) kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8'))));
  else {
    kp = Keypair.generate();
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    console.log(`[wallet] created a new prize wallet: ${kp.publicKey.toBase58()} (key saved to ${file})`);
  }
  cfg.prizeWallet = kp.publicKey.toBase58();
  cfg.prizeWalletManaged = true;
  if (!process.env.FEE_CLAIM_KEYPAIR) cfg.feeClaimKeypair = file;
}

export function epochOf(t) {
  const len = cfg.epochHours * 3600;
  const id = Math.floor((t - cfg.epochStart) / len);
  return { id, start: cfg.epochStart + id * len, end: cfg.epochStart + (id + 1) * len };
}
