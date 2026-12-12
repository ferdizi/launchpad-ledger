// Pure survival statistics for launchpad pool cohorts.
// Shared by the Node pipeline and the browser live-refresh mode.
// No dependencies, no I/O.

export const ALIVE = Object.freeze({
  minReserveUsd: 1000, // pool still holds at least $1k of liquidity
  minVolumeH24Usd: 100, // and actually traded at least $100 in the last 24h
  minTxnsH24: 10, // and saw at least 10 buy+sell transactions in 24h
});

export const THRIVING = Object.freeze({
  minReserveUsd: 10000,
  minVolumeH24Usd: 1000,
});

export const RESERVE_BUCKETS = Object.freeze([
  { label: "$0", min: 0, max: 0 },
  { label: "$0–100", min: 0, max: 100, exclusiveMin: true },
  { label: "$100–1k", min: 100, max: 1000 },
  { label: "$1k–10k", min: 1000, max: 10000 },
  { label: "$10k–100k", min: 10000, max: 100000 },
  { label: "$100k+", min: 100000, max: Infinity },
]);

const num = (v) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalize one CoinGecko megafilter pool object into the fields we use. */
export function normalizePool(raw) {
  const a = raw?.attributes ?? raw ?? {};
  const tx = a.transactions?.h24 ?? {};
  return {
    address: a.address ?? raw?.id ?? null,
    name: a.name ?? "unknown",
    createdAt: a.pool_created_at ?? null,
    reserveUsd: num(a.reserve_in_usd),
    volumeH24Usd: num(a.volume_usd?.h24),
    buysH24: num(tx.buys),
    sellsH24: num(tx.sells),
    txnsH24: num(tx.buys) + num(tx.sells),
    fdvUsd: a.fdv_usd == null ? null : num(a.fdv_usd),
    priceChangeH24: a.price_change_percentage?.h24 == null
      ? null
      : num(a.price_change_percentage.h24),
  };
}

/**
 * Classify one normalized pool.
 * Reserve alone overstates survival on bonding curves (an abandoned pool
 * still holds curve SOL), so "alive" also requires real recent activity.
 */
export function classify(pool) {
  const reserveOnly = pool.reserveUsd >= ALIVE.minReserveUsd;
  const active =
    pool.volumeH24Usd >= ALIVE.minVolumeH24Usd &&
    pool.txnsH24 >= ALIVE.minTxnsH24;
  const alive = reserveOnly && active;
  const thriving =
    pool.reserveUsd >= THRIVING.minReserveUsd &&
    pool.volumeH24Usd >= THRIVING.minVolumeH24Usd;
  const anyTrade = pool.txnsH24 > 0 || pool.volumeH24Usd > 0;
  let tier;
  if (thriving) tier = "thriving";
  else if (alive) tier = "alive";
  else if (pool.reserveUsd >= 100) tier = "zombie"; // liquidity remains, no real activity
  else tier = "dead"; // < $100 reserve: effectively gone
  return { reserveOnly, active, alive, thriving, anyTrade, tier };
}

export function median(values) {
  const xs = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function percentile(values, p) {
  const xs = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const idx = Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1));
  return xs[idx];
}

/** Wilson score interval for a binomial proportion (95% by default). */
export function wilsonInterval(successes, n, z = 1.96) {
  if (!n) return { low: null, high: null };
  const phat = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (phat + (z * z) / (2 * n)) / denom;
  const margin =
    (z * Math.sqrt((phat * (1 - phat)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    low: Math.max(0, centre - margin),
    high: Math.min(1, centre + margin),
  };
}

const pct = (count, n) => (n ? Math.round((count / n) * 10000) / 100 : null);

/** Summarize a cohort of normalized pools into survival statistics. */
export function summarize(pools) {
  const n = pools.length;
  const classes = pools.map(classify);
  const count = (key) => classes.filter((c) => c[key]).length;
  const tierCount = (tier) => classes.filter((c) => c.tier === tier).length;
  // A thriving pool has reserve >= $10k and volume >= $1k, but could in
  // principle have < 10 txns (one whale trade). Count headline survival as
  // alive OR thriving so the tiers and the headline always agree.
  const survivors = classes.filter((c) => c.alive || c.thriving).length;
  const ci = wilsonInterval(survivors, n);
  const reserves = pools.map((p) => p.reserveUsd);
  const volumes = pools.map((p) => p.volumeH24Usd);

  const buckets = RESERVE_BUCKETS.map((b) => {
    const c = pools.filter((p) => {
      if (b.label === "$0") return p.reserveUsd <= 0;
      if (b.exclusiveMin) return p.reserveUsd > b.min && p.reserveUsd < b.max;
      return p.reserveUsd >= b.min && p.reserveUsd < b.max;
    }).length;
    return { label: b.label, count: c, pct: pct(c, n) };
  });

  return {
    n,
    aliveCount: survivors,
    alivePct: pct(survivors, n),
    aliveCi95: {
      lowPct: ci.low == null ? null : Math.round(ci.low * 10000) / 100,
      highPct: ci.high == null ? null : Math.round(ci.high * 10000) / 100,
    },
    deadPct: 100 - (pct(survivors, n) ?? 0),
    tiers: {
      thriving: { count: tierCount("thriving"), pct: pct(tierCount("thriving"), n) },
      alive: { count: tierCount("alive"), pct: pct(tierCount("alive"), n) },
      zombie: { count: tierCount("zombie"), pct: pct(tierCount("zombie"), n) },
      dead: { count: tierCount("dead"), pct: pct(tierCount("dead"), n) },
    },
    reserveOnlyPct: pct(count("reserveOnly"), n), // reserve >= $1k, activity ignored
    activeOnlyPct: pct(count("active"), n),
    anyTradePct: pct(count("anyTrade"), n),
    medianReserveUsd: median(reserves),
    p75ReserveUsd: percentile(reserves, 75),
    p90ReserveUsd: percentile(reserves, 90),
    medianVolumeH24Usd: median(volumes),
    totalReserveUsd: Math.round(reserves.reduce((s, v) => s + v, 0)),
    buckets,
    topSurvivors: [...pools]
      .sort((a, b) => b.reserveUsd - a.reserveUsd)
      .slice(0, 3)
      .map((p) => ({
        name: p.name,
        address: p.address,
        reserveUsd: Math.round(p.reserveUsd),
        volumeH24Usd: Math.round(p.volumeH24Usd),
        txnsH24: p.txnsH24,
        createdAt: p.createdAt,
      })),
  };
}
