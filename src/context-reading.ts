import {
  DEFAULT_COMPACTION_SETTINGS,
  type ExtensionAPI,
  type ExtensionContext,
  findCutPoint,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";

import { type Documents, thresholdsFor } from "./config.ts";
import { type EffectiveThresholds, effectiveThresholds, type Level, levelAt, type PiLimits } from "./thresholds.ts";

type PiSettings = ReturnType<ExtensionAPI["getSettings"]>;

/** How full the context of the active model is. */
export interface ContextReading {
  /** The `provider/modelId` of the model. */
  readonly model: string;
  readonly limits: PiLimits;
  readonly thresholds: EffectiveThresholds;
  /** Pi does not know the size from a compaction until the next response. */
  readonly tokens: number | undefined;
  readonly level: Level | undefined;
}

function piLimits(settings: PiSettings, model: string, contextWindow: number): PiLimits {
  const { compaction } = settings;
  const override = compaction?.modelOverrides?.[model];
  const reserve = override?.reserveTokens ?? compaction?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;

  return {
    contextWindow,
    automaticCompactionAt: (compaction?.enabled ?? DEFAULT_COMPACTION_SETTINGS.enabled) ? Math.max(0, contextWindow - reserve) : undefined,
    keepRecentTokens: override?.keepRecentTokens ?? compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
  };
}

/** Reads the context now. It is undefined when there is no model, or when the model has no known context window. */
export function readContext(ctx: ExtensionContext, settings: PiSettings, documents: Documents): ContextReading | undefined {
  const usage = ctx.getContextUsage();

  if (ctx.model === undefined || usage === undefined) return undefined;

  const model = `${ctx.model.provider}/${ctx.model.id}`;
  const limits = piLimits(settings, model, usage.contextWindow);
  const thresholds = effectiveThresholds(thresholdsFor(documents, model), limits);
  const tokens = usage.tokens ?? undefined;

  return { model, limits, thresholds, tokens, level: tokens === undefined ? undefined : levelAt(tokens, thresholds) };
}

/** True when pi's compaction has something to summarize. It refuses to run when the whole conversation is recent. */
export function canCompact(ctx: ExtensionContext, limits: PiLimits): boolean {
  const entries = ctx.sessionManager.buildContextEntries();
  // The summary of the last compaction comes first. It does not count as conversation.
  const start = entries[0]?.type === "compaction" ? 1 : 0;
  const { firstKeptEntryIndex } = findCutPoint(entries, start, entries.length, limits.keepRecentTokens);

  return entries
    .slice(start, firstKeptEntryIndex)
    .some((entry) => sessionEntryToContextMessages(entry).some((message) => message.role !== "system"));
}
