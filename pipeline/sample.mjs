#!/usr/bin/env node
// Launchpad survival sampler.
//
// For each launchpad (DEX) x age window, sample pools created in that age
// window via CoinGecko's onchain megafilter and measure how many are still
// alive (reserve + real 24h activity) today. Dead pools are included by
// megafilter, so the denominator is honest.
//
// Cohorts are huge (pump.fun creates ~20 pools every 1-3 minutes) and
// megafilter returns no total count, so we cannot enumerate. Instead:
//   1. Start with a 24h-wide age window (e.g. created 168-192h ago).
//   2. Probe pages geometrically (1, 6, 18, 54, 162, 486) to bound the
//      cohort size, then fill the largest page gaps. Sampled pages are
//      spread across the whole window, not just its newest slice.
//   3. If a launchpad was too small in that window to yield n >= 60
//      (e.g. Raydium LaunchLab 30 days ago), widen the age window stepwise
//      and record the actual window used. Comparisons must read the
//      recorded window, not just the nominal label.
//
// Raw responses are cached to pipeline/cache/ so reruns do not refetch.
// A 429 from CoinGecko is a hard stop: the run aborts, cache is kept, and
// a later rerun resumes from cache. No retries, no rate-limit evasion.
//
// Key routes (first match wins), the key is never printed or written:
//   COINGECKO_API_KEY  direct pro-api call with x-cg-pro-api-key header
//   PROXY_BASE         GET $PROXY_BASE/cg/<path> (see ../proxy in the
//                      Long Tail workspace; any compatible proxy works)
//   CG_HELPER          path to a helper script invoked as
//                      `python3 $CG_HELPER "<path?query>"` printing JSON
//                      (defaults to the Muse CoinGecko connector helper
//                      when present on this machine)
//
// Usage: node pipeline/sample.mjs [--out data/survival.json]
//          [--target 120] [--no-cache] [--pace-ms 600]

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ALIVE, THRIVING, normalizePool, summarize } from "./stats.mjs";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE_SIZE = 20;

export const LAUNCHPADS = [
  {
    id: "pump-fun",
    label: "Pump.fun (bonding curve)",
    family: "Pump.fun",
    note: "Pools still on the Pump.fun bonding curve. Reserve here is curve SOL, so reserve alone overstates survival; activity is required.",
  },
  {
    id: "pumpswap",
    label: "PumpSwap (graduated)",
    family: "Pump.fun",
    note: "Pools created when a Pump.fun token graduates to PumpSwap. Pool age is time since graduation, not since launch, so this is not a graduation rate.",
  },
  {
    id: "raydium-launchlab",
    label: "Raydium LaunchLab",
    family: "Raydium",
    note: "Raydium LaunchLab bonding-curve pools. Reserve has a ~$1.5k floor in our sample (virtual curve liquidity appears to be counted), so reserve-only % is near-meaningless here; activity is the signal.",
  },
  {
    id: "meteora-dbc",
    label: "Meteora DBC",
    family: "Meteora",
    note: "Meteora Dynamic Bonding Curve pools.",
  },
];

export const WINDOWS = [
  { id: "24h", label: "1 day", nominalAgeHours: 24, widths: [24] },
  { id: "7d", label: "7 days", nominalAgeHours: 168, widths: [24, 72, 168] },
  { id: "30d", label: "30 days", nominalAgeHours: 720, widths: [24, 72, 168, 336, 720] },
];

const MIN_N_BEFORE_WIDENING = 60;
const PROBE_PAGES = [6, 18, 54, 162, 486];

export function ageLabel(minHours, maxHours) {
  const fmt = (h) => (h % 24 === 0 ? `${h / 24}` : `${(h / 24).toFixed(1)}`);
  return `${fmt(minHours)}–${fmt(maxHours)} days`;
}

/**
 * Pick the next page to fetch: midpoint of the largest unexplored gap
 * between fetched pages (or between the last fetched page and the known
 * upper bound). Returns null when every page up to the bound is fetched.
 */
