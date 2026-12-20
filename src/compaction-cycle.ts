import type {
  AgentSettledEvent,
  CustomMessageEntryDraft,
  ExtensionAPI,
  ExtensionContext,
  SessionCompactFailedEvent,
} from "@earendil-works/pi-coding-agent";

import { HANDOFF_MESSAGE, type Handoff, latestHandoff } from "./handoff.ts";
import { deliveryFrame, failureText, RESUME_TEXT } from "./messages.ts";

/** The agent goes on by itself after a failed compaction. After this many in a row it stops, so that a broken provider cannot make a loop. */
const FAILURES_BEFORE_STOP = 2;

type CompactionOutcome = { readonly kind: "compacted" | "cancelled" } | { readonly kind: "failed"; readonly message: string };

/** A message to the agent that the user does not see. */
export function guidance(content: string): Omit<CustomMessageEntryDraft, "type"> {
  return { customType: "self-compact-guidance", content, display: false };
}

export function handoffIn(ctx: ExtensionContext): Handoff | undefined {
  return latestHandoff(ctx.sessionManager.getBranch());
}

/**
 * Takes a handoff that the agent saved in this process through the compaction and back to the agent. One cycle object belongs to one open session.
 * A handoff of an earlier process stays in the session log and does not come back by itself.
 */
export class CompactionCycle {
  readonly #pi: Pick<ExtensionAPI, "sendMessage">;
  /** The handoff that the agent saved. `attempted` is true when its compaction failed or was cancelled. */
  #pending: { readonly entryId: string; attempted: boolean } | undefined;
  #cancelled = false;
  #failures = 0;
  #sessionEnded = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(pi: Pick<ExtensionAPI, "sendMessage">) {
    this.#pi = pi;
  }

  handoffSaved(ctx: ExtensionContext): void {
    const entryId = handoffIn(ctx)?.entryId;

    this.#pending = entryId === undefined ? undefined : { entryId, attempted: false };
  }

  /** The handoff that the agent saved in this process, from its save until its compaction. Pi keeps the messages that arrive meanwhile in its queue. */
  waitingHandoff(ctx: ExtensionContext): Handoff | undefined {
    const handoff = this.#pendingHandoff(ctx);

    return handoff?.compacted === false ? handoff : undefined;
  }

  isWaiting(ctx: ExtensionContext): boolean {
    return this.waitingHandoff(ctx) !== undefined;
  }

  /** A new run starts. A handoff whose compaction failed or was cancelled is then out of date. */
  runStarted(): void {
    this.cancelResume();

    if (this.#pending?.attempted === true) this.#pending = undefined;
  }

  userPrompted(): void {
    this.#failures = 0;
  }

  cancelResume(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  compactionFailed(event: SessionCompactFailedEvent): void {
    this.#cancelled = event.aborted;
  }

  /** Any compaction gives the pending handoff back, also one that pi or the user started. */
  compacted(ctx: ExtensionContext): void {
    this.#failures = 0;

    const handoff = this.#pendingHandoff(ctx);

    if (handoff === undefined || !handoff.compacted || handoff.delivered) return;

    const { before, after } = deliveryFrame(handoff, ctx.sessionManager.getSessionFile());

    this.#pi.sendMessage(
      {
        customType: HANDOFF_MESSAGE,
        content: [before, handoff.note, after].flatMap((text) => (text === "" ? [] : [{ type: "text", text }])),
        display: true,
        details: { handoffEntryId: handoff.entryId, note: handoff.note },
      },
      // The handoff goes into the session before anything that came in during the compaction.
      { triggerTurn: false },
    );
  }

  sessionEnded(): void {
    this.#sessionEnded = true;
    this.#pending = undefined;
    this.cancelResume();
  }

  async agentSettled(event: AgentSettledEvent, ctx: ExtensionContext): Promise<void> {
    if (event.aborted) {
      this.#pending = undefined;

      return;
    }

    // While agent_settled runs, pi holds new prompts and messages back. They start after the compaction and the delivery.
    await this.#finish(ctx);
  }

  /** Compacts after a handoff, and lets the agent go on when it has work left. */
  async #finish(ctx: ExtensionContext): Promise<void> {
    const pending = this.#pending;
    const handoff = this.#pendingHandoff(ctx);

    if (!this.#canAct(ctx) || pending === undefined || handoff === undefined) return;

    // Pi's own compaction can come first, when the handoff took the context past pi's limit.
    if (!handoff.compacted) {
      const outcome = await this.#compact(ctx);

      if (this.#sessionEnded) return;

      if (outcome.kind !== "compacted") {
        // A /compact before the next run still gives the handoff back.
        pending.attempted = true;

        if (outcome.kind === "failed") this.#afterFailure(ctx, handoff, outcome.message);

        return;
      }
    }

    this.#pending = undefined;

    if (!handoff.resume || !this.#canAct(ctx)) return;

    if (!ctx.hasUI) {
      // Without a UI, pi exits when agent_settled and the work that it holds back are done.
      this.#resume(ctx);

      return;
    }

    // What came in during the compaction starts right after agent_settled and takes the place of the automatic restart.
    this.cancelResume();
    this.#timer = setTimeout(() => this.#resume(ctx), 0);
  }

  /** The handoff that the agent saved in this process, while it is the latest on the active branch. */
  #pendingHandoff(ctx: ExtensionContext): Handoff | undefined {
    const handoff = handoffIn(ctx);

    return handoff !== undefined && handoff.entryId === this.#pending?.entryId ? handoff : undefined;
  }

  #resume(ctx: ExtensionContext): void {
    this.#timer = undefined;

    if (this.#canAct(ctx)) this.#pi.sendMessage(guidance(RESUME_TEXT), { triggerTurn: true });
  }

  /** The context of a session that ended throws, so this looks at the session first. */
  #canAct(ctx: ExtensionContext): boolean {
    return !this.#sessionEnded && ctx.isIdle();
  }

  #compact(ctx: ExtensionContext): Promise<CompactionOutcome> {
    this.#cancelled = false;

    return new Promise((resolve) => {
      ctx.compact({
        onComplete: () => {
          resolve({ kind: "compacted" });
        },
        onError: (error) => {
          resolve(this.#cancelled ? { kind: "cancelled" } : { kind: "failed", message: error.message });
        },
      });
    });
  }

  #afterFailure(ctx: ExtensionContext, handoff: Handoff, message: string): void {
    this.#failures += 1;

    if (handoff.resume && this.#failures < FAILURES_BEFORE_STOP) {
      this.#pi.sendMessage(guidance(failureText(message)), { triggerTurn: true });

      return;
    }

    ctx.ui.notify(`The context was not compacted: ${message}. The handoff is saved. "/self-compact last" shows it.`, "error");
  }
}
