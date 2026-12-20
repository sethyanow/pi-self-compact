import assert from "node:assert/strict";
import { test } from "node:test";

import { handOff, load, type PiSession, say, startPiSession, textOfMessage } from "./support/pi-session.ts";

/** Runs the command and gives back the one notification that it made. */
async function command(pi: PiSession, args: string) {
  const before = pi.notifications.length;

  await pi.session().prompt(`/self-compact ${args}`);

  const [notification, ...others] = pi.notifications.slice(before);

  assert.ok(notification && others.length === 0, "expected one notification");

  return notification;
}

test("the command shows the context, each value with where it comes from, and the files, and it changes nothing", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    mode: "rpc",
    steps: [load(30_000), say("Done.")],
    config: '{"warning": 70000}',
    project: { config: '{"models": {"faux/large": {"hardStop": "90%"}}}', preparation: "Run stow." },
  });

  await pi.session().prompt("Work.");

  const { message, level } = await command(pi, "");

  assert.equal(level, "info");

  for (const line of [
    /^Model: faux\/large, with a context window of 100,000 tokens$/m,
    /^Context: 3\d,\d{3} tokens \(3\d\.?\d?%\), below the notice$/m,
    /^Notice: 60,000 tokens \(60%\), the default$/m,
    /^Warning: 70,000 tokens \(70%\), from the global settings$/m,
    /^Hard stop: 90,000 tokens \(90%\), from this project for faux\/large$/m,
    /^Pi's own compaction: 99,000 tokens \(99%\)$/m,
    /^Footer status: on, the default$/m,
    /^Handoff prompt: built in$/m,
    /^Latest handoff: none$/m,
  ]) {
    assert.match(message, line);
  }

  const lines = message.split("\n");

  assert.ok(lines.includes(`Preparation: ${pi.projectFiles.preparation.path}, from this project`), message);
  assert.ok(lines.includes(`Global settings: ${pi.files.config.path}`), message);
  assert.ok(lines.includes(`Project settings: ${pi.projectFiles.config.path}`), message);
  assert.equal(pi.files.config.read(), '{"warning": 70000}');
  assert.equal(pi.requests.length, 2);
});

test("a session without the command writes no file", async (context) => {
  const pi = await startPiSession(context, { steps: [load(3000), handOff("note"), say("Done.")] });

  await pi.session().prompt("Work.");

  assert.deepEqual([pi.files.config.read(), pi.files.handoffPrompt.read(), pi.files.preparation.read()], [undefined, undefined, undefined]);
});

test("the command sets and removes thresholds for every model and for one model", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });

  for (const [args, file] of [
    ["notice 50%", { notice: "50%" }],
    ["warning 64000 faux/large", { notice: "50%", models: { "faux/large": { warning: 64_000 } } }],
    ["hard-stop 90%", { notice: "50%", hardStop: "90%", models: { "faux/large": { warning: 64_000 } } }],
    ["hard-stop off faux/large", { notice: "50%", hardStop: "90%", models: { "faux/large": { warning: 64_000, hardStop: "off" } } }],
    ["status off", { notice: "50%", hardStop: "90%", models: { "faux/large": { warning: 64_000, hardStop: "off" } }, status: false }],
    ["warning default faux/large", { notice: "50%", hardStop: "90%", models: { "faux/large": { hardStop: "off" } }, status: false }],
    ["hard-stop default faux/large", { notice: "50%", hardStop: "90%", status: false }],
    ["notice default", { hardStop: "90%", status: false }],
  ] as const) {
    assert.equal((await command(pi, args)).level, "info", args);
    assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), file, args);
  }
});

test("project changes the file of the project, and default removes a value from it so that the global value applies again", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"notice": "50%", "status": false}' });

  for (const [args, file, line] of [
    [
      "project notice 40% faux/large",
      { models: { "faux/large": { notice: "40%" } } },
      /^Notice: 40,000 tokens \(40%\), from this project for faux\/large$/m,
    ],
    ["project status on", { models: { "faux/large": { notice: "40%" } }, status: true }, /^Footer status: on, from this project$/m],
    ["project notice default faux/large", { status: true }, /^Notice: 50,000 tokens \(50%\), from the global settings$/m],
    ["project status default", {}, /^Footer status: off, from the global settings$/m],
  ] as const) {
    const { message, level } = await command(pi, args);

    assert.equal(level, "info", args);
    assert.match(message, line, args);
    assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), file, args);
  }

  assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), { notice: "50%", status: false });
  await command(pi, "global status default");
  assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), { notice: "50%" });
});

test("when pi does not trust the project, the command changes none of its files and says why", async (context) => {
  const pi = await startPiSession(context, { ui: true, mode: "rpc", steps: [], trusted: false, project: { config: '{"notice": "40%"}' } });

  const { message, level } = await command(pi, "project warning 50%");

  assert.equal(level, "warning");
  assert.ok(message.startsWith(`Pi does not trust ${pi.projectFolder}`), message);
  assert.equal(pi.projectFiles.config.read(), '{"notice": "40%"}');
  assert.match((await command(pi, "")).message, /^Project settings: not read, because pi does not trust /m);
});

