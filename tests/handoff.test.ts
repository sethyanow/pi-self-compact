import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

import { COMPACTION_LOG_ENTRY, type CompactionLogEntry } from "../src/compaction-log.ts";
import { handOff, load, type PiSession, say, startPiSession, textOfMessage, textOfRequest } from "./support/pi-session.ts";

const NOTE = '## Intent\n\nShip the parser.\n\n## Next\n\nRun `pnpm test`, then "commit".\n\tA tab and two spaces  ';

function timesIn(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** How often the agent got the note as a message, over the whole branch. */
function deliveries(pi: PiSession, note: string): number {
  return pi.branch().filter((entry) => entry.type === "custom_message" && JSON.stringify(entry.content).includes(JSON.stringify(note)))
    .length;
}

function compactions(pi: PiSession): number {
  return pi.branch().filter((entry) => entry.type === "compaction").length;
}

test("a handoff during the work compacts the context and comes back word for word, and the work goes on in the same prompt", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff(NOTE), say("All done.")] });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 3);

  const resumed = textOfRequest(pi.requests[2]);

  assert.equal(timesIn(resumed, NOTE), 1);
  assert.ok(resumed.indexOf("SUMMARY") < resumed.indexOf(NOTE), "pi's own summary comes first");
  assert.equal(timesIn(resumed, "datadata"), 0);
  assert.equal(textOfMessage(pi.requests[2]?.at(-1)).includes("not a person"), true);
});

test("the handoff is in the session before the compaction starts", async (context) => {
  let savedAtSummary: boolean | undefined;

  const pi = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE), say("All done.")],
    summaries: [
      () => {
        savedAtSummary = readFileSync(pi.session().sessionFile ?? "", "utf8").includes('"customType":"self-compact-handoff"');

        return say("SUMMARY");
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");

  assert.equal(savedAtSummary, true);
});

test("the delivery names the session log and the entry of the handoff in it", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff(NOTE), say("All done.")] });

  await pi.session().prompt("Ship the parser.");

  const [, file, id] = /session log (\S+\.jsonl)\. This handoff is entry (\w+)\./.exec(textOfRequest(pi.requests[2])) ?? [];

  const entries = readFileSync(file ?? "", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

  assert.equal(entries.find((entry) => entry.id === id)?.data.note, NOTE);
});

for (const [situation, steps] of [
  ["says that it waits", [load(3000), handOff(NOTE, false)]],
  ["was asked for the handoff after it had stopped", [load(80_000), say("Which of the two?"), handOff(NOTE)]],
] as const) {
  test(`an agent that ${situation} gets the handoff back and does not start again`, async (context) => {
    const pi = await startPiSession(context, { steps });

    await pi.session().prompt("Ship the parser.");

    assert.equal(compactions(pi), 1);
    assert.equal(deliveries(pi, NOTE), 1);
    assert.equal(pi.requests.length, steps.length);
  });
}

test("an agent that once declined a handoff goes on after a later one, also when another extension started the work", async (context) => {
  let startWork: (() => void) | undefined;

  const pi = await startPiSession(context, {
    steps: [load(80_000), say("Done."), say("I want no compaction."), load(1), handOff(NOTE), say("All done.")],
    extensions: [
      (other) => {
        startWork = () => {
          other.sendMessage({ customType: "other", content: "Now the next part.", display: false }, { triggerTurn: true });
        };
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");
  startWork?.();
  await pi.until(() => pi.requests.length === 6 && pi.session().isIdle);

  assert.deepEqual([compactions(pi), pi.session().getLastAssistantText()], [1, "All done."]);
});

test("the next prompt of the user has the waiting handoff in front of it", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff(NOTE, false), say("Then I take the first.")] });

  await pi.session().prompt("Ship the parser.");
  await pi.session().prompt("Take the first.");

  const texts = (pi.requests[2] ?? []).map(textOfMessage);

  assert.ok(texts.findIndex((text) => text.includes(NOTE)) < texts.indexOf("Take the first."));
  assert.equal(texts.at(-1), "Take the first.");
});

