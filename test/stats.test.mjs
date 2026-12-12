import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classify,
  median,
  normalizePool,
  summarize,
  wilsonInterval,
} from "../pipeline/stats.mjs";

const pool = (reserveUsd, volumeH24Usd, txnsH24) => ({
  address: "x",
  name: "T / SOL",
  createdAt: null,
  reserveUsd,
  volumeH24Usd,
  buysH24: txnsH24,
  sellsH24: 0,
  txnsH24,
  fdvUsd: null,
  priceChangeH24: null,
});

test("classify: alive requires reserve AND activity", () => {
  assert.equal(classify(pool(5000, 500, 40)).tier, "alive");
  // Bonding-curve zombie: reserve remains, nobody trades.
  const zombie = classify(pool(5000, 0, 0));
  assert.equal(zombie.tier, "zombie");
  assert.equal(zombie.reserveOnly, true);
  assert.equal(zombie.alive, false);
  // Active but no liquidity left.
  assert.equal(classify(pool(50, 5000, 100)).tier, "dead");
  // One whale trade is not broad activity, but deep+traded counts thriving.
  assert.equal(classify(pool(50000, 20000, 2)).tier, "thriving");
  assert.equal(classify(pool(0, 0, 0)).tier, "dead");
  // Boundary values are inclusive.
  assert.equal(classify(pool(1000, 100, 10)).alive, true);
  assert.equal(classify(pool(999.99, 100, 10)).alive, false);
  assert.equal(classify(pool(1000, 99.99, 10)).alive, false);
  assert.equal(classify(pool(1000, 100, 9)).alive, false);
});

test("normalizePool parses CoinGecko string numerics", () => {
  const p = normalizePool({
    attributes: {
      address: "abc",
      name: "GUI / SOL",
      pool_created_at: "2026-12-05T15:00:59Z",
      reserve_in_usd: "1352.6004",
      volume_usd: { h24: "0.0" },
      transactions: { h24: { buys: 3, sells: 4 } },
      fdv_usd: null,
      price_change_percentage: { h24: "-12.5" },
    },
  });
  assert.equal(p.reserveUsd, 1352.6004);
  assert.equal(p.txnsH24, 7);
  assert.equal(p.fdvUsd, null);
  assert.equal(p.priceChangeH24, -12.5);
  // Missing fields degrade to zero, never NaN.
  const empty = normalizePool({ attributes: {} });
  assert.equal(empty.reserveUsd, 0);
  assert.equal(empty.txnsH24, 0);
});

test("median handles odd, even and empty inputs", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
});

test("wilson interval brackets the proportion and shrinks with n", () => {
  const small = wilsonInterval(5, 10);
  const large = wilsonInterval(500, 1000);
  assert.ok(small.low < 0.5 && small.high > 0.5);
  assert.ok(large.high - large.low < small.high - small.low);
  assert.deepEqual(wilsonInterval(0, 0), { low: null, high: null });
  // Zero successes still yields a sane upper bound, not NaN.
  const zero = wilsonInterval(0, 100);
  assert.equal(zero.low, 0);
  assert.ok(zero.high > 0 && zero.high < 0.05);
});

test("summarize computes percentages, tiers, buckets and medians", () => {
  const pools = [
    pool(50000, 20000, 500), // thriving
    pool(5000, 500, 40), // alive
    pool(2000, 0, 0), // zombie (reserve only)
    pool(500, 10, 2), // zombie
    pool(0, 0, 0), // dead
    pool(50, 0, 0), // dead
    pool(150000, 90000, 2000), // thriving
    pool(1200, 150, 12), // alive
    pool(300, 0, 0), // zombie
    pool(0, 0, 0), // dead
  ];
  const s = summarize(pools);
  assert.equal(s.n, 10);
  assert.equal(s.aliveCount, 4);
  assert.equal(s.alivePct, 40);
  assert.equal(s.deadPct, 60);
  assert.equal(s.tiers.thriving.count, 2);
  assert.equal(s.tiers.alive.count, 2);
  assert.equal(s.tiers.zombie.count, 3);
  assert.equal(s.tiers.dead.count, 3);
  // Reserve-only overstates survival vs the headline definition.
  assert.equal(s.reserveOnlyPct, 50);
  assert.ok(s.reserveOnlyPct > s.alivePct);
  assert.equal(s.medianReserveUsd, 850); // sorted middle of 500 and 1200
  const bucketTotal = s.buckets.reduce((sum, b) => sum + b.count, 0);
  assert.equal(bucketTotal, 10);
  assert.equal(s.buckets.find((b) => b.label === "$0").count, 2);
  assert.equal(s.buckets.find((b) => b.label === "$100k+").count, 1);
  assert.equal(s.topSurvivors[0].reserveUsd, 150000);
  assert.ok(s.aliveCi95.lowPct < 40 && s.aliveCi95.highPct > 40);
});

test("summarize on an empty cohort does not crash", () => {
  const s = summarize([]);
  assert.equal(s.n, 0);
  assert.equal(s.alivePct, null);
  assert.equal(s.medianReserveUsd, null);
});
