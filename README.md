# The Launchpad Ledger

**Live demo:** https://ferdizi.github.io/launchpad-ledger/
**Repo:** https://github.com/ferdizi/launchpad-ledger

**What share of Solana launchpad tokens are still alive after 1, 7 and 30 days?**

A data-journalism dashboard that samples pools created on Pump.fun, PumpSwap
(graduated), Raydium LaunchLab and Meteora DBC — dead pools included — and
measures which ones still hold real liquidity *and* real trading activity.
The headline is the insight, not the raw numbers: most launchpad tokens die
within a week, reserve alone hides a large zombie overhang, and graduated
pools survive at a completely different rate than bonding-curve pools.

Built for the Superteam × CoinGecko **Long Tail** hackathon (Analytics, Data
& Media track). Zero dependencies: vanilla JS, inline SVG charts, no CDN.

Data by [CoinGecko](https://www.coingecko.com). Attribution is shown wherever
data is displayed.

## Quick start (snapshot dataset, no key needed)

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

The committed `data/survival.json` snapshot renders instantly, so judges see
real numbers without any API key. (Serve over HTTP — `fetch` does not work
from `file://`.)

## Rebuild the dataset with your own key

Requires Node ≥ 20 and a CoinGecko key with megafilter access (Analyst plan
or above), or a deployed CoinGecko proxy.

```bash
cp .env.example .env   # put YOUR key in .env, never commit it
set -a; . ./.env; set +a
node pipeline/sample.mjs            # writes data/survival.json
node pipeline/sample.mjs --target 200 --no-cache
npm test                            # unit tests for the statistics
```

Raw API responses are cached in `pipeline/cache/`, so reruns do not refetch
pages they already have. A `429` from CoinGecko aborts the run immediately
(no retries); rerun later and it resumes from cache.

## How CoinGecko API is used

One endpoint does the heavy lifting — the onchain **megafilter**:

```
GET /api/v3/onchain/pools/megafilter
  ?networks=solana
  &dexes={pump-fun|pumpswap|raydium-launchlab|meteora-dbc}
  &pool_created_hour_min={age min hours}
  &pool_created_hour_max={age max hours}
  &sort=pool_created_at_desc
  &page={n}
```

Verified properties that make this design work:

- **Launchpad attribution** via the pool's DEX id (`pump-fun`, `pumpswap`,
  `raydium-launchlab`, `meteora-dbc`).
- **Honest denominator**: dead pools (reserve $0) are returned, not filtered
  out, so survival percentages are not survivorship-biased.
- **Cohort filtering by pool age** (`pool_created_hour_min/max`), with current
  `reserve_in_usd`, `volume_usd.h24` and `transactions.h24` in the same
  response — no per-pool follow-up calls needed.

The optional in-browser "live refresh" calls the same endpoint (2 pages per
launchpad, 7-day window) through a proxy base URL you configure in
`config.js` / the page, or with your own key stored only in your browser's
localStorage. No key is shipped in this repo or the site bundle.

## How Solana is used

Everything measured is Solana mainnet activity: token launches on Solana
launchpads (Pump.fun bonding curves and their PumpSwap graduations, Raydium
LaunchLab, Meteora Dynamic Bonding Curves), their pool liquidity reserves in
USD, and their last-24h trading volume and transaction counts. The product is
analytics *about* the Solana launchpad ecosystem — which venues' tokens
survive, how fast liquidity decays, and how much of the apparent liquidity is
zombie curve SOL nobody trades. Sampled pool addresses are published in
`data/survival.json` so any number can be checked on a Solana explorer.

## Methodology

**Alive** = reserve ≥ $1,000 **and** h24 volume ≥ $100 **and** h24 buy+sell
txns ≥ 10. **Thriving** = reserve ≥ $10,000 and h24 volume ≥ $1,000 (counted
as alive). **Zombie** = reserve ≥ $100 but not alive. **Dead** = reserve <
$100. Reserve-only % (reserve ≥ $1,000, no activity requirement) is reported
alongside, because reserve alone overstates survival on bonding curves: an
abandoned pool still holds curve SOL.

**Sampling.** Cohorts are huge (Pump.fun creates ~20 pools every 1–3 minutes)
and megafilter returns no total count, so a census is impossible. For each
launchpad × age window we take a 24h-wide age window (e.g. created 168–192h
ago for "7 days"), probe pages geometrically (1, 6, 18, 54, 162, 486) to
bound the cohort size, then fill the largest page gaps — sampled pages spread
across the whole window instead of clustering in its newest minutes. Target
n ≈ 120 per cohort; pools are deduplicated by address. Where a launchpad was
too small at that age for n ≥ 60 (e.g. Raydium LaunchLab 30 days ago), the
age window is widened stepwise (up to 30–60 days) and the **actual window is
recorded per cohort** in the dataset and shown in the UI table.

**Caveats** (also in the UI and dataset):

- Sample, not census. n and a Wilson 95% interval are reported per cohort.
- PumpSwap pool age is time since *graduation*, not since launch. That series
  is post-graduation survival, not a graduation rate.
- Widened windows mix in older pools, biasing those cohorts toward more
  death. Read the recorded age window next to each number.
- A pool is one venue for a token; a token could survive on a different pool
  than the sampled launchpad pool. This measures launchpad-pool survival.
- h24 activity is a snapshot of the last 24h at fetch time.
- Pooled "overall" numbers are roughly equal-n per launchpad, **not**
  market-share weighted.

## Project layout

```
index.html / styles.css / app.js / config.js   static site (zero-dep, inline SVG)
data/survival.json                             snapshot dataset + methodology + sample addresses
pipeline/sample.mjs                            adaptive megafilter sampler (Node, zero-dep)
pipeline/stats.mjs                             pure survival statistics (shared with browser)
test/                                          node --test unit tests
```

## Screenshots

TODO: add screenshots/GIF of the dashboard (headline, survival curve, table)
before submission. Headless Chromium was blocked in the build VM
("Hatch WebGL domain policy is required for browser startup"), so no capture
was taken there; the live demo above renders exactly what judges will see.

## Attribution & license

Onchain pool data by [CoinGecko](https://www.coingecko.com). Code is MIT
licensed (see `LICENSE`). Not financial advice.
