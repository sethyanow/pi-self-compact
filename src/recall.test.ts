import assert from "node:assert/strict";
import { test } from "node:test";

import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

import { listView, recallRequest, recallView } from "./recall.ts";

type Message = SessionMessageEntry["message"];

const user = (text: string): UserMessage => ({ role: "user", content: text, timestamp: 0 });

const say = (text: string): AssistantMessage => fauxAssistantMessage(text);

/** The time of an entry, `second` seconds after 10:00. */
const at = (second: number) => `2026-12-20T10:00:${String(second).padStart(2, "0")}.000Z`;

/** A branch of one message entry per message. Entry `n` has the id `en` and its time is 10:00:0n. */
function branchOf(messages: readonly Message[]): SessionEntry[] {
  return messages.map((message, index) => ({
    type: "message",
    id: `e${index}`,
    parentId: index === 0 ? null : `e${index - 1}`,
    timestamp: at(index),
    message,
  }));
}

test("the exchanges behind ids come back with who spoke, when, and the exchanges around them", () => {
  const branch = branchOf([user("Ship the parser."), say("I propose plan X."), user("Plan X it is."), say("I start with the lexer.")]);

  const view = recallView(branch, { kind: "ids", ids: ["e3", "e1"] });

  assert.deepEqual(view, {
    entries: [
      { id: "e1", speaker: "assistant", time: "2026-12-20T10:00:01.000Z", text: "I propose plan X.", previous: "e0", next: "e2" },
      { id: "e3", speaker: "assistant", time: "2026-12-20T10:00:03.000Z", text: "I start with the lexer.", previous: "e2", next: null },
    ],
    continue_from: null,
    missing: [],
    omitted: [],
    not_exchanges: [],
  });
});

test("an id that is not on the branch, one that an edit leaves out, and one of an entry that says nothing are named apart, and an edit shows its replacement", () => {
  const branch: SessionEntry[] = [
    ...branchOf([user("Ship the parser."), say("I propose plan X."), user("Go with plan Y instead."), say("I start with the lexer.")]),
    { type: "custom", id: "e4", parentId: "e3", timestamp: "2026-12-20T10:00:04.000Z", customType: "other", data: { count: 1 } },
    { type: "context_edit", id: "e5", parentId: "e4", timestamp: "2026-12-20T10:00:05.000Z", targetId: "e2", replacement: null },
    {
      type: "context_edit",
      id: "e6",
      parentId: "e5",
      timestamp: "2026-12-20T10:00:06.000Z",
      targetId: "e1",
      replacement: { content: "I propose plan Z instead." },
    },
  ];

  const view = recallView(branch, { kind: "ids", ids: ["e2", "e1", "e0", "e4", "zz9"] });

  assert.deepEqual(view, {
    entries: [
      { id: "e0", speaker: "user", time: "2026-12-20T10:00:00.000Z", text: "Ship the parser.", previous: null, next: "e1" },
      {
        id: "e1",
        speaker: "assistant",
        time: "2026-12-20T10:00:01.000Z",
        text: "I propose plan Z instead.",
        previous: "e0",
        next: "e3",
      },
    ],
    continue_from: null,
    missing: ["zz9"],
    omitted: ["e2"],
    not_exchanges: ["e4"],
  });
});

const IMAGE = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };

test("an exchange keeps its text and its tool calls, and leaves out thinking, image data and signatures", () => {
  const branch = branchOf([
    { role: "user", content: [{ type: "text", text: "What is wrong here?" }, IMAGE], timestamp: 0 },
    fauxAssistantMessage(
      [fauxThinking("Let me look at it."), fauxText("I will read the file."), fauxToolCall("read", { path: "src/index.ts" })],
      {
        stopReason: "toolUse",
      },
    ),
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: "line one", textSignature: "signature-of-the-provider" }, IMAGE],
      isError: false,
      timestamp: 0,
    },
  ]);

  const view = recallView(branch, { kind: "ids", ids: ["e0", "e1", "e2"] });

  assert.deepEqual(
    view.entries.map(({ speaker, text }) => [speaker, text]),
    [
      ["user", "What is wrong here?\n[image not included]"],
      ["assistant", 'I will read the file.\n→ read({"path":"src/index.ts"})'],
      ["tool: read", "line one\n[image not included]"],
    ],
  );
});

