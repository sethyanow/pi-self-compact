import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";

import { handOff, load, say, startPiSession, textOfRequest } from "./support/pi-session.ts";

// The context window has 100,000 tokens. Without settings, the warning is at 75,000.

const GLOBAL = { preparation: "Commit your work.", config: '{"notice": "50%"}' } as const;

const PROJECT = {
  preparation: "Run stow in this folder.",
  config: '{"models": {"faux/large": {"warning": 30000}}}',
  handoffPrompt: "Write only the next step.",
} as const;

/** What the model got with the first request after a response that read 31,000 tokens. */
async function askedAt31000(context: TestContext, project: typeof PROJECT | undefined, trusted = true) {
  const pi = await startPiSession(context, {
    ...GLOBAL,
    ...(project !== undefined && { project }),
    trusted,
    steps: [load(31_000), handOff("note"), say("Done.")],
  });

  await pi.session().prompt("Work.");

  return { request: textOfRequest(pi.requests[1]), tools: JSON.stringify(pi.requests[0]?.[0]) };
}

test("in a project with its own files, its threshold for the model and its preparation apply instead of the global ones", async (context) => {
  const { request } = await askedAt31000(context, PROJECT);

  assert.match(request, /past the warning threshold/);
  assert.ok(request.includes("Run stow in this folder."), request);
  assert.equal(request.includes("Commit your work."), false);
});

test("a second project without files of its own gets the global settings and nothing of the first project", async (context) => {
  await askedAt31000(context, PROJECT);

  const { request, tools } = await askedAt31000(context, undefined);

  assert.equal(request.includes("past the warning threshold"), false);
  assert.equal(tools.includes("Write only the next step."), false);
});

test("the handoff prompt of a project replaces the built-in prompt in the description of self_compact", async (context) => {
  const { tools } = await askedAt31000(context, PROJECT);

  assert.ok(tools.includes("Write only the next step."), tools);
  assert.equal(tools.includes("## Open threads"), false);
});

test("when pi does not trust the project, the extension reads none of its files", async (context) => {
  const { request, tools } = await askedAt31000(context, PROJECT, false);

  assert.equal(request.includes("past the warning threshold"), false);
  assert.equal(request.includes("Run stow in this folder."), false);
  assert.equal(tools.includes("Write only the next step."), false);
});
