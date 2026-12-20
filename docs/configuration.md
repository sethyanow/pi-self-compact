# Configuring pi-self-compact

The files and their keys are in the [README](../README.md#configure).

## The menu

`/self-compact` opens the menu in pi's terminal. Nothing is written until you select **Save**.

Two rows select the place that you change:

- **Scope** is Global or Project. Tab switches it from any row. It starts at Project. When pi does not trust the project, only Global is there.
- **Models** is all models or the current model. Only the thresholds can have a value for one model, so the menu hides the other settings there.

You can switch between places and keep your changes. The menu saves them all together, each to its own file.

Each row shows the value for the selected place:

- `set here`: the place has a value of its own.
- `inherited from Global`: the place has no value, and uses the one from there.
- `default`: no place has a value.
- `overridden by Global for anthropic/claude-opus-5-5`: another place wins for the current model.
- `unsaved`: you changed the value in this menu.

To change a setting, select its row and press Enter:

- **Thresholds** open a field. Enter sets the value. An empty field removes it, and the place inherits a value again.
- **Footer status** changes between on, off and the inherited value.
- **Preparation** and **Handoff prompt** open an editor. Enter sets the text. An empty text deletes the file when you save.

Escape in a field or the editor goes back without a change.

**Save** lists your changes, writes them and closes the menu. **Cancel**, or Escape in the list, closes the menu and writes nothing.

## The order of the values

For each threshold and for the footer status, the first value that is found applies:

1. The project, for the current model.
2. The global settings, for the current model.
3. The project, for all models.
4. The global settings, for all models.
5. The default.

This is the same order as for `compaction.modelOverrides` in pi's settings.

A Markdown file of the project replaces the global file. The extension does not join the two texts.

The thresholds stay in order: notice, then warning, then hard stop. When a value is out of order, it moves, and the menu shows the value that you set below the list, such as `moved down from 80%`. The warning also moves down when it is less than 8,000 tokens below the point where pi compacts by itself, because the agent needs room to write.

## Trust

The files of a project apply only when pi trusts the project. When pi does not trust the project, for example after "Do not trust" or with `--no-approve`:

- The extension does not read the files of the project.
- The menu and the text say so, and they change only the global settings.
- `/self-compact project ...` changes nothing and tells why.

## When a change applies

- A change with the command applies at once. A change in the menu applies when you save it.
- A change that you make by hand applies at the next `/self-compact`, `/reload` or start of pi.
- The settings of a project apply only to pi sessions that start in the folder of the project.