/** One entry of a branch by hand. `parent` is the id of the entry before it, and `second` is the second of its time. */
function entry(id: string, parent: string | null, message: Message, second = 0): SessionEntry {
  return { type: "message", id, parentId: parent, timestamp: at(second), message };
}

test("a message of an extension and a shell command are exchanges. The prompt, a summary, the state of an extension and a command that stays from the model are not", () => {
  const shell = (id: string, parent: string, command: string, excludeFromContext?: boolean): SessionEntry =>
    entry(id, parent, {
      role: "bashExecution",
      command,
      output: "3 tests passed",
      exitCode: 0,
      cancelled: false,
      truncated: false,
      timestamp: 0,
      ...(excludeFromContext !== undefined && { excludeFromContext }),
    });

  const branch: SessionEntry[] = [
    entry("s0", null, { role: "system", content: "You are a coding assistant.", timestamp: 0 }),
    entry("u1", "s0", user("Run the tests.")),
    entry("c2", "u1", { role: "custom", customType: "other-extension", content: "CI is green.", display: true, timestamp: 0 }),
    shell("b3", "c2", "npm test"),
    shell("b4", "b3", "rm -rf tmp", true),
    {
      type: "compaction",
      id: "k5",
      parentId: "b4",
      timestamp: "2026-12-20T10:00:05.000Z",
      summary: "SUMMARY",
      firstKeptEntryId: "u1",
      tokensBefore: 100,
    },
    entry("a6", "k5", say("All done."), 6),
    { type: "custom", id: "x7", parentId: "a6", timestamp: "2026-12-20T10:00:07.000Z", customType: "other-state", data: { count: 1 } },
  ];

  const view = recallView(branch, { kind: "ids", ids: ["s0", "u1", "c2", "b3", "b4", "k5", "a6", "x7"] });

  assert.deepEqual(view, {
    entries: [
      { id: "u1", speaker: "user", time: "2026-12-20T10:00:00.000Z", text: "Run the tests.", previous: null, next: "c2" },
      {
        id: "c2",
        speaker: "custom: other-extension",
        time: "2026-12-20T10:00:00.000Z",
        text: "CI is green.",
        previous: "u1",
        next: "b3",
      },
      {
        id: "b3",
        speaker: "shell",
        time: "2026-12-20T10:00:00.000Z",
        text: "Ran `npm test`\n```\n3 tests passed\n```",
        previous: "c2",
        next: "a6",
      },
      { id: "a6", speaker: "assistant", time: "2026-12-20T10:00:06.000Z", text: "All done.", previous: "b3", next: null },
    ],
    continue_from: null,
    missing: [],
    omitted: [],
    not_exchanges: ["s0", "b4", "k5", "x7"],
  });
});

test("a long result stops at 12,000 characters and goes on from continue_from, so that the pages give the whole text", () => {
  const firstText = "a".repeat(12_500);
  const branch = branchOf([user(firstText), user("b".repeat(200)), user("c".repeat(300))]);

  const first = recallView(branch, { kind: "ids", ids: ["e0", "e1", "e2"] });

  assert.deepEqual(
    first.entries.map(({ id, text }) => [id, text]),
    [["e0", "a".repeat(12_000)]],
  );
  assert.equal(first.continue_from, "e0:12000 e1:0 e2:0");

  const continued = recallRequest({ continue_from: "e0:12000 e1:0 e2:0" });

  assert.ok(continued.kind === "continue");

  const rest = recallView(branch, continued);

  assert.deepEqual(
    rest.entries.map(({ id, text }) => [id, text.length]),
    [
      ["e0", 500],
      ["e1", 200],
      ["e2", 300],
    ],
  );
  assert.equal(rest.continue_from, null);
  assert.equal(first.entries[0]?.text.concat(rest.entries[0]?.text ?? ""), firstText);
});

