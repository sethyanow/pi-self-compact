import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";

import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  type AgentSession,
  type AgentSessionRuntime,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  type ExtensionAPI,
  type ExtensionUIContext,
  initTheme,
  ModelRuntime,
  type SessionEntry,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, getKeybindings } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import piSelfCompact from "../../index.ts";
import { projectFilesIn, type UserFiles, userFilesIn } from "../../src/files.ts";

export type Message = TranscriptContext["messages"][number];

/** One response of the fake model. A function gets the messages of the request. */
type Step = AssistantMessage | ((messages: readonly Message[]) => AssistantMessage | Promise<AssistantMessage>);

/** The text of the files of the extension. */
interface FileTexts {
  readonly config?: string;
  readonly handoffPrompt?: string;
  readonly preparation?: string;
}

export interface SessionOptions extends FileTexts {
  /** The responses of the fake model to the agent, in order. */
  readonly steps: readonly Step[];
  /** The responses of the fake model to pi's requests for a summary, in order. Without one, the summary is "SUMMARY". */
  readonly summaries?: readonly Step[];
  /** The files of the extension in the project that pi works in. */
  readonly project?: FileTexts;
  /** False when pi does not trust the project. */
  readonly trusted?: boolean;
  /** Pi's own compaction settings. */
  readonly compaction?: { readonly enabled?: boolean; readonly reserveTokens?: number; readonly keepRecentTokens?: number };
  /** Pi's own retry settings. */
  readonly retry?: { readonly enabled?: boolean; readonly maxRetries?: number; readonly baseDelayMs?: number };
  /** Gives the extension a user interface, as pi's terminal has one. */
  readonly ui?: boolean;
  /** The mode of pi with a user interface. Pi's terminal is "tui", and a program that drives pi is "rpc". */
  readonly mode?: "tui" | "rpc";
  /** Writes entries into the session before pi opens it. */
  readonly history?: (session: SessionManager) => void;
  /** More extensions in the same session. They load after this one. */
  readonly extensions?: readonly ((pi: ExtensionAPI) => void)[];
}

interface Notification {
  readonly message: string;
  readonly level: string | undefined;
}

/** A menu that the extension shows in pi's terminal. */
export interface OpenMenu {
  /** The lines of the menu as the user sees them, without colors and without the spaces at their ends. */
  readonly lines: (width?: number) => string[];
  /** The menu as one text, with one space between the lines. A long text wraps at the width of the menu. */
  readonly text: () => string;
  readonly press: (...keys: string[]) => void;
  readonly closed: Promise<unknown>;
}

export const KEYS = { enter: "\r", escape: "\x1b", down: "\x1b[B", up: "\x1b[A", tab: "\t", clearLine: "\x15" } as const;

const MENU_WIDTH = 120;

/** The marks that pi's components put where a cursor is. They show nothing. */
const CURSOR_MARKS = [CURSOR_MARKER, "\x1b_pi:fc\x07", "\x1b_pi:/fc\x07"];

const PLAIN_THEME = { fg: (_color: string, text: string) => text, bold: (text: string) => text };

export interface PiSession {
  /** Replaces the session, as /new and /resume do. */
  readonly runtime: AgentSessionRuntime;
  /** The session that is open now. */
  readonly session: () => AgentSession;
  readonly files: UserFiles;
  readonly projectFiles: UserFiles;
  /** The folder that pi works in. */
  readonly projectFolder: string;
  /** The messages of each request that the agent made, as the model got them. */
  readonly requests: readonly (readonly Message[])[];
  readonly summaryRequests: readonly (readonly Message[])[];
  readonly notifications: readonly Notification[];
  /** What the footer shows for the extension. */
  readonly status: () => string | undefined;
  readonly extensionErrors: readonly string[];
  /** Runs /self-compact without arguments, and gives back the menu that it shows. */
  readonly openMenu: () => Promise<OpenMenu>;
  readonly branch: () => SessionEntry[];
  /** Waits until a condition is true. */
  readonly until: (condition: () => boolean) => Promise<void>;
}

