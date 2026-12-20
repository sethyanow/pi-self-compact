import { type Config, type Documents, parseConfig, type Scope } from "./config.ts";
import { builtInHandoffPrompt, projectFilesIn, textOf, type UserFile, type UserFiles } from "./files.ts";

/** The files of the extension in one scope, with the config file as the extension read it. */
export interface ScopeFiles {
  readonly scope: Scope;
  readonly files: UserFiles;
  readonly config: Config;
}

/** The folder that pi works in, and whether pi trusts it. */
export interface ProjectPlace {
  readonly folder: string;
  readonly trusted: boolean;
}

/** All files of the extension that can apply in one project. */
export interface SettingsState {
  readonly global: ScopeFiles;
  /** The folder that pi works in. It is undefined before a session starts. */
  readonly projectFolder: string | undefined;
  readonly projectFiles: UserFiles | undefined;
  /** The files of the project when pi trusts it. The extension reads no others. */
  readonly project: ScopeFiles | undefined;
}

/** The text files of the extension. */
export type TextName = "preparation" | "handoffPrompt";

/** The text of a file and where it comes from. */
export interface AppliedText {
  readonly text: string;
  readonly scope: Scope;
  readonly file: UserFile;
}

function scopeFiles(scope: Scope, files: UserFiles): ScopeFiles {
  return { scope, files, config: parseConfig(files.config.read()) };
}

export function readSettings(globalFiles: UserFiles, place: ProjectPlace | undefined): SettingsState {
  const projectFiles = place === undefined ? undefined : projectFilesIn(place.folder);

  return {
    global: scopeFiles("global", globalFiles),
    projectFolder: place?.folder,
    projectFiles,
    project: projectFiles === undefined || place?.trusted !== true ? undefined : scopeFiles("project", projectFiles),
  };
}

export function documentsOf({ global, project }: SettingsState): Documents {
  return { global: global.config.document, project: project?.config.document };
}

/** The scopes whose files the extension reads, the project first. */
export function readScopes({ global, project }: SettingsState): ScopeFiles[] {
  return project === undefined ? [global] : [project, global];
}

/** The text that applies. A file of the project replaces the global file. A file with only spaces in it does not apply. */
export function appliedText(state: SettingsState, name: TextName): AppliedText | undefined {
  for (const { scope, files } of readScopes(state)) {
    const text = textOf(files[name]);

    if (text !== undefined) return { text, scope, file: files[name] };
  }

  return undefined;
}

export function handoffPromptIn(state: SettingsState): string {
  return appliedText(state, "handoffPrompt")?.text ?? builtInHandoffPrompt();
}
