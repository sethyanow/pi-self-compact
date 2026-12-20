import assert from "node:assert/strict";
import { test } from "node:test";

import { hasHardStop, parseConfig, settingsFor, thresholdsFor } from "./config.ts";

const STANDARD = { notice: { unit: "percent", value: 60 }, warning: { unit: "percent", value: 75 }, hardStop: "off" };

test("without a config file, the notice is at 60%, the warning at 75%, and the hard stop is off", () => {
  const config = parseConfig(undefined);

  assert.deepEqual(config.problems, []);
  assert.deepEqual(thresholdsFor({ global: config.document, project: undefined }, "any/model"), STANDARD);
});

test("a model takes each value from its own entry, then from the top of the file, then from the defaults", () => {
  const { document } = parseConfig(
    JSON.stringify({ notice: "40%", hardStop: "90%", models: { "router/lab/model-1": { notice: 50_000, hardStop: "off" } } }),
  );

  assert.deepEqual(thresholdsFor({ global: document, project: undefined }, "router/lab/model-1"), {
    notice: { unit: "tokens", value: 50_000 },
    warning: { unit: "percent", value: 75 },
    hardStop: "off",
  });
  assert.deepEqual(thresholdsFor({ global: document, project: undefined }, "router/lab/model-2"), {
    notice: { unit: "percent", value: 40 },
    warning: { unit: "percent", value: 75 },
    hardStop: { unit: "percent", value: 90 },
  });
});

test("the name of a model has to match exactly", () => {
  const { document } = parseConfig('{"models": {"lab/Model-1": {"notice": 5}}}');

  for (const model of ["lab/model-1", "lab/Model-1-fast", "Model-1", "other/lab/Model-1"]) {
    assert.deepEqual(thresholdsFor({ global: document, project: undefined }, model), STANDARD, model);
  }
});

test("a value that is no threshold is a problem with its place in the file, and the other values stay", () => {
  const { document, readable, problems } = parseConfig(
    '{"notice": "soon", "warning": "70%", "models": {"lab/model-1": {"warning": "off"}}}',
  );

  assert.equal(readable, true);
  assert.equal(problems.length, 2);
  assert.match(problems[0] ?? "", /^notice is "soon"/);
  assert.match(problems[1] ?? "", /^lab\/model-1: warning is "off"/);
  assert.deepEqual(thresholdsFor({ global: document, project: undefined }, "lab/model-1"), {
    ...STANDARD,
    warning: { unit: "percent", value: 70 },
  });
});

test("a text that is not a config gives the defaults and one problem", () => {
  for (const text of ["{", "[]", '{"status": "yes"}', '{"notice": true}', '{"models": {"lab/model-1": 5}}']) {
    const config = parseConfig(text);

    assert.deepEqual([config.readable, config.problems.length], [false, 1], text);
    assert.deepEqual(thresholdsFor({ global: config.document, project: undefined }, "lab/model-1"), STANDARD);
  }
});

test("each value comes from the project's entry for the model, the global entry for the model, the project, the global settings, then the defaults", () => {
  const global = parseConfig(
    JSON.stringify({ notice: "40%", warning: "70%", status: false, models: { "lab/model-1": { warning: 80_000, hardStop: "95%" } } }),
  ).document;

  const project = parseConfig(JSON.stringify({ warning: "65%", hardStop: "90%", models: { "lab/model-1": { notice: 30_000 } } })).document;

  assert.deepEqual(settingsFor({ global, project }, "lab/model-1"), {
    notice: { value: { unit: "tokens", value: 30_000 }, source: { scope: "project", model: "lab/model-1" } },
    warning: { value: { unit: "tokens", value: 80_000 }, source: { scope: "global", model: "lab/model-1" } },
    hardStop: { value: { unit: "percent", value: 95 }, source: { scope: "global", model: "lab/model-1" } },
    status: { value: false, source: { scope: "global", model: undefined } },
  });

  assert.deepEqual(settingsFor({ global, project }, "lab/model-2"), {
    notice: { value: { unit: "percent", value: 40 }, source: { scope: "global", model: undefined } },
    warning: { value: { unit: "percent", value: 65 }, source: { scope: "project", model: undefined } },
    hardStop: { value: { unit: "percent", value: 90 }, source: { scope: "project", model: undefined } },
    status: { value: false, source: { scope: "global", model: undefined } },
  });

  assert.deepEqual(settingsFor({ global: {}, project: undefined }, undefined), {
    notice: { value: { unit: "percent", value: 60 }, source: "default" },
    warning: { value: { unit: "percent", value: 75 }, source: "default" },
    hardStop: { value: "off", source: "default" },
    status: { value: true, source: "default" },
  });
});

test("the hard stop is on when any value in either file turns it on", () => {
  const off = parseConfig('{"hardStop": "off"}').document;
  const on = parseConfig('{"models": {"lab/model-1": {"hardStop": 90000}}}').document;

  assert.equal(hasHardStop({ global: off, project: undefined }), false);
  assert.equal(hasHardStop({ global: off, project: on }), true);
  assert.equal(hasHardStop({ global: on, project: off }), true);
});
