# pi-self-compact

![Compact the context. Recall the exact words. A conversation folds into a summary, and the handoff reaches back to one exact message.](docs/hero.svg)

A pi extension that lets the agent compact its own context. The agent writes a handoff to itself while it still remembers the details. Pi compacts as usual, and the agent gets the handoff back word for word.

It needs no service, no key and no other package. It is based on [self-compact-pi-agent](https://github.com/disler/self-compact-pi-agent) by IndyDevDan.

## Install

```sh
pi install git:github.com/sethyanow/pi-self-compact
```

Pi 1.8 or later loads it as it is, with no `pnpm install`. `pi -e git:github.com/sethyanow/pi-self-compact` tries it for one run without installing it. `pi remove git:github.com/sethyanow/pi-self-compact` removes it.

## What happens

1. **Any time:** the agent can look at its context with `view_context`, preview exchanges with `recall_context`, and compact with `self_compact`.
2. **Notice, at 60%:** the agent hears once how full the context is. It decides.
3. **Warning, at 75%:** the agent is asked to finish its step and write the handoff. If it stops without one, it is asked once more.
4. **After the compaction:** the agent goes on by itself when it has work left, and it can read back what the handoff cites. It stays stopped when the work is finished or waits for you.

![An invented example. Pi's summary drops an exception to a column rename. The handoff cites the entry ID, so recall_context returns the request word for word and the agent leaves audit_log alone.](docs/exact-recall.svg)

`recall_context` reads full exchanges by entry ID. If you set a hard stop, only `self_compact`, `view_context` and `recall_context` previews are allowed until compaction. When Pi exposes only `codemode`, blocking `codemode` can leave `self_compact` as the only accessible tool.

## Use

- `/self-compact` opens a settings menu in pi's terminal. Choose global or project, and all models or the current one. Change what you want, then select **Save** or **Cancel**. In other modes, it shows the settings as text.
- `/self-compact now` asks for a handoff and a compaction now.
- `/self-compact last` shows the latest handoff.
- `/self-compact [global|project] notice|warning|hard-stop <value> [provider/modelId]` sets a threshold. `default` removes it, and `hard-stop off` turns the hard stop off.
- `/self-compact [global|project] status on|off|default` shows or hides the footer status. It appears from the notice on.

## Configure

Global files live in `configs/` in pi's agent folder (`~/.pi/agent` by default). Project files live in `.pi/` and apply only when pi trusts the project. Commands change the global files unless you write `project`.

- **`self-compact.json`**: thresholds as percentages or token counts; `models` keys match pi's model catalog.

  ```json
  { "notice": "60%", "warning": "75%", "hardStop": "off", "status": true, "models": { "anthropic/claude-opus-5-5": { "notice": 200000, "warning": 300000 } } }
  ```

- **`self-compact-handoff.md`**: replaces the [built-in handoff prompt](prompts/handoff.md).
- **`self-compact-preparation.md`**: says what the agent does before a requested handoff.

Model values win over all-model values, and project values win over global values. A project Markdown file replaces the global file. See [Configuration](docs/configuration.md) for the menu, order, trust, and reload rules.