test("each of several handoffs in one prompt comes back once, and it names the one before it", async (context) => {
  const pi = await startPiSession(context, {
    steps: [load(3000), handOff("first note"), load(3000), handOff("second note"), load(3000), handOff("third note"), say("All done.")],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(compactions(pi), 3);
  assert.deepEqual(
    ["first note", "second note", "third note"].map((note) => deliveries(pi, note)),
    [1, 1, 1],
  );

  const handoffs = pi.branch().filter((entry) => entry.type === "custom" && entry.customType === "self-compact-handoff");

  assert.ok(textOfRequest(pi.requests.at(-1)).includes(`Your previous handoff is entry ${handoffs[1]?.id}.`));
});

test("a handoff next to another tool call is refused, and the other call runs", async (context) => {
  const pi = await startPiSession(context, {
    steps: [
      load(3000),
      fauxAssistantMessage([fauxText("Both."), fauxToolCall("self_compact", { note_to_self: NOTE }), fauxToolCall("load", { tokens: 1 })], {
        stopReason: "toolUse",
      }),
      say("I see."),
    ],
  });

  await pi.session().prompt("Ship the parser.");

  const results = (pi.requests[2] ?? []).slice(-2).map(textOfMessage);

  assert.match(results[0] ?? "", /only tool call/);
  assert.equal(results[1], "data");
  assert.equal(compactions(pi), 0);
});

for (const [reason, steps] of [
  ["is empty", [load(3000), handOff(" \n"), say("I see.")]],
  ["comes when the whole conversation is recent", [handOff(NOTE), say("I see.")]],
] as const) {
  test(`a handoff that ${reason} is refused, and the agent works on`, async (context) => {
    const pi = await startPiSession(context, { steps });

    await pi.session().prompt("Ship the parser.");

    assert.match(textOfMessage(pi.requests.at(-1)?.at(-1)), /No handoff was saved/);
    assert.equal(compactions(pi), 0);
  });
}

const BROKEN = fauxAssistantMessage([], { stopReason: "error", errorMessage: "the provider is down" });

test("after a failed compaction the agent works on with its context, and a second failure stops it", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [load(3000), handOff("first note"), load(1), handOff("second note")],
    summaries: [BROKEN, BROKEN],
  });

  await pi.session().prompt("Ship the parser.");
  await pi.until(() => pi.notifications.length > 0);

  assert.equal(pi.requests.length, 4);
  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /the provider is down/);
  assert.ok(textOfRequest(pi.requests[2]).includes("datadata"), "the context did not change");
  assert.deepEqual([deliveries(pi, "first note"), deliveries(pi, "second note")], [0, 0]);
  assert.equal(pi.notifications[0]?.level, "error");
});

test("a compaction that the user cancels leaves the agent stopped, and /compact then gives the handoff back", async (context) => {
  const pi = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE)],
    summaries: [
      () => {
        pi.session().abortCompaction();

        return say("too late");
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual([pi.requests.length, compactions(pi), deliveries(pi, NOTE)], [2, 0, 0]);

  await pi.session().compact();

  assert.deepEqual([pi.requests.length, compactions(pi), deliveries(pi, NOTE)], [2, 1, 1]);
});

test("after a cancelled compaction and unrelated conversation, a later manual or automatic compaction does not resurrect the old note", async (context) => {
  const manual = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE), say("Unrelated reply.")],
    summaries: [
      () => {
        manual.session().abortCompaction();

        return say("too late");
      },
    ],
  });

  await manual.session().prompt("Ship the parser.");
  assert.deepEqual([compactions(manual), deliveries(manual, NOTE)], [0, 0]);

  await manual.session().prompt("Actually let us discuss something else.");
  await manual.session().compact();

  assert.deepEqual([compactions(manual), deliveries(manual, NOTE)], [1, 0]);

  const automatic = await startPiSession(context, {
    compaction: { reserveTokens: 90_000 },
    steps: [load(3000), handOff(NOTE), load(9000), say("Unrelated reply.")],
    summaries: [
      () => {
        automatic.session().abortCompaction();

        return say("too late");
      },
    ],
  });

  await automatic.session().prompt("Ship the parser.");
  assert.deepEqual([compactions(automatic), deliveries(automatic, NOTE)], [0, 0]);

  await automatic.session().prompt("Actually let us discuss something else.");

  assert.deepEqual([compactions(automatic), deliveries(automatic, NOTE)], [1, 0]);
});

