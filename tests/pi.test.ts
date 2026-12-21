import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { REQUESTS_VARIABLE, SCRIPT_VARIABLE, type ScriptedStep } from "./support/scripted-model.ts";

const PACKAGE_FOLDER = fileURLToPath(new URL("..", import.meta.url));
const SCRIPTED_MODEL = fileURLToPath(new URL("support/scripted-model.ts", import.meta.url));
const PI = join(PACKAGE_FOLDER, "node_modules/.bin/pi");
const execFileAsync = promisify(execFile);

/** Packs the package as a registry would get it, and unpacks it into a folder without node_modules. */
async function unpackArchive() {
  const folder = await mkdtemp(join(tmpdir(), "pi-self-compact-archive-"));

  after(() => rm(folder, { recursive: true, force: true }));

  const packed = await execFileAsync("pnpm", ["pack", "--pack-destination", folder, "--json"], { cwd: PACKAGE_FOLDER });
  const { filename, files }: { filename: string; files: { path: string }[] } = JSON.parse(packed.stdout);

  await execFileAsync("tar", ["-xzf", filename, "-C", folder]);

  return { folder: join(folder, "package"), files: files.map((file) => file.path) };
}

const ARCHIVE = await unpackArchive();

interface PiRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function jsonLines(file: string) {
  return (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

/** Installs the unpacked archive into an agent folder of its own, and runs one prompt in a pi process. */
async function runInPi(context: TestContext, steps: readonly ScriptedStep[], codemode: "off" | "on" | "only") {
  const agentFolder = await mkdtemp(join(tmpdir(), "pi-self-compact-agent-"));
  const workFolder = join(agentFolder, "work");
  const requestsFile = join(agentFolder, "requests.jsonl");

  context.after(() => rm(agentFolder, { recursive: true, force: true }));

  const { HOME: _home, ...inherited } = process.env;

  const env = {
    ...Object.fromEntries(Object.entries(inherited).filter(([name]) => !name.startsWith("PI_"))),
    // pi must not read the user's own agent folder, and must not call pi.dev.
    HOME: agentFolder,
    PI_CODING_AGENT_DIR: agentFolder,
    PI_OFFLINE: "1",
    [SCRIPT_VARIABLE]: join(agentFolder, "steps.json"),
    [REQUESTS_VARIABLE]: requestsFile,
  };

  const run = (...args: string[]): Promise<PiRun> =>
    new Promise((resolve) => {
      const child = execFile(PI, args, { cwd: workFolder, env, timeout: 60_000 }, (_error, stdout, stderr) => {
        resolve({ exitCode: child.exitCode, stdout, stderr });
      });

      child.stdin?.end();
    });

  await mkdir(workFolder);
  await writeFile(join(agentFolder, "steps.json"), JSON.stringify(steps));
  await writeFile(
    join(agentFolder, "settings.json"),
    JSON.stringify({
      compaction: { keepRecentTokens: 50 },
      ...(codemode !== "off" && { defaultTools: ["+codemode"], codemode: { mode: codemode } }),
    }),
  );

  const install = await run("install", ARCHIVE.folder);

  assert.equal(install.exitCode, 0, install.stderr);

  const result = await run("--extension", SCRIPTED_MODEL, "--model", "scripted/model", "--print", `Work on this. ${"data".repeat(3000)}`);
  const [folder] = await readdir(join(agentFolder, "sessions"));
  const [file] = await readdir(join(agentFolder, "sessions", folder ?? ""));

  return {
    result,
    requests: await jsonLines(requestsFile),
    entries: await jsonLines(join(agentFolder, "sessions", folder ?? "", file ?? "")),
  };
}

const NOTE = "## Next\n\nSay that everything is done.";

const SCRIPT = `
const view = await tools.view_context({});
text({ model: view.model, window: view.context_window });
try {
  await tools.self_compact({ note_to_self: "from a script" });
  text("compacted");
} catch {
  text("refused");
}
`;

const LOOK: Record<"off" | "on" | "only", ScriptedStep> = {
  off: { tool: "view_context", input: {} },
  on: { tool: "codemode", input: { code: SCRIPT } },
  only: { tool: "codemode", input: { code: SCRIPT } },
};

const RECALL_SCRIPT = `
const recent = await tools.recall_context({});
text({ listed: recent.entries.length, earlier: recent.before });
`;

const RECALL: Record<"off" | "on" | "only", ScriptedStep> = {
  off: { tool: "recall_context", input: {} },
  on: { tool: "codemode", input: { code: RECALL_SCRIPT } },
  only: { tool: "codemode", input: { code: RECALL_SCRIPT } },
};

for (const codemode of ["off", "on", "only"] as const) {
  test(`with codemode ${codemode}, pi runs the installed package through a whole handoff before it exits`, async (context) => {
    const { result, requests, entries } = await runInPi(
      context,
      [LOOK[codemode], RECALL[codemode], { tool: "self_compact", input: { note_to_self: NOTE } }, { text: "Everything is done." }],
      codemode,
    );

    assert.deepEqual(result, { exitCode: 0, stdout: "Everything is done.\n", stderr: "" });

    const look = JSON.stringify(requests[1]?.at(-1)?.content);

    assert.ok(look.includes("scripted/model") && look.includes("100000"), look);

    if (codemode !== "off") assert.ok(look.includes("refused") && !look.includes("compacted"), look);

    // The model always has self_compact as a tool of its own.
    const declared = requests[0]?.[0]?.toolsAdded?.map((tool: { name: string }) => tool.name);

    assert.ok(declared.includes("self_compact"));
    assert.equal(declared.includes("view_context"), codemode !== "only");
    assert.equal(declared.includes("recall_context"), codemode !== "only");

    // The model gets the listing as text, and a script gets it as data.
    const listed = JSON.stringify(requests[2]?.at(-1)?.content);

    assert.ok(codemode === "off" ? listed.includes('\\"preview\\":\\"Work on this.') : /\\"listed\\":\d+/.test(listed), listed);

    const handoffs = entries.filter((entry) => JSON.stringify(entry.data ?? entry.content ?? "").includes(JSON.stringify(NOTE)));

    assert.deepEqual(
      handoffs.map((entry) => entry.type),
      ["custom", "custom_message"],
    );

    const types = entries.map((entry) => entry.type);

    assert.ok(types.indexOf("custom") < types.indexOf("compaction") && types.indexOf("compaction") < types.indexOf("custom_message"));
  });
}

test("the package archive holds the extension, its handoff prompt, its license and the page and pictures its README links to", () => {
  assert.deepEqual(ARCHIVE.files.toSorted(), [
    "LICENSE",
    "README.md",
    "docs/configuration.md",
    "docs/exact-recall.svg",
    "docs/hero.svg",
    "index.ts",
    "package.json",
    "prompts/handoff.md",
    "src/command.ts",
    "src/compaction-cycle.ts",
    "src/compaction-log.ts",
    "src/config.ts",
    "src/context-reading.ts",
    "src/draft.ts",
    "src/files.ts",
    "src/handoff-requests.ts",
    "src/handoff.ts",
    "src/menu.ts",
    "src/messages.ts",
    "src/recall.ts",
    "src/settings.ts",
    "src/thresholds.ts",
    "src/view-context.ts",
  ]);
});
