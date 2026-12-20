import assert from "node:assert/strict";
import { test } from "node:test";

import { sanitizeError } from "./compaction-log.ts";

test("an error for the log is one line, without bearer tokens, and short", () => {
  assert.equal(sanitizeError("  stream\n\tfailed  "), "stream failed");
  assert.equal(sanitizeError("Authorization: Bearer secret-token-123 failed"), "Authorization: Bearer [redacted] failed");

  const long = sanitizeError("x".repeat(400));

  assert.ok(long.length <= 240);
  assert.ok(long.endsWith("..."));
});
