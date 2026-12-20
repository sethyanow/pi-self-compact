import assert from "node:assert/strict";
import { test } from "node:test";

import { effectiveThresholds, levelAt, type PiLimits, parseThreshold, type Thresholds } from "./thresholds.ts";

const LIMITS: PiLimits = { contextWindow: 200_000, automaticCompactionAt: 180_000, keepRecentTokens: 20_000 };

const percent = (value: number) => ({ unit: "percent", value }) as const;
const tokens = (value: number) => ({ unit: "tokens", value }) as const;

function thresholds(changed: Partial<Thresholds> = {}): Thresholds {
  return { notice: percent(60), warning: percent(75), hardStop: "off", ...changed };
}

test("a threshold is a percentage or a whole number of tokens", () => {
  assert.deepEqual(parseThreshold("75%"), { unit: "percent", value: 75 });
  assert.deepEqual(parseThreshold("62.5%"), { unit: "percent", value: 62.5 });
  assert.deepEqual(parseThreshold("150000"), { unit: "tokens", value: 150_000 });

  for (const text of ["", "0", "0%", "101%", "-5", "1.5", "75 percent", "150k", "%"]) {
    assert.equal(parseThreshold(text), undefined, JSON.stringify(text));
  }
});

test("percentages count from the context window, and tokens stay as they are", () => {
  assert.deepEqual(effectiveThresholds(thresholds({ warning: tokens(130_000) }), LIMITS), {
    notice: 120_000,
    warning: 130_000,
    hardStop: undefined,
  });
});

test("a warning that leaves no room for the handoff before pi's own compaction moves down, and the notice with it", () => {
  const late = thresholds({ notice: percent(90), warning: percent(95) });

  assert.deepEqual(effectiveThresholds(late, LIMITS), { notice: 172_000, warning: 172_000, hardStop: undefined });
  assert.equal(effectiveThresholds(late, { ...LIMITS, automaticCompactionAt: undefined }).warning, 190_000);
});

test("a very small context window keeps half of the way to pi's own compaction before the warning", () => {
  const small = { contextWindow: 20_000, automaticCompactionAt: 10_000, keepRecentTokens: 1000 };

  assert.deepEqual(effectiveThresholds(thresholds(), small), { notice: 5000, warning: 5000, hardStop: undefined });
});

test("thresholds in the wrong order act together at the warning", () => {
  assert.deepEqual(effectiveThresholds(thresholds({ notice: percent(80), warning: percent(70), hardStop: percent(50) }), LIMITS), {
    notice: 140_000,
    warning: 140_000,
    hardStop: 140_000,
  });
});

test("a threshold takes effect at its exact size", () => {
  const effective = { notice: 100, warning: 200, hardStop: 300 };

  assert.deepEqual(
    [99, 100, 199, 200, 299, 300].map((size) => levelAt(size, effective)),
    ["below", "notice", "notice", "warning", "warning", "hard_stop"],
  );
  assert.equal(levelAt(1000, { ...effective, hardStop: undefined }), "warning");
});