test("a message that arrives around the handoff is kept and the first handoff still compacts when the run settles", async (context) => {
  const pi = await startPiSession(context, {
    steps: [
      load(3000),
      async () => {
        await pi.session().prompt("Stop. Do not ship it.", { streamingBehavior: "steer" });

        return handOff(NOTE, false);
      },
      say("I stopped."),
    ],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.deepEqual([pi.requests.length, compactions(pi), deliveries(pi, NOTE)], [3, 1, 1]);
  assert.ok(textOfRequest(pi.requests[2]).includes("Stop. Do not ship it."));
});

test("follow-ups from another extension right after self_compact do not discard the handoff or ask for a rewrite", async (context) => {
  const pi = await startPiSession(context, {
    steps: [load(80_000), handOff(NOTE, false), say("Noted first update."), say("Noted second update.")],
    extensions: [
      (other) => {
        other.on("tool_execution_end", (event) => {
          if (event.toolName !== "self_compact") return;

          other.sendUserMessage("Worker A finished Linux CI.", { deliverAs: "followUp" });
          other.sendMessage(
            { customType: "other-alert", content: "Worker B opened a PR.", display: true },
            { triggerTurn: true, deliverAs: "followUp" },
          );
        });
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(compactions(pi), 1);
  assert.equal(deliveries(pi, NOTE), 1);
  assert.equal(pi.requests.length, 4);

  const afterSave = textOfRequest(pi.requests[3]?.slice(pi.requests[1]?.length));

  assert.equal(timesIn(afterSave, "Worker A finished Linux CI."), 1);
  assert.equal(timesIn(afterSave, "Worker B opened a PR."), 1);
  assert.ok(!afterSave.includes("call self_compact again"), afterSave);
  assert.ok(!afterSave.includes("past the warning threshold"), afterSave);
});

test("a second self_compact call while the first handoff is still waiting preserves the first note", async (context) => {
  const pi = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE, false), handOff("shorter rewrite", false)],
    extensions: [
      (other) => {
        let sent = false;

        other.on("tool_execution_end", (event) => {
          if (event.toolName !== "self_compact" || sent) return;

          sent = true;
          other.sendUserMessage("CI update arrived.", { deliverAs: "followUp" });
        });
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(compactions(pi), 1);
  assert.equal(deliveries(pi, NOTE), 1);
  assert.equal(deliveries(pi, "shorter rewrite"), 0);
  assert.equal(pi.branch().filter((entry) => entry.type === "custom" && entry.customType === "self-compact-handoff").length, 1);
});

test("a follow-up sent by another extension when the run settles waits for compaction and sees the handoff first", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [load(3000), handOff(NOTE, false), say("Handled after compaction.")],
    extensions: [
      (other) => {
        let sent = false;

        other.on("agent_settled", () => {
          if (sent) return;

          sent = true;
          other.sendUserMessage("Follow-up sent on settle.");
        });
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");
  await pi.until(() => pi.requests.length === 3 && pi.session().isIdle);

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(compactions(pi), 1);
  assert.equal(deliveries(pi, NOTE), 1);

  const texts = (pi.requests[2] ?? []).map(textOfMessage);

  assert.equal(texts.filter((text) => text.includes(NOTE)).length, 1);
  assert.equal(texts.filter((text) => text === "Follow-up sent on settle.").length, 1);
  assert.ok(texts.findIndex((text) => text.includes(NOTE)) < texts.indexOf("Follow-up sent on settle."));
});

test("follow-ups from another extension during compaction come once each after the handoff, and take the place of the automatic restart", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [load(3000), handOff(NOTE), say("Handled user follow-up."), say("Handled custom alert.")],
    summaries: [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));

        return say("SUMMARY");
      },
    ],
    extensions: [
      (other) => {
        other.on("session_before_compact", () => {
          setTimeout(() => {
            other.sendUserMessage("User follow-up during compaction.", { deliverAs: "followUp" });
            other.sendMessage(
              { customType: "other-alert", content: "Custom alert during compaction.", display: true },
              { triggerTurn: true, deliverAs: "followUp" },
            );
          }, 10);
        });
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");
  await pi.until(() => pi.requests.length === 4 && pi.session().isIdle);
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.deepEqual(pi.extensionErrors, []);
  assert.deepEqual([compactions(pi), deliveries(pi, NOTE), pi.requests.length], [1, 1, 4]);

  const afterCompaction = textOfRequest(pi.requests[3]);

  assert.equal(timesIn(afterCompaction, NOTE), 1);
  assert.equal(timesIn(afterCompaction, "User follow-up during compaction."), 1);
  assert.equal(timesIn(afterCompaction, "Custom alert during compaction."), 1);
  assert.ok(afterCompaction.indexOf(NOTE) < afterCompaction.indexOf("User follow-up during compaction."));
  assert.ok(afterCompaction.indexOf(NOTE) < afterCompaction.indexOf("Custom alert during compaction."));
});

test("a run that the user stops right after the handoff is not compacted", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff(NOTE)] });

  pi.session().subscribe((event) => {
    if (event.type === "tool_execution_end" && event.toolName === "self_compact") void pi.session().abort();
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [0, 0]);

  await pi.session().compact();

  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [1, 0]);
});

test("a session that opens again does not get a handoff that the agent has back", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff(NOTE, false), say("Hello.")] });

  await pi.session().prompt("Ship the parser.");

  const file = pi.session().sessionFile ?? "";

  await pi.runtime.newSession();
  assert.equal(deliveries(pi, NOTE), 0);

  await pi.runtime.switchSession(file);
  assert.deepEqual([deliveries(pi, NOTE), pi.requests.length], [1, 2]);
});

