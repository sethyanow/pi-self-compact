import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";

/** A text file that the user can have. */
export interface UserFile {
  readonly path: string;
  /** The text of the file. It is undefined when there is no file. */
  readonly read: () => string | undefined;
  /** Replaces the text of the file. It makes the file and its folder when they are not there. */
  readonly write: (text: string) => void;
  /** Deletes the file when it is there. */
  readonly remove: () => void;
}

export interface UserFiles {
  readonly config: UserFile;
  /** Replaces the built-in handoff prompt. */
  readonly handoffPrompt: UserFile;
  /** What the agent does before it writes a handoff that the extension asks for. */
  readonly preparation: UserFile;
}

const BUILT_IN_HANDOFF_PROMPT = fileURLToPath(new URL("../prompts/handoff.md", import.meta.url));

function userFile(path: string): UserFile {
  return {
    path,
    read: () => {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;

        throw error;
      }
    },
    write: (text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
    remove: () => {
      rmSync(path, { force: true });
    },
  };
}

function filesIn(folder: string): UserFiles {
  return {
    config: userFile(join(folder, "self-compact.json")),
    handoffPrompt: userFile(join(folder, "self-compact-handoff.md")),
    preparation: userFile(join(folder, "self-compact-preparation.md")),
  };
}

/** The global files of the extension, in pi's agent folder. */
export function userFilesIn(agentFolder: string): UserFiles {
  return filesIn(join(agentFolder, "configs"));
}

/** The files of the extension for one project, in the folder of pi's project settings. */
export function projectFilesIn(projectFolder: string): UserFiles {
  return filesIn(join(projectFolder, CONFIG_DIR_NAME));
}

/** The text of a file that has more than spaces in it. */
export function textOf(file: UserFile): string | undefined {
  const text = file.read()?.trim();

  return text === "" ? undefined : text;
}

export function builtInHandoffPrompt(): string {
  return readFileSync(BUILT_IN_HANDOFF_PROMPT, "utf8").trim();
}
