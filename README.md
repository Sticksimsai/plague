# $PLAGUE outbreak map

```
frontend/   static site for Vercel (index.html + vercel.json)
backend/    indexer + API for a DigitalOcean droplet (Node 22, SQLite, Docker, Caddy for HTTPS)
```

How it works: the backend follows every $PLAGUE transaction on Solana, applies the infection rules, and stores the
lineage in SQLite. The frontend loads `/api/graph` every 5 seconds and draws the map. Vercel forwards `/api/*` to
your droplet, so the browser never talks to the droplet directly.

```
Solana RPC (Helius) ──► backend poller ──► SQLite ──► /api/graph ──► Vercel rewrite ──► browser
                       (+ optional Helius webhook)
```

---

## 1. Try it locally first (no token needed)

```bash
cd backend
npm install
npm test          # infection rule tests
npm run demo      # API on :8080 with a fake outbreak that keeps spreading
```

Open `frontend/index.html?api=http://localhost:8080` in your browser.

## 2. Launch the token on pump.fun

1. Launch $PLAGUE on pump.fun from your **dev wallet** (this is patient zero). Note the **mint address**.
2. Create a separate **prize wallet**: `solana-keygen new -o prize-keypair.json`. Its address is `PRIZE_WALLET`.
3. Get a Helius API key (helius.dev). Use a paid plan at launch, because every transaction is fetched.

Pool detection needs no setup: the backend works out the coin's pump.fun bonding curve and, after graduation,
its PumpSwap pool from the mint, using the official pump.fun SDK. Tokens leaving either one count as a buy.

## 3. Send creator fees to the prize wallet

pump.fun lets a coin's creator share its creator fees, once, with up to 10 wallets. Point 100% at the prize
wallet and the server can then move the fees there on a schedule, without ever holding your dev wallet key.
Do this once, right after launch, on **your own computer**:

```bash
cd backend && npm install
cp .env.example .env    # set RPC_URL, MINT, DEV_WALLET, PRIZE_WALLET
DEV_KEYPAIR=~/path/to/dev-keypair.json node scripts/pump-fee-share.js            # preview
DEV_KEYPAIR=~/path/to/dev-keypair.json node scripts/pump-fee-share.js --execute  # do it
```

**pump.fun locks fee sharing after it's set**, so check the prize wallet address in the preview before
running `--execute`. If pump.fun's own site offers fee sharing on your coin's page, setting the prize wallet to
100% there does the same thing.

Alternative: launch the coin from the prize wallet itself. Then it is the creator and the server collects
directly, but your prize wallet key also becomes the creator key.

## 4. Backend on a droplet

1. Create an Ubuntu 24.04 droplet (the $6–12/month size is enough to start).
2. Add a DNS **A record**: `api.yourdomain.com` → droplet IP.
3. Copy the `backend` folder to the droplet (`scp -r backend root@IP:/opt/plague` or push to GitHub and clone).
4. On the droplet:

```bash
cd /opt/plague
bash deploy/setup-droplet.sh        # installs Docker, opens ports 22/80/443
cp .env.example .env && nano .env   # fill in RPC_URL, MINT, DEV_WALLET, PRIZE_WALLET, API_DOMAIN, CORS_ORIGINS
mkdir -p secrets && nano secrets/prize-keypair.json   # paste the prize keypair (needed for fee claims and payouts)
docker compose up -d --build
docker compose logs -f api          # watch it backfill
curl https://api.yourdomain.com/api/health
```

Start the backend before or right after launch. If it starts later, it backfills everything from the mint's first
transaction anyway.

Useful commands:

```bash
docker compose restart api                         # after editing .env
docker compose up -d --build                       # after updating code
sqlite3 data/plague.db ".backup data/backup.db"    # back up (add to a daily cron)
```

## 5. Frontend on Vercel

