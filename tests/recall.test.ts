import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionManager } from "@earendil-works/pi-coding-agent";

import {
  type Message,
  call,
  handOff,
  load,
  type PiSession,
  say,
  startPiSession,
  textOfMessage,
  textOfRequest,
} from "./support/pi-session.ts";

/** An exchange in a listing that recall_context gave. */
interface Listed {
  readonly id: string;
  readonly speaker: string;
  readonly preview: string;
}

/** An exchange that recall_context read back. */
interface Exchange {
  readonly id: string;
  readonly speaker: string;
  readonly time: string;
  readonly text: string;
  readonly previous: string | null;
  readonly next: string | null;
}

/** A page of exchanges that recall_context read back. */
interface ReadPage {
  readonly entries: readonly Exchange[];
  readonly continue_from: string | null;
  readonly missing: string[];
  readonly omitted: string[];
  readonly not_exchanges: string[];
}

/** The page of exchanges that recall_context gave as the last message of request number `index`. */
function pageBefore(pi: PiSession, index: number): ReadPage {
  return JSON.parse(textOfMessage(pi.requests[index]?.at(-1)));
}

/** The listing that recall_context gave in a request, wherever it is among the messages. */
function listingIn(messages: readonly Message[]): Listed[] {
  const listed = messages.map(textOfMessage).find((text) => text.startsWith('{"entries":'));

  assert.ok(listed, "the request has no listing");

  return JSON.parse(listed).entries;
}

function listedId(listing: readonly Listed[], start: string): string {
  const found = listing.find((entry) => entry.preview.startsWith(start));

  assert.ok(found, `no listed exchange starts with "${start}"`);

  return found.id;
}

test("a handoff cites a proposal and its answer by entry id, and after the compaction the agent reads both back word for word", async (context) => {
  const PROPOSAL = "I propose to ship the lexer first.";
  const ANSWER = "No. The parser comes first.";
  const cited: string[] = [];

  const pi = await startPiSession(context, {
    steps: [
      say(PROPOSAL),
      call("recall_context"),
      load(3000),
      (messages) =>
        handOff(
          `## Evidence\n\nThe proposal and the answer to it: entries ${listedId(listingIn(messages), PROPOSAL)}, ${listedId(listingIn(messages), ANSWER)}.`,
        ),
      (messages) => {
        const [, proposal, answer] = /^.*entries (\w+), (\w+)\..*$/m.exec(textOfRequest(messages)) ?? [];

        assert.ok(proposal && answer, textOfRequest(messages));

        cited.push(proposal, answer);

        return call("recall_context", { ids: [answer, proposal] });
      },
      say("All done."),
    ],
  });

  await pi.session().prompt("Ship the parser.");
  await pi.session().prompt(ANSWER);

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 6);

  // The compaction summarized the proposal, the answer and the listing away. Only recall_context brings them back.
  const afterCompaction = textOfRequest(pi.requests[5]);

  assert.ok(afterCompaction.includes("SUMMARY"));
  assert.equal(afterCompaction.split(PROPOSAL).length - 1, 1);
  assert.equal(afterCompaction.split(ANSWER).length - 1, 1);

  // The ids came in the other order. The exchanges come as the branch has them.
  const view = pageBefore(pi, 5);

  assert.deepEqual([view.missing, view.omitted, view.not_exchanges, view.continue_from], [[], [], [], null]);
  assert.deepEqual(
    view.entries.map(({ id, speaker, text }) => [id, speaker, text]),
    [
      [cited[0], "assistant", PROPOSAL],
      [cited[1], "user", ANSWER],
    ],
  );
  assert.ok(
    view.entries.every(({ time }) => !Number.isNaN(Date.parse(time))),
    JSON.stringify(view),
  );

  // Each one leads to the other.
  assert.equal(view.entries[0]?.next, cited[1]);
  assert.equal(view.entries[1]?.previous, cited[0]);
});

test("a cited id survives a second compaction: a later handoff carries it, and the exchange still reads back word for word", async (context) => {
  const REQUEST = "Ship the parser.";
  const cited: string[] = [];

  const pi = await startPiSession(context, {
    steps: [
      load(3000),
      handOff("first note"),
      (messages) => {
        // The delivery names the entry of the handoff. The listing before it has the request.
        const [, handoff] = /This handoff is entry (\w+)\./.exec(textOfRequest(messages)) ?? [];

        assert.ok(handoff, textOfRequest(messages));

        return call("recall_context", { before: handoff });
      },
      load(3000),
      (messages) =>
        handOff(`## Open threads\n\nThe parser is not shipped. The request is entry ${listedId(listingIn(messages), REQUEST)}.`),
      (messages) => {
        const [, request] = /The request is entry (\w+)\./.exec(textOfRequest(messages)) ?? [];

        assert.ok(request, textOfRequest(messages));

        cited.push(request);

        return call("recall_context", { ids: cited });
      },
      say("All done."),
    ],
  });

  await pi.session().prompt(REQUEST);

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 7);
  assert.equal(pi.branch().filter((entry) => entry.type === "compaction").length, 2);

  const view = pageBefore(pi, 6);

  assert.deepEqual([view.missing, view.entries.map(({ id, speaker, text }) => [id, speaker, text])], [[], [[cited[0], "user", REQUEST]]]);

  // Both compactions summarized the request away. Only recall_context brings it back.
  assert.equal(textOfRequest(pi.requests[6]).split(REQUEST).length - 1, 1);
});