test("what the user types during the compaction comes after the handoff and takes the place of the automatic restart", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [load(3000), handOff(NOTE), say("Yes, the other one first.")],
    extensions: [
      (other) => {
        // Another extension looks at the text first, so the prompt does not start at once.
        other.on("input", async () => {
          for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
        });
      },
    ],
  });

  // Pi's terminal holds the text until the compaction ends, and then it sends the text.
  pi.session().subscribe((event) => {
    if (event.type === "compaction_end") void pi.session().prompt("Do the other one first.", { streamingBehavior: "steer" });
  });

  await pi.session().prompt("Ship the parser.");
  await pi.until(() => pi.requests.length === 3 && pi.session().isIdle);

  const texts = (pi.requests[2] ?? []).map(textOfMessage);

  assert.equal(texts.at(-1), "Do the other one first.");
  assert.equal(texts.filter((text) => text.includes(NOTE)).length, 1);
});

test("a new session during the compaction gets nothing from the old one", async (context) => {
  let replaced: Promise<unknown> | undefined;

  const pi = await startPiSession(context, {
    ui: true,
    steps: [load(3000), handOff(NOTE), say("Hello.")],
    summaries: [
      () => {
        replaced = pi.runtime.newSession();

        return say("too late");
      },
    ],
  });

  await pi.session().prompt("Ship the parser.");
  await pi.until(() => replaced !== undefined);
  await replaced;
  await pi.session().prompt("Hi.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 3);
  assert.equal(textOfRequest(pi.requests[2]).trim(), "Hi.");
  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [0, 0]);
});

