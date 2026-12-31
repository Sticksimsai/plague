// Finds where $PLAGUE's liquidity lives on pump.fun, so tokens leaving it count as buys.
//  - Bonding curve: its token account is owned by the bonding-curve PDA of the mint.
//  - PumpSwap (after graduation): the canonical pool PDA owns the pool's token vault.
// Both are derived from the mint with the official pump.fun SDK. As a safety net, the largest holders are
// checked from time to time and any that are pump.fun program accounts are added as pools too.
import { createRequire } from 'node:module';
import { PUMP_PROGRAM, PUMP_AMM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from './config.js';

const require = createRequire(import.meta.url);
let sdk = null;
function pumpSdk() { if (sdk === null) { try { sdk = require('@pump-fun/pump-sdk'); } catch { sdk = false; } } return sdk || null; }

export function seedPoolOwners(cfg, log = console) {
  const s = pumpSdk();
  if (!s) { log.warn?.('[pools] pump.fun SDK not installed; only POOL_OWNERS is used'); return []; }
  const { PublicKey } = require('@solana/web3.js');
  let mint; try { mint = new PublicKey(cfg.mint); } catch { log.error?.('[pools] MINT is not a valid address'); return []; }
  const found = [];
  for (const [label, fn] of [['bonding curve', () => s.bondingCurvePda(mint)], ['PumpSwap pool', () => s.canonicalPumpPoolPda(mint)]]) {
    try { const a = fn().toBase58(); cfg.poolSet.add(a); found.push(a); log.info?.(`[pools] ${label}: ${a}`); }
    catch (e) { log.error?.(`[pools] ${label}:`, e.message); }
  }
  return found;
}

export async function detectPoolOwners(rpc, cfg, owners, log = console) {
  const fresh = owners.filter((o) => !cfg.poolSet.has(o) && o !== cfg.devWallet && o !== cfg.prizeWallet);
  if (!fresh.length) return [];
  let res;
  try { res = await rpc('getMultipleAccounts', [fresh, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]); }
  catch (e) { log.error?.('[pools] detect', e.message); return []; }
  const added = [];
  (res?.value || []).forEach((acc, i) => {
    if (acc && (acc.owner === PUMP_PROGRAM || acc.owner === PUMP_AMM_PROGRAM)) { cfg.poolSet.add(fresh[i]); added.push(fresh[i]); }
  });
  if (added.length) log.warn?.(`[pools] found extra pump.fun pool owner(s): ${added.join(', ')}. Run "npm run rebuild" so earlier buys are recounted.`);
  return added;
}

let mintChecked = false;
export async function detectMintProgram(rpc, cfg, log = console) {
  if (mintChecked || cfg.tokenProgramForced) return true;
  try {
    const r = await rpc('getAccountInfo', [cfg.mint, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
    const owner = r?.value?.owner;
    if (owner === TOKEN_2022_PROGRAM || owner === TOKEN_PROGRAM) { cfg.tokenProgram = owner; mintChecked = true; log.info?.(`[pools] mint uses ${owner === TOKEN_2022_PROGRAM ? 'Token-2022' : 'SPL Token'}`); }
  } catch (e) { log.error?.('[pools] mint program', e.message); }
  return mintChecked;
}
