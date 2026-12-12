import { test } from "node:test";
import assert from "node:assert/strict";
import { ageLabel, chooseFillPage, cohortSizeEstimate } from "../pipeline/sample.mjs";

test("chooseFillPage picks the midpoint of the largest gap", () => {
  // Fetched 1 and 18, cohort ends at or before 18: fill 9 or 10 first.
  assert.equal(chooseFillPage([1, 18], 18), 9);
  // Small cohort bounded at page 3: fill page 2, then done.
  assert.equal(chooseFillPage([1, 3], 3), 2);
  assert.equal(chooseFillPage([1, 2, 3], 3), null);
  // No upper bound and only page 1 fetched: nothing to fill between.
  assert.equal(chooseFillPage([1], null), null);
  // Gap toward the upper bound counts too.
  assert.equal(chooseFillPage([1, 6], 20), 13);
  // Regression: never probe beyond the first known empty page, even if
  // larger gaps exist between already-fetched empty pages out there.
  assert.equal(chooseFillPage([1, 6, 9, 12, 18], 9), 3);
  assert.equal(chooseFillPage([1, 2, 3, 9, 12], 9), 6);
});

test("cohortSizeEstimate bounds from full and empty pages", () => {
  // Page 243 full, page 324 empty: total between 4860 and 6460.
  const s = {
    enumerated: false,
    pools: [],
    pages: [1, 6, 18, 54, 162, 243, 324, 486],
    pageCounts: { 1: 20, 6: 20, 18: 20, 54: 20, 162: 20, 243: 20, 324: 0, 486: 0 },
    upperBound: 324,
  };
  assert.deepEqual(cohortSizeEstimate(s), { between: [4860, 6460] });
  assert.deepEqual(
    cohortSizeEstimate({ enumerated: true, pools: [1, 2, 3], pages: [1], pageCounts: { 1: 3 }, upperBound: 1 }),
    { exact: 3 },
  );
  assert.deepEqual(
    cohortSizeEstimate({ enumerated: false, pools: [], pages: [1, 486], pageCounts: { 1: 20, 486: 20 }, upperBound: null }),
    { atLeast: 9720 },
  );
});

test("ageLabel formats hour windows as days", () => {
  assert.equal(ageLabel(24, 48), "1–2 days");
  assert.equal(ageLabel(168, 192), "7–8 days");
  assert.equal(ageLabel(720, 1440), "30–60 days");
});
