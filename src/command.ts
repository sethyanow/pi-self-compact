import {
  changeValue,
  type ConfigDocument,
  type ConfigKey,
  isThresholdText,
  type Source,
  settingsFor,
  type ThresholdName,
} from "./config.ts";
import type { ContextReading } from "./context-reading.ts";
import type { Handoff } from "./handoff.ts";
import { count, LEVEL_NAMES, percentOf } from "./messages.ts";
import { type AppliedText, appliedText, documentsOf, readScopes, type ScopeFiles, type SettingsState, type TextName } from "./settings.ts";
import { inTokens, type Threshold } from "./thresholds.ts";

export const COMMAND_NAME = "self-compact";

export type CommandRequest =
  | { readonly kind: "show" }
  | { readonly kind: "now" }
  | { readonly kind: "last" }
  /** `document` is the config file of the scope with the change in it. */
  | { readonly kind: "change"; readonly scope: ScopeFiles; readonly document: ConfigDocument }
  | { readonly kind: "refusal"; readonly reason: string };

const USAGE = [
  "Usage:",
  `  /${COMMAND_NAME}  shows the context, the thresholds and the settings`,
  `  /${COMMAND_NAME} now  asks the agent for a handoff and a compaction`,
  `  /${COMMAND_NAME} last  shows the latest handoff`,
  `  /${COMMAND_NAME} [global|project] notice|warning <value>|default [provider/modelId]  sets a threshold`,
  `  /${COMMAND_NAME} [global|project] hard-stop <value>|off|default [provider/modelId]  sets the point where other tools are blocked`,
  `  /${COMMAND_NAME} [global|project] status on|off|default  shows or hides the footer status`,
  '  A value is a percentage such as "75%", or a number of tokens. default removes the value, so that the next one applies.',
  "  Without global or project, the command changes the global settings.",
].join("\n");

const THRESHOLD_ARGUMENTS = new Map<string, ThresholdName>([
  ["notice", "notice"],
  ["warning", "warning"],
  ["hard-stop", "hardStop"],
]);

/** The value that removes a value from a config file. */
const DEFAULT_VALUE = "default";

function refusal(reason: string): CommandRequest {
  return { kind: "refusal", reason: `${reason}\n${USAGE}` };
}

/** Why the extension does not read the files of the project. */
export function untrustedText(state: SettingsState): string {
  return `Pi does not trust ${state.projectFolder ?? "the folder"}, so pi-self-compact does not read or change the settings of this project.`;
}

/** The scope that the first word of the command names, or undefined when it names none. */
function scopeRequest(word: string | undefined, state: SettingsState): ScopeFiles | CommandRequest | undefined {
  if (word === "global") return state.global;

  return word === "project" ? (state.project ?? { kind: "refusal", reason: untrustedText(state) }) : undefined;
}

/** Reads the arguments of the command. `state` has the files as they are now. */
export function requestFrom(args: string, state: SettingsState): CommandRequest {
  const words = args.split(/\s+/).filter((word) => word !== "");
  const named = scopeRequest(words[0], state);

  if (named !== undefined && "kind" in named) return named;

  const scope = named ?? state.global;
  const [action, value, model, ...rest] = named === undefined ? words : words.slice(1);

  if (action === undefined) return named === undefined ? { kind: "show" } : refusal(`"${args.trim()}" is not a command.`);

  if ((action === "now" || action === "last") && value === undefined && named === undefined) return { kind: action };

  const { document } = scope.config;

  if (action === "status" && model === undefined && (value === "on" || value === "off" || value === DEFAULT_VALUE)) {
    return {
      kind: "change",
      scope,
      document: changeValue(document, { name: "status", value: value === DEFAULT_VALUE ? undefined : value, model }),
    };
  }

  const name = THRESHOLD_ARGUMENTS.get(action);

  if (name === undefined || value === undefined || rest.length > 0) return refusal(`"${args.trim()}" is not a command.`);

  if (value !== DEFAULT_VALUE && !isThresholdText(name, value)) return refusal(`"${value}" is not a value for ${action}.`);

  if (model !== undefined && !model.includes("/")) return refusal(`"${model}" is not a provider/modelId.`);

  return {
    kind: "change",
    scope,
    document: changeValue(document, { name, value: value === DEFAULT_VALUE ? undefined : value, model }),
  };
}

export const FIELD_LABELS: Record<ConfigKey | TextName, string> = {
  notice: "Notice",
  warning: "Warning",
  hardStop: "Hard stop",
  status: "Footer status",
  preparation: "Preparation",
  handoffPrompt: "Handoff prompt",
};

/** What applies when no file has a text. */
export const TEXT_FALLBACKS: Record<TextName, string> = { preparation: "none", handoffPrompt: "built in" };

export interface SettingView {
  readonly name: ConfigKey;
  readonly label: string;
  readonly value: string;
  readonly source: Source;
}

export interface TextView {
  readonly name: TextName;
  readonly label: string;
  readonly applied: AppliedText | undefined;
  /** What applies when no file has a text. */
  readonly fallback: string;
}