export const say = (text: string): AssistantMessage => fauxAssistantMessage(text);

export const call = (name: string, args: Parameters<typeof fauxToolCall>[1] = {}): AssistantMessage =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

/** The agent reads something of this size. */
export const load = (tokens: number): AssistantMessage => call("load", { tokens });

export const handOff = (note: string, resume?: boolean): AssistantMessage =>
  call("self_compact", resume === undefined ? { note_to_self: note } : { note_to_self: note, resume });

export function textOfMessage(message: Message | undefined): string {
  if (message === undefined) return "";

  return Array.isArray(message.content)
    ? message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n")
    : message.content;
}

/** All text that the model can read in a request, other than its own responses. */
export function textOfRequest(messages: readonly Message[] | undefined): string {
  return (messages ?? [])
    .filter((message) => message.role !== "assistant")
    .map(textOfMessage)
    .join("\n\n");
}

function writeFiles(files: UserFiles, texts: FileTexts): void {
  if (texts.config !== undefined) files.config.write(texts.config);

  if (texts.handoffPrompt !== undefined) files.handoffPrompt.write(texts.handoffPrompt);

  if (texts.preparation !== undefined) files.preparation.write(texts.preparation);
}

function withoutCursorMarks(line: string): string {
  return CURSOR_MARKS.reduce((text, mark) => text.replaceAll(mark, ""), line);
}

/** A tool that gives back a result of the size that the agent asks for. */
function loadTool(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "load",
    label: "Load",
    description: "Gives back a text of a size.",
    parameters: Type.Object({ tokens: Type.Number() }),
    async execute(_toolCallId, { tokens }) {
      return { content: [{ type: "text", text: "data".repeat(tokens) }], details: undefined };
    },
  });
}

function isSummaryRequest([first]: readonly Message[]): boolean {
  return first?.role === "system" && JSON.stringify(first.content).includes("context summarization assistant");
}

/**
 * Starts a real pi session with the extension, a fake model and a folder of its own.
 * The context window of the model has 100,000 tokens, and 20,000 for its small sibling.
 */
