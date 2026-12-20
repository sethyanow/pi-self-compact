import { type Static, Type } from "typebox";

import type { ContextReading } from "./context-reading.ts";
import { percentOf } from "./messages.ts";

const POINT = Type.Object({ tokens: Type.Number(), percent: Type.Number() });

export const CONTEXT_VIEW = Type.Object({
  model: Type.String(),
  used_tokens: Type.Union([Type.Number(), Type.Null()], { description: "Null from a compaction until the next response." }),
  used_percent: Type.Union([Type.Number(), Type.Null()]),
  context_window: Type.Number(),
  level: Type.Union([
    Type.Literal("below"),
    Type.Literal("notice"),
    Type.Literal("warning"),
    Type.Literal("hard_stop"),
    Type.Literal("unknown"),
  ]),
  thresholds: Type.Object({
    notice: POINT,
    warning: POINT,
    hard_stop: Type.Union([POINT, Type.Null()], { description: "Null when the user did not turn it on." }),
  }),
  pi_compacts_at: Type.Union([POINT, Type.Null()], { description: "Where pi compacts by itself, without a handoff." }),
  can_compact: Type.Boolean({ description: "False when the whole conversation is recent and there is nothing to summarize." }),
});

/** What the agent sees of its own context. */
export function contextView(reading: ContextReading, canCompact: boolean): Static<typeof CONTEXT_VIEW> {
  const { limits, thresholds, tokens } = reading;
  const point = (value: number) => ({ tokens: value, percent: percentOf(value, limits.contextWindow) });

  return {
    model: reading.model,
    used_tokens: tokens ?? null,
    used_percent: tokens === undefined ? null : percentOf(tokens, limits.contextWindow),
    context_window: limits.contextWindow,
    level: reading.level ?? "unknown",
    thresholds: {
      notice: point(thresholds.notice),
      warning: point(thresholds.warning),
      hard_stop: thresholds.hardStop === undefined ? null : point(thresholds.hardStop),
    },
    pi_compacts_at: limits.automaticCompactionAt === undefined ? null : point(limits.automaticCompactionAt),
    can_compact: canCompact,
  };
}
