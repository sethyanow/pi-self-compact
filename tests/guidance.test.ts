import assert from "node:assert/strict";
import { test } from "node:test";

import { call, handOff, load, type PiSession, say, startPiSession, textOfMessage, textOfRequest } from "./support/pi-session.ts";

// The context window has 100,000 tokens, so the notice is at 60,000 and the warning at 75,000.

/** For each request, how many automatic messages of the extension the model got in it and not in an earlier one. */
function newGuidance(pi: PiSession): number[] {
  const counts = pi.requests.map((messages) => messages.filter((message) => textOfMessage(message).startsWith("[pi-self-compact]")).length);

  return counts.map((count, index) => count - (counts[index - 1] ?? 0));
}

test("the agent hears once that the context passed the notice, and nothing stops it", async (context) => {
  const pi = await startPiSession(context, { steps: [load(30_000), load(32_000), load(1000), say("Done.")] });

  await pi.session().prompt("Work.");

  assert.deepEqual(newGuidance(pi), [0, 0, 1, 0]);
  assert.match(textOfRequest(pi.requests[2]), /You do not have to do anything now/);
});

test("at the warning the agent is asked for the handoff with the preparation of the user, and it can finish its step first", async (context) => {
  const pi = await startPiSession(context, {
    preparation: "Write the test results into RESULTS.md.",
    steps: [load(76_000), load(1), handOff("note"), say("Done.")],
  });

  await pi.session().prompt("Work.");

  assert.deepEqual(newGuidance(pi).slice(0, 3), [0, 1, 0]);

  const asked = textOfRequest(pi.requests[1]);

  assert.match(asked, /Finish the step that you are on/);
  assert.ok(asked.includes("Write the test results into RESULTS.md."));
  assert.equal(textOfMessage(pi.requests[2]?.at(-1)), "data");
  assert.equal(pi.summaryRequests.length > 0, true);
});

test("an agent that works on past the warning is asked again after the context grew by a twentieth of the window", async (context) => {
  const pi = await startPiSession(context, { steps: [load(76_000), load(3000), load(3000), handOff("note"), say("Done.")] });

  await pi.session().prompt("Work.");

  assert.deepEqual(newGuidance(pi).slice(0, 4), [0, 1, 0, 1]);
});

test("an agent that stops past the warning is asked once for the handoff, and it can stop without one", async (context) => {
  const pi = await startPiSession(context, { steps: [load(76_000), say("Done."), say("I want no compaction.")] });

  await pi.session().prompt("Work.");

  assert.deepEqual(newGuidance(pi), [0, 1, 1]);
  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /You had stopped/);
  assert.equal(pi.summaryRequests.length, 0);
});

test("a context that passed the notice at the end of the work brings the notice with the next prompt", async (context) => {
  const pi = await startPiSession(context, { steps: [say("word ".repeat(50_000)), say("Hello.")] });

  await pi.session().prompt("Write a long story.");
  await pi.session().prompt("Hi.");

  assert.deepEqual(newGuidance(pi), [0, 1]);
});

test("a context that is still past the warning after the compaction does not bring the next request at once", async (context) => {
  const pi = await startPiSession(context, {
    config: '{"notice": 1000, "warning": 2000}',
    steps: [load(4000), handOff("A long detail. ".repeat(1000)), load(600), call("view_context"), say("Done.")],
  });

  await pi.session().prompt("Work.");

  assert.equal(JSON.parse(textOfMessage(pi.requests[4]?.at(-1))).level, "warning");
  assert.equal(pi.requests.length, 5);
  assert.deepEqual(newGuidance(pi).slice(3), [0, 0]);
});

test("the agent is not asked for a handoff when the whole conversation is recent", async (context) => {
  const pi = await startPiSession(context, { compaction: { keepRecentTokens: 90_000 }, steps: [load(76_000), say("Done.")] });

  await pi.session().prompt("Work.");

  assert.deepEqual(newGuidance(pi), [0, 0]);
});

test("no tool is blocked while the hard stop is off", async (context) => {
  const pi = await startPiSession(context, { steps: [load(95_000), load(1), say("Done."), say("No.")] });

  await pi.session().prompt("Work.");

  assert.equal(textOfMessage(pi.requests[2]?.at(-1)), "data");
});

test("the hard stop still allows context checks, previews and the handoff", async (context) => {
  const pi = await startPiSession(context, {
    config: '{"hardStop": "90%"}',
    steps: [load(92_000), load(1), call("view_context"), call("recall_context"), handOff("note"), load(1), say("Done.")],
  });

  await pi.session().prompt("Work.");

  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /load call is blocked\..*past the hard stop/);
  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /self_compact, view_context and previews from recall_context/);
  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /when Pi exposes only codemode, blocking codemode can leave self_compact/);
  assert.equal(JSON.parse(textOfMessage(pi.requests[3]?.at(-1))).level, "hard_stop");
  const listed = JSON.parse(textOfMessage(pi.requests[4]?.at(-1)));

  assert.ok(listed.entries.some((entry: { preview: string }) => entry.preview === "Work."));
  assert.equal(textOfMessage(pi.requests[6]?.at(-1)), "data");
});

test("the tool carries the handoff prompt, and a file of the user replaces it", async (context) => {
  const promptFor = async (handoffPrompt?: string): Promise<string> => {
    const pi = await startPiSession(context, { steps: [], ...(handoffPrompt !== undefined && { handoffPrompt }) });

    return pi.session().getToolDefinition("self_compact")?.description ?? "";
  };

  const builtIn = await promptFor();

  for (const section of ["## Intent", "## Decisions", "## Verified work", "## Open threads", "## Evidence", "## Next"]) {
    assert.ok(builtIn.includes(section), section);
  }

  assert.ok(builtIn.includes("recall_context"), "the built-in prompt does not tell the author how to cite an exchange");

  const replaced = await promptFor("# Mine\n\nOnly the next step.");

  assert.ok(replaced.includes("# Mine\n\nOnly the next step."));
  assert.ok(!replaced.includes("## Intent"));
});
