import { appendFileSync, readFileSync } from "node:fs";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** One response of the model: a text, or a tool call with its arguments. */
export type ScriptedStep = { readonly text: string } | { readonly tool: string; readonly input: Parameters<typeof fauxToolCall>[1] };

/** The variable with the path of the script. The script is a JSON list of steps. */
export const SCRIPT_VARIABLE = "SCRIPTED_MODEL_STEPS";

/** The variable with the path of the file that gets one JSON line for each request of the agent. */
export const REQUESTS_VARIABLE = "SCRIPTED_MODEL_REQUESTS";

/** An extension for a pi process of its own. It gives pi the model `scripted/model`, which needs no network. */
export default function scriptedModel(pi: ExtensionAPI): void {
  const steps: ScriptedStep[] = JSON.parse(readFileSync(process.env[SCRIPT_VARIABLE] ?? "", "utf8"));
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "model", contextWindow: 100_000 }] });

  faux.setResponses(
    Array.from({ length: 20 }, () => ({ messages }): AssistantMessage => {
      if (JSON.stringify(messages[0]?.content).includes("context summarization assistant")) return fauxAssistantMessage("SUMMARY");

      appendFileSync(process.env[REQUESTS_VARIABLE] ?? "", `${JSON.stringify(messages)}\n`);

      const step = steps.shift() ?? { text: "The script has no more steps." };

      return "text" in step
        ? fauxAssistantMessage(step.text)
        : fauxAssistantMessage(fauxToolCall(step.tool, step.input), { stopReason: "toolUse" });
    }),
  );

  pi.registerProvider(faux.provider);
}