test("a new session right after the handoff starts clean", async (context) => {
  let replaced: Promise<unknown> | undefined;
  const pi = await startPiSession(context, { ui: true, steps: [load(3000), handOff(NOTE), say("Hello.")] });

  pi.session().subscribe((event) => {
    if (event.type === "tool_execution_end" && event.toolName === "self_compact") replaced = pi.runtime.newSession();
  });

  await pi.session().prompt("Ship the parser.");
  await replaced;
  await pi.session().prompt("Hi.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.deepEqual([pi.summaryRequests.length, compactions(pi), deliveries(pi, NOTE)], [0, 0, 0]);
  assert.equal(textOfRequest(pi.requests[2]).trim(), "Hi.");
});

test("a new session right after compaction cancels the automatic restart and starts clean", async (context) => {
  let replaced: Promise<unknown> | undefined;
  const pi = await startPiSession(context, { ui: true, steps: [load(3000), handOff(NOTE), say("Hello.")] });

  pi.session().subscribe((event) => {
    if (event.type === "agent_settled") replaced = pi.runtime.newSession();
  });

  await pi.session().prompt("Ship the parser.");
  await replaced;
  await pi.session().prompt("Hi.");
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 3);
  assert.equal(textOfRequest(pi.requests[2]).trim(), "Hi.");
  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [0, 0]);
});

/** Writes a session that pi left while the agent's handoff waited, as after a crash. `compacted`: pi compacted, and stopped before it gave the handoff back. */
function leftWithHandoff(session: SessionManager, compacted: boolean): void {
  const toolCallId = (call: AssistantMessage) => call.content.find((block) => block.type === "toolCall")?.id ?? "";
  const read = load(3000);
  const handoff = handOff(NOTE);

  session.appendMessage({ role: "user", content: "Ship the parser.", timestamp: 1 });
  session.appendMessage({ ...read, timestamp: 2 });
  session.appendMessage(toolResult(toolCallId(read), "load", "data".repeat(3000)));
  session.appendMessage({ ...handoff, timestamp: 4 });
  session.appendMessage(toolResult(toolCallId(handoff), "self_compact", "Handoff saved."));
  session.appendCustomEntry("self-compact-handoff", { note: NOTE, resume: true });

  if (compacted) session.appendCompaction("SUMMARY", session.getLeafId() ?? "", 3000);
}

function toolResult(toolCallId: string, toolName: string, text: string) {
  return { role: "toolResult" as const, toolCallId, toolName, content: [{ type: "text" as const, text }], isError: false, timestamp: 3 };
}

test("a session that opens after pi stopped before it gave the handoff back starts nothing, and /self-compact last shows the note", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], history: (session) => leftWithHandoff(session, true) });

  await pi.session().prompt("/self-compact last");

  assert.deepEqual([pi.requests.length, deliveries(pi, NOTE)], [0, 0]);
  assert.ok(pi.notifications.at(-1)?.message.endsWith(NOTE));
});