export async function startPiSession(context: TestContext, options: SessionOptions): Promise<PiSession> {
  const folder = mkdtempSync(join(tmpdir(), "pi-self-compact-"));
  const projectFolder = join(folder, "project");

  mkdirSync(projectFolder);

  const files = userFilesIn(folder);
  const projectFiles = projectFilesIn(projectFolder);

  writeFiles(files, options);
  writeFiles(projectFiles, options.project ?? {});

  const faux = fauxProvider({
    provider: "faux",
    models: [
      { id: "large", contextWindow: 100_000 },
      { id: "small", contextWindow: 20_000 },
    ],
  });

  const steps = [...options.steps];
  const summaries = [...(options.summaries ?? [])];
  const requests: (readonly Message[])[] = [];
  const summaryRequests: (readonly Message[])[] = [];

  const respond = async ({ messages }: TranscriptContext): Promise<AssistantMessage> => {
    // The next request needs an answer too.
    faux.appendResponses([respond]);

    const isSummary = isSummaryRequest(messages);

    (isSummary ? summaryRequests : requests).push(structuredClone(messages));

    const step = isSummary ? (summaries.shift() ?? say("SUMMARY")) : steps.shift();

    if (step === undefined) throw new Error("The test has no more responses for the agent.");

    return step instanceof Function ? await step(messages) : step;
  };

  faux.setResponses([respond]);

  const settingsManager = SettingsManager.inMemory(
    {
      compaction: { reserveTokens: 1000, keepRecentTokens: 500, ...options.compaction },
      retry: { enabled: false, ...options.retry },
    },
    { projectTrusted: options.trusted ?? true },
  );

  const modelRuntime = await ModelRuntime.create({ authPath: join(folder, "auth.json"), modelsPath: null, refreshOnCreate: false });

  modelRuntime.registerNativeProvider(faux.provider);

  const sessionManager = SessionManager.create(projectFolder, join(folder, "sessions"));

  options.history?.(sessionManager);

  const runtime = await createAgentSessionRuntime(
    async (target) => {
      const services = await createAgentSessionServices({
        cwd: target.cwd,
        agentDir: target.agentDir,
        settingsManager,
        modelRuntime,
        resourceLoaderOptions: {
          extensionFactories: [(pi) => piSelfCompact(pi, files), loadTool, ...(options.extensions ?? [])],
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
        },
      });

      const created = await createAgentSessionFromServices({
        services,
        sessionManager: target.sessionManager,
        model: faux.getModel(),
        noTools: "builtin",
        ...(target.sessionStartEvent !== undefined && { sessionStartEvent: target.sessionStartEvent }),
      });

      return { ...created, services, diagnostics: services.diagnostics };
    },
    { cwd: projectFolder, agentDir: folder, sessionManager },
  );

  context.after(async () => {
    await runtime.dispose();
    rmSync(folder, { recursive: true, force: true });
  });

  const notifications: Notification[] = [];
  const statuses = new Map<string, string | undefined>();
  const extensionErrors: string[] = [];

  let shown: PromiseWithResolvers<Component> | undefined;

  const ui: Pick<ExtensionUIContext, "notify" | "setStatus" | "custom"> = {
    notify: (message, level) => {
      notifications.push({ message, level });
    },
    setStatus: (key, text) => {
      statuses.set(key, text);
    },
    custom: (factory) =>
      new Promise((done) => {
        // pi's own components, such as the settings list and the editor, take their colors from the theme that pi starts at launch.
        initTheme();

        const pending = shown;

        assert.ok(pending, "the extension opened a menu that the test did not ask for");

        // SAFETY: the editor of pi reads only the rows of the terminal and asks for a render.
        const tui = { requestRender: () => undefined, terminal: { rows: 40, columns: MENU_WIDTH } } as never;
        // SAFETY: the menu asks only for keys that pi's components have too.
        const keybindings = getKeybindings() as never;
        // SAFETY: the menu calls only `fg` and `bold` on the theme.
        const theme = PLAIN_THEME as never;

        Promise.resolve(factory(tui, theme, keybindings, done)).then(pending.resolve, pending.reject);
      }),
  };

  const openMenu = async (): Promise<OpenMenu> => {
    shown = Promise.withResolvers<Component>();

    const closed = runtime.session.prompt("/self-compact");

    closed.then(() => shown?.reject(new Error("the command opened no menu")), shown.reject);

    const menu = await shown.promise;
    const lines = (width = MENU_WIDTH) => menu.render(width).map((line) => stripVTControlCharacters(withoutCursorMarks(line)).trim());

    return {
      lines,
      text: () => lines().join(" "),
      press: (...keys) => {
        for (const key of keys) menu.handleInput?.(key);
      },
      closed,
    };
  };

  const bind = (session: AgentSession): Promise<void> =>
    session.bindExtensions({
      mode: options.ui === true ? (options.mode ?? "tui") : "print",
      // SAFETY: the extension uses only these methods of the user interface.
      ...(options.ui === true && { uiContext: ui as ExtensionUIContext }),
      onError: (error) => {
        extensionErrors.push(`${error.event}: ${error.error}`);
      },
    });

  runtime.setRebindSession(bind);
  await bind(runtime.session);

  return {
    runtime,
    session: () => runtime.session,
    files,
    projectFiles,
    projectFolder,
    requests,
    summaryRequests,
    notifications,
    status: () => statuses.get("self-compact"),
    extensionErrors,
    openMenu,
    branch: () => runtime.session.sessionManager.getBranch(),
    until: async (condition) => {
      const deadline = Date.now() + 5000;

      while (!condition()) {
        if (Date.now() > deadline) throw new Error("The condition did not become true in 5 seconds.");

        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
  };
}
