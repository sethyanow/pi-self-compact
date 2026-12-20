/** A point in the context window where the extension acts. */
export type Threshold = { readonly unit: "tokens"; readonly value: number } | { readonly unit: "percent"; readonly value: number };

export interface Thresholds {
  readonly notice: Threshold;
  readonly warning: Threshold;
  readonly hardStop: Threshold | "off";
}

/** The thresholds of one model in tokens. */
export interface EffectiveThresholds {
  readonly notice: number;
  readonly warning: number;
  readonly hardStop: number | undefined;
}

export type Level = "below" | "notice" | "warning" | "hard_stop";

/** What pi itself does with the context of one model. */
export interface PiLimits {
  readonly contextWindow: number;
  /** Where pi starts its own compaction. It is undefined when the user turned that off. */
  readonly automaticCompactionAt: number | undefined;
  /** How much of the newest conversation pi's compaction keeps as it is. */
  readonly keepRecentTokens: number;
}

/**
 * The tokens between the warning and pi's own compaction.
 * The agent needs them to finish its step and to write the handoff.
 */
const ROOM_FOR_HANDOFF = 8000;

/** Reads a percentage such as "75%", or a whole number of tokens. */
export function parseThreshold(text: string): Threshold | undefined {
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(text)?.[1];

  if (percent !== undefined) {
    const value = Number(percent);

    return value > 0 && value <= 100 ? { unit: "percent", value } : undefined;
  }

  const value = /^\d+$/.test(text) ? Number(text) : 0;

  return value > 0 && Number.isSafeInteger(value) ? { unit: "tokens", value } : undefined;
}

export function inTokens(threshold: Threshold, contextWindow: number): number {
  return threshold.unit === "tokens" ? threshold.value : Math.floor((threshold.value / 100) * contextWindow);
}

/**
 * The thresholds in tokens of the context window.
 * Pi's own compaction comes first when the warning is too near to it, and the agent then writes no handoff.
 * So the warning moves down to leave room. The notice never comes after the warning, and the hard stop never before it.
 */
export function effectiveThresholds(thresholds: Thresholds, limits: PiLimits): EffectiveThresholds {
  const piCompactsAt = limits.automaticCompactionAt ?? Number.POSITIVE_INFINITY;
  // In a very small context window, the room is half of what there is.
  const latestWarning = Math.max(piCompactsAt - ROOM_FOR_HANDOFF, Math.floor(piCompactsAt / 2));
  const warning = Math.min(inTokens(thresholds.warning, limits.contextWindow), limits.contextWindow, latestWarning);

  return {
    notice: Math.min(inTokens(thresholds.notice, limits.contextWindow), warning),
    warning,
    hardStop: thresholds.hardStop === "off" ? undefined : Math.max(inTokens(thresholds.hardStop, limits.contextWindow), warning),
  };
}

export function levelAt(tokens: number, thresholds: EffectiveThresholds): Level {
  if (thresholds.hardStop !== undefined && tokens >= thresholds.hardStop) return "hard_stop";

  if (tokens >= thresholds.warning) return "warning";

  return tokens >= thresholds.notice ? "notice" : "below";
}
