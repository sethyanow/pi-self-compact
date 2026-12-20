import {
  calculateContextTokens,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { COMMAND_NAME, handoffReport, report, requestFrom, settingsProblems, untrustedText } from "./src/command.ts";
import { CompactionCycle, guidance, handoffIn } from "./src/compaction-cycle.ts";
import { CompactionLog } from "./src/compaction-log.ts";
import { type ConfigDocument, configText, hasHardStop, settingsFor } from "./src/config.ts";
import { canCompact, type ContextReading, readContext } from "./src/context-reading.ts";
import { type Edit, isTextName, withEdits } from "./src/draft.ts";
import { type UserFile, type UserFiles, userFilesIn } from "./src/files.ts";
import { deliveryDetails, HANDOFF_ENTRY, HANDOFF_MESSAGE, type HandoffData } from "./src/handoff.ts";
import { HandoffRequests } from "./src/handoff-requests.ts";
import {
  ALREADY_SAVED_TEXT,
  blockedText,
  LEVEL_NAMES,
  noticeText,
  RECALL_CONTEXT,
  type RequestReason,
  requestText,
  SAVED_TEXT,
  SELF_COMPACT,
  toolDescription,
  VIEW_CONTEXT,
} from "./src/messages.ts";
import { appliedText, documentsOf, handoffPromptIn, type ProjectPlace, readScopes, readSettings, type ScopeFiles } from "./src/settings.ts";
import { type MenuActions, showSettingsMenu } from "./src/menu.ts";
import { listView, recallRequest, recallToolDescription, recallView, RECALL_PARAMETERS, RECALL_VIEW } from "./src/recall.ts";
import { CONTEXT_VIEW, contextView } from "./src/view-context.ts";

/** The number of tool calls in the response that the agent is working on. */
function openToolCalls(ctx: ExtensionContext): number {
  const response = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "message" && entry.message.role === "assistant");

  return response?.type === "message" && response.message.role === "assistant"
    ? response.message.content.filter((block) => block.type === "toolCall").length
    : 0;
}

function placeOf(ctx: ExtensionContext): ProjectPlace {
  return { folder: ctx.cwd, trusted: ctx.isProjectTrusted() };
}

/** Why the extension does not write over the config file of a scope. It is undefined when the file can change. */
function unreadableText({ files, config }: ScopeFiles): string | undefined {
  return config.readable ? undefined : `The settings did not change. Repair ${files.config.path} first: ${config.problems.join(" ")}`;
}

