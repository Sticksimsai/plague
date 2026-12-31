// Forgets everything derived from the chain so the server recounts the outbreak from the first transaction.
// Use it if a new pool owner was found after launch. Stop the server first, run this, then start it again.
//   node scripts/rebuild.js --yes
import { cfg } from '../src/config.js';
import { openDb } from '../src/db.js';

if (!process.argv.includes('--yes')) { console.log('This clears wallets, events and sync progress (payout and fee-claim history are kept). Re-run with --yes.'); process.exit(0); }
const db = openDb(cfg);
db.transaction(() => {
  db.prepare("DELETE FROM wallets WHERE address NOT IN (?, 'pool')").run(cfg.devWallet);
  db.prepare('DELETE FROM events').run();
  db.prepare('DELETE FROM processed').run();
  db.prepare("DELETE FROM kv WHERE k LIKE 'cursor:%'").run();
})();
console.log('Cleared. Start the server and it will backfill from the first transaction.');