export function configuredText(threshold: Threshold | "off"): string {
  if (threshold === "off") return "off";

  return threshold.unit === "percent" ? `${threshold.value}%` : `${count(threshold.value)} tokens`;
}

function point(tokens: number | undefined, contextWindow: number): string {
  return tokens === undefined ? "off" : `${count(tokens)} tokens (${percentOf(tokens, contextWindow)}%)`;
}

/** The settings that apply now. A threshold is in tokens of the model when the context window is known. */
export function settingViews(state: SettingsState, reading: ContextReading | undefined): SettingView[] {
  const settings = settingsFor(documentsOf(state), reading?.model);

  const shown = (name: "notice" | "warning" | "hardStop"): string => {
    const configured = settings[name].value;

    if (reading === undefined) return configuredText(configured);

    const { contextWindow } = reading.limits;
    const effective = reading.thresholds[name];
    const text = point(effective, contextWindow);

    if (configured === "off" || effective === undefined) return text;

    const wanted = inTokens(configured, contextWindow);

    return wanted === effective ? text : `${text}, moved ${effective < wanted ? "down" : "up"} from ${configuredText(configured)}`;
  };

  return [
    { name: "notice", label: FIELD_LABELS.notice, value: shown("notice"), source: settings.notice.source },
    { name: "warning", label: FIELD_LABELS.warning, value: shown("warning"), source: settings.warning.source },
    { name: "hardStop", label: FIELD_LABELS.hardStop, value: shown("hardStop"), source: settings.hardStop.source },
    { name: "status", label: FIELD_LABELS.status, value: settings.status.value ? "on" : "off", source: settings.status.source },
  ];
}

export function textViews(state: SettingsState): TextView[] {
  return [
    {
      name: "preparation",
      label: FIELD_LABELS.preparation,
      applied: appliedText(state, "preparation"),
      fallback: TEXT_FALLBACKS.preparation,
    },
    {
      name: "handoffPrompt",
      label: FIELD_LABELS.handoffPrompt,
      applied: appliedText(state, "handoffPrompt"),
      fallback: TEXT_FALLBACKS.handoffPrompt,
    },
  ];
}

/** The place of a value, in words. */
function sourceText(source: Source): string {
  if (source === "default") return "the default";

  const scope = source.scope === "project" ? "this project" : "the global settings";

  return source.model === undefined ? scope : `${scope} for ${source.model}`;
}

function sourcePhrase(source: Source): string {
  return source === "default" ? sourceText(source) : `from ${sourceText(source)}`;
}

/** The model, how full its context is, and where pi compacts by itself. */
export function contextLines(reading: ContextReading | undefined): string[] {
  if (reading === undefined) return ["No model is selected, or its context window is not known."];

  const { model, limits, tokens, level } = reading;

  return [
    `Model: ${model}, with a context window of ${count(limits.contextWindow)} tokens`,
    `Context: ${tokens === undefined || level === undefined ? "not known until the next response" : `${point(tokens, limits.contextWindow)}, ${LEVEL_NAMES[level]}`}`,
    `Pi's own compaction: ${point(limits.automaticCompactionAt, limits.contextWindow)}`,
  ];
}

/** `waiting`: the handoff waits for its compaction. */
function handoffState(handoff: Handoff, waiting: boolean): string {
  if (handoff.delivered) return "compacted, and given back to the agent";

  return waiting ? "saved, waiting for the compaction" : "not given back to the agent";
}

export function settingsProblems(state: SettingsState): string[] {
  return readScopes(state).flatMap(({ files, config }) => config.problems.map((problem) => `Problem in ${files.config.path}: ${problem}`));
}

function fileLines(state: SettingsState): string[] {
  const { projectFiles, project, projectFolder } = state;

  return [
    `Global settings: ${state.global.files.config.path}`,
    ...(projectFiles === undefined
      ? []
      : [`Project settings: ${project === undefined ? `not read, because pi does not trust ${projectFolder}` : projectFiles.config.path}`]),
  ];
}

export function report(reading: ContextReading | undefined, state: SettingsState, handoff: Handoff | undefined, waiting: boolean): string {
  return [
    ...settingsProblems(state),
    ...contextLines(reading),
    ...settingViews(state, reading).map(({ label, value, source }) => `${label}: ${value}, ${sourcePhrase(source)}`),
    ...textViews(state).map(({ label, applied, fallback }) =>
      applied === undefined
        ? `${label}: ${fallback}`
        : `${label}: ${applied.file.path}, ${sourcePhrase({ scope: applied.scope, model: undefined })}`,
    ),
    `Latest handoff: ${handoff === undefined ? "none" : `${handoff.savedAt}, ${handoffState(handoff, waiting)}`}`,
    ...fileLines(state),
    USAGE,
  ].join("\n");
}

export function handoffReport(handoff: Handoff, waiting: boolean, sessionFile: string | undefined): string {
  return [
    `Handoff of ${handoff.savedAt}: ${handoffState(handoff, waiting)}.`,
    `Session entry ${handoff.entryId}${sessionFile === undefined ? "" : ` in ${sessionFile}`}`,
    "",
    handoff.note,
  ].join("\n");
}