1. In `frontend/vercel.json`, replace `api.yourdomain.com` with your API domain.
2. Deploy the `frontend` folder: `cd frontend && npx vercel --prod`, or import the repo in Vercel with
   **Root Directory = frontend** and **Framework = Other**.
3. Put your Vercel URL in `CORS_ORIGINS` in the droplet's `.env` and restart the api (only needed if the site calls
   the API directly with `?api=`; the rewrite doesn't need CORS).

## 6. Optional: Helius webhook (faster updates)

The poller checks the chain every 4 seconds, which is enough. For near-instant updates, also add a webhook in the
Helius dashboard:

- Type: **raw**, network mainnet
- Account address: your **mint**
- URL: `https://api.yourdomain.com/webhook/helius`
- Auth header: the same value as `WEBHOOK_SECRET` in `.env`

The poller and webhook can run together. Each transaction is only counted once.

## 7. Fee claiming

Every `FEE_CLAIM_SECONDS` (10 by default on Render) the server checks the coin's pump.fun creator fees, on the
bonding curve and after graduation to PumpSwap. Once at least `MIN_CLAIM_QUOTE` SOL is waiting, it moves it to the
prize wallet. Smaller amounts are left to build up so network fees don't eat them.

Two ways to set it up:

- **Dev wallet collects (Render default):** add the creator's keypair as the Secret File `dev-keypair.json`. Each
  claim is one transaction that collects the fees into the dev wallet and sends exactly that amount on to the prize
  wallet. If the collect brings in less than expected, the whole transaction fails and nothing moves. The dev
  wallet key lives on the server, so keep only what it needs for network fees in it.
- **Fee sharing:** set pump.fun fee sharing to 100% → prize wallet with `scripts/pump-fee-share.js`, and point
  `FEE_CLAIM_KEYPAIR` at the prize keypair. The dev key then never touches the server.

Claim transactions are not trades: they don't count as volume on pump.fun or DexScreener. Each check makes a
few Helius requests (about 30,000 a day at 10 seconds), so use a paid Helius plan.

By hand:

```bash
node scripts/claim-fees.js            # shows what's ready
node scripts/claim-fees.js --execute  # moves it
```

Claims are listed at `/api/fees` and the map shows the total.

## 8. Prize wallet and payouts

**Server-made wallet (Render default).** With `PRIZE_WALLET=auto` the server creates the prize wallet on first
start and keeps its key on the persistent disk, so the key is never typed or pasted anywhere. The address is in
the logs and at `/api/health`. On pump.fun, share the coin's creator fees 100% to that address. Send it about
0.02 SOL once so it can pay network fees. Back the key up from the Render **Shell** tab with
`cat /app/data/prize-keypair.json`, and store it somewhere safe: if the disk is deleted, the wallet is gone.

**Automatic payouts.** With `AUTO_PAYOUT=1` the server pays each round about two minutes after it ends: top
spreader, deepest strain and the cure fund, by the `SPLIT_*` shares. A round is never paid twice, and a share
with no winner stays in the wallet for the next round. Safety limits: the top spreader needs a score of at least
`MIN_WINNER_SCORE`, winners must have been infected at least `MIN_WINNER_AGE_MIN` minutes before the round
ended, and `MAX_PAYOUT_SOL` caps a round (0 = no cap). Payouts are listed at `/api/payouts`.

By hand: `node scripts/payout.js` previews the last round, `--execute` sends it.

---

## Hosting on Render

`render.yaml` at the repo root sets up both parts on Render:

- **plague-api:** the backend as a Docker web service (Starter plan, 1 GB disk at `/app/data` for the database,
  health check on `/api/health`). Free services can't be used: they sleep after 15 minutes, which stops the
  indexer, and they can't keep a disk.
- **plague-site:** the website as a free static site. Its `PLAGUE_API` setting tells the page where the API is.

