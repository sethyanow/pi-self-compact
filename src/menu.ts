import {
  DynamicBorder,
  type ExtensionCommandContext,
  ExtensionEditorComponent,
  getSettingsListTheme,
  keyHint,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Box,
  type Component,
  Container,
  type Focusable,
  Input,
  type SettingItem,
  SettingsList,
  Spacer,
  Text,
} from "@earendil-works/pi-tui";

import { configuredText, contextLines, FIELD_LABELS, settingsProblems, settingViews, TEXT_FALLBACKS, textViews } from "./command.ts";
import {
  type ConfigKey,
  type Documents,
  isSameSource,
  isThresholdText,
  type Place,
  type Scope,
  type Source,
  settingsAt,
  settingsFor,
  type ThresholdName,
} from "./config.ts";
import type { ContextReading } from "./context-reading.ts";
import { type Edit, type FieldName, isTextName, SettingsDraft, valueAt, withEdits } from "./draft.ts";
import { HARD_STOP_TOOLS, SELF_COMPACT } from "./messages.ts";
import { appliedText, documentsOf, type SettingsState, type TextName } from "./settings.ts";

export interface MenuActions {
  /** The settings in the files. */
  readonly settings: () => SettingsState;
  /** The context of the model, with the thresholds of these documents. */
  readonly reading: (documents: Documents) => ContextReading | undefined;
  /** Writes the edits. Gives the text for the user when a file did not change. */
  readonly save: (edits: readonly Edit[]) => string | undefined;
}

const DESCRIPTIONS: Record<FieldName, string> = {
  notice: "Tells the agent once how full the context is.",
  warning: "Asks the agent to finish its step and write the handoff.",
  hardStop: `Allows only ${HARD_STOP_TOOLS} (under codemode-only, ${SELF_COMPACT} may be the only accessible tool).`,
  status: "Shows the level in the footer, from the notice on.",
  preparation: "What the agent does before a handoff that it is asked for.",
  handoffPrompt: "How the agent writes the handoff.",
};

const HINTS: Record<ThresholdName, string> = {
  notice: 'A percentage such as "60%", or a number of tokens.',
  warning: 'A percentage such as "75%", or a number of tokens.',
  hardStop: 'A percentage such as "90%", a number of tokens, or "off".',
};

const SCOPE_LABELS: Record<Scope, string> = { global: "Global", project: "Project" };

/** What a place shows for a field, and where that comes from. */
interface Shown {
  readonly value: string;
  readonly source: Source;
}

function placeText({ scope, model }: Place): string {
  return model === undefined ? SCOPE_LABELS[scope] : `${SCOPE_LABELS[scope]} for ${model}`;
}

function inheritedText({ value, source }: Shown): string {
  return source === "default" ? `${value} · default` : `${value} · inherited from ${placeText(source)}`;
}

/** What an empty text does in the editor. */
function emptyText({ value, source }: Shown): string {
  return source === "default" ? `Leave it empty for the default: ${value}.` : `Leave it empty to inherit from ${placeText(source)}.`;
}

function changeCount(edits: readonly Edit[]): string {
  return edits.length === 1 ? "1 change" : `${edits.length} changes`;
}

/** The options of a row, with a mark at the selected one. */
function choice(options: readonly string[], selected: string): string {
  return options.map((option) => `${option === selected ? "●" : "○"} ${option}`).join("  ");
}

/** The value or the text that a place has, or the one that it inherits. */
function shownAt(state: SettingsState, model: string | undefined, place: Place, name: FieldName): Shown {
  if (!isTextName(name)) {
    const settings = settingsAt(documentsOf(state), model, place);

    return name === "status"
      ? { value: settings.status.value ? "on" : "off", source: settings.status.source }
      : { value: configuredText(settings[name].value), source: settings[name].source };
  }

  const applied = appliedText(place.scope === "global" ? { ...state, project: undefined } : state, name);

  return applied === undefined
    ? { value: TEXT_FALLBACKS[name], source: "default" }
    : { value: "custom", source: { scope: applied.scope, model: undefined } };
}

/** Where the value comes from that the extension uses for the model. */
function sourceInUse(state: SettingsState, model: string | undefined, name: FieldName): Source {
  if (!isTextName(name)) return settingsFor(documentsOf(state), model)[name].source;

  const applied = appliedText(state, name);

  return applied === undefined ? "default" : { scope: applied.scope, model: undefined };
}

