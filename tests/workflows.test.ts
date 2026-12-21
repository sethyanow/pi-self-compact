import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("Biome leaves the generated Pullfrog workflow untouched but formats the checks workflow", () => {
  const biome = fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome"));
  const input = "name:   Checks\n";

  function format(workflow: string) {
    return execFileSync(process.execPath, [biome, "format", `--stdin-file-path=.github/workflows/${workflow}`], {
      input,
      encoding: "utf8",
      stdio: "pipe",
    });
  }

  assert.equal(format("pullfrog.yml"), input);
  assert.equal(format("checks.yml"), "name: Checks\n");
});
