import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import { parseThreshold, type Threshold, type Thresholds } from "./thresholds.ts";

const THRESHOLD_VALUE = Type.Union([Type.String(), Type.Number()]);

const THRESHOLD_VALUES = {
  notice: Type.Optional(THRESHOLD_VALUE),
  warning: Type.Optional(THRESHOLD_VALUE),
  hardStop: Type.Optional(THRESHOLD_VALUE),
};

const CONFIG_DOCUMENT = Type.Object({
  ...THRESHOLD_VALUES,
  status: Type.Optional(Type.Boolean()),
  /** The thresholds of single models. A key is the `provider/modelId` of pi's model catalog. */
  models: Type.Optional(Type.Record(Type.String(), Type.Object(THRESHOLD_VALUES))),
});

/** The config file as the user wrote it. */
export type ConfigDocument = Static<typeof CONFIG_DOCUMENT>;

export type ThresholdName = keyof typeof THRESHOLD_VALUES;

type ThresholdValues = Pick<ConfigDocument, ThresholdName>;

export interface Config {
  readonly document: ConfigDocument;
  /** False when the file has a text that is not a config. The extension then uses the defaults, and it does not write over the file. */
  readonly readable: boolean;
  /** What is wrong with the file, for the user. */
  readonly problems: readonly string[];
}

const THRESHOLD_NAMES: readonly ThresholdName[] = ["notice", "warning", "hardStop"];

const DEFAULTS: Thresholds = {
  notice: { unit: "percent", value: 60 },
  warning: { unit: "percent", value: 75 },
  hardStop: "off",
};

function unreadable(problem: string): Config {
  return { document: {}, readable: false, problems: [problem] };
}

/** True when the text is a value that the threshold can have. Only the hard stop can be off. */
export function isThresholdText(name: ThresholdName, text: string): boolean {
  return parseThreshold(text) !== undefined || (name === "hardStop" && text === "off");
}

function problemsIn(values: ThresholdValues, where: string): string[] {
  return THRESHOLD_NAMES.flatMap((name) => {
    const value = values[name];

    return value === undefined || isThresholdText(name, String(value))
      ? []
      : [`${where}${name} is ${JSON.stringify(value)}. It must be a percentage such as "75%" or a whole number of tokens.`];
  });
}

/** Reads the text of the config file. No file is the same as an empty config. */
export function parseConfig(text: string | undefined): Config {
  if (text === undefined) return { document: {}, readable: true, problems: [] };

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return unreadable("The text is not valid JSON.");
  }

  if (!Value.Check(CONFIG_DOCUMENT, parsed)) {
    const [fault] = Value.Errors(CONFIG_DOCUMENT, parsed);

    return unreadable(`${fault?.instancePath || "The file"} ${fault?.message ?? "is not a config"}.`);
  }

  return {
    document: parsed,
    readable: true,
    problems: [
      ...problemsIn(parsed, ""),
      ...Object.entries(parsed.models ?? {}).flatMap(([model, values]) => problemsIn(values, `${model}: `)),
    ],
  };
}

/** A key of the config file that the user can change. */
export type ConfigKey = ThresholdName | "status";

export type Scope = "global" | "project";

/** The config files that apply. The project has none when pi does not trust it. */
export interface Documents {
  readonly global: ConfigDocument;
  readonly project: ConfigDocument | undefined;
}

/** Where a value can be set. A model of undefined is the value for every model. */
export interface Place {
  readonly scope: Scope;
  readonly model: string | undefined;
}

/** Where a value comes from. */
export type Source = Place | "default";

export function isSameSource(one: Source, other: Source): boolean {
  if (one === "default" || other === "default") return one === other;

  return one.scope === other.scope && one.model === other.model;
}

interface Sourced<T> {
  readonly value: T;
  readonly source: Source;
}

export interface Settings {
  readonly notice: Sourced<Threshold>;
  readonly warning: Sourced<Threshold>;
  readonly hardStop: Sourced<Threshold | "off">;
  readonly status: Sourced<boolean>;
}

interface Layer {
  readonly values: ThresholdValues & Pick<ConfigDocument, "status">;
  readonly source: Source;
}

/**
 * The places of the values, the first one wins. As in pi's own settings, the project changes the global settings first,
 * and then the entry of the model wins over the values for every model.
 */
function layersFor({ global, project }: Documents, model: string | undefined): Layer[] {
  const modelLayers = (document: ConfigDocument | undefined, scope: Scope): Layer[] =>
    model === undefined || document === undefined ? [] : [{ values: document.models?.[model] ?? {}, source: { scope, model } }];

  return [
    ...modelLayers(project, "project"),
    ...modelLayers(global, "global"),
    ...(project === undefined ? [] : [{ values: project, source: { scope: "project", model: undefined } } as const]),
    { values: global, source: { scope: "global", model: undefined } },
  ];
}

