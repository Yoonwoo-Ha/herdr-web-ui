import type { ConversationTurn } from "../../../packages/protocol/protocol.ts";
import { parseAgyTranscript } from "./agy/agy.ts";
import { createClaudeTranscriptParser, parseClaudeTranscript } from "./claude/claude-transcript.ts";
import { lineNotifications, subagentDetails } from "./claude/claude-subagents.ts";
import { createCodexTranscriptParser, parseCodexTranscript } from "./codex/codex-transcript-parser.ts";
import { answerVersion, ConversationUnavailable, HistoryChanged, type ConversationPage, type RecognizedConversation, type StreamSource } from "./common/conversation-shared.ts";
import type { OmoAskState } from "./common/omo-ask.ts";
import type { SubagentDetail } from "./common/subagent-detail.ts";
import { createOmpTranscriptParser, parseOmpTranscript, type TranscriptParser } from "./common/transcript-records.ts";
import { parseCopilotTranscript } from "./copilot/copilot.ts";
import { devinConversation } from "./devin/devin.ts";
import { dshConversation, type DshTranscript } from "./dsh/dsh.ts";
import { parseGrokTranscript, GrokUnavailable } from "./grok/grok.ts";
import { hermesConversationPage } from "./hermes/hermes.ts";
import { parseKimiTranscript } from "./kimi/kimi.ts";
import { kiroConversation, type KiroTranscript } from "./kiro/kiro.ts";
import { LettaUnavailable, parseLettaTranscript } from "./letta/letta.ts";
import { parseGeminiTranscript } from "./gemini/index.ts";
import { museSession, MuseUnavailable, parseMuseTranscript } from "./muse/muse.ts";
import { ompBlobStore } from "./omp/omp.ts";
import { opencodeConversation } from "./opencode/opencode.ts";

export interface ParseContext {
  path: string;
  taskTitles?: Map<string, string> | undefined;
  noticed?: Set<string> | undefined;
  baseOffset?: number | undefined;
  omoAskIds?: Map<string, OmoAskState> | undefined;
  subagents?: ReadonlyMap<string, SubagentDetail> | undefined;
}

export interface StreamReader {
  parse(text: string, context: ParseContext): ConversationTurn[];
  readonly incremental?: (context: ParseContext) => TranscriptParser;
}

/** Only native notification records name metadata files. Quoted tool output names none. */
export function collectSubagentIds(text: string, ids: Set<string>): void {
  if (!text.includes("<task-notification>")) return;
  for (const line of text.split("\n")) for (const notice of lineNotifications(line)) if (notice.agent) ids.add(notice.taskId);
}

/** The same fold reads a page and an active turn. Only omp uses a blob store. GJC has no image endpoint. */
function piFamily(agent: "pi" | "cmd" | "omo" | "omp" | "gjc"): StreamReader {
  const options = ({ path, taskTitles, omoAskIds }: ParseContext) => ({
    images: agent !== "gjc", blobs: agent === "omp" ? ompBlobStore(path) : null, callIds: agent === "gjc", taskTitles,
    ...(agent === "omo" ? { omoAskIds: omoAskIds ?? new Map<string, OmoAskState>() } : {}),
  });
  return {
    parse: (text, context) => parseOmpTranscript(text, Infinity, options(context)),
    incremental: context => createOmpTranscriptParser(options(context)),
  };
}

type SourceAgent<Source extends string> = Source extends `${infer Agent}-transcript` ? Agent : never;

export const streamReaders = {
  pi: piFamily("pi"), cmd: piFamily("cmd"), omo: piFamily("omo"), omp: piFamily("omp"), gjc: piFamily("gjc"),
  claude: {
    parse(text, { path, noticed }) {
      const ids = new Set<string>();
      collectSubagentIds(text, ids);
      return parseClaudeTranscript(text, Infinity, { subagents: ids.size ? subagentDetails(path, ids) : undefined, noticed });
    },
    incremental: ({ subagents, noticed }) => createClaudeTranscriptParser({ subagents, noticed }),
  },
  codex: { parse: text => parseCodexTranscript(text, Infinity), incremental: () => createCodexTranscriptParser() },
  copilot: { parse: (text, { baseOffset }) => parseCopilotTranscript(text, Infinity, baseOffset) },
  agy: { parse: (text, { path }) => parseAgyTranscript(text, path) },
  gemini: { parse: (text, { path }) => parseGeminiTranscript(text, path) },
  kimi: { parse: text => parseKimiTranscript(text) },
  grok: { parse(text, { path }) {
    try { return parseGrokTranscript(text, path); } catch (error) {
      if (error instanceof GrokUnavailable) throw new ConversationUnavailable("transcript_missing");
      throw error;
    }
  } },
  muse: { parse(text, { path }) {
    try { return parseMuseTranscript(text, museSession(path)); } catch (error) {
      if (error instanceof MuseUnavailable) throw new ConversationUnavailable("transcript_missing");
      throw error;
    }
  } },
  letta: { parse(text) {
    try { return parseLettaTranscript(text); } catch (error) {
      if (error instanceof LettaUnavailable) throw new ConversationUnavailable("transcript_missing");
      throw error;
    }
  } },
} satisfies Record<SourceAgent<StreamSource>, StreamReader>;

/** Stores with their own paging and cursors are read only after the pane has proved the binding. */
export interface PageStores {
  dsh: DshTranscript;
  kiro: KiroTranscript;
  devin: { session: string; cwd: string; path: string };
  hermes: { sessionId: string; path: string };
  opencode: { session: string; path: string };
}

type NativeReaders = {
  [K in SourceAgent<Exclude<RecognizedConversation["source"], StreamSource>>]:
    (store: PageStores[K], page: ConversationPage) => RecognizedConversation | Promise<RecognizedConversation>;
};

export const pageReaders = {
  dsh: dshConversation,
  kiro: kiroConversation,
  devin: ({ session, cwd, path }, page) => devinConversation(session, cwd, page, path),
  hermes: ({ sessionId, path }, page) => hermesConversationPage(sessionId, path, page),
  opencode: ({ session, path }, page) => {
    const answer = opencodeConversation(path, session, page);
    if (answer.kind === "history_changed") throw new HistoryChanged();
    if (answer.kind === "unavailable") throw new ConversationUnavailable(answer.reason);
    const { kind: _kind, signature, ...conversation } = answer;
    const key = `opencode\0${path}\0${session}\0${page.before ?? ""}\0${page.since ?? ""}\0${page.from ?? ""}\0${page.prompts ?? ""}`;
    return { source: "opencode-transcript", ...conversation, version: answerVersion(key, signature) };
  },
} satisfies NativeReaders;
