import assert from "node:assert/strict";
import { test } from "node:test";

import { KEYS, type OpenMenu, startPiSession } from "./support/pi-session.ts";

/** The lines of the menu without the cursor of the list. */
function rows(menu: OpenMenu): string {
  return menu
    .lines()
    .map((line) => line.replace(/^→ /, ""))
    .join("\n");
}

/** Moves the cursor of the list to the row with this label. */
function select(menu: OpenMenu, label: string): void {
  for (let step = 0; step < 20; step++) {
    if (menu.lines().some((line) => line.startsWith(`→ ${label}`))) return;

    menu.press(KEYS.down);
  }

  assert.fail(`no row "${label}" in ${menu.text()}`);
}

function choose(menu: OpenMenu, label: string): void {
  select(menu, label);
  menu.press(KEYS.enter);
}

function enterValue(menu: OpenMenu, label: string, value: string): void {
  choose(menu, label);
  menu.press(KEYS.clearLine, ...(value === "" ? [] : [value]), KEYS.enter);
}

test("in pi's terminal, the command without arguments opens a menu that tells own, inherited and default values apart, and writes nothing", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [],
    config: '{"warning": "70%"}',
    project: { config: '{"hardStop": "90%"}', preparation: "Run stow." },
  });

  const menu = await pi.openMenu();

  for (const line of [
    /^Model: faux\/large, with a context window of 100,000 tokens$/m,
    /^Scope +○ Global {2}● Project$/m,
    /^Models +● All models {2}○ faux\/large$/m,
    /^Notice +60% · default$/m,
    /^Warning +70% · inherited from Global$/m,
    /^Hard stop +90% · set here$/m,
    /^Footer status +on · default$/m,
    /^Preparation +custom · set here$/m,
    /^Handoff prompt +built in · default$/m,
    /^Save +no changes$/m,
  ]) {
    assert.match(rows(menu), line);
  }

  menu.press(KEYS.escape);
  await menu.closed;

  assert.deepEqual([pi.files.config.read(), pi.projectFiles.config.read()], ['{"warning": "70%"}', '{"hardStop": "90%"}']);
  assert.deepEqual(pi.notifications, []);
});

test("outside pi's terminal, the command without arguments shows the settings as text", async (context) => {
  const pi = await startPiSession(context, { ui: true, mode: "rpc", steps: [] });

  await pi.session().prompt("/self-compact");

  assert.match(pi.notifications[0]?.message ?? "", /^Notice: 60,000 tokens \(60%\), the default$/m);
});

test("changes in both scopes stay apart while the scope switches, and only Save writes them, each to its own file", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"warning": "70%"}' });
  const menu = await pi.openMenu();

  enterValue(menu, "Notice", "40%");
  menu.press(KEYS.tab);

  assert.match(rows(menu), /^Scope +● Global {2}○ Project$/m);
  assert.match(rows(menu), /^Notice +60% · default · overridden by Project$/m);

  enterValue(menu, "Warning", "80%");
  choose(menu, "Scope");

  assert.match(rows(menu), /^Notice +40% · set here · unsaved$/m);
  assert.match(rows(menu), /^Warning +80% · inherited from Global$/m);
  assert.deepEqual([pi.files.config.read(), pi.projectFiles.config.read()], ['{"warning": "70%"}', undefined]);

  select(menu, "Save");

  assert.ok(menu.lines().includes("Project · Notice: inherit → 40%"), rows(menu));
  assert.ok(menu.lines().includes("Global · Warning: 70% → 80%"), rows(menu));

  menu.press(KEYS.enter);
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), { warning: "80%" });
  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { notice: "40%" });
  assert.equal(pi.notifications.at(-1)?.message, "Saved 2 changes.");
  assert.match(rows(await pi.openMenu()), /^Notice +40% · set here$/m);
});

