import type { ExtensionAPI, SessionBeforeCompactEvent, SessionCompactFailedEvent } from "@earendil-works/pi-coding-agent";

import type { Handoff } from "./handoff.ts";

/** The session entry that records the start or the end of a compaction. It holds no message text, and the extension does not read it back. */
export const COMPACTION_LOG_ENTRY = "self-compact-event";

const MAX_ERROR_LENGTH = 240;

export type CompactionLogEntry =
  | {
      readonly kind: "compaction_started";
      readonly reason: SessionBeforeCompactEvent["reason"];
      /** The handoff that waits for this compaction. */
      readonly handoffEntryId?: string;
      /** The time from the save of that handoff to this start. */
      readonly waitMs?: number;
    }
  | {
      readonly kind: "compaction_ended";
      readonly outcome: "succeeded" | "failed" | "cancelled";
      readonly durationMs: number;
      /** The requests to the provider during the compaction. More than one means that pi tried again. */
      readonly providerRequests: number;
      readonly error?: string;
    };

/** Keeps an error message on one line, short, and without bearer tokens. */
export function sanitizeError(message: string): string {
  const line = message
    .replaceAll(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replaceAll(/\s+/g, " ")
    .trim();

  return line.length <= MAX_ERROR_LENGTH ? line : `${line.slice(0, MAX_ERROR_LENGTH - 3)}...`;
}

/** Writes the start and the end of each compaction into the session, so that a person can see how long it waited and took, and how it ended. */
export class CompactionLog {
  readonly #pi: Pick<ExtensionAPI, "appendEntry">;
  #active: { readonly startedAt: number; providerRequests: number } | undefined;

  constructor(pi: Pick<ExtensionAPI, "appendEntry">) {
    this.#pi = pi;
  }

  /** True while any compaction runs, also one that pi or the user started. */
  get running(): boolean {
    return this.#active !== undefined;
  }

  started(event: SessionBeforeCompactEvent, handoff: Handoff | undefined): void {
    const startedAt = Date.now();

    this.#active = { startedAt, providerRequests: 0 };
    this.#pi.appendEntry<CompactionLogEntry>(COMPACTION_LOG_ENTRY, {
      kind: "compaction_started",
      reason: event.reason,
      ...(handoff !== undefined && { handoffEntryId: handoff.entryId, waitMs: startedAt - Date.parse(handoff.savedAt) }),
    });
  }

  providerRequested(): void {
    if (this.#active !== undefined) this.#active.providerRequests += 1;
  }

  succeeded(): void {
    this.#end({ outcome: "succeeded" });
  }

  failed({ aborted, errorMessage }: SessionCompactFailedEvent): void {
    this.#end(
      aborted ? { outcome: "cancelled" } : { outcome: "failed", ...(errorMessage !== undefined && { error: sanitizeError(errorMessage) }) },
    );
  }

  /** A compaction that ends after its session ended goes unrecorded. The extension API of that session throws. */
  sessionEnded(): void {
    this.#active = undefined;
  }

  #end(result: { readonly outcome: "succeeded" | "failed" | "cancelled"; readonly error?: string }): void {
    const active = this.#active;

    if (active === undefined) return;

    this.#active = undefined;
    this.#pi.appendEntry<CompactionLogEntry>(COMPACTION_LOG_ENTRY, {
      kind: "compaction_ended",
      ...result,
      durationMs: Date.now() - active.startedAt,
      providerRequests: active.providerRequests,
    });
  }
}