interface ValueEntryOptions {
  readonly title: string;
  readonly hint: string;
  readonly value: string;
  /** What applies when the field is empty. */
  readonly inherited: string;
  /** Gives the text for the user when the value is refused. */
  readonly submit: (value: string) => string | undefined;
  readonly close: () => void;
}

class ValueEntry extends Container implements Focusable {
  private readonly input: Input;
  private readonly refusal = new Text("", 2, 0);

  constructor(theme: Theme, { title, hint, value, inherited, submit, close }: ValueEntryOptions) {
    super();
    this.input = new Input({ placeholder: inherited, placeholderStyle: (text) => theme.fg("dim", text) });
    this.input.setValue(value);
    this.input.onSubmit = (typed) => {
      const reason = submit(typed.trim());

      if (reason === undefined) close();
      else this.refusal.setText(theme.fg("error", reason));
    };

    this.input.onEscape = close;

    const inputLine = new Box(2, 0);

    inputLine.addChild(this.input);
    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 2, 0));
    this.addChild(new Text(theme.fg("muted", `${hint} Leave it empty to inherit.`), 2, 0));
    this.addChild(new Spacer(1));
    this.addChild(inputLine);
    this.addChild(this.refusal);
    this.addChild(new Spacer(1));
    this.addChild(new Text(`${keyHint("tui.input.submit", "set")}  ${keyHint("tui.select.cancel", "go back")}`, 2, 0));
  }

  get focused(): boolean {
    return this.input.focused;
  }

  set focused(focused: boolean) {
    this.input.focused = focused;
  }

  handleInput(data: string): void {
    this.input.handleInput(data);
  }
}