for (const { name, leave } of [
  { name: "Cancel", leave: (menu: OpenMenu) => choose(menu, "Cancel") },
  { name: "Escape", leave: (menu: OpenMenu) => menu.press(KEYS.escape) },
]) {
  test(`${name} closes the menu without a write, and says that the changes are gone`, async (context) => {
    const pi = await startPiSession(context, { ui: true, steps: [], project: { preparation: "Run stow." } });
    const menu = await pi.openMenu();

    enterValue(menu, "Notice", "40%");
    enterValue(menu, "Preparation", "");
    leave(menu);
    await menu.closed;

    assert.equal(pi.projectFiles.config.read(), undefined);
    assert.equal(pi.projectFiles.preparation.read(), "Run stow.");
    assert.equal(pi.notifications.at(-1)?.message, "Cancelled. 2 changes not saved.");
    assert.match(rows(await pi.openMenu()), /^Notice +60% · default$/m);
  });
}

test("a value for one model goes into the entry of the model, and the menu then has only the settings that a model can have", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"notice": "50%"}' });
  const menu = await pi.openMenu();

  choose(menu, "Models");

  assert.match(rows(menu), /^Models +○ All models {2}● faux\/large$/m);
  assert.doesNotMatch(rows(menu), /^(Footer status|Preparation|Handoff prompt)/m);

  enterValue(menu, "Notice", "40%");
  choose(menu, "Models");

  assert.match(rows(menu), /^Notice +50% · inherited from Global · overridden by Project for faux\/large$/m);

  choose(menu, "Save");
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { models: { "faux/large": { notice: "40%" } } });
  assert.equal(pi.files.config.read(), '{"notice": "50%"}');
});

test("an empty field removes the value of the selected scope, and the row shows the value that it inherits", async (context) => {
  const pi = await startPiSession(context, {
    ui: true,
    steps: [],
    config: '{"notice": "50%"}',
    project: { config: '{"notice": "40%", "warning": "80%"}' },
  });

  const menu = await pi.openMenu();

  enterValue(menu, "Notice", "");

  assert.match(rows(menu), /^Notice +50% · inherited from Global · unsaved$/m);

  choose(menu, "Save");
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { warning: "80%" });
  assert.equal(pi.files.config.read(), '{"notice": "50%"}');
});

test("Escape in a field keeps the value, and so there is nothing to save", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], project: { config: '{"notice": "40%"}' } });
  const menu = await pi.openMenu();

  choose(menu, "Notice");
  menu.press(KEYS.clearLine, KEYS.escape);

  assert.match(rows(menu), /^Notice +40% · set here$/m);
  assert.match(rows(menu), /^Save +no changes$/m);
});

test("the footer status goes through off, on and inherit", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });
  const menu = await pi.openMenu();

  choose(menu, "Footer status");
  assert.match(rows(menu), /^Footer status +off · set here · unsaved$/m);
  menu.press(KEYS.enter);
  assert.match(rows(menu), /^Footer status +on · set here · unsaved$/m);
  menu.press(KEYS.enter);
  assert.match(rows(menu), /^Footer status +on · default$/m);
  assert.match(rows(menu), /^Save +no changes$/m);

  menu.press(KEYS.enter);
  choose(menu, "Save");
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { status: false });
});

test("a refused value keeps its field open with the reason, and changes nothing", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });
  const menu = await pi.openMenu();

  enterValue(menu, "Warning", "soon");

  assert.ok(menu.text().includes('"soon" is not a value for warning.'), menu.text());

  menu.press(KEYS.escape);

  assert.match(rows(menu), /^Warning +75% · default$/m);
  assert.match(rows(menu), /^Save +no changes$/m);
});

test("the menu shows how a change moves the thresholds before it is saved", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });
  const menu = await pi.openMenu();

  enterValue(menu, "Notice", "80%");

  assert.ok(menu.text().includes("After saving: 75,000 tokens (75%), moved down from 80% · Project"), menu.text());
});

