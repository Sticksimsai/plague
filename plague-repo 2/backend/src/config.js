import 'dotenv/config';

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
  rpcUrl: req('RPC_URL'),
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
  prizeWallet: process.env.PRIZE_WALLET || '',
  prizeReserveSol: num('PRIZE_RESERVE_SOL', 0.05),

  // Fee claiming: pays the network fee to move pump.fun creator fees to PRIZE_WALLET (see src/fees.js).
  feeClaimKeypair: process.env.FEE_CLAIM_KEYPAIR || process.env.PRIZE_KEYPAIR || './secrets/prize-keypair.json',
  feeClaimHours: num('FEE_CLAIM_HOURS', 0),      // 0 = off; e.g. 6 = claim every 6 hours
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
  reconcileMs: num('RECONCILE_MS', 10 * 60 * 1000),
  statsMs: num('STATS_MS', 60 * 1000),
  snapshotMs: num('SNAPSHOT_MS', 3000),
  webhookSecret: process.env.WEBHOOK_SECRET || '',
  corsOrigins: list('CORS_ORIGINS'),
  namesEnabled: process.env.NAMES !== '0',
};

export function epochOf(t) {
  const len = cfg.epochHours * 3600;
  const id = Math.floor((t - cfg.epochStart) / len);
  return { id, start: cfg.epochStart + id * len, end: cfg.epochStart + (id + 1) * len };
}