/** Shows the menu until the user saves or cancels. Only a save writes files. */
export async function showSettingsMenu(ctx: ExtensionCommandContext, actions: MenuActions): Promise<void> {
  const draft = new SettingsDraft(actions.settings());
  const hasProject = draft.state.project !== undefined;
  const model = actions.reading(documentsOf(draft.state))?.model;
  let selected: Place = { scope: hasProject ? "project" : "global", model: undefined };

  const outcome = await ctx.ui.custom<string | undefined>((tui, theme: Theme, keybindings, done) => {
    let focused = false;
    let entry: (Component & Focusable) | undefined;
    // The editor of a text file has its own borders, so it takes the place of the whole menu.
    let textEditor: Component | undefined;
    let saveProblem: string | undefined;
    const header = new Text("", 2, 0);
    const notes = new Text("", 2, 0);
    const tabHint = new Text("", 2, 0);
    const listPlace = new Container();

    const inheritedAt = (place: Place, name: FieldName): Shown =>
      shownAt(withEdits(draft.state, [{ place, name, value: undefined }]), model, place, name);

    const fieldValue = (name: FieldName): string => {
      const { state, edits } = draft;
      const shown = shownAt(state, model, selected, name);
      const inUse = sourceInUse(state, model, name);
      const isOwn = isSameSource(shown.source, selected);
      const text = isOwn ? `${shown.value} · set here` : inheritedText(shown);
      const overridden = inUse === "default" || isSameSource(inUse, shown.source) ? "" : ` · overridden by ${placeText(inUse)}`;
      const isEdited = edits.some((edit) => edit.name === name && isSameSource(edit.place, selected));

      return [
        theme.fg(isOwn ? "success" : "dim", text),
        isEdited ? theme.fg("warning", " · unsaved") : "",
        overridden === "" ? "" : theme.fg("dim", overridden),
      ].join("");
    };

    const toggleStatus = (): void => {
      const own = valueAt(draft.state, selected, "status");
      const inherited = inheritedAt(selected, "status").value;
      const opposite = inherited === "on" ? "off" : "on";
      const next = own === undefined ? opposite : own === opposite ? inherited : undefined;

      draft.set({ place: selected, name: "status", value: next });
    };

    const open = <T extends Component & Focusable>(component: T): T => {
      entry = component;
      entry.focused = focused;
      tabHint.setText("");

      return component;
    };

    const closeWith =
      (close: () => void): (() => void) =>
      () => {
        entry = undefined;
        textEditor = undefined;
        refresh();
        close();
      };

    const openValueEntry = (name: ThresholdName, close: () => void): Component =>
      open(
        new ValueEntry(theme, {
          title: `${FIELD_LABELS[name]} · ${placeText(selected)}`,
          hint: HINTS[name],
          value: valueAt(draft.state, selected, name) ?? "",
          inherited: inheritedText(inheritedAt(selected, name)),
          submit: (typed) => {
            if (typed !== "" && !isThresholdText(name, typed)) return `"${typed}" is not a value for ${FIELD_LABELS[name].toLowerCase()}.`;

            draft.set({ place: selected, name, value: typed === "" ? undefined : typed });

            return undefined;
          },
          close: closeWith(close),
        }),
      );

    const openTextEditor = (name: TextName, close: () => void): Component => {
      const closeEditor = closeWith(close);

      // The editor shows only the text of the selected scope. A text from the other scope would go into this one on Enter.
      textEditor = open(
        new ExtensionEditorComponent(
          tui,
          keybindings,
          `${FIELD_LABELS[name]} · ${placeText(selected)}`,
          valueAt(draft.state, selected, name),
          (typed) => {
            const text = typed.trim();

            draft.set({ place: selected, name, value: text === "" ? undefined : text });
            closeEditor();
          },
          closeEditor,
          {
            description: `${DESCRIPTIONS[name]} ${emptyText(inheritedAt(selected, name))} Nothing is written until you save.`,
          },
        ),
      );

      return textEditor;
    };

    const settingRow = (name: ConfigKey, inUse: string): SettingItem => ({
      id: name,
      label: FIELD_LABELS[name],
      currentValue: fieldValue(name),
      description: `${DESCRIPTIONS[name]}\n${draft.edits.length === 0 ? "In use" : "After saving"}: ${inUse}`,
      ...(name === "status" ? { values: [name] } : { submenu: (_value, close) => openValueEntry(name, close) }),
    });

    const textRow = (name: TextName): SettingItem => ({
      id: name,
      label: FIELD_LABELS[name],
      currentValue: fieldValue(name),
      description: `${DESCRIPTIONS[name]}\n${draft.state[selected.scope]?.files[name].path ?? ""}`,
      submenu: (_value, close) => openTextEditor(name, close),
    });

    const scopeRow = (): SettingItem => {
      const { state } = draft;
      const path = state[selected.scope]?.files.config.path ?? "";

      return {
        id: "scope",
        label: "Scope",
        currentValue: hasProject
          ? choice([SCOPE_LABELS.global, SCOPE_LABELS.project], SCOPE_LABELS[selected.scope])
          : choice([SCOPE_LABELS.global], SCOPE_LABELS.global),
        description: [
          selected.scope === "global" ? "For every folder." : "Only for this folder.",
          ...(hasProject ? [] : [`Project is not available: pi does not trust ${state.projectFolder ?? "the folder"}.`]),
          path,
        ].join("\n"),
        ...(hasProject && { values: ["scope"] }),
      };
    };

    const modelRow = (): SettingItem => ({
      id: "model",
      label: "Models",
      currentValue: choice(["All models", ...(model === undefined ? [] : [model])], selected.model ?? "All models"),
      description:
        selected.model === undefined
          ? "For every model without a value of its own."
          : `Only for ${selected.model}. The other settings are always for all models.`,
      ...(model !== undefined && { values: ["model"] }),
    });

    const editText = (edit: Edit): string => {
      const where = `${placeText(edit.place)} · ${FIELD_LABELS[edit.name]}`;

      if (isTextName(edit.name)) return `${where}: ${edit.value === undefined ? "inherit" : "new text"}`;

      return `${where}: ${draft.savedValue(edit) ?? "inherit"} → ${edit.value ?? "inherit"}`;
    };

    const actionRows = (): SettingItem[] => {
      const { edits } = draft;

      return [
        {
          id: "save",
          label: "Save",
          currentValue: edits.length === 0 ? "no changes" : theme.fg("warning", changeCount(edits)),
          description: edits.length === 0 ? "There is nothing to save." : edits.map(editText).join("\n"),
          values: ["save"],
        },
        {
          id: "cancel",
          label: "Cancel",
          currentValue: "",
          description: "Closes the menu and writes nothing.",
          values: ["cancel"],
        },
      ];
    };

    const rows = (): SettingItem[] => {
      const { state } = draft;

      const settingRows = settingViews(state, actions.reading(documentsOf(state)))
        .filter(({ name }) => name !== "status" || selected.model === undefined)
        .map(({ name, value, source }) => settingRow(name, `${value} · ${source === "default" ? source : placeText(source)}`));

      const textRows = selected.model === undefined ? textViews(state).map(({ name }) => textRow(name)) : [];

      return [scopeRow(), modelRow(), ...settingRows, ...textRows, ...actionRows()];
    };

    let items: SettingItem[] = [];
    let list: SettingsList;

    const refreshTexts = (): void => {
      header.setText(theme.fg("dim", contextLines(actions.reading(documentsOf(draft.state))).join("\n")));
      notes.setText(
        [
          ...settingsProblems(draft.state).map((note) => theme.fg("warning", note)),
          ...(saveProblem === undefined ? [] : [theme.fg("error", saveProblem)]),
        ].join("\n"),
      );

      if (entry === undefined && hasProject) tabHint.setText(keyHint("tui.input.tab", "switch scope"));
    };

    /** Updates the rows in place, so that the list keeps its selection. */
    function refresh(): void {
      const current = new Map(rows().map((row) => [row.id, row]));

      for (const item of items) Object.assign(item, current.get(item.id));

      refreshTexts();
    }

    /** Makes the list again. One model has fewer rows than all models. */
    const showList = (selectedRow: string): void => {
      items = rows();
      list = new SettingsList(items, items.length, getSettingsListTheme(), choose, cancel);
      list.selectItem(selectedRow);
      listPlace.clear();
      listPlace.addChild(list);
      refreshTexts();
    };

    const switchScope = (): void => {
      selected = { ...selected, scope: selected.scope === "project" ? "global" : "project" };
    };

    function cancel(): void {
      done(draft.edits.length === 0 ? undefined : `Cancelled. ${changeCount(draft.edits)} not saved.`);
    }

    const save = (): void => {
      const { edits } = draft;

      if (edits.length === 0) {
        done(undefined);

        return;
      }

      saveProblem = actions.save(edits);

      if (saveProblem === undefined) done(`Saved ${changeCount(edits)}.`);
      else draft.rebase(actions.settings());
    };

    function choose(id: string): void {
      saveProblem = undefined;

      switch (id) {
        case "scope":
          switchScope();
          break;
        case "model":
          selected = { ...selected, model: selected.model === undefined ? model : undefined };
          showList(id);
          break;
        case "status":
          toggleStatus();
          break;
        case "save":
          save();
          break;
        case "cancel":
          cancel();
          break;
      }

      refresh();
    }

    const menu = new Container();

    showList("scope");
    menu.addChild(new DynamicBorder((text) => theme.fg("border", text)));
    // The padding puts the text in line with the labels of the list, which start after its cursor.
    menu.addChild(new Text(theme.bold(theme.fg("accent", "pi-self-compact settings")), 2, 0));
    menu.addChild(header);
    menu.addChild(notes);
    menu.addChild(new Spacer(1));
    menu.addChild(listPlace);
    menu.addChild(tabHint);
    menu.addChild(new DynamicBorder((text) => theme.fg("border", text)));

    return {
      capturesViewportInput: true,
      // A field has a text cursor, and pi places the cursor of the terminal only in a component that has the focus.
      get focused() {
        return focused;
      },
      set focused(value: boolean) {
        focused = value;

        if (entry) entry.focused = value;
      },
      render: (width) => (textEditor ?? menu).render(width),
      invalidate: () => {
        // The texts have the colors of the theme in them.
        refresh();
        menu.invalidate();
      },
      handleMouse: (event) => (textEditor ?? menu).handleMouse?.(event),
      handleInput: (data) => {
        if (entry === undefined && hasProject && keybindings.matches(data, "tui.input.tab")) {
          switchScope();
          refresh();
        } else {
          list.handleInput(data);
        }

        tui.requestRender();
      },
    };
  });

  if (outcome !== undefined) ctx.ui.notify(outcome, "info");
}
