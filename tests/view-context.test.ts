import assert from "node:assert/strict";
import { test } from "node:test";

import { call, handOff, load, type PiSession, say, startPiSession, textOfMessage } from "./support/pi-session.ts";

/** What view_context gave the agent before its request number `index`. */
function viewBefore(pi: PiSession, index: number) {
  return JSON.parse(textOfMessage(pi.requests[index]?.at(-1)));
}

test("view_context shows the size, the limits and the thresholds of the model", async (context) => {
  const pi = await startPiSession(context, {
    config: '{"notice": "50%", "models": {"faux/large": {"warning": 64000, "hardStop": "80%"}, "faux/small": {"warning": 1}}}',
    steps: [load(52_000), call("view_context"), say("Done.")],
  });

  await pi.session().prompt("Work.");

  const { used_tokens: used, used_percent: percent, ...view } = viewBefore(pi, 2);

  assert.ok(used > 52_000 && used < 55_000, String(used));
  assert.ok(percent > 52 && percent < 55, String(percent));
  assert.deepEqual(view, {
    model: "faux/large",
    context_window: 100_000,
    level: "notice",
    thresholds: {
      notice: { tokens: 50_000, percent: 50 },
      warning: { tokens: 64_000, percent: 64 },
      hard_stop: { tokens: 80_000, percent: 80 },
    },
    pi_compacts_at: { tokens: 99_000, percent: 99 },
    can_compact: true,
  });
});

test("the thresholds follow a change of the model", async (context) => {
  const pi = await startPiSession(context, {
    config: '{"models": {"faux/small": {"notice": 4000, "warning": "50%"}}}',
    steps: [call("view_context"), say("Done."), call("view_context"), say("Done.")],
  });

  await pi.session().prompt("Look.");

  const small = pi.session().modelRuntime.getModel("faux", "small");

  assert.ok(small);
  await pi.session().setModel(small);
  await pi.session().prompt("Look again.");

  const thresholdsOf = (index: number) => {
    const { model, thresholds } = viewBefore(pi, index);

    return [model, thresholds.notice.tokens, thresholds.warning.tokens];
  };

  assert.deepEqual(thresholdsOf(1), ["faux/large", 60_000, 75_000]);
  assert.deepEqual(thresholdsOf(3), ["faux/small", 4000, 10_000]);
});

test("the size after a compaction is known again from the next response", async (context) => {
  const pi = await startPiSession(context, { steps: [load(52_000), handOff("note"), call("view_context"), say("Done.")] });

  await pi.session().prompt("Work.");

  const { used_tokens: used, level } = viewBefore(pi, 3);

  assert.equal(level, "below");
  assert.ok(used > 0 && used < 10_000, String(used));
});
