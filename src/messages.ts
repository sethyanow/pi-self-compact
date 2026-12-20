import type { ContextReading } from "./context-reading.ts";
import type { Handoff } from "./handoff.ts";
import type { Level } from "./thresholds.ts";

export const SELF_COMPACT = "self_compact";
export const VIEW_CONTEXT = "view_context";
export const RECALL_CONTEXT = "recall_context";

export const HARD_STOP_TOOLS = `${SELF_COMPACT}, ${VIEW_CONTEXT} and previews from ${RECALL_CONTEXT}`;

const FROM_EXTENSION = "[pi-self-compact] This is an automatic message, not a person.";

/** What makes the extension ask for a handoff. */
export type RequestReason =
  /** The context passed the warning while the agent works. */
  | "working"
  /** The context is past the warning and the agent stopped. */
  | "stopped"
  /** The user asked while the agent works. */
  | "user-working"
  /** The user asked while the agent was idle. */
  | "user-stopped";

export function count(tokens: number): string {
  return tokens.toLocaleString("en-US");
}

export function percentOf(tokens: number, contextWindow: number): number {
  return Math.round((tokens / contextWindow) * 1000) / 10;
}

function usageText({ tokens, limits }: ContextReading): string {
  return tokens === undefined
    ? "The context size is not known yet."
    : `The context has ${count(tokens)} of ${count(limits.contextWindow)} tokens (${percentOf(tokens, limits.contextWindow)}%).`;
}

export function noticeText(reading: ContextReading): string {
  return [
    FROM_EXTENSION,
    `${usageText(reading)} You do not have to do anything now. When you reach a good break in the work, you can call ${SELF_COMPACT}.`,
    `At ${count(reading.thresholds.warning)} tokens you will be asked for it.`,
  ].join("\n");
}

const REQUESTS: Record<RequestReason, string> = {
  working: `That is past the warning threshold. Finish the step that you are on, and start no new one. Then call ${SELF_COMPACT} with your handoff.`,
  stopped: `That is past the warning threshold. Call ${SELF_COMPACT} with your handoff now. You had stopped, so set resume to true only when you still have work that waits for nobody.`,
  "user-working": `The user asked for a handoff and a compaction now. Finish the step that you are on, and start no new one. Then call ${SELF_COMPACT} with your handoff.`,
  "user-stopped": `The user asked for a handoff and a compaction now. Call ${SELF_COMPACT} with your handoff. You had stopped, so set resume to true only when you still have work that waits for nobody.`,
};

export function requestText(reason: RequestReason, reading: ContextReading, preparation: string | undefined): string {
  return [
    FROM_EXTENSION,
    `${usageText(reading)} ${REQUESTS[reason]}`,
    ...(preparation === undefined ? [] : [`Before you write the handoff, do this preparation:\n\n${preparation}`]),
  ].join("\n");
}

export function toolDescription(handoffPrompt: string): string {
  return [
    "Compacts your own context. You write a handoff to yourself, pi summarizes the older conversation, and you get the handoff back word for word.",
    "You can call it at any time. A good moment is the end of a step, while you still remember the details. Call it alone, when no other tool call is open. Your turn then ends and the compaction starts.",
    `How to write note_to_self:\n\n${handoffPrompt}`,
  ].join("\n\n");
}

export const SAVED_TEXT = `Handoff saved. Compaction runs at the next opportunity. If a message arrives first, answer it without calling ${SELF_COMPACT} again.`;

export const ALREADY_SAVED_TEXT =
  "Your earlier handoff is already saved and waiting for compaction. No new handoff was written. Compaction runs next.";

/** The text before and after the note in the message that gives the handoff back. */
export function deliveryFrame(handoff: Handoff, sessionFile: string | undefined) {
  const landmarks =
    sessionFile === undefined
      ? []
      : [
          `The full history is in the session log ${sessionFile}. This handoff is entry ${handoff.entryId}.`,
          ...(handoff.previousEntryId === undefined ? [] : [`Your previous handoff is entry ${handoff.previousEntryId}.`]),
        ];

  return {
    before:
      "[pi-self-compact] Your context was compacted. Below is the handoff that you wrote to yourself just before. It is your own note, not a message from a person. Where it and the summary differ, the handoff is right.",
    after: [
      ...landmarks,
      ...(handoff.resume
        ? []
        : ["When you wrote it, your work was finished or waited for a person. Start nothing from it until a person writes."]),
    ].join(" "),
  };
}

export const RESUME_TEXT = `${FROM_EXTENSION}\nThe compaction is done. Continue with the unfinished work in your handoff. Do not repeat work that it lists as done. If nothing is left, or the next step waits for a person, say so and stop.`;

export function failureText(message: string): string {
  return `${FROM_EXTENSION}\nThe compaction failed: ${message}\nYour context did not change and your handoff is saved in the session. Continue with the unfinished work. Do not call ${SELF_COMPACT} again until you are asked.`;
}

export function blockedText(toolName: string, reading: ContextReading): string {
  return `This ${toolName} call is blocked. ${usageText(reading)} That is past the hard stop that the user set. Call ${SELF_COMPACT} with your handoff now. Only ${HARD_STOP_TOOLS} are allowed until the context is compacted; when Pi exposes only codemode, blocking codemode can leave ${SELF_COMPACT} as the only accessible tool.`;
}

export const LEVEL_NAMES: Record<Level, string> = {
  below: "below the notice",
  notice: "notice",
  warning: "warning",
  hard_stop: "hard stop",
};