for (const { name, label } of [
  { name: "preparation", label: "Preparation" },
  { name: "handoffPrompt", label: "Handoff prompt" },
] as const) {
  test(`the ${label.toLowerCase()} of a scope is written on Save, and an empty text deletes its file`, async (context) => {
    const pi = await startPiSession(context, { ui: true, steps: [], [name]: "Global text." });
    const menu = await pi.openMenu();

    enterValue(menu, label, "Project text.");

    assert.match(rows(menu), new RegExp(`^${label} +custom · set here · unsaved$`, "m"));
    assert.equal(pi.projectFiles[name].read(), undefined);

    choose(menu, "Save");
    await menu.closed;

    assert.equal(pi.projectFiles[name].read(), "Project text.\n");

    const again = await pi.openMenu();

    enterValue(again, label, "");
    assert.match(rows(again), new RegExp(`^${label} +custom · inherited from Global · unsaved$`, "m"));
    choose(again, "Save");
    await again.closed;

    assert.equal(pi.projectFiles[name].read(), undefined);
    assert.equal(pi.files[name].read(), "Global text.");
  });

  for (const { from, to, options } of [
    { from: "Project", to: "Global", options: { project: { [name]: "Only here." } } },
    { from: "Global", to: "Project", options: { [name]: "Only here." } },
  ]) {
    test(`the ${label.toLowerCase()} of ${from} does not go into ${to} when its editor is accepted as it opened`, async (context) => {
      const pi = await startPiSession(context, { ui: true, steps: [], ...options });
      const menu = await pi.openMenu();

      if (to === "Global") menu.press(KEYS.tab);

      choose(menu, label);

      assert.ok(menu.text().includes(`${label} · ${to}`), menu.text());
      assert.ok(!menu.text().includes("Only here."), menu.text());

      menu.press(KEYS.enter);

      assert.match(rows(menu), /^Save +no changes$/m);
    });
  }
}

test("when pi does not trust the project, the menu says so and changes only the global settings", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], trusted: false, project: { config: '{"notice": "40%"}' } });
  const menu = await pi.openMenu();

  assert.match(rows(menu), /^Scope +● Global$/m);
  assert.ok(menu.text().includes(`pi does not trust ${pi.projectFolder}`), menu.text());

  menu.press(KEYS.enter, KEYS.tab);

  assert.match(rows(menu), /^Scope +● Global$/m);

  enterValue(menu, "Notice", "45%");
  choose(menu, "Save");
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), { notice: "45%" });
  assert.equal(pi.projectFiles.config.read(), '{"notice": "40%"}');
});

test("a change that another pi process made while the menu was open survives Save", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [] });
  const menu = await pi.openMenu();

  enterValue(menu, "Notice", "40%");
  pi.projectFiles.config.write('{"hardStop": "90%"}');
  choose(menu, "Save");
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { notice: "40%", hardStop: "90%" });
});

test("when one file cannot change, Save writes none, gives the reason, and the menu keeps every change", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"notice": "50%",}' });
  const menu = await pi.openMenu();

  enterValue(menu, "Notice", "40%");
  menu.press(KEYS.tab);
  enterValue(menu, "Warning", "80%");
  choose(menu, "Save");

  assert.ok(menu.text().includes(`Repair ${pi.files.config.path} first`), menu.text());
  assert.match(rows(menu), /^Save +2 changes$/m);
  assert.deepEqual([pi.files.config.read(), pi.projectFiles.config.read()], ['{"notice": "50%",}', undefined]);

  pi.files.config.write('{"notice": "50%"}');
  menu.press(KEYS.enter);
  await menu.closed;

  assert.deepEqual(JSON.parse(pi.files.config.read() ?? ""), { notice: "50%", warning: "80%" });
  assert.deepEqual(JSON.parse(pi.projectFiles.config.read() ?? ""), { notice: "40%" });
});

test("in a narrow terminal, no line is wider than the terminal, and each value comes before its source", async (context) => {
  const pi = await startPiSession(context, { ui: true, steps: [], config: '{"models": {"faux/large": {"notice": "50%"}}}' });
  const menu = await pi.openMenu();
  const lines = menu.lines(40);

  assert.deepEqual(
    lines.filter((line) => line.length > 40),
    [],
  );
  assert.ok(
    lines.some((line) => /^Notice +60% · default/.test(line)),
    lines.join("\n"),
  );
});