export function chooseFillPage(fetchedPages, upperBound) {
  const sorted = [...fetchedPages].sort((a, b) => a - b);
  let best = null;
  const consider = (lo, hi) => {
    // Pages strictly between lo and hi are unexplored. Never probe at or
    // beyond the first known partial/empty page: those pages are empty.
    if (upperBound != null) hi = Math.min(hi, upperBound + 1);
    if (upperBound != null && lo >= upperBound) return;
    const gap = hi - lo - 1;
    if (gap > 0 && (!best || gap > best.gap)) {
      best = { gap, page: lo + Math.floor((hi - lo) / 2) };
    }
  };
  for (let i = 0; i + 1 < sorted.length; i++) consider(sorted[i], sorted[i + 1]);
  if (upperBound != null && sorted.length) {
    consider(sorted[sorted.length - 1], upperBound + 1);
  }
  return best?.page ?? null;
}

function parseArgs(argv) {
  const args = { out: join(HERE, "..", "data", "survival.json"), target: 120, cache: true, paceMs: 600 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--target") args.target = Number(argv[++i]);
    else if (argv[i] === "--no-cache") args.cache = false;
    else if (argv[i] === "--pace-ms") args.paceMs = Number(argv[++i]);
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class RateLimitStop extends Error {}

function makeFetcher({ cacheDir, useCache, paceMs }) {
  const apiKey = process.env.COINGECKO_API_KEY;
  const proxyBase = process.env.PROXY_BASE?.replace(/\/$/, "");
  const defaultHelper = join(
    homedir(),
    "workspace/custom-connectors/custom.coingecko/bin/cg.py",
  );
  const helper = process.env.CG_HELPER || (existsSync(defaultHelper) ? defaultHelper : null);
  if (!apiKey && !proxyBase && !helper) {
    throw new Error(
      "No CoinGecko key route configured. Set COINGECKO_API_KEY, or PROXY_BASE, or CG_HELPER. See README.",
    );
  }
  const route = apiKey ? "env-key" : proxyBase ? "proxy" : "helper";
  let liveCalls = 0;

  async function fetchLive(path) {
    liveCalls++;
    let status, body;
    if (apiKey) {
      const res = await fetch(`https://pro-api.coingecko.com/api/v3/${path}`, {
        headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
      });
      status = res.status;
      body = await res.text();
    } else if (proxyBase) {
      const res = await fetch(`${proxyBase}/cg/${path}`, {
        headers: { accept: "application/json" },
      });
      status = res.status;
      body = await res.text();
    } else {
      try {
        const { stdout } = await execFileAsync("python3", [helper, path], {
          timeout: 60000,
          maxBuffer: 16 * 1024 * 1024,
        });
        status = 200;
        body = stdout;
      } catch (err) {
        // Helper prints {"error": <status>, ...} JSON on HTTP errors.
        body = err.stdout || "";
        try {
          status = JSON.parse(body).error ?? 0;
        } catch {
          throw new Error(`helper failed for ${path}: ${err.message}`);
        }
      }
    }
    if (status === 429) {
      throw new RateLimitStop(
        "CoinGecko returned 429 (rate limited). Hard stop: no retries. Cached pages are kept; rerun later to resume.",
      );
    }
    if (status !== 200) {
      throw new Error(`CoinGecko HTTP ${status} for ${path}: ${body.slice(0, 300)}`);
    }
    return JSON.parse(body);
  }

  async function fetchPage(dex, minH, maxH, page) {
    const cacheFile = join(cacheDir, `${dex}_${minH}-${maxH}_p${page}.json`);
    if (useCache && existsSync(cacheFile)) {
      const json = JSON.parse(readFileSync(cacheFile, "utf8"));
      return { pools: json.data ?? [], cached: true };
    }
    const path =
      `onchain/pools/megafilter?networks=solana&dexes=${dex}` +
      `&pool_created_hour_min=${minH}&pool_created_hour_max=${maxH}` +
      `&sort=pool_created_at_desc&page=${page}`;
    const json = await fetchLive(path);
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify(json));
    await sleep(paceMs);
    return { pools: json.data ?? [], cached: false };
  }

  return { fetchPage, route, liveCalls: () => liveCalls };
}

async function sampleWindow(fetcher, dex, minH, maxH, target, log) {
  const fetched = new Map(); // page -> raw pools
  let upperBound = null; // first page known to be partial/empty

  const get = async (page) => {
    if (fetched.has(page)) return fetched.get(page);
    const { pools, cached } = await fetcher.fetchPage(dex, minH, maxH, page);
    fetched.set(page, pools);
    log(`  ${dex} ${minH}-${maxH}h p${page}: ${pools.length} pools${cached ? " (cache)" : ""}`);
    if (pools.length < PAGE_SIZE && (upperBound == null || page < upperBound)) {
      upperBound = page;
    }
    return pools;
  };
  const uniquePools = () => {
    const byAddress = new Map();
    for (const pools of fetched.values()) {
      for (const raw of pools) {
        const p = normalizePool(raw);
        byAddress.set(p.address ?? `${p.name}|${p.createdAt}`, p);
      }
    }
    return [...byAddress.values()];
  };

  const pageCounts = () =>
    Object.fromEntries([...fetched.entries()].map(([p, pools]) => [p, pools.length]));
  const first = await get(1);
  if (first.length < PAGE_SIZE) {
    return { pools: uniquePools(), pages: [1], pageCounts: pageCounts(), enumerated: true, upperBound };
  }
  for (const probe of PROBE_PAGES) {
    if (uniquePools().length >= target) break;
    if (upperBound != null && probe > upperBound) break;
    await get(probe);
    if (upperBound != null) break;
  }
  while (uniquePools().length < target && fetched.size < 12) {
    const next = chooseFillPage([...fetched.keys()], upperBound);
    if (next == null) break;
    await get(next);
  }
  const pages = [...fetched.keys()].sort((a, b) => a - b);
  const counts = pageCounts();
  // Enumerated when the first partial/empty page is known and every page
  // before it was fetched (extra empty probes beyond it do not matter).
  const enumerated =
    upperBound != null &&
    Array.from({ length: upperBound }, (_, i) => i + 1).every(
      (p) => counts[p] != null || p === upperBound,
    ) &&
    pages.filter((p) => p < upperBound).length === upperBound - 1;
  return { pools: uniquePools(), pages, pageCounts: counts, enumerated, upperBound };
}

export function cohortSizeEstimate(sample) {
  if (sample.enumerated) return { exact: sample.pools.length };
  const counts = sample.pageCounts ?? {};
  const fullPages = sample.pages.filter((p) => counts[p] >= PAGE_SIZE);
  const lower = fullPages.length ? Math.max(...fullPages) * PAGE_SIZE : 1;
  if (sample.upperBound == null) return { atLeast: lower };
  // First partial/empty page u: total <= (u-1)*20 + count(u).
  const upper = (sample.upperBound - 1) * PAGE_SIZE + (counts[sample.upperBound] ?? 0);
  return { between: [lower, Math.max(lower, upper)] };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cacheDir = join(HERE, "cache");
  const fetcher = makeFetcher({ cacheDir, useCache: args.cache, paceMs: args.paceMs });
  const log = (m) => console.log(m);
  log(`Key route: ${fetcher.route}; target n=${args.target}/cohort; cache ${args.cache ? "on" : "off"}`);

  const cohorts = [];
  const poolsByWindow = new Map(WINDOWS.map((w) => [w.id, []]));

  for (const launchpad of LAUNCHPADS) {
    for (const win of WINDOWS) {
      log(`${launchpad.id} @ ${win.label}`);
      let sample = null;
      let usedWidth = null;
      for (const width of win.widths) {
        const minH = win.nominalAgeHours;
        const maxH = minH + width;
        sample = await sampleWindow(fetcher, launchpad.id, minH, maxH, args.target, log);
        usedWidth = width;
        if (sample.pools.length >= MIN_N_BEFORE_WIDENING) break;
        if (width !== win.widths[win.widths.length - 1]) {
          log(`  n=${sample.pools.length} < ${MIN_N_BEFORE_WIDENING}, widening age window`);
        }
      }
      const minH = win.nominalAgeHours;
      const maxH = minH + usedWidth;
      const stats = summarize(sample.pools);
      log(
        `  => n=${stats.n} alive=${stats.alivePct}% reserveOnly=${stats.reserveOnlyPct}% ` +
          `medianReserve=$${Math.round(stats.medianReserveUsd ?? 0)} window=${ageLabel(minH, maxH)}`,
      );
      cohorts.push({
        launchpad: launchpad.id,
        window: win.id,
        ageHoursMin: minH,
        ageHoursMax: maxH,
        ageLabel: ageLabel(minH, maxH),
        widened: usedWidth !== win.widths[0],
        query: {
          endpoint: "onchain/pools/megafilter",
          networks: "solana",
          dexes: launchpad.id,
          pool_created_hour_min: minH,
          pool_created_hour_max: maxH,
          sort: "pool_created_at_desc",
          pagesSampled: sample.pages,
        },
        enumerated: sample.enumerated,
        cohortSizeEstimate: cohortSizeEstimate(sample),
        stats,
        sampleAddresses: sample.pools.map((p) => p.address).filter(Boolean),
      });
      poolsByWindow.get(win.id).push(...sample.pools);
    }
  }

  const overall = WINDOWS.map((win) => ({
    window: win.id,
    label: win.label,
    note: "Pooled across the sampled pools of all four launchpad series. Samples are roughly equal-n per launchpad, so this is NOT market-share weighted.",
    stats: summarize(poolsByWindow.get(win.id)),
  }));

  const dataset = {
    title: "Solana launchpad survival",
    fetchedAt: new Date().toISOString(),
    source: "CoinGecko Onchain API (megafilter), Analyst plan",
    attribution: "Data by CoinGecko (https://www.coingecko.com)",
    network: "solana",
    methodology: {
      aliveDefinition: `Alive = reserve >= $${ALIVE.minReserveUsd} AND h24 volume >= $${ALIVE.minVolumeH24Usd} AND h24 buy+sell txns >= ${ALIVE.minTxnsH24}. Thriving = reserve >= $${THRIVING.minReserveUsd} AND h24 volume >= $${THRIVING.minVolumeH24Usd} (counted as alive). Zombie = reserve >= $100 but not alive. Dead = reserve < $100.`,
      sampling:
        "Pools created in an age window (default 24h wide, e.g. 168-192h ago for the 7-day cohort), sampled by spreading megafilter pages geometrically across the cohort (sort=pool_created_at_desc, 20 pools/page). Dead pools are included by megafilter, so the denominator is honest. Where a launchpad cohort was too small for n>=60, the age window was widened stepwise; the actual window is recorded per cohort.",
      caveats: [
        "Sample, not census: megafilter has no total count and pump.fun cohorts run to thousands of pools per day. n and a Wilson 95% interval are reported per cohort.",
        "Reserve alone overstates survival on bonding curves: an abandoned pool still holds curve SOL, and some curves report virtual liquidity as reserve (Raydium LaunchLab reserve has a ~$1.5k floor in our sample). That is why alive also requires 24h volume and transaction activity, and why reserve-only % is reported separately.",
        "Selection effect: a token that succeeds on Pump.fun graduates and leaves the bonding-curve pool behind, so older pump-fun pools are disproportionately the ones that failed to graduate. Read pump-fun and pumpswap together as one funnel.",
        "Older cohorts are far smaller in the index than recent ones (e.g. the pump-fun 30-day window holds roughly an order of magnitude fewer pools than the 7-day window). That may reflect lower launch volume then, index retention of dead pools, or both; if dead pools are pruned from the index with age, older-cohort survival is overstated. Cohort size estimates are recorded per cohort so readers can judge.",
        "PumpSwap pool age is time since graduation, not since token launch. The PumpSwap series measures post-graduation survival, not a graduation rate.",
        "Widened windows (small launchpads, older cohorts) mix older pools in, which biases those cohorts toward more death. Read the recorded age window next to each number.",
        "Age windows slide with fetch time; pages sampled minutes apart can overlap slightly. Pools are deduplicated by address.",
        "A pool is one trading venue for a token. A token could survive on a different pool than the sampled launchpad pool; this measures launchpad-pool survival.",
        "h24 activity is a snapshot of the last 24h at fetch time, not activity over the pool's whole life.",
        "Reserve reporting lags or is missing for some newest pools: in our 1-day PumpSwap sample most actively traded pools reported reserve under $1,000 (often $0). The 1-day alive % is therefore a lower bound; compare any-trade % at that age.",
      ],
    },
    launchpads: LAUNCHPADS,
    windows: WINDOWS.map(({ id, label, nominalAgeHours }) => ({ id, label, nominalAgeHours })),
    cohorts,
    overall,
  };

  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, JSON.stringify(dataset, null, 2) + "\n");
  log(`\nWrote ${args.out} (${cohorts.length} cohorts, ${fetcher.liveCalls()} live API calls)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof RateLimitStop ? err.message : err);
    process.exit(1);
  });
}