test("a result longer than a page stops at the bound, and continue_from gives the rest so that the pages have the whole text", async (context) => {
  const output = "data".repeat(3000);
  let firstPage: ReadPage | undefined;

  const pi = await startPiSession(context, {
    steps: [
      load(3000),
      call("recall_context"),
      (messages) => {
        const listing = listingIn(messages);

        return call("recall_context", { ids: [listedId(listing, "→ load("), listedId(listing, "datadata")] });
      },
      (messages) => {
        const page: ReadPage = JSON.parse(textOfMessage(messages.at(-1)));
        const from = page.continue_from;

        // The call came whole. The output stopped inside.
        assert.ok(from !== null, textOfMessage(messages.at(-1)));
        assert.match(from, /^\w+:11977$/);

        firstPage = page;

        return call("recall_context", { continue_from: from });
      },
      say("Done."),
    ],
  });

  await pi.session().prompt("Work.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 5);

  const first = firstPage;

  assert.ok(first, "the model did not read the first page");

  const rest = pageBefore(pi, 4);

  assert.deepEqual(
    first.entries.map(({ text }) => [text.slice(0, 23), text.length]),
    [
      ['→ load({"tokens":3000})', 23],
      ["datadatadatadatadatadat", 11_977],
    ],
  );
  assert.deepEqual([rest.continue_from, rest.missing], [null, []]);
  assert.deepEqual(
    rest.entries.map(({ id, text }) => [id === first.entries[1]?.id, text]),
    [[true, "atadatadatadatadatadata"]],
  );
  assert.equal(first.entries[1]?.text.concat(rest.entries[0]?.text ?? ""), output);
});

test("the hard stop allows previews but blocks reads by id and continuation until compaction", async (context) => {
  let id = "";
  let continuation = "";

  const pi = await startPiSession(context, {
    config: '{"warning": 10000, "hardStop": 12000}',
    steps: [
      load(4000),
      call("recall_context"),
      (messages) => {
        id = listedId(listingIn(messages), "datadata");

        return call("recall_context", { ids: [id] });
      },
      (messages) => {
        const first: ReadPage = JSON.parse(textOfMessage(messages.at(-1)));

        assert.ok(first.continue_from);
        continuation = first.continue_from;

        return load(10_000);
      },
      () => call("recall_context", { before: id }),
      () => call("recall_context", { ids: [id] }),
      () => call("recall_context", { continue_from: continuation }),
      handOff("Finish reading the output."),
      () => call("recall_context", { continue_from: continuation }),
      say("Done."),
    ],
  });

  await pi.session().prompt("Work.");

  assert.deepEqual(pi.extensionErrors, []);
  const earlier: Listed[] = JSON.parse(textOfMessage(pi.requests[5]?.at(-1))).entries;

  assert.ok(earlier.some(({ preview }) => preview === "Work."));
  assert.ok(!earlier.some((entry) => entry.id === id));

  for (const index of [6, 7]) {
    const result = pi.requests[index]?.at(-1);

    assert.ok(result?.role === "toolResult" && result.isError);
    assert.match(textOfMessage(result), /hard stop/);
  }

  const first = pageBefore(pi, 3);
  const rest = pageBefore(pi, 9);

  assert.equal(first.entries[0]?.text.concat(rest.entries[0]?.text ?? ""), "data".repeat(4000));
});

/** The entries of a session that left a branch. `c` is on the branch that pi left. */
interface LeftBranch {
  readonly a: string;
  readonly b: string;
  readonly c: string;
  readonly d: string;
}

function withLeftBranch(session: SessionManager): LeftBranch {
  const a = session.appendMessage({ role: "user", content: "Ship the parser.", timestamp: 1 });
  const b = session.appendMessage({ ...say("I propose plan X."), timestamp: 2 });
  const c = session.appendMessage({ role: "user", content: "Go with plan Y instead.", timestamp: 3 });

  session.branch(b);

  const d = session.appendMessage({ role: "user", content: "Plan X it is.", timestamp: 4 });

  return { a, b, c, d };
}

test("recall reads the active branch only: an entry of a branch that pi left is missing, and a fork has only its own path", async (context) => {
  let ids: LeftBranch | undefined;

  const pi = await startPiSession(context, {
    history: (session) => {
      ids = withLeftBranch(session);
    },
    steps: [
      () => call("recall_context", { ids: [ids?.c ?? "", ids?.b ?? ""] }),
      say("Done."),
      () => call("recall_context", { ids: [ids?.a ?? "", ids?.b ?? "", ids?.d ?? ""] }),
      say("Done."),
    ],
  });

  await pi.session().prompt("Work.");

  const onBranch = pageBefore(pi, 1);

  assert.deepEqual([onBranch.missing, onBranch.omitted, onBranch.not_exchanges], [[ids?.c], [], []]);
  assert.deepEqual(
    onBranch.entries.map(({ text, previous, next }) => [text, previous, next]),
    [["I propose plan X.", ids?.a, ids?.d]],
  );

  // The fork holds the path up to the proposal. The correction after it is gone, as is the branch that pi left.
  await pi.runtime.fork(ids?.b ?? "", { position: "at" });
  await pi.session().prompt("Work on.");

  assert.deepEqual(pi.extensionErrors, []);
  assert.equal(pi.requests.length, 4);

  const inFork = pageBefore(pi, 3);

  assert.deepEqual(
    [inFork.missing, inFork.entries.map(({ text, previous }) => [text, previous])],
    [
      [ids?.d],
      [
        ["Ship the parser.", null],
        ["I propose plan X.", ids?.a],
      ],
    ],
  );
});