test("a page fills up with whole exchanges, and an exchange without text does not hold the next one back", () => {
  const branch = branchOf([user("a".repeat(6000)), user("b".repeat(6000)), user("c"), say("")]);

  const first = recallView(branch, { kind: "ids", ids: ["e0", "e1", "e2"] });

  assert.deepEqual(
    first.entries.map(({ id, text }) => [id, text.length]),
    [
      ["e0", 6000],
      ["e1", 6000],
    ],
  );
  assert.equal(first.continue_from, "e2:0");

  const withEmpty = recallView(branch, { kind: "ids", ids: ["e3", "e2"] });

  assert.deepEqual(
    withEmpty.entries.map(({ id, text }) => [id, text]),
    [
      ["e2", "c"],
      ["e3", ""],
    ],
  );
  assert.equal(withEmpty.continue_from, null);
});

test("arguments that go together badly are refused before anything is read", () => {
  const together = /Pass ids, before or continue_from, not two of them/;

  assert.throws(() => recallRequest({ ids: ["e0"], before: "e1" }), together);
  assert.throws(() => recallRequest({ ids: ["e0"], continue_from: "e0:0" }), together);
  assert.throws(() => recallRequest({ before: "e1", continue_from: "e0:0" }), together);

  assert.throws(() => recallRequest({ ids: [] }), /ids is empty/);
  assert.throws(() => recallRequest({ ids: Array.from({ length: 21 }, (_, index) => `e${index}`) }), /at most 20 ids/);

  const notGiven = /continue_from "\S*" is not what recall_context gave back/;

  for (const continue_from of ["", "e0", "e0:x", "e0:1:2", "e0:-1", "e0:1.5", "e0:1 e1"]) {
    assert.throws(() => recallRequest({ continue_from }), notGiven);
  }
});

const listed = (id: string, preview: string) => ({ id, speaker: "user", time: at(Number(id.slice(1))), preview });

test("without arguments the latest 20 exchanges are listed with a preview and their ids, and before pages back to the start", () => {
  const branch = branchOf([
    ...Array.from({ length: 24 }, (_, index) => user(`Message ${index}.\n  Second line of ${index}.`)),
    user("x".repeat(130)),
  ]);

  const latest = listView(branch, undefined);

  assert.deepEqual(latest, {
    entries: [
      ...Array.from({ length: 19 }, (_, index) => listed(`e${index + 5}`, `Message ${index + 5}. Second line of ${index + 5}.`)),
      listed("e24", `${"x".repeat(120)}…`),
    ],
    before: "e5",
  });

  const earlier = listView(branch, latest.before);

  assert.deepEqual(earlier, {
    entries: Array.from({ length: 5 }, (_, index) => listed(`e${index}`, `Message ${index}. Second line of ${index}.`)),
    before: null,
  });
});

test("before takes any entry of the branch, and an id that is not on the branch is refused", () => {
  const branch: SessionEntry[] = [
    entry("s0", null, { role: "system", content: "You are a coding assistant.", timestamp: 0 }),
    entry("u1", "s0", user("One.")),
    entry("c2", "u1", { role: "custom", customType: "other-extension", content: "Two.", display: true, timestamp: 0 }),
    {
      type: "compaction",
      id: "k3",
      parentId: "c2",
      timestamp: "2026-12-20T10:00:03.000Z",
      summary: "SUMMARY",
      firstKeptEntryId: "u1",
      tokensBefore: 100,
    },
    entry("a4", "k3", say("Three."), 4),
    { type: "custom", id: "x5", parentId: "a4", timestamp: "2026-12-20T10:00:05.000Z", customType: "other-state", data: { count: 1 } },
  ];

  const beforeSummary = listView(branch, "k3");

  assert.deepEqual(
    beforeSummary.entries.map(({ id, speaker, preview }) => [id, speaker, preview]),
    [
      ["u1", "user", "One."],
      ["c2", "custom: other-extension", "Two."],
    ],
  );
  assert.equal(beforeSummary.before, null);

  const latest = listView(branch, "x5");

  assert.deepEqual(
    latest.entries.map(({ id }) => id),
    ["u1", "c2", "a4"],
  );
  assert.equal(latest.before, null);

  assert.throws(() => listView(branch, "nope"), /Entry nope is not on the active branch/);
});

test("without ids, before or continue_from the tool lists, and before alone pages", () => {
  assert.deepEqual(recallRequest({}), { kind: "list", before: undefined });
  assert.deepEqual(recallRequest({ before: "e5" }), { kind: "list", before: "e5" });
  assert.throws(() => recallRequest({ before: "not an id" }), /is not an entry id/);
});