/** `files` are the global files of the extension. The files of a project are in the folder that pi works in. */
export default function piSelfCompact(pi: ExtensionAPI, files: UserFiles = userFilesIn(getAgentDir())): void {
  // The folder of the project is known when the session starts.
  let settings = readSettings(files, undefined);
  let handoffPrompt: string | undefined;
  const requests = new HandoffRequests();
  const cycle = new CompactionCycle(pi);
  const compactionLog = new CompactionLog(pi);

  const read = (ctx: ExtensionContext): ContextReading | undefined => readContext(ctx, pi.getSettings(), documentsOf(settings));

  const request = (reason: RequestReason, reading: ContextReading) =>
    guidance(requestText(reason, reading, appliedText(settings, "preparation")?.text));

  const showStatus = (ctx: ExtensionContext): void => {
    if (!ctx.hasUI) return;

    const level = read(ctx)?.level ?? "below";
    const text = compactionLog.running ? "compacting" : level === "below" ? undefined : LEVEL_NAMES[level];

    const shown = text !== undefined && settingsFor(documentsOf(settings), undefined).status.value;

    ctx.ui.setStatus("self-compact", shown ? `self-compact: ${text}` : undefined);
  };

  /** What the agent hears while it works, when something is due. */
  const guidanceWhileWorking = (ctx: ExtensionContext, reading: ContextReading) => {
    if (reading.level !== "below" && !canCompact(ctx, reading.limits)) return undefined;

    switch (requests.whileWorking(reading)) {
      case "notice":
        return guidance(noticeText(reading));
      case "warning":
        return request("working", reading);
      case undefined:
        return undefined;
    }
  };

  const askNow = async (ctx: ExtensionCommandContext): Promise<void> => {
    const reading = read(ctx);

    if (compactionLog.running) {
      ctx.ui.notify("A compaction is running now.", "warning");

      return;
    }

    if (reading === undefined || !canCompact(ctx, reading.limits)) {
      ctx.ui.notify("There is nothing to compact yet.", "warning");

      return;
    }

    const stopped = ctx.isIdle();

    requests.askedWhileStopped = stopped;
    pi.sendMessage(request(stopped ? "user-stopped" : "user-working", reading), { triggerTurn: true });

    // Without a user interface, pi exits when the command returns.
    if (!ctx.hasUI) await ctx.waitForIdle();
  };

  const showReport = (ctx: ExtensionContext): void => {
    ctx.ui.notify(
      report(read(ctx), settings, handoffIn(ctx), cycle.isWaiting(ctx)),
      settingsProblems(settings).length === 0 ? "info" : "warning",
    );
  };

  /** Reads the files again. The user or another pi process can have changed them. */
  const reread = (ctx: ExtensionContext): void => {
    settings = readSettings(files, placeOf(ctx));
    registerSelfCompact();
  };

  /** Writes a file of a scope. Gives the text for the user when the file did not change. */
  const writeFile = (ctx: ExtensionContext, file: UserFile, change: () => void): string | undefined => {
    try {
      change();
    } catch (error) {
      return `The settings did not change: pi-self-compact cannot write ${file.path}. ${String(error)}`;
    }

    reread(ctx);
    showStatus(ctx);

    return undefined;
  };

  const changeSettings = (ctx: ExtensionContext, scopeFiles: ScopeFiles, document: ConfigDocument): string | undefined => {
    const { config } = scopeFiles.files;

    return unreadableText(scopeFiles) ?? writeFile(ctx, config, () => config.write(configText(document)));
  };

  /** Writes the edits of the menu. Gives the text for the user when a file did not change. */
  const saveEdits = (ctx: ExtensionContext, edits: readonly Edit[]): string | undefined => {
    // Another pi process can have changed the files while the menu was open.
    reread(ctx);

    if (settings.project === undefined && edits.some(({ place }) => place.scope === "project")) return untrustedText(settings);

    const edited = readScopes(withEdits(settings, edits)).map((scopeFiles) => ({
      scopeFiles,
      edits: edits.filter(({ place }) => place.scope === scopeFiles.scope),
    }));

    const configs = edited.filter((scope) => scope.edits.some(({ name }) => !isTextName(name))).map(({ scopeFiles }) => scopeFiles);
    const unreadable = configs.map(unreadableText).find((problem) => problem !== undefined);

    if (unreadable !== undefined) return unreadable;

    for (const scopeFiles of configs) {
      const problem = changeSettings(ctx, scopeFiles, scopeFiles.config.document);

      if (problem !== undefined) return problem;
    }

    for (const { scopeFiles, edits: scopeEdits } of edited) {
      for (const { name, value } of scopeEdits) {
        if (!isTextName(name)) continue;

        const file = scopeFiles.files[name];
        const problem = writeFile(ctx, file, () => (value === undefined ? file.remove() : file.write(`${value}\n`)));

        if (problem !== undefined) return problem;
      }
    }

    return undefined;
  };

  const menuActions = (ctx: ExtensionCommandContext): MenuActions => ({
    settings: () => settings,
    reading: (documents) => readContext(ctx, pi.getSettings(), documents),
    save: (edits) => saveEdits(ctx, edits),
  });

  /** Registers the tool again when its handoff prompt changed. */
  function registerSelfCompact(): void {
    const prompt = handoffPromptIn(settings);

    if (prompt === handoffPrompt) return;

    handoffPrompt = prompt;
    pi.registerTool({
      name: SELF_COMPACT,
      label: "Self compact",
      description: toolDescription(prompt),
      promptSnippet: "Compact your own context and carry on from a handoff that you write",
      promptGuidelines: [
        `You can call ${SELF_COMPACT} whenever a step is complete and the older context is no longer needed. Call ${SELF_COMPACT} as the only tool call of a response.`,
        `Set resume to false in ${SELF_COMPACT} when the work is finished or the next step waits for a person.`,
      ],
      // Only the model decides to compact. A script is itself a tool call that is still open.
      exposure: "model-only",
      parameters: Type.Object({
        note_to_self: Type.String({ description: "The handoff, in Markdown. You get it back word for word." }),
        resume: Type.Optional(
          Type.Boolean({
            description:
              "True when you have work left that waits for nobody. You then go on by yourself after the compaction. False when the work is finished, or when the next step waits for a person. The default is true while you work, and false when you were asked for the handoff after you had stopped.",
          }),
        ),
      }),
      async execute(_toolCallId, { note_to_self: note, resume }, _signal, _onUpdate, ctx) {
        if (note.trim() === "") throw new Error("note_to_self is empty. No handoff was saved.");

        if (openToolCalls(ctx) > 1) {
          throw new Error(`${SELF_COMPACT} has to be the only tool call of a response. No handoff was saved. Call it again by itself.`);
        }

        if (cycle.isWaiting(ctx)) {
          return { content: [{ type: "text", text: ALREADY_SAVED_TEXT }], details: undefined, terminate: true };
        }

        const reading = read(ctx);

        if (reading !== undefined && !canCompact(ctx, reading.limits)) {
          throw new Error(
            "There is nothing to compact yet. The whole conversation is recent, and pi keeps that as it is. No handoff was saved.",
          );
        }

        pi.appendEntry<HandoffData>(HANDOFF_ENTRY, { note, resume: resume ?? !requests.askedWhileStopped });
        requests.answered();
        cycle.handoffSaved(ctx);

        return { content: [{ type: "text", text: SAVED_TEXT }], details: undefined, terminate: true };
      },
    });
  }

  registerSelfCompact();

  pi.registerTool({
    name: VIEW_CONTEXT,
    label: "View context",
    description: `Shows how full your context is, where the notice, the warning and the hard stop are, and where pi compacts by itself. Use it to decide when to call ${SELF_COMPACT}.`,
    promptSnippet: "Show how full your context is",
    annotations: { readOnlyHint: true },
    parameters: Type.Object({}),
    outputSchema: CONTEXT_VIEW,
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const reading = read(ctx);

      if (reading === undefined) throw new Error("The context window of this model is not known.");

      const view = contextView(reading, canCompact(ctx, reading.limits));

      return { content: [{ type: "text", text: JSON.stringify(view) }], structuredContent: view, details: undefined };
    },
  });

  pi.registerTool({
    name: RECALL_CONTEXT,
    label: "Recall context",
    description: recallToolDescription(),
    promptSnippet: "Read exchanges of this session back by entry id, as a handoff cites them",
    annotations: { readOnlyHint: true },
    parameters: RECALL_PARAMETERS,
    outputSchema: RECALL_VIEW,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      // The whole branch, so that what a compaction summarized stays readable. Edits apply as the model sees them.
      const branch = ctx.sessionManager.getBranch();
      const request = recallRequest(params);
      const view = request.kind === "list" ? listView(branch, request.before) : recallView(branch, request);

      return { content: [{ type: "text", text: JSON.stringify(view) }], structuredContent: view, details: undefined };
    },
  });

  pi.registerMessageRenderer(HANDOFF_MESSAGE, (message, options, theme) => {
    const title = theme.fg("accent", "The agent has its handoff back");
    const note = deliveryDetails(message)?.note ?? "";
    const text = options.expanded ? `${title}\n\n${note}` : `${title} (${options.keyHint("app.tools.expand", "to read it")})`;

    return new Text(text, options.outputPad, 0);
  });

  pi.registerCommand(COMMAND_NAME, {
    description: "Show and change the handoff settings. /self-compact now asks for a handoff and a compaction.",
    handler: async (args, ctx) => {
      reread(ctx);

      const command = requestFrom(args, settings);

      if (command.kind === "show" && ctx.mode === "tui") {
        await showSettingsMenu(ctx, menuActions(ctx));
        showStatus(ctx);

        return;
      }

      switch (command.kind) {
        case "refusal":
          ctx.ui.notify(command.reason, "warning");
          break;
        case "last": {
          const handoff = handoffIn(ctx);

          ctx.ui.notify(
            handoff === undefined
              ? "This session has no handoff."
              : handoffReport(handoff, cycle.isWaiting(ctx), ctx.sessionManager.getSessionFile()),
            "info",
          );
          break;
        }

        case "now":
          await askNow(ctx);
          break;
        case "change": {
          const problem = changeSettings(ctx, command.scope, command.document);

          if (problem === undefined) showReport(ctx);
          else ctx.ui.notify(problem, "error");

          break;
        }

        case "show":
          showReport(ctx);
          break;
      }

      showStatus(ctx);
    },
  });

  pi.on("session_start", (_event, ctx) => {
    reread(ctx);

    for (const { files: scopeFiles, config } of readScopes(settings)) {
      if (config.problems.length > 0) ctx.ui.notify(`${scopeFiles.config.path}: ${config.problems.join(" ")}`, "warning");
    }

    showStatus(ctx);
  });

  pi.on("session_tree", (_event, ctx) => {
    cycle.cancelResume();
    showStatus(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    showStatus(ctx);
  });

  pi.on("input", () => {
    cycle.cancelResume();
  });

  pi.on("before_agent_start", (event, ctx) => {
    cycle.runStarted();

    if (event.messageType !== "user") return undefined;

    cycle.userPrompted();

    if (cycle.isWaiting(ctx)) return undefined;

    const reading = read(ctx);
    const message = reading === undefined ? undefined : guidanceWhileWorking(ctx, reading);

    return message === undefined ? undefined : { message };
  });

  pi.on("turn_end", (event, ctx) => {
    showStatus(ctx);

    const reading = read(ctx);

    if (reading === undefined || event.outcome !== "completed" || event.message.role !== "assistant") return undefined;

    requests.responseArrived(calculateContextTokens(event.message.usage), reading);

    // Without tool results the agent stops here. The next prompt or the end of the run brings what is due.
    if (event.toolResults.length === 0 || cycle.isWaiting(ctx)) return undefined;

    const message = guidanceWhileWorking(ctx, reading);

    return message === undefined ? undefined : { entries: [...event.entries, { type: "custom_message", ...message }] };
  });

  pi.on("agent_before_settle", (event, ctx) => {
    const reading = read(ctx);

    if (reading === undefined || event.outcome !== "completed" || event.continue) return undefined;

    if (cycle.isWaiting(ctx) || !canCompact(ctx, reading.limits) || !requests.whenStopped(reading)) return undefined;

    return { entries: [...event.entries, { type: "custom_message", ...request("stopped", reading) }], continue: true };
  });

  pi.on("agent_settled", (event, ctx) => {
    requests.settled();
    showStatus(ctx);

    return cycle.agentSettled(event, ctx);
  });

  pi.on("tool_call", (event, ctx) => {
    // A script can make many calls, and each reading goes through the whole session.
    if (!hasHardStop(documentsOf(settings)) || event.toolName === SELF_COMPACT || event.toolName === VIEW_CONTEXT) return undefined;

    if (event.toolName === RECALL_CONTEXT && event.input.ids === undefined && event.input.continue_from === undefined) return undefined;

    const reading = read(ctx);

    return reading?.level === "hard_stop" && canCompact(ctx, reading.limits)
      ? { block: true, reason: blockedText(event.toolName, reading) }
      : undefined;
  });

  pi.on("before_provider_headers", () => {
    compactionLog.providerRequested();
  });

  pi.on("session_before_compact", (event, ctx) => {
    compactionLog.started(event, cycle.waitingHandoff(ctx));
    showStatus(ctx);
  });

  pi.on("session_compact", (_event, ctx) => {
    requests.compacted();
    compactionLog.succeeded();
    cycle.compacted(ctx);
    showStatus(ctx);
  });

  pi.on("session_compact_failed", (event, ctx) => {
    compactionLog.failed(event);
    cycle.compactionFailed(event);
    showStatus(ctx);
  });

  pi.on("session_shutdown", () => {
    cycle.sessionEnded();
    compactionLog.sessionEnded();
  });
}