When applying the Blueprint, Render asks for `RPC_URL`, `EPOCH_START`, `MINT` and `DEV_WALLET`. Then, in the
dashboard, open **plague-api → Environment → Secret Files** and add `prize-keypair.json` (the prize wallet's
`[12,34,...]` keypair) and `dev-keypair.json` (the coin creator's keypair). Custom domains go under each service's **Settings → Custom Domains**:
`api.plague.run` on plague-api, `plague.run` and `www.plague.run` on plague-site. Set the site's
`PLAGUE_API` to `https://api.plague.run` once that domain is verified.

The droplet files (`docker-compose.yml`, `deploy/`) are only needed if you host on your own server instead.

## Creatures

Every infected wallet grows a creature descended from the wallet that infected it (`frontend/creatures.js`).

- **Founder:** patient zero's organism, derived from the token mint.
- **Inheritance:** a child copies its infector's genome, then mutates with randomness seeded by
  `hash(child address | infector address)`. Body traits drift slightly every generation; whole-number traits
  (lobes, rhythm, whorls, strands) occasionally jump; about 1 in 40 hosts changes body family and about
  1 in 55 gets a new colour.
- **Deterministic:** the same chain data always grows the same creatures, in every browser.
- **Bodies:** drawn with the vendored Quinelings lifeform library (`frontend/vendor/quinelings/`, Apache-2.0).
  Keep its `LICENSE` file and the credit line in the page footer if you redistribute the site.

The map shows creatures when you zoom in, the hover card and inspector animate the selected one, and the
Bloodline panel shows its line back to the founder and its direct offspring. Search also accepts creature names.

## Rules as implemented

| Rule | Where | Setting |
|---|---|---|
| Tokens leaving the pump.fun bonding curve or PumpSwap pool infect the receiver (parent = pool) | `src/infect.js`, `src/pools.js` | `POOL_OWNERS` (optional extras) |
| Receiving ≥ MIN_INFECT from an infected wallet infects you (parent = sender) | `src/infect.js` | `MIN_INFECT` |
| First infection is permanent; vaccinated and uninfected holders don't spread | `src/infect.js` | — |
| Burning VAX_BURN in total vaccinates you | `src/infect.js` | `VAX_BURN` |
| Epoch score = descendants infected this epoch, still holding MIN_ACTIVE_HOLD, before you were vaccinated | `src/graph.js` | `MIN_ACTIVE_HOLD` |
| Prize split: top score / deepest generation this epoch / burners this epoch by amount | `src/graph.js`, `scripts/payout.js` | `SPLIT_*` |

Transfers are read from each transaction's before/after token balances, so Jupiter routes, multi-hop swaps and
airdrop tools all resolve to "who lost tokens, who gained them". When one wallet sends to many in one transaction,
all receivers are infected by it. Every 10 minutes, balances are corrected from the chain.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/graph` | Full snapshot: nodes, stats, leaders, feed, prize, epidemic curve |
| `GET /api/wallet/:address` | Status of any wallet (infected / vaccinated / holder / clean) |
| `GET /api/payouts` | Payout history |
| `GET /api/fees` | Fee claim history |
| `GET /api/health` | Health check |
| `POST /webhook/helius` | Helius raw webhook receiver |

## Things to decide before launch

- **Fake-wallet farming.** Someone can split tokens across many new wallets to inflate their score. The
  MIN_INFECT and MIN_ACTIVE_HOLD settings make that cost real money. Raise them so they're worth a few dollars each,
  and watch the leaderboard before paying.
- **Rare missed transfers.** A transfer made with the old SPL `transfer` instruction doesn't mention the mint, so the
  poller can miss it as an infection (balances still get corrected). Wallets and pump.fun use `transferChecked`, so
  this is uncommon. The Helius webhook doesn't fix it either.
- **Very large outbreaks.** The map stays smooth up to a few thousand wallets and lightens its effects above 4,000.
  Past roughly 20k infected wallets, consider showing only the top branches.
- **Legal.** Paying prizes for activity around a token can count as a lottery or promotion in some places. Get advice
  for where you and your players are.
