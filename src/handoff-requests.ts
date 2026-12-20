import type { ContextReading } from "./context-reading.ts";

/** The part of the context window that has to fill up before the agent hears about the same warning again. */
const REPEAT_AFTER = 0.05;

/**
 * Decides when the agent hears about the size of its context.
 *
 * Each threshold counts once. The warning comes again when the context grew by a twentieth of the window.
 * The growth also applies when the context is still past the warning after a compaction,
 * so a compaction that frees too little does not lead to the next one at once.
 */
export class HandoffRequests {
  #told: { readonly level: "notice" | "warning"; readonly tokens: number } | undefined;
  /** The agent was asked for a handoff and has not answered yet. */
  #open = false;
  #firstReadingAfterCompaction = false;
  /** The agent was asked after it had stopped, so it has no work under way. */
  askedWhileStopped = false;

  compacted(): void {
    this.#told = undefined;
    this.#open = false;
    this.#firstReadingAfterCompaction = true;
  }

  answered(): void {
    this.#open = false;
    this.askedWhileStopped = false;
  }

  /** The run that the request started is over. */
  settled(): void {
    this.askedWhileStopped = false;
  }

  /** Takes the size of the context that a response reported. The first one after a compaction is where growth starts. */
  responseArrived(tokens: number, { thresholds }: ContextReading): void {
    if (!this.#firstReadingAfterCompaction || tokens === 0) return;

    this.#firstReadingAfterCompaction = false;

    if (tokens >= thresholds.notice) this.#told = { level: tokens >= thresholds.warning ? "warning" : "notice", tokens };
  }

  /** What to tell the agent while it works. */
  whileWorking(reading: ContextReading): "notice" | "warning" | undefined {
    const due = this.#due(reading);

    if (due === "warning") this.#open = true;

    return due;
  }

  /** True when the agent has to be asked now that it stopped. Each warning asks here once, so an agent that says no can stop. */
  whenStopped(reading: ContextReading): boolean {
    // A notice waits for the next prompt, because it does not have to start the agent again.
    if (reading.tokens === undefined || reading.tokens < reading.thresholds.warning) return false;

    const ask = this.#due(reading) === "warning" || this.#open;

    this.#open = false;

    if (ask) this.askedWhileStopped = true;

    return ask;
  }

  #due({ tokens, thresholds, limits }: ContextReading): "notice" | "warning" | undefined {
    if (tokens === undefined) return undefined;

    if (tokens < thresholds.notice) {
      this.#told = undefined;
      this.#open = false;

      return undefined;
    }

    const told = this.#told;

    if (tokens < thresholds.warning) {
      this.#open = false;

      if (told?.level === "notice") return undefined;

      // The context can shrink below the warning, for example with a new model. The agent knows about the notice then.
      this.#told = { level: "notice", tokens };

      return told === undefined ? "notice" : undefined;
    }

    if (told?.level === "warning" && tokens < told.tokens + limits.contextWindow * REPEAT_AFTER) return undefined;

    this.#told = { level: "warning", tokens };

    return "warning";
  }
}
