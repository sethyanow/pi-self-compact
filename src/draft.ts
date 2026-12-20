import { changeValue, type ConfigKey, type Place, valueIn } from "./config.ts";
import { textOf } from "./files.ts";
import type { ScopeFiles, SettingsState, TextName } from "./settings.ts";

export type FieldName = ConfigKey | TextName;

/** A change that is not in a file yet. */
export interface Edit {
  readonly place: Place;
  readonly name: FieldName;
  /** Undefined removes the value, so that the place inherits one. */
  readonly value: string | undefined;
}

export function isTextName(name: FieldName): name is TextName {
  return name === "preparation" || name === "handoffPrompt";
}

/** The value that a place has itself, as the user wrote it. */
export function valueAt(state: SettingsState, { scope, model }: Place, name: FieldName): string | undefined {
  const scopeFiles = state[scope];

  if (scopeFiles === undefined) return undefined;

  return isTextName(name) ? textOf(scopeFiles.files[name]) : valueIn(scopeFiles.config.document, name, model);
}

function withEdit({ files, config, ...others }: ScopeFiles, { place, name, value }: Edit): ScopeFiles {
  return isTextName(name)
    ? { ...others, config, files: { ...files, [name]: { ...files[name], read: () => value } } }
    : { ...others, files, config: { ...config, document: changeValue(config.document, { name, value, model: place.model }) } };
}

/** The settings as they are after the edits. It writes nothing. */
export function withEdits(state: SettingsState, edits: readonly Edit[]): SettingsState {
  const edited = (scopeFiles: ScopeFiles): ScopeFiles => {
    let result = scopeFiles;

    for (const edit of edits) if (edit.place.scope === scopeFiles.scope) result = withEdit(result, edit);

    return result;
  };

  return { ...state, global: edited(state.global), project: state.project === undefined ? undefined : edited(state.project) };
}

/** The edits of the menu until the user saves them. */
export class SettingsDraft {
  private saved: SettingsState;
  private pending: readonly Edit[] = [];

  constructor(saved: SettingsState) {
    this.saved = saved;
  }

  get edits(): readonly Edit[] {
    return this.pending;
  }

  /** The settings with the edits in them. */
  get state(): SettingsState {
    return withEdits(this.saved, this.pending);
  }

  /** The value that the files have where an edit goes. */
  savedValue({ place, name }: Edit): string | undefined {
    return valueAt(this.saved, place, name);
  }

  set(edit: Edit): void {
    const others = this.pending.filter(
      ({ place, name }) => name !== edit.name || place.scope !== edit.place.scope || place.model !== edit.place.model,
    );

    this.pending = [...others, edit].filter((each) => this.isChange(each));
  }

  /** Continues from the files as they are now. An edit that is in its file is no edit anymore. */
  rebase(saved: SettingsState): void {
    this.saved = saved;
    this.pending = this.pending.filter((edit) => this.isChange(edit));
  }

  private isChange(edit: Edit): boolean {
    return edit.value !== this.savedValue(edit);
  }
}