/** A value that is no threshold is skipped. */
function settingsIn(layers: readonly Layer[]): Settings {
  const first = (name: ThresholdName): Sourced<Threshold | "off"> | undefined => {
    for (const { values, source } of layers) {
      const text = values[name] === undefined ? undefined : String(values[name]);

      if (text === "off" && name === "hardStop") return { value: "off", source };

      const threshold = text === undefined ? undefined : parseThreshold(text);

      if (threshold !== undefined) return { value: threshold, source };
    }

    return undefined;
  };

  const pointOr = (name: "notice" | "warning", standard: Threshold): Sourced<Threshold> => {
    const found = first(name);

    return found === undefined || found.value === "off"
      ? { value: standard, source: "default" }
      : { value: found.value, source: found.source };
  };

  const status = layers.find(({ values }) => values.status !== undefined);

  return {
    notice: pointOr("notice", DEFAULTS.notice),
    warning: pointOr("warning", DEFAULTS.warning),
    hardStop: first("hardStop") ?? { value: DEFAULTS.hardStop, source: "default" },
    status: status === undefined ? { value: true, source: "default" } : { value: status.values.status !== false, source: status.source },
  };
}

/** The settings for one model, or for every model when it is undefined. */
export function settingsFor(documents: Documents, model: string | undefined): Settings {
  return settingsIn(layersFor(documents, model));
}

/** The settings as one place has them: its own values, and for the others the values that it inherits. */
export function settingsAt(documents: Documents, model: string | undefined, place: Place): Settings {
  const layers = layersFor(documents, model);

  return settingsIn(layers.slice(layers.findIndex(({ source }) => isSameSource(source, place))));
}

/** The thresholds of one model. */
export function thresholdsFor(documents: Documents, model: string): Thresholds {
  const { notice, warning, hardStop } = settingsFor(documents, model);

  return { notice: notice.value, warning: warning.value, hardStop: hardStop.value };
}

/** True when the hard stop is on for a model. */
export function hasHardStop({ global, project }: Documents): boolean {
  return [global, ...(project === undefined ? [] : [project])]
    .flatMap((document) => [document, ...Object.values(document.models ?? {})])
    .some(({ hardStop }) => hardStop !== undefined && hardStop !== "off");
}

interface ThresholdChange {
  readonly name: ThresholdName;
  /** Undefined removes the value. */
  readonly value: string | undefined;
  /** The model that the value is for. Undefined is every model. */
  readonly model: string | undefined;
}

interface ConfigChange extends Omit<ThresholdChange, "name"> {
  readonly name: ConfigKey;
}

function withThreshold(values: ThresholdValues, { name, value }: ThresholdChange): ThresholdValues {
  const { [name]: _replaced, ...others } = values;

  if (value === undefined) return others;

  return { ...others, [name]: /^\d+$/.test(value) ? Number(value) : value };
}

function changeThreshold(document: ConfigDocument, change: ThresholdChange): ConfigDocument {
  if (change.model === undefined) {
    const { notice, warning, hardStop, ...others } = document;
    const values = Object.fromEntries(Object.entries({ notice, warning, hardStop }).filter(([, value]) => value !== undefined));

    return { ...withThreshold(values, change), ...others };
  }

  const { models = {}, ...others } = document;
  const { [change.model]: values = {}, ...otherModels } = models;
  const changed = withThreshold(values, change);
  const changedModels = Object.keys(changed).length === 0 ? otherModels : { ...otherModels, [change.model]: changed };

  return Object.keys(changedModels).length === 0 ? others : { ...others, models: changedModels };
}

/** The value that one place of a config file has, as the user writes it. A model of undefined is the place for every model. */
export function valueIn(document: ConfigDocument, name: ConfigKey, model: string | undefined): string | undefined {
  if (name === "status") return document.status === undefined ? undefined : document.status ? "on" : "off";

  const value = model === undefined ? document[name] : document.models?.[model]?.[name];

  return value === undefined ? undefined : String(value);
}

/** Sets the footer status. Undefined removes it. */
function withStatus(document: ConfigDocument, status: boolean | undefined): ConfigDocument {
  const { status: _replaced, ...others } = document;

  return status === undefined ? others : { ...others, status };
}

/** Sets or removes one value, as the user writes it. The footer status has no value for a single model. */
export function changeValue(document: ConfigDocument, { name, value, model }: ConfigChange): ConfigDocument {
  return name === "status"
    ? withStatus(document, value === undefined ? undefined : value === "on")
    : changeThreshold(document, { name, value, model });
}

export function configText(document: ConfigDocument): string {
  return `${JSON.stringify(document, undefined, 2)}\n`;
}
