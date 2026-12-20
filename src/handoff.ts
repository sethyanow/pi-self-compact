import type { CustomMessageEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

/** The session entry that holds a handoff. The model does not see it. */
export const HANDOFF_ENTRY = "self-compact-handoff";

/** The message that gives a handoff back to the agent. */
export const HANDOFF_MESSAGE = "self-compact-handoff-delivery";

const HANDOFF_DATA = Type.Object({
  note: Type.String(),
  /** True when the agent has work left that waits for nobody. */
  resume: Type.Boolean(),
});

const DELIVERY_DETAILS = Type.Object({ handoffEntryId: Type.String(), note: Type.String() });

export type HandoffData = Static<typeof HANDOFF_DATA>;

type DeliveryDetails = Static<typeof DELIVERY_DETAILS>;

/** The latest handoff on the active branch, and what happened after it. */
export interface Handoff extends HandoffData {
  readonly entryId: string;
  /** ISO 8601. */
  readonly savedAt: string;
  readonly previousEntryId: string | undefined;
  /** The context was compacted after the handoff. */
  readonly compacted: boolean;
  /** The agent has the handoff back. */
  readonly delivered: boolean;
}

export function deliveryDetails(message: Pick<CustomMessageEntry, "details">): DeliveryDetails | undefined {
  return Value.Check(DELIVERY_DETAILS, message.details) ? message.details : undefined;
}

function isHandoff(entry: SessionEntry): boolean {
  return entry.type === "custom" && entry.customType === HANDOFF_ENTRY && Value.Check(HANDOFF_DATA, entry.data);
}

/**
 * Finds the latest handoff of a branch.
 * The session is the only place that has this state, so it stays right after a restart, a fork or a move in the session tree.
 */
export function latestHandoff(branch: readonly SessionEntry[]): Handoff | undefined {
  const index = branch.findLastIndex(isHandoff);
  const entry = branch[index];

  if (entry?.type !== "custom" || !Value.Check(HANDOFF_DATA, entry.data)) return undefined;

  const later = branch.slice(index + 1);

  return {
    note: entry.data.note,
    resume: entry.data.resume,
    entryId: entry.id,
    savedAt: entry.timestamp,
    previousEntryId: branch.slice(0, index).findLast(isHandoff)?.id,
    compacted: later.some((next) => next.type === "compaction"),
    delivered: later.some(
      (next) => next.type === "custom_message" && next.customType === HANDOFF_MESSAGE && deliveryDetails(next)?.handoffEntryId === entry.id,
    ),
  };
}
