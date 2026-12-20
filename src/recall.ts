import { buildSessionProjection, convertToLlm, type SessionEntry, type SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

import { count } from "./messages.ts";

/** A message of a session entry. */
type Message = SessionMessageEntry["message"];

/** What an exchange says: text, or blocks of text with other content. */
type Content = Extract<Message, { role: "user" | "assistant" | "toolResult" | "custom" }>["content"];

type Block = Exclude<Content, string>[number];

/** An entry of the conversation as the model reads it on a branch. */
interface Exchange {
  readonly id: string;
  /** Where the entry is on the branch. */
  readonly position: number;
  readonly time: string;
  readonly speaker: string;
  /** What the exchange says, with the edit of the branch applied. */
  readonly content: Content;
}

/** A branch as the model reads it. */
interface BranchReading {
  /** The entries that an edit leaves out of the context. */
  readonly omitted: ReadonlySet<string>;
  /** The exchanges, in the order of the branch. */
  readonly exchanges: readonly Exchange[];
}

/** An exchange that a page still has to give, and how far earlier pages got in its text. */
interface ResumePoint {
  readonly id: string;
  readonly skip: number;
}

/** An asked exchange on the branch, and how far earlier pages got in its text. */
interface Asked extends ResumePoint {
  readonly exchange: Exchange;
  /** Where the exchange is among the exchanges of the branch. */
  readonly index: number;
}

/** The most text that one page of exchanges gives, in characters. */
const PAGE_CHARS = 12_000;

/** The exchanges that one call reads at most. */
const MAX_IDS = 20;

/** The exchanges that one page of the listing gives. */
const LIST_ENTRIES = 20;

/** The characters of an exchange that the listing shows. */
const PREVIEW_CHARS = 120;

/** Pi gives an entry an id of hex digits, or a UUID. An id with spaces or colons would break `continue_from`. */
const ENTRY_ID = /^[^\s:]+$/;

/** A place where a page stopped: the id of an exchange, a colon, and how many characters of its text earlier pages gave. */
const CONTINUED = /^([^\s:]+):(\d+)$/;

const ID = Type.String();
const IDS = Type.Array(ID);
const ID_OR_NOTHING = Type.Union([ID, Type.Null()]);

const WHO = { id: ID, speaker: Type.String(), time: Type.String() };

const LIST_PAGE = Type.Object({
  entries: Type.Array(Type.Object({ ...WHO, preview: Type.String() })),
  /** The id to pass as before to list the exchanges that come earlier. Null when the page starts at the first exchange. */
  before: ID_OR_NOTHING,
});

const READ_PAGE = Type.Object({
  entries: Type.Array(Type.Object({ ...WHO, text: Type.String(), previous: ID_OR_NOTHING, next: ID_OR_NOTHING })),
  /** The id and the place of each exchange that this page did not give, as `id:skip`. Null when the page gave everything. */
  continue_from: Type.Union([Type.String(), Type.Null()]),
  /** Ids that the active branch does not have, such as one of a branch that pi left. */
  missing: IDS,
  /** Ids that an edit leaves out of the context. */
  omitted: IDS,
  /** Ids of entries that are no exchange, such as a setting, a summary or a handoff. */
  not_exchanges: IDS,
});

/** What the tool can be asked with. At most one of the three. */
export const RECALL_PARAMETERS = Type.Object({
  ids: Type.Optional(Type.Array(Type.String(), { description: `The ids of the exchanges to read in full, at most ${MAX_IDS}.` })),
  before: Type.Optional(Type.String({ description: "An entry id. Lists the exchanges before it." })),
  continue_from: Type.Optional(
    Type.String({ description: "The continue_from of an earlier result, as it is. It reads what that page left out." }),
  ),
});

export type RecallArguments = Static<typeof RECALL_PARAMETERS>;

/** What the model reads about the tool, with the bounds as they are. */
export function recallToolDescription(): string {
  return [
    "Gives exchanges of this session back by entry id: who spoke, when, the text, and the ids of the exchanges before and after on the active branch. A handoff cites exchanges by id. They stay readable after a compaction.",
    `Without arguments, it lists the latest ${LIST_ENTRIES} exchanges with their ids and a short preview. before takes the id of an entry, and lists the exchanges before it.`,
    `One page has at most ${count(PAGE_CHARS)} characters of text. When a page stops early, continue_from says where. Pass it back as it is.`,
  ].join("\n\n");
}

export const RECALL_VIEW = Type.Union([LIST_PAGE, READ_PAGE]);

type ListPage = Static<typeof LIST_PAGE>;

type ReadPage = Static<typeof READ_PAGE>;

/** What reads exchanges: the ids that were asked for, or what an earlier page left. */
export type Reading = Exclude<RecallRequest, { kind: "list" }>;

/** What the tool reads. Without ids, a listing of the latest exchanges, or of those before an entry. */
export type RecallRequest =
  | { readonly kind: "list"; readonly before: string | undefined }
  | { readonly kind: "ids"; readonly ids: readonly string[] }
  | { readonly kind: "continue"; readonly from: readonly ResumePoint[] };

/** What stands in for an image, which has no text. */
const IMAGE_NOT_INCLUDED = "[image not included]";

/** One entry id as the tool got it. */
function idOf(text: string): string {
  if (!ENTRY_ID.test(text)) throw new Error(`"${text}" is not an entry id.`);

  return text;
}

/** Reads what the tool was asked. Throws for arguments that go together badly. */
export function recallRequest(args: RecallArguments): RecallRequest {
  if ([args.ids, args.before, args.continue_from].filter((argument) => argument !== undefined).length > 1) {
    throw new Error("Pass ids, before or continue_from, not two of them.");
  }

  if (args.ids !== undefined) {
    if (args.ids.length === 0) throw new Error("ids is empty. Pass the ids of the exchanges to read.");

    if (args.ids.length > MAX_IDS) throw new Error(`recall_context reads at most ${MAX_IDS} ids in one call.`);

    return { kind: "ids", ids: args.ids.map(idOf) };
  }

  if (args.before !== undefined) return { kind: "list", before: idOf(args.before) };

  if (args.continue_from === undefined) return { kind: "list", before: undefined };

  // `id:skip` for each exchange that the earlier page did not give.
  return {
    kind: "continue",
    from: args.continue_from.split(" ").map((point) => {
      const match = CONTINUED.exec(point);

      if (match === null) throw new Error(`continue_from "${point}" is not what recall_context gave back. Pass it on as it is.`);

      return { id: match[1] ?? "", skip: Number(match[2]) };
    }),
  };
}

/** The text of what an exchange says. Thinking and signatures stay out. */
function textOf(content: Content): string {
  if (!Array.isArray(content)) return content;

  return content
    .flatMap((block: Block) => {
      switch (block.type) {
        case "text":
          return [block.text];
        case "toolCall":
          return [`→ ${block.name}(${JSON.stringify(block.arguments)})`];
        case "image":
          return [IMAGE_NOT_INCLUDED];
        case "thinking":
          return [];
      }
    })
    .join("\n");
}

/** Who speaks in a message and what it says. Undefined for the prompt, a summary, and a command that the user kept from the model. */
function saidBy(message: Message): Pick<Exchange, "speaker" | "content"> | undefined {
  switch (message.role) {
    case "user":
    case "assistant":
      return { speaker: message.role, content: message.content };
    case "toolResult":
      return { speaker: `tool: ${message.toolName}`, content: message.content };
    case "custom":
      return { speaker: `custom: ${message.customType}`, content: message.content };
    case "bashExecution": {
      // The model reads a command as pi writes it out for the model.
      const given = convertToLlm([message])[0];

      return given?.role === "user" ? { speaker: "shell", content: given.content } : undefined;
    }

    case "system":
    case "branchSummary":
    case "compactionSummary":
      return undefined;
  }
}

/** A compaction entry as a node of its branch that says nothing, so that pi's projection keeps what the compaction summarized. */
function silentNode({ id, parentId, timestamp }: SessionEntry): SessionEntry {
  return { type: "custom", id, parentId, timestamp, customType: "compaction" };
}

/** Reads the whole branch, the path from the root to the leaf. Pi's projection applies the edit that applies to each entry there. */
function readBranch(branch: readonly SessionEntry[]): BranchReading {
  // The compaction stays in as a node, because the entries after it hang on it. Pi's projection then keeps what it summarized.
  const { entries: projected } = buildSessionProjection(branch.map((entry) => (entry.type === "compaction" ? silentNode(entry) : entry)));

  const omitted = new Set<string>();
  const exchanges: Exchange[] = [];

  // Each entry of the path projects to one entry, at the same place.
  for (const [position, { sourceEntry, messages }] of projected.entries()) {
    const [message] = messages;

    // Without an edit, a message entry always has its message.
    if (message === undefined) {
      if (sourceEntry.type === "message" || sourceEntry.type === "custom_message") omitted.add(sourceEntry.id);

      continue;
    }

    const said = saidBy(message);

    if (said === undefined) continue;

    exchanges.push({
      id: sourceEntry.id,
      position,
      time: sourceEntry.timestamp,
      speaker: said.speaker,
      content: said.content,
    });
  }

  return { omitted, exchanges };
}

/** The latest exchanges of the branch, or those before an entry, each with the start of what it says. */
export function listView(branch: readonly SessionEntry[], before: string | undefined): ListPage {
  const { exchanges } = readBranch(branch);
  const until = before === undefined ? branch.length : branch.findIndex((entry) => entry.id === before);

  if (until < 0) throw new Error(`Entry ${before} is not on the active branch.`);

  const earlier = exchanges.filter(({ position }) => position < until);
  const start = Math.max(0, earlier.length - LIST_ENTRIES);
  const page = earlier.slice(start);

  return {
    entries: page.map(({ id, speaker, time, content }) => ({ id, speaker, time, preview: previewOf(content) })),
    before: start > 0 ? (page[0]?.id ?? null) : null,
  };
}

/** The start of what an exchange says, on one line. */
function previewOf(content: Content): string {
  const line = textOf(content).replaceAll(/\s+/g, " ").trim();

  return line.length <= PREVIEW_CHARS ? line : `${line.slice(0, PREVIEW_CHARS)}…`;
}

function recalled(
  exchange: Exchange,
  before: Exchange | undefined,
  after: Exchange | undefined,
  text: string,
): ReadPage["entries"][number] {
  return {
    id: exchange.id,
    speaker: exchange.speaker,
    time: exchange.time,
    text,
    previous: before?.id ?? null,
    next: after?.id ?? null,
  };
}

export function recallView(branch: readonly SessionEntry[], request: Reading): ReadPage {
  const { omitted, exchanges } = readBranch(branch);
  const missing: string[] = [];
  const leftOut: string[] = [];
  const notExchanges: string[] = [];
  const askedOnBranch: Asked[] = [];
  const seen = new Set<string>();

  const wanted: readonly ResumePoint[] = request.kind === "ids" ? request.ids.map((id) => ({ id, skip: 0 })) : request.from;

  for (const { id, skip } of wanted) {
    if (seen.has(id)) continue;

    seen.add(id);

    const index = exchanges.findIndex((exchange) => exchange.id === id);
    const exchange = exchanges[index];

    if (!branch.some((entry) => entry.id === id)) missing.push(id);
    else if (omitted.has(id)) leftOut.push(id);
    else if (exchange === undefined) notExchanges.push(id);
    else askedOnBranch.push({ id, skip, exchange, index });
  }

  // The exchanges come in the order of the branch, whatever order the ids came in.
  askedOnBranch.sort((one, other) => one.index - other.index);

  return { ...pageOf(exchanges, askedOnBranch), missing, omitted: leftOut, not_exchanges: notExchanges };
}

/** The text of one page adds up to PAGE_CHARS characters at most. What is left goes on from `continue_from`. */
function pageOf(exchanges: readonly Exchange[], asked: readonly Asked[]): Pick<ReadPage, "entries" | "continue_from"> {
  const page = ({ exchange, index }: Asked, text: string) => recalled(exchange, exchanges[index - 1], exchanges[index + 1], text);
  const entries: ReadPage["entries"] = [];
  let used = 0;

  for (const [position, one] of asked.entries()) {
    const rest = textOf(one.exchange.content).slice(one.skip);
    const taken = Math.min(rest.length, PAGE_CHARS - used);

    // The page is full. The next one starts here.
    if (taken < rest.length) {
      const later = [{ ...one, skip: one.skip + taken }, ...asked.slice(position + 1)];

      return {
        entries: taken === 0 ? entries : [...entries, page(one, rest.slice(0, taken))],
        continue_from: later.map(({ id, skip }) => `${id}:${skip}`).join(" "),
      };
    }

    entries.push(page(one, rest));
    used += rest.length;
  }

  return { entries, continue_from: null };
}
