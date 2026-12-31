// Follows the chain with plain Solana RPC: getSignaturesForAddress -> getTransaction.
// On first run it backfills from the very first transaction of the mint, then it
// keeps a cursor per watched address. Works with any RPC (Helius recommended).
import { mintDeltas } from './parse.js';
import { kv as kvStore } from './db.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makePoller({ rpc, db, cfg, apply, onChange, log = console }) {
  const kv = kvStore(db);
  const seen = db.prepare('SELECT 1 FROM processed WHERE sig=?');
  const addresses = [cfg.mint, ...cfg.extraWatch];

  async function listNewSignatures(address) {
    const until = kv.get(`cursor:${address}`);
    const out = [];
    let before;
    for (;;) {
      const opts = { limit: 1000, commitment: 'confirmed' };
      if (before) opts.before = before;
      if (until) opts.until = until;
      const page = await rpc('getSignaturesForAddress', [address, opts]);
      if (!page?.length) break;
      out.push(...page);
      before = page[page.length - 1].signature;
      if (page.length < 1000) break;
    }
    return out.reverse(); // oldest first
  }

  async function fetchTx(sig) {
    for (let i = 0; i < 4; i++) {
      const tx = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
      if (tx) return tx;
      await sleep(800);
    }
    return null;
  }

  async function syncAddress(address) {
    const listedAt = Math.floor(Date.now() / 1000);
    const sigs = await listNewSignatures(address);
    // synced_through = the chain time up to which every transaction has been counted
    if (!sigs.length) { if (address === cfg.mint) kv.set('synced_through', listedAt - 5); return 0; }
    if (sigs.length > 50) log.info?.(`[poller] ${address.slice(0, 6)}… ${sigs.length} new signatures`);
    let changes = 0;
    const BATCH = cfg.pollBatch;
    for (let i = 0; i < sigs.length; i += BATCH) {
      const batch = sigs.slice(i, i + BATCH);
      const txs = await Promise.all(batch.map((s) => (s.err || seen.get(s.signature) ? null : fetchTx(s.signature))));
      for (let j = 0; j < batch.length; j++) {
        const s = batch[j];
        if (!s.err && !seen.get(s.signature)) {
          if (!txs[j]) return changes; // not available yet; retry next round without moving the cursor
          changes += apply(mintDeltas(txs[j], cfg.mint)).changes;
        }
        kv.set(`cursor:${address}`, s.signature);
      }
      const lastT = batch[batch.length - 1].blockTime;
      if (address === cfg.mint && lastT) kv.set('synced_through', lastT - 1);
      if (changes) onChange?.();
    }
    return changes;
  }

  // Fast path (Helius): getTransactionsForAddress returns 100 full transactions per request, oldest first,
  // so a busy coin is replayed ~100x faster than one getTransaction call per trade. Falls back to the
  // standard path above if the RPC doesn't offer the method.
  let fast = /helius/i.test(cfg.rpcUrl) && process.env.FAST_SYNC !== '0', fastLimit = 100, fastFails = 0;
  async function fastSync() {
    const passStart = Math.floor(Date.now() / 1000);
    let token = null, changes = 0, pages = 0, lastSlot = kv.get('fast:slot', 0);
    const fromSlot = lastSlot;
    for (;;) {
      const opts = { transactionDetails: 'full', sortOrder: 'asc', limit: fastLimit, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed', filters: { status: 'succeeded', slot: { gte: fromSlot } } };
      if (token) opts.paginationToken = token;
      const res = await rpc('getTransactionsForAddress', [cfg.mint, opts]);
      const data = res?.data || [];
      let pageChanges = 0, lastT = null;
      for (const tx of data) {
        const sig = tx.transaction?.signatures?.[0];
        if (sig && !seen.get(sig)) pageChanges += apply(mintDeltas(tx, cfg.mint)).changes;
        if (tx.slot > lastSlot) lastSlot = tx.slot;
        if (tx.blockTime) lastT = tx.blockTime;
      }
      changes += pageChanges; pages++;
      if (data.length) { kv.set('fast:slot', lastSlot); if (lastT) kv.set('synced_through', lastT - 1); }
      if (pageChanges) onChange?.();
      if (pages % 50 === 0) log.info?.(`[poller] fast sync: ${pages * fastLimit} transactions this pass, at ${lastT ? new Date(lastT * 1000).toISOString().slice(11, 19) : '?'} UTC`);
      token = res?.paginationToken || null;
      if (!token || !data.length) break;
    }
    kv.set('synced_through', passStart - 10); // reached the tip: everything up to the start of this pass is counted
    fastFails = 0;
    return changes;
  }

  let running = false;
  async function loop() {
    if (running) return;
    running = true;
    for (;;) {
      if (fast) {
        try { await fastSync(); }
        catch (e) {
          fastFails++;
          log.error?.(`[poller] fast sync: ${e.message}`);
          if (fastFails === 2 && fastLimit > 25) { fastLimit = 25; fastFails = 0; log.warn?.('[poller] fast sync: retrying with smaller pages'); }
          else if (fastFails >= 3) { fast = false; log.warn?.('[poller] fast sync unavailable, using the standard path'); }
        }
      }
      for (const a of fast ? cfg.extraWatch : addresses) {
        try { await syncAddress(a); } catch (e) { log.error?.(`[poller] ${a.slice(0, 6)}…`, e.message); }
      }
      await sleep(cfg.pollMs);
    }
  }
  return { loop, syncAddress };
}