test("a threshold that moved to keep the order of the thresholds says from which value it moved", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    mode: "rpc",
    steps: [],
    config: '{"notice": "80%", "warning": "70%", "hardStop": "50%"}',
  });

  const { message } = await command(pi, "");

  assert.match(message, /^Notice: 70,000 tokens \(70%\), moved down from 80%, from the global settings$/m);
  assert.match(message, /^Warning: 70,000 tokens \(70%\), from the global settings$/m);
  assert.match(message, /^Hard stop: 70,000 tokens \(70%\), moved up from 50%, from the global settings$/m);
});

test("a changed threshold applies at once", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [load(30_000), say("Done.")] });

  await pi.session().prompt("Work.");
  assert.equal(pi.status(), undefined);

  assert.match((await command(pi, "notice 20%")).message, /^Notice: 20,000 tokens/m);
  assert.equal(pi.status(), "self-compact: notice");
});

test("the command refuses what it does not know, shows the usage, and writes nothing", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });

  for (const args of [
    "later",
    "notice",
    "notice soon",
    "warning off",
    "notice 50% large",
    "notice 50% faux/large more",
    "now please",
    "status",
    "project",
    "project now",
    "local notice 50%",
  ]) {
    const { message, level } = await command(pi, args);

    assert.equal(level, "warning", args);
    assert.ok(message.includes("/self-compact [global|project] notice|warning <value>|default [provider/modelId]"), args);
  }

  assert.equal(pi.files.config.read(), undefined);
});

test("a config file with an error is reported at the start, and the command does not write over it", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"notice": "50%",}' });

  assert.equal(pi.notifications.length, 1);
  assert.equal(pi.notifications[0]?.level, "warning");
  assert.equal((await command(pi, "notice 40%")).level, "error");
  assert.equal(pi.files.config.read(), '{"notice": "50%",}');
});

test("now asks an idle agent for the handoff, and the agent stays stopped after the compaction", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [load(3000), say("Done."), handOff("the note")] });

  await pi.session().prompt("Work.");
  await pi.session().prompt("/self-compact now");
  await pi.until(() => pi.branch().some((entry) => entry.type === "compaction") && pi.session().isIdle);

  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /The user asked for a handoff/);
  assert.equal(pi.requests.length, 3);
});

test("now asks a working agent to finish its step, and the agent goes on after the compaction", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [
      load(3000),
      async () => {
        await pi.session().prompt("/self-compact now");

        return load(1);
      },
      handOff("the note"),
      say("Done."),
    ],
  });

  await pi.session().prompt("Work.");
  await pi.until(() => pi.requests.length === 4 && pi.session().isIdle);

  assert.match(textOfMessage(pi.requests[2]?.at(-1)), /Finish the step that you are on/);
});

test("now says so when there is nothing to compact", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });

  assert.match((await command(pi, "now")).message, /nothing to compact/);
  assert.equal(pi.requests.length, 0);
});

test("last shows the latest handoff and what became of it", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [load(3000), handOff("## Next\n\nShip it.", false)] });

  assert.match((await command(pi, "last")).message, /no handoff/);

  await pi.session().prompt("Work.");
  await pi.until(() => pi.branch().some((entry) => entry.type === "custom_message") && pi.session().isIdle);

  const { message } = await command(pi, "last");

  assert.match(message, /given back to the agent/);
  assert.ok(message.endsWith("## Next\n\nShip it."));
});

test("last says that a handoff waits while the agent answers a message that came after it", async (context) => {
  let waiting = "";

  const pi = await startPiSession(context, {
    ui: true,
    steps: [
      load(3000),
      handOff("## Next\n\nShip it.", false),
      async () => {
        waiting = (await command(pi, "last")).message;

        return say("Noted.");
      },
    ],
    extensions: [
      (other) => {
        other.on("tool_execution_end", (event) => {
          if (event.toolName === "self_compact") other.sendUserMessage("CI passed.", { deliverAs: "followUp" });
        });
      },
    ],
  });

  await pi.session().prompt("Work.");
  await pi.until(() => pi.session().isIdle && pi.branch().some((entry) => entry.type === "custom_message"));

  assert.match(waiting, /saved, waiting for the compaction/);
  assert.match((await command(pi, "last")).message, /given back to the agent/);
});

test("the footer shows the level from the notice on and the compaction, and it can be turned off", async (context) => {
  const seen: (string | undefined)[] = [];

  const pi = await startPiSession(context, {
    ui: true,
    steps: [
      load(62_000),
      () => {
        seen.push(pi.status());

        return handOff("note");
      },
      say("Done."),
    ],
    summaries: [
      () => {
        seen.push(pi.status());

        return say("SUMMARY");
      },
    ],
  });

  await pi.session().prompt("Work.");
  await pi.until(() => pi.requests.length === 3 && pi.session().isIdle);

  assert.deepEqual([...seen, pi.status()], ["self-compact: notice", "self-compact: compacting", undefined]);

  const off = await startPiSession(context, { ui: true, config: '{"status": false}', steps: [load(62_000), say("Done.")] });

  await off.session().prompt("Work.");
  assert.equal(off.status(), undefined);
});