test("a handoff that waited when pi stopped does not come back with a later compaction or prompt", async (context) => {
  const pi = await startPiSession(context, { steps: [say("Hello.")], history: (session) => leftWithHandoff(session, false) });

  await pi.session().compact();
  await pi.session().prompt("Hi.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [1, 0]);
  assert.equal(timesIn(textOfRequest(pi.requests[0]), NOTE), 0);
});

test("pi's own compaction right after a handoff gives it back and lets the work go on", async (context) => {
  const longNote = "An important detail. ".repeat(600);

  // The handoff takes the context from below 5,000 tokens, where pi compacts by itself, to above it.
  const pi = await startPiSession(context, {
    compaction: { reserveTokens: 95_000 },
    steps: [load(2500), handOff(longNote), say("All done.")],
  });

  const reasons: string[] = [];

  pi.session().subscribe((event) => {
    if (event.type === "compaction_start") reasons.push(event.reason);
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual(reasons, ["threshold"]);
  assert.deepEqual([deliveries(pi, longNote), pi.requests.length], [1, 3]);
});

test("pi's own recovery from a context that is too large works without a handoff", async (context) => {
  const tooLarge = fauxAssistantMessage([], { stopReason: "error", errorMessage: "prompt is too long: 213462 tokens > 200000 maximum" });
  const pi = await startPiSession(context, { steps: [load(3000), tooLarge, say("All done.")] });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual([compactions(pi), pi.requests.length], [1, 3]);
  assert.equal(pi.session().getLastAssistantText(), "All done.");
  assert.ok(!textOfRequest(pi.requests[2]).includes("pi-self-compact"));
});

/** What the extension wrote into the session log about compactions. */
function logEntries(pi: PiSession): CompactionLogEntry[] {
  return pi.branch().flatMap((entry) => {
    if (entry.type !== "custom" || entry.customType !== COMPACTION_LOG_ENTRY) return [];

    // SAFETY: only CompactionLog writes entries of this type, and it writes CompactionLogEntry data.
    return [entry.data as CompactionLogEntry];
  });
}

test("the session log has when the compaction started, how long the handoff waited, and how it ended, and no message text", async (context) => {
  const pi = await startPiSession(context, {
    steps: [load(3000), handOff("PRIVATE NOTE", false), say("PRIVATE ANSWER")],
    summaries: [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));

        return say("PRIVATE SUMMARY");
      },
    ],
    extensions: [
      (other) => {
        other.on("tool_execution_end", (event) => {
          if (event.toolName === "self_compact") other.sendUserMessage("PRIVATE FOLLOW-UP", { deliverAs: "followUp" });
        });
      },
    ],
  });

  await pi.session().prompt("PRIVATE PROMPT");

  const handoffId = pi.branch().find((entry) => entry.type === "custom" && entry.customType === "self-compact-handoff")?.id;
  const [started, ended, ...others] = logEntries(pi);

  assert.deepEqual(others, []);
  assert.ok(started?.kind === "compaction_started" && ended?.kind === "compaction_ended");
  assert.deepEqual([started.reason, started.handoffEntryId], ["manual", handoffId]);
  assert.ok(started.waitMs !== undefined && started.waitMs >= 0);
  assert.deepEqual([ended.outcome, ended.providerRequests, ended.error], ["succeeded", 1, undefined]);
  assert.ok(ended.durationMs >= 15, `${ended.durationMs}`);
  assert.doesNotMatch(JSON.stringify(logEntries(pi)), /PRIVATE/);
});

test("the session log has a failed compaction with its error and a cancelled one", async (context) => {
  const failing = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE, false)],
    summaries: [fauxAssistantMessage([], { stopReason: "error", errorMessage: "the provider is down\nAuthorization: Bearer abc123" })],
  });

  await failing.session().prompt("Ship the parser.");

  const failed = logEntries(failing).at(-1);

  assert.ok(failed?.kind === "compaction_ended");
  assert.equal(failed.outcome, "failed");
  assert.match(failed.error ?? "", /the provider is down Authorization: Bearer \[redacted\]/);

  const cancelling = await startPiSession(context, {
    steps: [load(3000), handOff(NOTE, false)],
    summaries: [
      () => {
        cancelling.session().abortCompaction();

        return say("too late");
      },
    ],
  });

  await cancelling.session().prompt("Ship the parser.");

  const cancelled = logEntries(cancelling).at(-1);

  assert.ok(cancelled?.kind === "compaction_ended");
  assert.deepEqual([cancelled.outcome, cancelled.error], ["cancelled", undefined]);
});

test("the session log counts each request when pi tries the summary again", async (context) => {
  const pi = await startPiSession(context, {
    retry: { enabled: true, maxRetries: 2, baseDelayMs: 5 },
    steps: [load(3000), handOff(NOTE, false)],
    summaries: [fauxAssistantMessage([], { stopReason: "error", errorMessage: "terminated" }), say("SUMMARY")],
  });

  await pi.session().prompt("Ship the parser.");

  assert.deepEqual([compactions(pi), deliveries(pi, NOTE)], [1, 1]);
  assert.deepEqual(
    logEntries(pi).map((entry) => (entry.kind === "compaction_ended" ? [entry.outcome, entry.providerRequests] : entry.kind)),
    ["compaction_started", ["succeeded", 2]],
  );
});
