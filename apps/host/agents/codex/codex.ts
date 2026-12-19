/** Native Codex rollouts contain both display events and model context. */
import { Database } from "bun:sqlite";
import { closeSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import nodePath, { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { processStartedAt, processStartLowerBound, processStartUpperBound } from "../../platform/process-start.ts";
import { ConversationReadPending, type FileIdentity, openBound, readBound } from "../common/conversation-shared.ts";
import { paneRead, sessionSnapshot, type ProcessInfo } from "../../herdr/client.ts";
import { resolveAgent } from "../common/pane-context.ts";
import { codexStartScreenUnused } from "../common/start-screen.ts";
import { windowsHeldFile } from "../../platform/windows-held-file.ts";
import { type RecordValue, record, string, UUID, contentText, parseCodexTranscript } from "./codex-transcript-parser.ts";
import { normalizeDisplay, promptKey, markedDisplay, codexScreenParts, answerAnchor, collapsed, completedAnswerMatches, idleTurnFooter, footedAnswer, stampOf, type Candidate, lastTurnOf, footedView, turnless, shownBlocks, type Anchor, spoken, answersOf, turnsOf, saidText, type Said, mayShowWords, cutAtLinkTargets, newestAnswersShown } from "./codex-screen-match.ts";
import { renderedCodexAnswer, verifyRenderedCodexMatch } from "./codex-rendered.ts";
import { orWithoutTip, retriedWithoutTip, tipStripped, tipStrippedFor, tipView, withoutCodexTip } from "./tip/codex-tip.ts";
export { renderedCodexAnswer };
import { type CodexFirstExchangeCandidate, normalizePrompt, codexExchanges, displayedFirstExchange, matchingCodexExchanges } from "./codex-first-exchange.ts";
import { HELD_THREAD_LIMIT, heldThreadIds, tailSaid, scanSaid, HISTORY_BYTES, shownAnswers } from "./codex-held-threads.ts";
import { rolloutHeader, ROLLOUT_NAME, codexPeersIn, storedCwdCondition, storeRolloutPath, compressedRollout, codexRolloutPath } from "./codex-rollout-paths.ts";
import { CodexStoreChanged, defaultCodexHome, openCodexStore, storeUnchanged, paneProcessStore, certainProcessCodexHome, interactive } from "./codex-home.ts";
import { codexProcessesOf, codexAgentInfo, openRollouts, ownServerRollout, servedRollouts, tmuxRollout } from "./codex-processes.ts";
import { resumedThread } from "./codex-resume-argv.ts";
export { defaultCodexHome, resumedThread };
import { type CodexThreadRow, SHORT_THREAD_LIMIT, safeShortThreads, withoutOtherCodexStores, reportedRollout } from "./codex-thread-owners.ts";
import { footedAnswerMatches, footedTailTranscript, footedShortTranscript, footedTurnOwner } from "./codex-footed.ts";
import { titledCandidate } from "./codex-titles.ts";
import { codexSidebarVisible } from "./codex-display-screen.ts";

/**
 * A launcher can start Codex with its own CODEX_HOME (a
 * harness keeps one per profile), so a single store for the whole server misses those panes:
 * an explicit `configured` store wins, then the pane's Codex process's own, then the default.
 */
export async function paneCodexHome(paneId: string, configured?: string): Promise<string> {
  return (await paneCodexHomePlaced(paneId, configured)).home;
}

export async function paneCodexHomePlaced(paneId: string, configured?: string, known?: ProcessInfo | null): Promise<{ home: string; placed: boolean }> {
  if (configured) return { home: configured, placed: true };
  try {
    // the first Codex listed decides, with or without a home of its own: a child or wrapper it
    // started with another CODEX_HOME writes to a store that is not this pane's conversation
    const [first] = (await codexProcessesOf(paneId, known)).list;
    if (first !== undefined) {
      const store = await paneProcessStore(first, defaultCodexHome());
      if (store) return { home: store.home, placed: true };
    }
  } catch {}
  return { home: defaultCodexHome(), placed: false };
}

/** The thread a rollout file's name carries (ROLLOUT_NAME), in lower case, or null for another name. */
export function rolloutThread(path: string): string | null {
  return ROLLOUT_NAME.exec(nodePath.basename(path))?.[1]?.toLowerCase() ?? null;
}

export function readRange(path: string, start: number, end: number): string {
  // refused where a read bound the path to another file (openBound)
  const fd = openBound(path);
  try {
    const buffer = Buffer.alloc(Math.max(0, end - start));
    const length = readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, length).toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally { closeSync(fd); }
}

export interface QueuedQuestion { key: string; title: string; options: string[] }

const QUESTION_SCAN_BYTES = 4 * 1024 * 1024;
const questionScans = new Map<string, { ino: number; size: number; fileSize: number; mtimeMs: number; cut: boolean; asked: QueuedQuestion[]; answered: Set<string> }>();

interface QuestionScanResult {
  ino: number;
  size: number;
  mtimeMs: number;
  questions: QueuedQuestion[];
}

interface QuestionScanFlight {
  seq: number;
  promise: Promise<QuestionScanResult>;
}

let questionScanSeq = 0;
let questionScanEpoch = 0;
const questionScansInFlight = new Map<string, QuestionScanFlight>();

function scanCovers(scanned: QuestionScanResult, target: { ino: number; size: number; mtimeMs: number }): boolean {
  return scanned.ino === target.ino
    && (scanned.size > target.size || (scanned.size === target.size && scanned.mtimeMs === target.mtimeMs));
}

/**
 * The questions a rollout asked with request_user_input_async and holds no answer for,
 * oldest first. A question skipped in the TUI leaves no record, so a caller takes as
 * many of the newest as the TUI shows waiting. Only bytes appended since the last call
 * are read (the first call reads the last 4MB, without blocking), and only lines naming
 * the tool parsed.
 */
export async function unansweredCodexQuestions(path: string): Promise<QueuedQuestion[]> {
  const target = await stat(path);
  const afterTargetSeq = ++questionScanSeq;
  for (;;) {
    const running = questionScansInFlight.get(path);
    if (running) {
      let settled: QuestionScanResult | undefined;
      try { settled = await running.promise; } catch {}
      if (settled && (running.seq > afterTargetSeq || scanCovers(settled, target))) return settled.questions;
      continue;
    }
    const seq = ++questionScanSeq;
    const epoch = questionScanEpoch;
    const flight: QuestionScanFlight = { seq, promise: scanQuestions(path, epoch) };
    questionScansInFlight.set(path, flight);
    try {
      return (await flight.promise).questions;
    } finally {
      if (questionScansInFlight.get(path) === flight) questionScansInFlight.delete(path);
    }
  }
}

async function scanQuestions(path: string, epoch: number): Promise<QuestionScanResult> {
  const fileStat = await stat(path);
  const known = questionScans.get(path);
  const sameFile = known !== undefined && known.ino === fileStat.ino && fileStat.size >= known.size
    && (fileStat.size > known.fileSize || (fileStat.size === known.fileSize && fileStat.mtimeMs === known.mtimeMs));
  const scan = sameFile
    ? { ...known, fileSize: fileStat.size, mtimeMs: fileStat.mtimeMs, asked: [...known.asked], answered: new Set(known.answered) }
    : { ino: fileStat.ino, size: Math.max(0, fileStat.size - QUESTION_SCAN_BYTES), fileSize: fileStat.size, mtimeMs: fileStat.mtimeMs, cut: fileStat.size > QUESTION_SCAN_BYTES, asked: [] as QueuedQuestion[], answered: new Set<string>() };
  const unchanged = sameFile && fileStat.size === known.fileSize && fileStat.mtimeMs === known.mtimeMs;
  if (!unchanged && fileStat.size > scan.size) {
    const bytes = Buffer.from(await Bun.file(path).slice(scan.size, fileStat.size).arrayBuffer());
    const end = bytes.lastIndexOf(0x0a) + 1;
    let text = bytes.subarray(0, end).toString("utf8");
    if (scan.cut && end > 0) { text = text.slice(text.indexOf("\n") + 1); scan.cut = false; }
    for (const line of text.split("\n")) {
      if (!line.includes("request_user_input_async")) continue;
      let entry: RecordValue;
      try { entry = record(JSON.parse(line)); } catch { continue; }
      if (entry.type !== "response_item") continue;
      const payload = record(entry.payload);
      if (payload.type === "function_call" && payload.name === "request_user_input_async") {
        let args: RecordValue = {};
        try { args = record(JSON.parse(string(payload.arguments))); } catch { continue; }
        const questions = Array.isArray(args.questions) ? args.questions.map(record) : [];
        questions.forEach((question, index) => scan.asked.push({
          key: `${string(payload.call_id)}:${index}`,
          title: string(question.title) || string(question.question),
          options: Array.isArray(question.options)
            ? question.options.map((option) => typeof option === "string" ? option : string(record(option).label)).filter(Boolean)
            : [],
        }));
      } else if (payload.type === "message" && payload.role === "user") {
        const reply = contentText(payload.content).trim().match(/^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/);
        let items: unknown = [];
        try { items = JSON.parse(reply?.[1] ?? "[]"); } catch { continue; }
        for (const item of Array.isArray(items) ? items : []) {
          // questionItemId: ["request_user_input_async", call id, question index]
          let id: unknown;
          try { id = JSON.parse(string(record(item).questionItemId)); } catch { continue; }
          if (Array.isArray(id) && typeof id[1] === "string" && Number.isInteger(id[2])) scan.answered.add(`${id[1]}:${id[2]}`);
        }
      }
    }
    scan.size += end;
  }
  if (epoch === questionScanEpoch) {
    questionScans.delete(path);
    questionScans.set(path, scan);
    if (questionScans.size > 16) questionScans.delete(questionScans.keys().next().value!);
  }
  return {
    ino: fileStat.ino,
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    questions: scan.asked.filter((question) => !scan.answered.has(question.key)),
  };
}

const readdir = (path: string): string[] => { try { return readdirSync(path); } catch { return []; } };

export interface HistorySegment { path: string; end: number; identity?: FileIdentity }

const historyChains = new Map<string, { chain: HistorySegment[]; complete: boolean; at: number; live: FileIdentity | undefined }>();
const INCOMPLETE_CHAIN_MS = 30_000;

export function forgetHistoryChains(): void {
  historyChains.clear();
}

export function forgetHistoryChain(path: string): void {
  historyChains.delete(path);
}

export function forgetCodexStateFor(path: string): void {
  questionScanEpoch += 1;
  historyChains.delete(path);
  questionScans.delete(path);
  questionScansInFlight.delete(path);
}

export function forgetAllCodexState(): void {
  questionScanEpoch += 1;
  historyChains.clear();
  questionScans.clear();
  questionScansInFlight.clear();
  linesBeforeCut.clear();
}

const linesBeforeCut = new Map<string, number>();

function countLines(path: string, end: number): number {
  const stat = statSync(path);
  const key = `${stat.dev}:${stat.ino}:${end}`;
  const known = linesBeforeCut.get(key);
  if (known !== undefined) return known;
  const fd = openBound(path);
  let lines = 0;
  try {
    const buffer = Buffer.alloc(16 * 1024 * 1024);
    for (let offset = 0; offset < end;) {
      const length = readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset);
      if (length === 0) break;
      for (let index = buffer.indexOf(0x0a, 0); index !== -1 && index < length; index = buffer.indexOf(0x0a, index + 1)) lines += 1;
      offset += length;
    }
  } finally { closeSync(fd); }
  linesBeforeCut.set(key, lines);
  if (linesBeforeCut.size > 256) linesBeforeCut.delete(linesBeforeCut.keys().next().value!);
  return lines;
}

function byteAt(path: string, offset: number): number | null {
  const fd = openBound(path);
  try {
    const buffer = Buffer.alloc(1);
    return readSync(fd, buffer, 0, 1, offset) === 1 ? buffer[0]! : null;
  } finally { closeSync(fd); }
}

function firstOrdinal(header: RecordValue): number {
  const ordinal = record(header.history_base).end_ordinal_exclusive;
  return typeof ordinal === "number" && Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : 0;
}

/**
 * Does `path` hold a cut at (ordinal, byte)? Every record is one line and a rollout's
 * ordinals start at its own first ordinal, so the cut must end a line with exactly
 * `ordinal - first` lines before it (checked on a three-rollout Codex 0.156 chain
 * against the turn offsets in its thread_history_1.sqlite).
 */
function holdsCut(path: string, ordinal: number, end: number): boolean {
  let header: RecordValue | null;
  try { header = rolloutHeader(path); } catch (error) { if (error instanceof ConversationReadPending) throw error; return false; }
  if (header === null) return false;
  const lines = ordinal - firstOrdinal(header);
  if (lines <= 0 || (statSync(path, { throwIfNoEntry: false })?.size ?? 0) < end || byteAt(path, end - 1) !== 0x0a) return false;
  return countLines(path, end) === lines;
}

/** Every rollout of a thread: rollout-<time>-<thread>.jsonl and its rollout-<time>-<thread>_<segment>.jsonl. */
function threadRollouts(home: string, threadId: string): string[] {
  const sessions = join(home, "sessions");
  return readdir(sessions).flatMap((year) => readdir(join(sessions, year)).flatMap((month) =>
    readdir(join(sessions, year, month)).flatMap((day) => readdir(join(sessions, year, month, day))
      .filter((name) => name.endsWith(`-${threadId}.jsonl`) || name.includes(`-${threadId}_`))
      .map((name) => join(sessions, year, month, day, name)))));
}

/**
 * Paginated rollouts (Codex 0.156) do not copy history. A backtrack or fork starts
 * a new file whose session_meta.history_base names what it continues by thread,
 * ordinal and byte: the same thread before a backtrack, the parent after a fork.
 * The bytes past that cut are the turns the backtrack discarded. A thread can have
 * several rollouts (one per backtrack) and a later backtrack can cut into any of
 * them, so the one that continues is the one that holds the cut (holdsCut), never
 * guessed from names or sizes. A chain that stops at a cut no file holds shows
 * less history rather than the wrong one, and is looked up again next time.
 */
function historyChain(path: string, home: string): HistorySegment[] {
  const now = statSync(path, { throwIfNoEntry: false });
  const live = now === undefined ? undefined : { dev: now.dev, ino: now.ino };
  const cached = historyChains.get(path);
  const same = cached?.live !== undefined && cached.live.dev === live?.dev && cached.live.ino === live.ino;
  if (cached && same && (cached.complete || Date.now() - cached.at < INCOMPLETE_CHAIN_MS)) return cached.chain;
  const remember = (chain: HistorySegment[], complete: boolean): HistorySegment[] => {
    historyChains.delete(path);
    historyChains.set(path, { chain, complete, at: Date.now(), live });
    if (historyChains.size > 64) historyChains.delete(historyChains.keys().next().value!);
    return chain;
  };
  const chain: HistorySegment[] = [];
  let current = path;
  for (let depth = 0; depth < 32; depth++) {
    let base: RecordValue;
    // an earlier rollout's header is read from the file it was when it was weighed below
    const weighed = chain.at(-1);
    try { base = record((weighed?.identity ? readBound([[current, weighed.identity]], () => rolloutHeader(current)) : rolloutHeader(current))?.history_base); }
    catch (error) { if (error instanceof ConversationReadPending) throw error; return remember(chain, false); }
    const threadId = string(base.thread_id);
    const ordinal = base.end_ordinal_exclusive;
    const end = base.end_byte_offset;
    if (Object.keys(base).length === 0) return remember(chain, true);
    if (!UUID.test(threadId) || typeof ordinal !== "number" || !Number.isSafeInteger(ordinal)
      || typeof end !== "number" || !Number.isSafeInteger(end) || end <= 0) return remember(chain, false);
    // Each candidate is weighed as the file its path names now: an open finding another there (a folder
    // swapped in around it) leaves the chain unresolved and unremembered, pending (openBound).
    const holders = threadRollouts(home, threadId).flatMap((candidate) => {
      let identity: FileIdentity, canonical: string;
      try { identity = statSync(candidate); canonical = realpathSync(candidate); } catch { return []; }
      return readBound([[candidate, identity], [canonical, identity]], () => {
        const resolved = codexRolloutPath(candidate, home);
        return resolved !== null && resolved !== current && !chain.some((segment) => segment.path === resolved)
          && holdsCut(resolved, ordinal, end) ? [{ path: resolved, identity }] : [];
      });
    });
    if (holders.length !== 1) return remember(chain, false);
    chain.push({ path: holders[0]!.path, end, identity: { dev: holders[0]!.identity.dev, ino: holders[0]!.identity.ino } });
    current = holders[0]!.path;
  }
  return remember(chain, false);
}

function liveChain(path: string, home: string): HistorySegment[] {
  const chain = historyChain(path, home);
  if (chain.every((segment) => {
    const now = statSync(segment.path, { throwIfNoEntry: false });
    return now !== undefined && now.dev === segment.identity?.dev && now.ino === segment.identity.ino;
  })) return chain;
  forgetHistoryChain(path);
  return historyChain(path, home);
}

function chainComplete(path: string, home: string): boolean {
  liveChain(path, home);
  return historyChains.get(path)?.complete === true;
}

export function codexHistorySegments(path: string, home = defaultCodexHome()): HistorySegment[] {
  return [...liveChain(path, home)].reverse().concat({ path, end: statSync(path).size });
}

/**
 * A rollout can reach hundreds of MB while the chat
 * shows only its latest turns, so nothing before the budget is read.
 */
export function codexHistoryTail(path: string, budget: number, home = defaultCodexHome()): string {
  const chunks: string[] = [];
  let remaining = budget;
  for (const segment of [{ path, end: statSync(path).size }, ...liveChain(path, home)]) {
    if (remaining <= 0) break;
    const start = Math.max(0, segment.end - remaining);
    chunks.unshift(readRange(segment.path, start, segment.end));
    remaining -= segment.end - start;
  }
  return chunks.join("\n");
}

/** Shared app-server TUIs do not hold rollout descriptors. For read-only display,
 * require a unique substantial assistant-message match in this pane's output.
 * Directory recency alone is never evidence: multiple panes can share a cwd.
 * A `scrutinized` candidate (one only a title offered, from another folder) counts only on an
 * answer no other candidate ever gave, however long ago: one the others gave too is no proof the
 * pane shows it, and leaves the choice open rather than letting another win by elimination.
 * `said`: what candidates ever said, for those of which every word counts against the others
 * (loadedConversation), in place of their answers. `blocks`: the screen is shownAnswers', and an
 * answer counts only inside one of its blocks: Codex shows one answer as one block, so text that
 * runs across blocks is answers side by side, another conversation's. */
export function matchCodexTranscript(screen: string, candidates: { path: string; text: string }[], scrutinized: ReadonlySet<string> = new Set(), said: ReadonlyMap<string, Said> = new Map(), blocks = false, footerOwners: ReadonlySet<string> | null = null): string | null {
  const partsOf = (text: string) => {
    const lastHeader = text.lastIndexOf("OpenAI Codex (v");
    return blocks ? text.split(/\n(?=\u2022)/)
      : codexScreenParts(lastHeader >= 0 ? text.slice(lastHeader) : text).filter((part) => !part.prompt && !part.tool).map((part) => part.text);
  };
  const answerParts = partsOf(screen);
  const texts = blocks ? answerParts : [answerParts.join("\n")];
  const displays = texts.map(normalizeDisplay);
  const screenBlocks = answerParts.flatMap(shownBlocks);
  const wholeBlocks = screenBlocks.map((block) => markedDisplay(block.text));
  // a rendered answer counts from its bullet only: indented rows a read begins with may be the rest of a prompt or of a
  // tool's output whose first row the read cut. Each block's letters first: rendering an answer parses all its markdown
  const renderedBlocks = screenBlocks.flatMap((block) => block.bulleted ? [{ text: block.text, letters: normalizeDisplay(block.text) }] : []);
  const parsed = candidates.map(turnsOf);
  const footed = blocks ? null : footedAnswer(screen.slice(Math.max(0, screen.lastIndexOf("OpenAI Codex (v"))));
  const turn = footed === null ? null : footedTurnOwner(footed, candidates, displays, footerOwners);
  const footedOwner = turn !== null && footed!.prompts.includes(collapsed(turn.asked)) && !turn.askedElsewhere(false)
    && (collapsed(turn.answer) === collapsed(footed!.text) || !turn.askedElsewhere(true) && footedAnswerMatches(turn.answer, footed!.text)) ? turn.path : null;
  let shown: Said[] | undefined;
  const givenElsewhere = (index: number, { anchor, words }: Anchor) => (shown ??= parsed.map((turns, at) =>
    said.get(candidates[at]!.path) ?? { text: answersOf(turns).flatMap(saidText).join(""), ends: [] }))
    .some((given, at) => at !== index && (given.text.includes(anchor) || mayShowWords(words, given)));
  const matching = new Set<string>();
  let open = false;
  for (const [index, candidate] of candidates.entries()) {
    if (candidate.path === footedOwner && answersOf(parsed[index]!).some((text) => {
      const substantial = normalizeDisplay(text);
      return substantial.length >= 64 && new Set(substantial).size >= 12 && footedAnswerMatches(text, footed!.text);
    })) matching.add(candidate.path);
    const anchors = answersOf(parsed[index]!.slice(-100)).slice(-8).flatMap((text) => {
      const found = answerAnchor(text);
      return found !== null && displays.some((display) => display.includes(found.anchor))
        && (wholeBlocks.some((block) => found.whole.test(block))
          // Commentary may contain Markdown while tools are still running, so no
          // completed-turn footer exists yet. A whole rendered message is the
          // same substantial evidence as a whole plain one, never just a suffix.
          || renderedBlocks.some((block) => block.letters.includes(found.anchor) && completedAnswerMatches(text, block.text))
          || (candidate.path === footedOwner && footedAnswerMatches(text, footed!.text))) ? [found] : [];
    });
    if (anchors.length === 0) continue;
    if (!scrutinized.has(candidate.path) || anchors.some((anchor) => !givenElsewhere(index, anchor))) matching.add(candidate.path);
    else open = true;
  }
  return !open && matching.size === 1 ? [...matching][0]! : null;
}

export function matchShortCodexAnswers(screen: string, candidates: { path: string; text: string; cut?: boolean | undefined }[]): string | null {
  if (candidates.some((candidate) => candidate.cut)) return null;
  const lastHeader = screen.lastIndexOf("OpenAI Codex (v");
  let display = "";
  const prompts: { at: number; text: string }[] = [];
  for (const part of codexScreenParts(lastHeader >= 0 ? screen.slice(lastHeader) : screen)) {
    if (part.prompt && part.text.startsWith("\u203a")) prompts.push({ at: display.length, text: promptKey(part.text) });
    display += part.prompt || part.tool ? "\0" : normalizeDisplay(part.text);
  }
  const exchanges = candidates.map((candidate) => {
    let prompt = "";
    return parseCodexTranscript(candidate.text, Infinity).flatMap((turn) => {
      const texts = turn.parts.flatMap((part) => spoken(part) ? [part.text] : []);
      if (turn.role === "user") prompt = promptKey(texts.join("\n"));
      return turn.role === "assistant" ? texts.map((text) => ({ text, prompt })) : [];
    });
  });
  const answers = exchanges.map((own) => own.map((exchange) => exchange.text));
  let found: { index: number; answers: { text: string; index: number; at: number }[] } | null = null;
  for (const [index, own] of answers.entries()) {
    const shown = newestAnswersShown(display, own);
    if (shown === null) continue;
    if (found !== null) return null;
    found = { index, answers: shown };
  }
  if (found === null) return null;
  const only = found.index;
  for (const answer of found.answers) {
    const above = prompts.filter((prompt) => prompt.at < answer.at).at(-1);
    if (above === undefined || above.text !== exchanges[only]![answer.index]!.prompt) return null;
  }
  const shown = found.answers.map((answer) => answer.text);
  for (const [index, other] of answers.entries()) {
    if (index === only) continue;
    const said = normalizeDisplay(other.join("\n"));
    if (shown.some((answer) => said.includes(answer))) return null;
    for (const text of other) {
      const pieces = cutAtLinkTargets(text);
      if (pieces.length < 2) continue;
      const around = pieces.map((piece) => normalizeDisplay(piece.text)).filter((piece) => piece !== "");
      if (around.length === 0) continue;
      if (shown.some((answer) => { let from = 0; return around.every((piece) => { const at = answer.indexOf(piece, from); from = at + piece.length; return at >= 0; }); })) return null;
    }
  }
  return candidates[only]!.path;
}

export function matchCodexFirstExchange(
  screen: string,
  candidates: readonly CodexFirstExchangeCandidate[],
  startedAtMs: number,
  excluded: ReadonlySet<string> = new Set(),
): string | null {
  if (!Number.isFinite(startedAtMs)) return null;
  if (candidates.filter((candidate) => typeof candidate.createdAtMs === "number"
    && candidate.createdAtMs >= startedAtMs && !excluded.has(candidate.path)).length !== 1) return null;
  const matches = matchingCodexExchanges(screen, candidates, 1);
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  const first = codexExchanges(match.candidate.text)[0];
  const storedPrompt = normalizePrompt(match.candidate.firstUserMessage ?? "");
  const shown = displayedFirstExchange(screen);
  const shownWithFooter = displayedFirstExchange(screen, true);
  if (match.index !== 0 || first === undefined || shown === null || shownWithFooter === null
    || storedPrompt === ""
    || normalizePrompt(first.user) !== storedPrompt
    || (normalizePrompt(first.assistant) !== normalizePrompt(shown.assistant)
      && normalizePrompt(first.assistant) !== normalizePrompt(shownWithFooter.assistant))
    || typeof match.candidate.createdAtMs !== "number"
    || !Number.isFinite(match.candidate.createdAtMs) || match.candidate.createdAtMs < startedAtMs
    || excluded.has(match.candidate.path)) return null;
  return match.candidate.path;
}

/**
 * The history id of the conversation a Codex started in a terminal has not begun, or null unless
 * every fact says it has begun none (#1191). This server did not start it (launched-agents.ts),
 * herdr reports no session for it, and nothing was matched to it; what tells instead:
 *
 * - its screen is its start screen with nothing said yet (codexStartScreenUnused);
 * - its processes were started on no conversation: no `resume` or `fork` on their command lines,
 *   since the picker either opens shows a conversation that exists;
 * - its store holds no interactive thread of its folder with a first message, begun or written
 *   since it started (no later than its start: processStartLowerBound), so no first message of
 *   its own and no conversation it resumed and wrote to. One another pane began there since
 *   counts too: which pane's it is cannot be told here. A thread with no message yet holds no
 *   conversation, whoever made it. That store is an explicit one (`configured`), else the one
 *   its own environment names for certain (certainProcessCodexHome), on every platform.
 *
 * A start time, a home or a store that cannot be read says nothing, and then neither does this. The id
 * names the pane and its processes, never a time: a start read on macOS moves between reads.
 */
export async function codexFreshSession(paneId: string, cwds: readonly string[], configured: string | undefined, screen: string): Promise<string | null> {
  if (!codexStartScreenUnused(screen)) return null;
  const { list, key } = await codexProcessesOf(paneId).catch(() => ({ list: [], key: "" }));
  if (key.startsWith("tmux:") || list.length === 0 || list.some((codex) => (codex.argv ?? []).some((word) => word === "resume" || word === "fork"))) return null;
  // Else every Codex's home must be placed for
  // certain, and the first decides: one paneCodexHome cannot place (a relative CODEX_HOME) falls
  // back to the default store, where this pane's conversation is not
  let home = configured;
  if (home === undefined) {
    const homes = await Promise.all(list.map((codex) => certainProcessCodexHome(codex.pid, codex.argv ?? [])));
    const [first] = homes;
    if (first == null || homes.some((known) => known === null)) return null;
    home = first;
  }
  const starts = list.map((codex) => processStartLowerBound(codex.pid));
  if (starts.some((started) => started === null)) return null;
  const since = Math.floor(Math.min(...(starts as number[])) / 1000) - 1;
  const store = join(home, "state_5.sqlite");
  let db: Database | undefined;
  try {
    if (statSync(store, { throwIfNoEntry: false }) !== undefined) {
      const opened = openCodexStore(home);
      db = opened.db;
      // each folder the pane names (its shell's, its foreground process's), as given and as it
      // resolves: Codex may have stored any of them
      const named = cwds.filter((cwd) => cwd.length > 0);
      if (named.length === 0) return null;
      const folders = [...new Set(named.flatMap((cwd) => {
        try { return [cwd, realpathSync(cwd)]; } catch { return [cwd]; }
      }))].map((folder) => storedCwdCondition(folder));
      const said = db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'first_user_message'").get() !== null ? " AND COALESCE(first_user_message, '') <> ''" : "";
      const begun = db.query<unknown, (string | number)[]>(
        `SELECT 1 FROM threads WHERE (${folders.map((folder) => folder.where).join(" OR ")}) AND archived = 0 AND agent_role IS NULL${interactive(db)}${said} AND max(COALESCE(created_at, 0), COALESCE(updated_at, 0)) >= ? LIMIT 1`,
      ).get(...folders.flatMap((folder) => folder.params), since);
      opened.settled();
      if (begun !== null) return null;
    }
  } catch { return null; }
  finally { db?.close(); }
  return `unwritten:codex:${paneId}:${key}`;
}

interface LoadedThread {
  offered: boolean;
  /** a subagent's or a `codex exec` run's thread: it never replaces a TUI's conversation (newerThreads) */
  child: boolean;
  segments: HistorySegment[];
  /** held by a `codex exec` run (execRun), which shows an answer only once it has written it */
  exec: boolean;
  loadedAt: number;
}

/**
 * The rollouts of every thread a Codex process of this store has loaded right now (heldThreadIds),
 * each with the files its history is in (codexHistorySegments) and whether a pane may be showing it: an interactive, unarchived conversation, where a
 * subagent's or a `codex exec` run's thread only competes. Codex has locked threads so since before
 * its shared app-server daemon (rust-v0.155.0; the daemon came in 0.157), so the conversation a TUI
 * shows is always one of them, from any folder, the one a resume through the picker opened included
 * (#896). null when that cannot be read, when one of them has no row or no rollout in the store, or
 * misses an earlier rollout it continues, or when more than 32 are loaded: one left out, or what it
 * said, could be the one a pane shows, and another would then win by elimination.
 */
export async function loadedRollouts(home: string, mode?: "display"): Promise<Map<string, LoadedThread> | null> {
  const ids = await heldThreadIds(home);
  if (ids === null || ids.size > HELD_THREAD_LIMIT) return null;
  const loaded = new Map<string, LoadedThread>();
  if (ids.size === 0) return loaded;
  let db: Database | undefined;
  try {
    const opened = openCodexStore(home);
    db = opened.db;
    const list = [...ids.keys()];
    const hasSource = db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'source'").get() !== null;
    const rows = db.query<{ id: string; rollout_path: string; offered: number; subagent: number }, string[]>(
      `SELECT id, rollout_path, (archived = 0 AND agent_role IS NULL${interactive(db)}) AS offered, (agent_role IS NOT NULL${hasSource ? " OR source LIKE '{\"subagent\":%'" : ""}) AS subagent FROM threads WHERE lower(id) IN (${list.map(() => "?").join(", ")})`,
    ).all(...list);
    opened.settled();
    if (mode === "display" && rows.length !== ids.size) return null;
    if (new Set(rows.map((row) => row.id.toLowerCase())).size !== ids.size) return null;
    for (const row of rows) {
      const path = storeRolloutPath(row.rollout_path, home);
      if (path === null || (mode === "display" && rolloutThread(path) !== row.id.toLowerCase())) return null;
      const segments = codexHistorySegments(path, home);
      if (!chainComplete(path, home)) return null;
      const holder = ids.get(row.id.toLowerCase());
      loaded.set(path, {
        offered: row.offered === 1 && codexRolloutPath(path, home) !== null,
        child: row.subagent === 1 || (holder?.exec ?? false),
        segments,
        exec: holder?.exec ?? false,
        loadedAt: holder?.loadedAt ?? 0,
      });
    }
    return loaded;
  } catch { return null; }
  finally { db?.close(); }
}

async function everSaid(segments: readonly HistorySegment[]): Promise<{ said: string; ends: number[]; running: boolean; abortedAt: number }> {
  const texts: string[] = [];
  const ends: number[] = [];
  let length = 0;
  let turns = { running: false, abortedAt: 0 };
  for (const [index, segment] of segments.entries()) {
    const own = index === segments.length - 1;
    const scan = await scanSaid(segment.path, own ? Infinity : segment.end);
    let count = scan.said.length;
    if (!own) while (count > 0 && scan.said[count - 1]!.end > segment.end) count--;
    const text = count === 0 ? "" : scan.text.slice(0, scan.said[count - 1]!.at);
    for (let record = 0; record < count; record++) ends.push(length + scan.said[record]!.at);
    texts.push(text);
    length += text.length;
    if (own) turns = { running: scan.running, abortedAt: scan.abortedAt };
  }
  return { said: texts.join(""), ends, ...turns };
}

/**
 * The conversation a pane's screen shows among those a Codex process of the store has loaded
 * (loadedRollouts): the last resort for a pane nothing else ties to a rollout, as a resume through
 * the picker from another folder leaves one (#896). Codex writes an answer only once it is complete,
 * so nothing is offered while another of them may show text it has not written: a turn running, or
 * one interrupted or failed since it was loaded (`codex exec` shows an answer only once written).
 */
async function loadedConversation(screen: string, weighed: readonly string[], home: string, known?: ReadonlyMap<string, LoadedThread>): Promise<string | null> {
  const shown = shownAnswers(screen);
  if (normalizeDisplay(shown).length < 64) return null;
  try {
    const loaded = known ?? await loadedRollouts(home);
    if (loaded === null) return null;
    const offered = [...loaded].flatMap(([path, { offered: may }]) => may && !weighed.includes(path) ? [path] : []);
    const tails = new Map<string, string>();
    const tail = (path: string) => {
      const text = tails.get(path) ?? codexHistoryTail(path, 1024 * 1024, home);
      tails.set(path, text);
      return text;
    };
    if (!offered.some((path) => matchCodexTranscript(shown, [{ path, text: tail(path) }], new Set(), new Map(), true) !== null)) return null;
    const files = new Map<string, number>();
    for (const { segments } of loaded.values()) for (const { path, end } of segments) files.set(path, Math.max(end, files.get(path) ?? 0));
    if ([...files.values()].reduce((sum, end) => sum + end, 0) > HISTORY_BYTES) return null;
    const candidates = [...loaded.keys()].map((path) => ({ path, text: tail(path) }));
    const said = new Map<string, Said>();
    const unwritten = new Set<string>();
    for (const { path, text } of candidates) {
      const thread = loaded.get(path)!;
      const ever = await everSaid(thread.segments);
      said.set(path, { text: ever.said + tailSaid(text), ends: ever.ends });
      if (!thread.exec && (ever.running || ever.abortedAt >= thread.loadedAt)) unwritten.add(path);
    }
    const found = matchCodexTranscript(shown, candidates, new Set(loaded.keys()), said, true);
    if (found === null) return null;
    return [...unwritten].some((path) => path !== found) ? null : found;
  } catch { return null; }
}

/**
 * A running peer can display an answer before Codex records it. A match on that answer alone
 * cannot identify a pane. Require its prompt above it, recorded only by the matching thread.
 */
function distinguishesActivePeers(screen: string, path: string, candidates: Candidate[], threads: ReadonlyMap<string, LoadedThread>): boolean {
  const parts = codexScreenParts(screen);
  let at = parts.length - 2;
  while (at >= 0 && !parts[at]!.text.startsWith("›")) at--;
  if (at < 0 || !parts[at + 1]!.text.startsWith("• ")) return false;
  const prompt = promptKey(parts[at]!.text);
  const own = candidates.find(candidate => candidate.path === path);
  if (!prompt || !own) return false;
  const exchange = codexExchanges(own.text).at(-1);
  if (!exchange || promptKey(exchange.user) !== prompt || !exchange.assistant.trim()
    || !shownBlocks(parts[at + 1]!.text).some(block => block.bulleted && completedAnswerMatches(exchange.assistant, block.text))) return false;
  return candidates.every(peer => {
    if (peer.path === path || !threads.has(peer.path)) return true;
    const exchanges = codexExchanges(peer.text);
    return readWhole(peer.path) && exchanges.length > 0 && exchanges.every(other => promptKey(other.user) !== prompt);
  });
}

const boundRollouts = new Map<string, { processes: string; path: string; at: number; titled?: boolean; screen?: string }>();

/**
 * A screen as two reads of it are compared: the rows down to the composer (the last row Codex starts with "\u203a",
 * holding any draft), whitespace removed. The rows under it are left out (the model row and the hint row, which the
 * pane's width cuts), and so are line breaks and indents, which only the width moves.
 */
function shownScreen(screen: string, includeDraft = true): string {
  const lines = screen.split("\n");
  let composer = -1;
  for (let at = lines.length - 1; at >= 0; at--) if (lines[at]!.startsWith("\u203a")) { composer = at; break; }
  return (composer >= 0 ? lines.slice(0, composer + Number(includeDraft)) : lines).join("").replace(/\s+/g, "");
}

function bindingScreen(screen: string): string {
  return Bun.CryptoHasher.hash("sha256", shownScreen(screen, false), "hex");
}

/**
 * Only interactive threads count: subagents (often with a NULL agent_role) and `codex exec` runs
 * share their parent's cwd but never replace the TUI's conversation.
 */
function newerThreads(db: Database, cwd: string, since: number, except: string | null, paneId: string, home: string, firsts?: Map<string, string>): string[] {
  const first = db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'first_user_message'").get() !== null ? ", first_user_message" : "";
  const { where, params } = storedCwdCondition(cwd);
  const rows = db.query<{ id: string; rollout_path: string; first_user_message?: string | null }, (string | number)[]>(
    `SELECT id, rollout_path${first} FROM threads WHERE ${where} AND archived = 0 AND agent_role IS NULL${interactive(db)} AND created_at >= ?`,
  ).all(...params, since);
  return theirs(rows.flatMap((row) => {
    if (row.id === except) return [];
    const path = codexRolloutPath(row.rollout_path, home) ?? row.rollout_path;
    if (typeof row.first_user_message === "string") firsts?.set(path, row.first_user_message);
    return [path];
  }), paneId);
}

function theirs(rollouts: string[], paneId: string, claimed: ReadonlySet<string> = new Set()): string[] {
  const elsewhere = new Set([...boundRollouts].flatMap(([pane, binding]) => pane === paneId ? [] : [binding.path]));
  return rollouts.filter((rollout) => !elsewhere.has(rollout) && !claimed.has(rollout));
}

export async function paneCodexProcess(paneId: string, known?: ProcessInfo | null): Promise<{ pid: number; argv?: string[] } | null> {
  return (await codexProcessesOf(paneId, known)).list[0] ?? null;
}

const claimChecks = new Map<string, { panes: string; at: number }>();
const CLAIM_CHECK_MS = 5000;

/**
 * The same threads and panes are looked at again at most every 5s: a pane whose answer is not on
 * screen yet is tried then.
 *
 * Trade-off: the first message must still be in that pane's last 400 lines and read as at
 * least 8 letters or digits. After a long session with this chat closed, or for a first
 * message like "hi", the thread is never claimed, and this pane says it cannot tell while
 * its own answer is off screen, until that pane's chat binds it. Never another conversation.
 */
async function claimedByOtherPanes(paneId: string, cwd: string, threads: string[], own: string[], firsts: ReadonlyMap<string, string>, home: string, sessionPanes?: HerdrPane[]): Promise<Set<string>> {
  const claimed = new Set<string>();
  const key = `${paneId}\0${[...threads].sort().join("\0")}`;
  const panes = codexPeersIn(sessionPanes ?? (await sessionSnapshot()).panes, paneId, cwd).slice(0, 8);
  const last = claimChecks.get(key);
  const seen = panes.map((pane) => pane.pane_id).join();
  if (panes.length === 0 || (last !== undefined && last.panes === seen && Date.now() - last.at < CLAIM_CHECK_MS)) return claimed;
  claimChecks.set(key, { panes: seen, at: Date.now() });
  if (claimChecks.size > 64) claimChecks.delete(claimChecks.keys().next().value!);
  const tail = (path: string) => { try { return [{ path, text: codexHistoryTail(path, 1024 * 1024, home) }]; } catch { return []; } };
  const candidates = threads.flatMap(tail);
  if (candidates.length === 0) return claimed;
  const known = [...new Set(own)].flatMap(tail);
  for (const pane of panes) {
    try {
      const theirsNow = boundRollouts.get(pane.pane_id)?.path;
      const screen = await paneRead({ paneId: pane.pane_id, source: "recent", lines: 400, stripAnsi: true });
      const possible = [...new Map([...candidates, ...known, ...(theirsNow && !threads.includes(theirsNow) && !own.includes(theirsNow) ? tail(theirsNow) : [])]
        .map((candidate) => [candidate.path, candidate])).values()];
      const shown = await orWithoutTip(screen.text, (text) => matchCodexTranscript(text, possible), (text) => tiplessFor(text, possible, home));
      if (shown === null || !threads.includes(shown)) continue;
      const first = normalizeDisplay(firsts.get(shown) ?? "").slice(0, 48);
      if (firsts.has(shown) && (first.length < 8 || !normalizeDisplay(screen.text).includes(first))) continue;
      claimed.add(shown);
      const processes = (await codexProcessesOf(pane.pane_id)).key;
      if (processes !== "") {
        boundRollouts.delete(pane.pane_id);
        boundRollouts.set(pane.pane_id, { processes, path: shown, at: Date.now() });
        if (boundRollouts.size > 64) boundRollouts.delete(boundRollouts.keys().next().value!);
      }
    } catch {}
  }
  return claimed;
}

async function heldByOtherPanes(
  paneId: string, cwd: string, threads: string[], rows: readonly CodexThreadRow[], home: string, panes: HerdrPane[],
  rolloutOf: (row: CodexThreadRow) => string,
): Promise<Set<string>> {
  const held = new Set<string>();
  for (const pane of codexPeersIn(panes, paneId, cwd)) {
    const session = pane.agent_session;
    if (session?.kind === "path" && session.value) {
      const reported = codexRolloutPath(session.value, home);
      if (reported !== null) held.add(reported);
    }
  }
  const firsts = new Map(rows.flatMap((row) => typeof row.firstUserMessage === "string" ? [[rolloutOf(row), row.firstUserMessage] as const] : []));
  for (const claimed of await claimedByOtherPanes(paneId, cwd, threads, [], firsts, home, panes)) held.add(claimed);
  return held;
}

async function peersFirstExchanges(
  own: string, candidates: readonly CodexFirstExchangeCandidate[], peers: readonly HerdrPane[], screens: readonly string[],
  excluded: ReadonlySet<string>,
): Promise<Set<string> | null> {
  const starts = await Promise.all(peers.map(async (peer) => {
    const { list } = await codexProcessesOf(peer.pane_id);
    const bounds = list.map(({ pid }) => processStartLowerBound(pid));
    return bounds.length === 0 || bounds.some((bound) => bound === null) ? null : Math.min(...bounds as number[]);
  }));
  const owners = new Map<string, number>();
  for (let found = true; found;) {
    found = false;
    peers.forEach((_, index) => {
      const start = starts[index];
      if (start === null || start === undefined || [...owners.values()].includes(index)) return;
      const path = matchCodexFirstExchange(screens[index]!, candidates, start, new Set([...excluded, ...owners.keys()]));
      if (path === null) return;
      if (matchingCodexExchanges(own, candidates.filter((candidate) => candidate.path === path), 1).length > 0) return;
      owners.set(path, index);
      found = true;
    });
  }
  for (const [path, owner] of owners) {
    const thread = candidates.filter((candidate) => candidate.path === path);
    if (screens.some((screen, index) => index !== owner && matchingCodexExchanges(screen, thread, 1).length > 0)) return null;
  }
  return new Set(owners.keys());
}

async function shortThreadFromProcess(
  paneId: string, cwd: string, home: string, screen: string,
  processes: readonly { pid: number; argv?: string[] }[], panes?: HerdrPane[],
): Promise<string | null> {
  // no later than the process started: Codex 0.163 makes its thread in that same second
  const starts = processes.map(({ pid }) => processStartLowerBound(pid));
  if (starts.length === 0 || starts.some((start) => start === null || !Number.isFinite(start))) return null;
  const notBefore = Math.min(...starts as number[]);
  let db: Database | undefined;
  try {
    const peers = await withoutOtherCodexStores(panes ?? (await sessionSnapshot()).panes, paneId, cwd, home, processes);
    if (peers.some((pane) => pane.pane_id !== paneId
      && resolveAgent(pane).agent === "codex" && pane.cwd == null)) return null;
    const opened = openCodexStore(home);
    db = opened.db;
    const columns = new Set(db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('threads')").all().map((column) => column.name));
    if (!columns.has("first_user_message") || !columns.has("source")) return null;
    const created = columns.has("created_at_ms") ? "COALESCE(created_at_ms, created_at * 1000 + 999)" : "created_at * 1000 + 999";
    const { where, params } = storedCwdCondition(cwd);
    const fetched = db.query<CodexThreadRow, string[]>(
      `SELECT rollout_path AS rolloutPath, first_user_message AS firstUserMessage, ${created} AS createdAtMs
       FROM threads WHERE ${where} AND archived = 0 AND agent_role IS NULL${interactive(db)} LIMIT 33`,
    ).all(...params);
    opened.settled();
    if (fetched.length > SHORT_THREAD_LIMIT || fetched.some((row) => !Number.isFinite(row.createdAtMs))) return null;
    const rows = fetched.filter((row) => !compressedRollout(row.rolloutPath, home));
    const rolloutOf = (row: CodexThreadRow) => codexRolloutPath(row.rolloutPath, home) ?? row.rolloutPath;
    const since = rows.filter((row) => row.createdAtMs >= notBefore);
    const held = since.length > 0 ? await heldByOtherPanes(paneId, cwd, since.map(rolloutOf), rows, home, peers, rolloutOf) : new Set<string>();
    const elsewhere = new Set(since.map(rolloutOf).filter((rollout) => theirs([rollout], paneId, held).length === 0));
    const begun = since.filter((row) => !elsewhere.has(rolloutOf(row)));
    if (begun.length === 0) return null;
    const candidates = await safeShortThreads(rows, home);
    if (candidates === null) return null;
    const peerPanes = codexPeersIn(peers, paneId, cwd);
    const peerScreens = await Promise.all(peerPanes.map((peer) =>
      paneRead({ paneId: peer.pane_id, source: "recent", lines: 400, stripAnsi: true })));
    let excluded = elsewhere;
    if (begun.length > 1) {
      const shown = await peersFirstExchanges(screen, candidates, peerPanes, peerScreens.map((peer) => peer.text), excluded);
      if (shown === null) return null;
      excluded = new Set([...excluded, ...shown]);
    }
    const path = matchCodexFirstExchange(screen, candidates, notBefore, excluded);
    if (path === null || theirs([path], paneId, held).length !== 1) return null;
    const own = candidates.filter((candidate) => candidate.path === path);
    for (const peer of peerScreens) {
      const screens = peer.text.includes("OpenAI Codex (v") ? [peer.text]
        : peer.text.split(/(?=^›[ \t]+)/m).map((text) => `OpenAI Codex (v\n${text}`);
      if (screens.some((text) => matchingCodexExchanges(text, own, 1).length > 0)) return null;
      if (displayedFirstExchange(peer.text) === null) {
        const matched = matchCodexTranscript(peer.text, candidates);
        if (matched === null || matched === path) return null;
      }
    }
    return path;
  } catch { return null; }
  finally { db?.close(); }
}

/**
 * Whether the thread herdr reports for this pane (`reported`, its rollout) is the pane's own new
 * conversation by what the store and the processes say, before its screen shows an answer: a first
 * message sent as the pane starts is answered only later. It is when the store has it as an
 * interactive thread of this cwd begun after this pane's Codex certainly started (a bound from above:
 * one from below lets in a thread an earlier Codex of the pane began just before), no thread of the
 * cwd began since, no other pane is bound to it, and no other Codex pane, of any folder (`codex -C`
 * and a resume open a thread of another), was running when it began: none of them could have
 * reported it here (Codex's shared daemon reports every TUI's thread to the pane that started it).
 */
async function freshReportedThread(
  paneId: string, cwd: string, home: string, reported: string, processes: readonly { pid: number }[], panes?: HerdrPane[],
): Promise<boolean> {
  // macOS's kernel record is the start to the millisecond (processStartedAt); elsewhere a bound from above
  const starts = processes.map(({ pid }) => {
    if (process.platform !== "darwin") return processStartUpperBound(pid);
    const started = processStartedAt(pid);
    return started === null ? null : started + 1;
  });
  if (starts.length === 0 || starts.some((start) => start === null || !Number.isFinite(start))) return false;
  const notBefore = Math.min(...starts as number[]);
  if (theirs([reported], paneId).length !== 1) return false;
  let db: Database | undefined;
  try {
    const opened = openCodexStore(home);
    db = opened.db;
    const columns = new Set(db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('threads')").all().map((column) => column.name));
    const ms = columns.has("created_at_ms");
    const earliest = ms ? "COALESCE(created_at_ms, created_at * 1000)" : "created_at * 1000";
    const latest = ms ? "COALESCE(created_at_ms, created_at * 1000 + 999)" : "created_at * 1000 + 999";
    const { where, params } = storedCwdCondition(cwd);
    const rows = db.query<{ id: string; rolloutPath: string; createdAtMs: number; createdLatestMs: number }, string[]>(
      `SELECT id, rollout_path AS rolloutPath, ${earliest} AS createdAtMs, ${latest} AS createdLatestMs FROM threads WHERE ${where} AND archived = 0 AND agent_role IS NULL${interactive(db)}`,
    ).all(...params);
    opened.settled();
    const row = rows.find((candidate) => (codexRolloutPath(candidate.rolloutPath, home) ?? candidate.rolloutPath) === reported);
    if (row === undefined || !Number.isFinite(row.createdAtMs) || row.createdAtMs < notBefore) return false;
    if (rows.some((other) => other !== row && !(other.createdAtMs < row.createdAtMs))) return false;
    const peers = (panes ?? (await sessionSnapshot()).panes).filter((pane) => pane.pane_id !== paneId && resolveAgent(pane).agent === "codex");
    for (const peer of peers) {
      const { list } = await codexProcessesOf(peer.pane_id);
      const bounds = list.map(({ pid }) => processStartLowerBound(pid));
      if (bounds.length === 0 || bounds.some((bound) => bound === null || bound <= row.createdLatestMs)) return false;
    }
    return true;
  } catch { return false; }
  finally { db?.close(); }
}

/**
 * The rollout a pane's Codex shows, only where that is a fact (codexTranscriptPath's `held` and `served` answers): the
 * one file its process holds open, or the one conversation its own app server runs. Never a screen match or a report.
 */
export async function codexShownRollout(paneId: string, home = defaultCodexHome()): Promise<string | null> {
  const { codexProcesses, processes, open, held, complete } = await openRollouts(paneId, home);
  if (codexProcesses.length === 0 || processes.startsWith("tmux:") || open.size > 1) return null;
  // held only as codexTranscriptPath holds it proven: the whole descriptor scan read, the file's one identity known
  if (open.size === 1) {
    const [only] = open;
    return complete && held.has(only!) ? only! : null;
  }
  if (!complete) return null;
  const told = await servedRollouts(paneId, codexProcesses, home);
  return told !== null && "only" in told ? told.only.path : null;
}

export async function codexOpenRollout(paneId: string, cwd: string | null | undefined, home = defaultCodexHome()): Promise<string | null> {
  const agent = await codexAgentInfo(paneId);
  const found = await openRollouts(paneId, home);
  const { codexProcesses, processes, open } = found;
  if (processes.startsWith("tmux:")) return (await tmuxRollout(paneId, home, found))?.path ?? null;
  if (open.size === 1) return [...open][0]!;
  const told = open.size === 0 ? await servedRollouts(paneId, codexProcesses, home) : null;
  // the pane's server knows it holds more than one: no earlier report or binding says which the TUI shows
  if (told !== null) return "only" in told ? told.only.path : null;
  const reported = cwd ? reportedRollout(agent.agent_session, home) : null;
  if (reported !== null && !agent.nestedTerminal && !agent.unlabelled && resumedThread(codexProcesses.map((process) => process.argv ?? [])) === null
    && await freshReportedThread(paneId, cwd!, home, reported, codexProcesses)) return reported;
  const bound = boundRollouts.get(paneId);
  if (bound === undefined || bound.processes !== processes || processes === "" || !cwd || codexRolloutPath(bound.path, home) === null) return null;
  let db: Database | undefined;
  let opened: ReturnType<typeof openCodexStore> | undefined;
  try {
    opened = openCodexStore(home);
    db = opened.db;
    const titledAway = bound.titled === true && titledCandidate(agent, codexProcesses, db, home) !== bound.path;
    const newer = titledAway ? [] : newerThreads(db, cwd, Math.floor(bound.at / 1000), null, paneId, home);
    opened.settled();
    if (titledAway) return null;
    return newer.length === 0 ? bound.path : null;
  } catch (error) {
    if (error instanceof CodexStoreChanged || !storeUnchanged(opened)) return null;
    return bound.titled === true ? null : bound.path;
  } finally { db?.close(); }
}

function historyTailWithLead(path: string, budget: number, home: string): { text: string; lead: string } {
  const chunks: string[] = [];
  let lead = "";
  let remaining = budget;
  for (const segment of [{ path, end: statSync(path).size }, ...liveChain(path, home)]) {
    if (remaining <= 0) break;
    const start = Math.max(0, segment.end - remaining);
    // refused where a read bound the path to another file (openBound), as readRange is
    const fd = openBound(segment.path);
    let read: string;
    try {
      const buffer = Buffer.alloc(Math.max(0, segment.end - start));
      read = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, start)).toString("utf8");
    } finally { closeSync(fd); }
    const cut = start > 0 ? read.indexOf("\n") : -1;
    if (start > 0) lead = cut < 0 ? read : read.slice(0, cut);
    chunks.unshift(start > 0 ? (cut < 0 ? "" : read.slice(cut + 1)) : read);
    remaining -= segment.end - start;
  }
  return { text: chunks.join("\n"), lead };
}

function readWhole(path: string): boolean {
  try { return Object.keys(record(rolloutHeader(path)?.history_base)).length === 0 && statSync(path).size <= 1024 * 1024; } catch { return false; }
}

const onlyStarted = (candidate: { path: string; text: string }): boolean => turnless(candidate) && readWhole(candidate.path);

/**
 * A lookup comes every 2 s while a pane's chat has no conversation and every 5 s after, and each scan
 * reads every candidate (lastTurnConversation, withoutStartedThreads).
 */
const lookupAnswers = new Map<string, { weighed: string; found: unknown }>();

/**
 * The conversations of other folders a pane may be running, beside its folder's candidates: the thread its command
 * line resumed, and every one a Codex process of the store has loaded (loadedRollouts), the one a resume through
 * the picker opened among them (#896). They only keep this folder's from winning by elimination. With the question
 * a lookup then asks (`weighed`: what it asks (`asked`), the screen, the processes, the owners and every read as
 * told above) and every rollout it weighs (`known`), for the pane's last read to be held to (stillAsWeighed). Null
 * where the loaded threads cannot be read (Windows, more than 32 loaded, one of them with no rollout or an earlier
 * one missing): the conversation shown may then be none of the candidates.
 */
async function conversationsBeside(asked: string, processes: string, screen: string, candidates: { path: string; text: string }[], resumed: string | null, owners: ReadonlySet<string>, home: string):
  Promise<{ beside: string[]; weighed: string; known: ReadonlySet<string>; loaded: ReadonlySet<string> } | null> {
  const threads = await loadedRollouts(home);
  if (threads === null) return null;
  const folder = new Set(candidates.map((candidate) => candidate.path));
  const beside = [...new Set([...(resumed === null ? [] : [resumed]), ...threads.keys()])].filter((path) => !folder.has(path));
  const weighed = [asked, processes, `${screen.length}:${Bun.hash(screen)}`, [...owners].sort().join("\n"), ...candidates.map((candidate) => `${candidate.path}\n${stampOf(candidate)}`),
    ...beside.map((path) => { const file = statSync(path); return `${path}\n${file.ino}:${file.size}:${file.mtimeMs}`; })].join("\0");
  return { beside, weighed, known: new Set([...folder, ...beside]), loaded: new Set(threads.keys()) };
}

function answerKept<Found>(kind: string, paneId: string, weighed: string, weigh: () => Found): Found {
  const key = `${kind}\0${paneId}`;
  const last = lookupAnswers.get(key);
  if (last?.weighed === weighed) return last.found as Found;
  const found = weigh();
  lookupAnswers.delete(key);
  lookupAnswers.set(key, { weighed, found });
  if (lookupAnswers.size > 128) lookupAnswers.delete(lookupAnswers.keys().next().value!);
  return found;
}

/**
 * The loaded threads are read after the screen, so a pane may move on meanwhile; and a resume through the
 * picker in that time loads a thread of another folder whose replay may be this very screen. Read in this
 * order, the screen again and then the loaded threads again: a thread loaded before that last screen read is
 * then among them.
 */
async function stillAsWeighed(paneId: string, processes: string, screen: string, home: string, known: ReadonlySet<string>, required?: string,
  view: (text: string) => string = (text) => text): Promise<boolean> {
  try {
    const [now, running] = await Promise.all([paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true }), codexProcessesOf(paneId)]);
    if (running.key !== processes || shownScreen(view(now.text)) !== shownScreen(screen)) return false;
    const threads = await loadedRollouts(home);
    return threads !== null && (required === undefined || threads.has(required)) && [...threads.keys()].every((path) => known.has(path));
  } catch { return false; }
}

/** How far back from a rollout's end withCutPrompt looks for the prompt its tail read cut off. */
const CUT_PROMPT_BYTES = 16 * 1024 * 1024;
/**
 * Per rollout file (path and inode): the turn looked for, how far it was read (`next`, past its last whole line), whether
 * that turn's start was read, and the turn's prompt records read since, each with its offset.
 */
const cutPrompts = new Map<string, CutRead>();
type CutRead = { turn: string; next: number; begun: boolean; asked: { at: number; line: Buffer }[] };

/**
 * The candidate with the records of its last finished turn's prompt put back where its tail read began below them:
 * one line longer than the read (a tool's output) cuts them off, and a thread whose last prompt went unread counts as
 * asked what any pane shows (footedTurnOwner), which kept every pane of its folder off its own conversation (#1478).
 * Only a rollout that continues no other is looked into, and only from that turn's start (its task_started) or the
 * file's: a prompt read in part could end as the one a pane shows does.
 */
function withCutPrompt(candidate: Candidate): Candidate {
  const last = lastTurnOf(candidate);
  if (last === null || last.asked !== null) return candidate;
  try {
    const file = statSync(candidate.path);
    if (file.size <= 1024 * 1024 || Object.keys(record(rolloutHeader(candidate.path)?.history_base)).length > 0) return candidate;
    const key = `${candidate.path}\0${file.ino}`;
    // refused where a read bound the path to another file (openBound), as readRange is
    const fd = openBound(candidate.path);
    const kept = cutPrompts.get(key);
    let read: CutRead;
    try {
      const bytes = (start: number, end: number): Buffer => { const buffer = Buffer.alloc(end - start); return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, start)); };
      // A rollout only grows: while its last finished turn is the one looked for and what was read of it stands, only what
      // was appended since is read, not the whole look-back again on each lookup while another turn of it runs
      read = kept !== undefined && kept.turn === last.turn && kept.next <= file.size && file.size - kept.next <= CUT_PROMPT_BYTES
        && (kept.next === 0 || bytes(kept.next - 1, kept.next)[0] === 0x0a) && kept.asked.every(({ at, line }) => bytes(at, at + line.length).equals(line))
        ? kept : { turn: last.turn, next: Math.max(0, file.size - CUT_PROMPT_BYTES), begun: file.size <= CUT_PROMPT_BYTES, asked: [] };
      const from = read.next;
      const appended = bytes(from, file.size);
      const whole = appended.lastIndexOf(0x0a) + 1;
      const id = Buffer.from(last.turn);
      // a look-back that starts inside a line reads from the next one
      let end = read === kept || from === 0 ? 0 : appended.indexOf(0x0a) + 1;
      for (let hit = appended.indexOf(id, end); hit >= 0 && hit < whole; hit = appended.indexOf(id, end)) {
        const begin = appended.lastIndexOf(0x0a, hit) + 1;
        end = appended.indexOf(0x0a, hit) + 1;
        try {
          const payload = (JSON.parse(appended.toString("utf8", begin, end - 1)) as { payload?: Record<string, unknown> }).payload ?? {};
          if (payload["turn_id"] !== last.turn) continue;
          if (payload["type"] === "task_started") { read.begun = true; read.asked = []; }
          else if (payload["type"] === "item_completed" && (payload["item"] as { type?: unknown } | undefined)?.type === "UserMessage") {
            read.asked.push({ at: from + begin, line: Buffer.from(appended.subarray(begin, end - 1)) });
          }
        } catch {}
      }
      read.next = from + whole;
    } finally { closeSync(fd); }
    cutPrompts.delete(key);
    cutPrompts.set(key, read);
    if (cutPrompts.size > 64) cutPrompts.delete(cutPrompts.keys().next().value!);
    const found = read.begun ? read.asked.map(({ line }) => line.toString("utf8")).join("\n") : "";
    return found === "" ? candidate : { path: candidate.path, text: `${found}\n${candidate.text}` };
  } catch (error) {
    if (error instanceof ConversationReadPending) throw error;
    return candidate;
  }
}

/**
 * `loadedOnly`: the folder holds more threads than its candidates (the 32 newest), so one left out may be the one shown,
 * and the thread found must be loaded. This proves nothing by itself: it trusts that a TUI shows only a thread some Codex
 * holds loaded (loadedRollouts), as the reads of other folders' threads beside do, and every loaded one was weighed. Were
 * that broken, a pane showing its own unloaded thread outside the 32 could be tied to a loaded one among them that ended
 * on the same turn; the check only leaves the terminal where nothing the pane could show is loaded.
 */
async function lastTurnConversation(paneId: string, processes: string, screen: string, candidates: { path: string; text: string }[], resumed: string | null, owners: ReadonlySet<string>, home: string,
  loadedOnly = false): Promise<{ found: string; known: ReadonlySet<string> } | null> {
  const view = footedView(screen.slice(Math.max(0, screen.lastIndexOf("OpenAI Codex (v"))));
  if (idleTurnFooter(view.split("\n").map((line) => line.replace(/\r$/, ""))) === null) return null;
  try {
    const store = await conversationsBeside("last turn", processes, screen, candidates, resumed, owners, home);
    if (store === null) return null;
    const found = answerKept<string | null>("last turn", paneId, store.weighed, () => {
      const wholeReads = new Map<string, boolean>();
      const whole = (path: string): boolean => wholeReads.get(path) ?? (wholeReads.set(path, readWhole(path)), wholeReads.get(path)!);
      const others = store.beside.map((path) => historyTailWithLead(path, 1024 * 1024, home));
      const every = [...candidates, ...store.beside.map((path, at) => ({ path, text: others[at]!.text }))].map(withCutPrompt);
      const short = footedShortTranscript(screen, every, owners, whole);
      if (short !== null) return short;
      const leads = () => [...candidates.flatMap((candidate) => whole(candidate.path) ? [] : [{ path: candidate.path, text: historyTailWithLead(candidate.path, 1024 * 1024, home).lead }]),
        ...store.beside.map((path, at) => ({ path, text: others[at]!.lead }))].filter((lead) => lead.text !== "");
      const tail = footedTailTranscript(screen, every, owners, whole, leads);
      return tail !== null && every.some((candidate) => candidate.path !== tail && Object.keys(record(rolloutHeader(candidate.path)?.history_base)).length > 0 && !chainComplete(candidate.path, home)) ? null : tail;
    });
    return found === null || (loadedOnly && !store.loaded.has(found)) ? null : { found, known: store.known };
  } catch { return null; }
}

/**
 * matchCodexTranscript asked again without the threads that were only started (#3262 case 3): read whole, such a
 * thread records no turn, so it cut no prompt and no pane shows a turn of it; left in, a second Codex started in
 * the folder took the match from a pane showing an answer Codex renders its own way, for as long as it was asked
 * nothing.
 */
async function withoutStartedThreads(paneId: string, processes: string, screen: string, candidates: { path: string; text: string }[], scrutinized: ReadonlySet<string>, resumed: string | null, owners: ReadonlySet<string>, home: string):
  Promise<{ found: string; known: ReadonlySet<string> } | { refused: string } | null> {
  const begun = candidates.filter((candidate) => !onlyStarted(candidate));
  if (begun.length === candidates.length) return null;
  try {
    const store = await conversationsBeside(`without started threads\n${[...scrutinized].sort().join("\n")}`, processes, screen, candidates, resumed, owners, home);
    if (store === null) return null;
    const { matched, held } = answerKept("without started threads", paneId, store.weighed, () => {
      const matched = matchCodexTranscript(screen, begun, scrutinized, new Map(), false, owners);
      if (matched === null || store.beside.length === 0) return { matched, held: true };
      const others = store.beside.map((path) => ({ path, text: codexHistoryTail(path, 1024 * 1024, home) })).filter((other) => !onlyStarted(other));
      return { matched, held: matchCodexTranscript(screen, [...begun, ...others], scrutinized, new Map(), false, owners) === matched };
    });
    return matched === null ? null : held ? { found: matched, known: store.known } : { refused: matched };
  } catch { return null; }
}

/**
 * A pane's rollout and how codexTranscriptPath knew it: `served` when the Codex server Ovis started beside the pane
 * says it (servedRollouts), `held` when the pane's Codex, or the server its TUI runs on, is proven to hold that file open, and
 * `inferred` for every other way (the screen, a binding remembered from it, the thread herdr reported, the command
 * line). For the reader to tell a fact from a guess; nothing refuses an inferred one yet.
 */
export type CodexTranscript = { path: string; how: "served" | "held" | "inferred" };

/**
 * The rollout a pane's Codex writes, or null when nothing tells. `panes`: the session's
 * panes, when the caller has them (saves a snapshot, and closed panes' bindings go).
 *
 * The thread (id or rollout path) herdr has for a Codex pane is a hint, not proof: Codex's
 * SessionStart hook reports it, and since Codex 0.157 that hook runs in the app-server daemon
 * every Codex TUI shares. The daemon keeps the environment of the TUI that started it, so each
 * TUI's thread is reported to that first pane (live-verified 2026-09-26 with Codex
 * 0.157.1: a pane resumed on thread A left the daemon's own pane holding A), and a report
 * outlives the Codex that made it. So the reported thread is only offered to the screen match,
 * even from another folder: alone it ties the pane to nothing, and the chat falls back to the
 * terminal rather than show what may be another pane's conversation.
 *
 * A resume through the picker leaves no id anywhere, and may open a thread of another folder
 * (#896). What still ties it to the pane is that Codex keeps it loaded, as it does every
 * conversation a TUI shows: when nothing of this folder tells, the screen is matched against
 * all of them (loadedConversation). With a tip under the last reply (#5564), see retriedWithoutTip.
 */
export async function codexTranscriptPath(paneId: string, cwd: string, home = defaultCodexHome(), panes?: HerdrPane[], homeUnplaced = false, homeFromEarlierRead = false,
  proofs?: Map<string, string>): Promise<CodexTranscript | null> {
  return retriedWithoutTip((tipless, read) => transcriptPathAs(tipless, read, paneId, cwd, home, panes, homeUnplaced, homeFromEarlierRead, proofs));
}

/** tipStrippedFor with the threads Codex has loaded here. */
const tiplessFor = (screen: string, candidates: readonly Candidate[], home: string) => tipStrippedFor(screen, candidates, async () => (await loadedRollouts(home))?.keys() ?? null, (path) => codexHistoryTail(path, 1024 * 1024, home));

/** codexTranscriptPath's reading, of the screen as read or (`tipless`) without the tip under its last reply. */
async function transcriptPathAs(tipless: boolean, read: { tipped: boolean }, paneId: string, cwd: string, home: string, panes: HerdrPane[] | undefined,
  homeUnplaced: boolean, homeFromEarlierRead: boolean, proofs: Map<string, string> | undefined): Promise<CodexTranscript | null> {
  if (panes !== undefined) {
    const open = new Set(panes.map((pane) => pane.pane_id));
    for (const pane of [...boundRollouts.keys()]) if (!open.has(pane)) boundRollouts.delete(pane);
    for (const key of [...lookupAnswers.keys()]) if (!open.has(key.slice(key.indexOf("\0") + 1))) lookupAnswers.delete(key);
  }
  // before the processes are read: a holder the Restart Manager says started after it is a reused pid, no Codex of the pane
  const askedAt = Date.now();
  const agent = await codexAgentInfo(paneId);
  const session = agent.agent_session;
  if (agent.processRead === undefined && !agent.nestedTerminal) return null;

  // A cached agent.get may describe a previous owner of this PID. Bind screen matches to the current processes.
  const found = await openRollouts(paneId, home, agent.processRead?.info);
  const { codexProcesses, processes, open, held } = found;
  if (codexProcesses.length === 0) return null;
  const attached = processes.startsWith("tmux:");
  // Match the Restart Manager's file users to the process start times sampled for this pane.
  if (process.platform === "win32" && !attached) {
    const starts = new Map<number, number>();
    for (const { pid, started } of codexProcesses) if (started !== undefined) starts.set(pid, started);
    const held = await windowsHeldFile({ sessions: join(home, "sessions"), depth: 4 }, codexProcesses.map(({ pid }) => pid), askedAt, paneId, undefined, starts);
    const path = held === null ? null : codexRolloutPath(held.name, home);
    // and the pane still runs the Codex that holds it: another may have come to the front while the first held on
    if (held !== null && path !== null && (await codexProcessesOf(paneId)).key === processes) {
      proofs?.set(path, held.id);
      return { path, how: "held" };
    }
  }
  const told = !attached && open.size === 0 ? await servedRollouts(paneId, codexProcesses, home) : null;
  if (told !== null) {
    if ("only" in told) {
      proofs?.set(told.only.path, told.only.identity);
      return { path: told.only.path, how: "served" };
    }
    // which of its own conversations the TUI shows is the server's to say, and it does not: the screen tells it among
    // those only, never among the folder's
    // each one the server holds is weighed whole, and none may run a turn now: an answer another of them gave too, or
    // streams and has not written yet, or wrote before a cut, proves nothing (a fork, a resumed copy)
    if (told.among.length === 0 || "running" in told || !told.among.every(readWhole)) return null;
    const shown = await paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true }).catch(() => null);
    const candidates = told.among.flatMap((path) => {
      try { return [{ path, text: codexHistoryTail(path, 1024 * 1024, home) }]; } catch { return []; }
    });
    if (shown === null || candidates.length !== told.among.length) return null;
    // answers too short for the long match: the newest of them shown, each under its own prompt
    // these threads are all the screen may show, so only they are weighed for a reply that quotes the tip
    const matched = await orWithoutTip(shown.text, (text) => matchCodexTranscript(text, candidates, new Set(told.among))
      ?? matchShortCodexAnswers(text, candidates.map((candidate) => ({ ...candidate, cut: false }))), (text) => tipStripped(text, candidates));
    // the screen read is held to what the server held around it: a resume in between may show another
    const again = matched === null ? null : await servedRollouts(paneId, codexProcesses, home);
    return matched !== null && again !== null && "among" in again && !("running" in again) && again.among.length === told.among.length
      && again.among.every((path, at) => path === told.among[at]) ? { path: matched, how: "inferred" } : null;
  }
  // an unlabelled pane on an app server elsewhere (--remote) shows that server's conversation: nothing this store
  // holds is proof of it, by the id its command line resumed or by an answer both happen to hold
  if (!attached && agent.unlabelled && codexProcesses.some(({ argv = [] }) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote=")))) return null;
  const first = codexProcesses[0];
  // `home` was placed by the Codex an earlier read named (the caller's, or paneCodexHomePlaced's own): the one seen
  // now must write there too, or another Codex started since with a store of its own would be shown this store's
  // conversation (#2774)
  const store = (homeUnplaced || homeFromEarlierRead) && first !== undefined
    ? await paneProcessStore(first, homeUnplaced ? null : defaultCodexHome()) : undefined;
  if (store !== undefined && store?.home !== home) return null;
  if (attached) {
    const proof = await tmuxRollout(paneId, home, found);
    if (proof === null) return null;
    proofs?.set(proof.path, proof.identity);
    return { path: proof.path, how: "held" };
  }
  if (open.size === 1) {
    const only = [...open][0]!;
    // held, but its file not provable (a conflict, a closed descriptor, lsof without D or i): an empty proof, which
    // the outcome read never matches, rather than the unchecked read a rollout chosen by other means keeps (#3402)
    proofs?.set(only, held.get(only) ?? "");
    // the path a descriptor named may lead to another file by now: held only for the file proven open
    return { path: only, how: held.has(only) ? "held" : "inferred" };
  }
  const resumed = resumedThread(codexProcesses.map((process) => process.argv ?? []));
  const served = open.size === 0 ? await ownServerRollout(codexProcesses, home, resumed === null ? undefined : { paneId, thread: resumed }) : null;
  // the pane's own server is known: no screen or folder evidence stands in for what it does not tell
  if (served === "unproven") return null;
  if (served !== null) {
    proofs?.set(served.path, served.identity);
    return { path: served.path, how: "held" };
  }

  let db: Database | undefined;
  let paths: string[] = [...open];
  let resumedPath: string | null = null;
  let resumedNewer: string[] = [];
  const firsts = new Map<string, string>();
  const bound = boundRollouts.get(paneId);
  let boundHere = bound !== undefined && bound.processes === processes && processes !== "" ? bound : undefined;
  let boundNewer: string[] = [];
  let checkedBound = false;
  const reported = reportedRollout(session, home);
  let listed = false;
  let crowded = false;
  let titledElsewhere: string | null = null;
  let folderRollouts = new Set<string>();
  let opened: ReturnType<typeof openCodexStore> | undefined;
  try {
    opened = openCodexStore(home);
    db = opened.db;
    if (resumed !== null) {
      const row = db.query<{ rollout_path: string }, [string]>("SELECT rollout_path FROM threads WHERE id = ?").get(resumed);
      // After /new the command line still names the resumed thread. Trust it only while
      // no other interactive thread in this cwd began after this Codex did (newerThreads;
      // one no other pane shows counts too: then the chat says it cannot tell, rather
      // than show the wrong conversation). Without a start time, since the resumed
      // thread was last updated.
      const startedAt = Math.min(...codexProcesses.map((process) => processStartedAt(process.pid) ?? Infinity));
      const since = Number.isFinite(startedAt)
        ? Math.floor(startedAt / 1000)
        : (db.query<{ updated_at: number }, [string]>("SELECT updated_at FROM threads WHERE id = ?").get(resumed)?.updated_at ?? 0);
      resumedPath = row ? codexRolloutPath(row.rollout_path, home) : null;
      resumedNewer = newerThreads(db, cwd, since, resumed, paneId, home, firsts);
    }
    const { where, params } = storedCwdCondition(cwd);
    const rows = db.query<{ rollout_path: string }, string[]>(
      // a burst of `codex exec` runs must not push the pane's own thread out of the 32
      `SELECT rollout_path FROM threads WHERE ${where} AND archived = 0 AND agent_role IS NULL${interactive(db)} ORDER BY updated_at DESC LIMIT 33`,
    ).all(...params);
    const rollouts = rows.slice(0, 32).flatMap((row) => compressedRollout(row.rollout_path, home) ? [] : [codexRolloutPath(row.rollout_path, home)]);
    listed = rows.length <= 32 && !rollouts.includes(null);
    crowded = rows.length > 32 && !rollouts.includes(null);
    folderRollouts = new Set(rollouts.filter((path): path is string => path !== null));
    // since Codex 0.157 the shared app-server daemon, not the TUI, holds the rollout open, and a resume
    // through the picker leaves no id on the command line: the title may name a thread of another folder
    paths = [...new Set([...paths, ...(reported !== null ? [reported] : []), ...rollouts.filter((path): path is string => path !== null)])];
    const titled = titledCandidate(agent, codexProcesses, db, home);
    if (titled !== null && !paths.includes(titled)) { titledElsewhere = titled; paths.push(titled); }
    if (boundHere !== undefined) {
      boundNewer = newerThreads(db, cwd, Math.floor(boundHere.at / 1000), null, paneId, home, firsts);
      checkedBound = true;
    }
    opened.settled();
  } catch (error) {
    if (error instanceof CodexStoreChanged || !storeUnchanged(opened)) return null;
  }
  finally { db?.close(); }
  if (reported !== null && !paths.includes(reported)) paths.push(reported);
  const addedResume = resumedPath !== null && !paths.includes(resumedPath) ? resumedPath : null;
  if (addedResume !== null) paths.push(addedResume);
  if (boundHere?.titled === true && titledElsewhere !== boundHere.path) {
    boundRollouts.delete(paneId);
    boundHere = undefined;
    boundNewer = [];
  }
  const asRead = paths.length ? await paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true }) : null;
  if (asRead && codexSidebarVisible(asRead.text)) return null;
  const hidden = store?.lockHolderBirth !== undefined;
  // The process environment identifies a store, not which of its threads is on screen.
  const checkPeers = hidden || folderRollouts.size > 1 || crowded;
  const candidates = paths.flatMap((path) => {
    try {
      const snapshot = checkPeers ? statSync(path) : undefined;
      return [{ path, snapshot, text: codexHistoryTail(path, 1024 * 1024, home) }];
    } catch { return []; }
  });
  if (!tipless) read.tipped = asRead !== null && withoutCodexTip(asRead.text) !== null;
  const seen = await tipView(tipless, asRead, (text) => tiplessFor(text, candidates, home));
  if (seen === null) return null;
  const { screen, view } = seen;
  const withoutIdleFooter = (text: string) => {
    if (!hidden) return text;
    const rows = text.split("\n");
    const footer = idleTurnFooter(rows);
    return footer === null ? text : rows.slice(0, footer).join("\n");
  };
  // The launch folder can differ from the TUI's folder after a resume or codex -C.
  // A match there must survive comparison with the other loaded threads.
  const inferred = async (path: string, shown = screen, fromArgv = false): Promise<CodexTranscript | null> => {
    if (checkPeers || fromArgv) {
      const threads = await loadedRollouts(home);
      if (!shown || !threads) return null;
      const requireLoaded = hidden || [...threads.keys()].some(file => file !== path && folderRollouts.has(file));
      if (requireLoaded && !threads.get(path)?.offered) return null;
      const outside = [...threads.keys()].some(file => fromArgv ? file !== path : !candidates.some(candidate => candidate.path === file));
      if (outside && (requireLoaded || fromArgv)) {
        const weighed = requireLoaded ? [] : paths.filter(file => file !== path);
        if (await loadedConversation(withoutIdleFooter(shown.text), weighed, home, threads) !== path) return null;
      } else if (requireLoaded && threads.size > 1) {
        let running = false, left = HISTORY_BYTES;
        for (const [file, thread] of threads) {
          if (file === path || thread.exec) continue;
          // A peer may have finished writing its streamed answer since we read the candidates.
          const snapshot = candidates.find(candidate => candidate.path === file)?.snapshot;
          if (!snapshot || snapshot.size !== thread.segments.at(-1)?.end) return null;
          left -= snapshot.size;
          if (left < 0) return null;
          const state = await scanSaid(file).catch(() => null);
          if (!state || state.ino !== snapshot.ino || state.offset !== snapshot.size || state.abortedAt >= thread.loadedAt) return null;
          if (state.running) running = true;
        }
        if (running && !distinguishesActivePeers(withoutIdleFooter(shown.text), path, candidates, threads)) return null;
      }
      if (!await stillAsWeighed(paneId, processes, shown.text, home, new Set(threads.keys()), requireLoaded ? path : undefined, view)) return null;
      if (hidden && first) {
        const now = await paneProcessStore(first, defaultCodexHome());
        if (!now || now.lockHolderBirth !== store.lockHolderBirth || now.home !== home) return null;
      }
    }
    return { path, how: "inferred" };
  };
  const scrutinized = new Set(titledElsewhere === null ? [] : [titledElsewhere]);
  let matched = screen ? matchCodexTranscript(screen.text, candidates, scrutinized, new Map(), false, folderRollouts) : null;
  // The pane can resume a thread outside its folder. Check the other open conversations too.
  // This evidence is for display only: never cache it or use it to claim a peer's thread.
  if (matched === null && screen && !agent.unlabelled && !agent.nestedTerminal && paths.length === candidates.length
    && !codexProcesses.some(({ argv = [] }) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote=")))) {
    const verified = await verifyRenderedCodexMatch({
      paneId, processes, screenText: screen.text, paths, candidates, open, home,
      loadedKeys: async () => { const loaded = await loadedRollouts(home); return loaded === null ? null : new Set(loaded.keys()); },
      historyTail: (path) => codexHistoryTail(path, 1024 * 1024, home), shownScreen,
      readPane: async () => { const now = await paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true }); return { text: view(now.text) }; },
    });
    if (verified !== "unmatched") return verified;
  }
  if (matched === null && screen !== null) {
    const retried = await withoutStartedThreads(paneId, processes, screen.text, candidates, scrutinized, resumedPath, folderRollouts, home);
    if (retried !== null && "refused" in retried) {
      // the turn shown may be a conversation's of another folder (a resume through the picker replays the very
      // rows this pane was bound on): a binding to this folder's is to one the pane may have left
      if (boundHere?.path === retried.refused) {
        boundRollouts.delete(paneId);
        boundHere = undefined;
        boundNewer = [];
      }
    } else if (retried !== null) {
      if (!await stillAsWeighed(paneId, processes, screen.text, home, retried.known, undefined, view)) return null;
      matched = retried.found;
    }
  }
  if (matched !== null) {
    const found = await inferred(matched, screen, matched === addedResume);
    boundRollouts.delete(paneId);
    if (found === null) return null;
    boundRollouts.set(paneId, { processes, path: matched, at: Date.now(), screen: bindingScreen(screen?.text ?? ""), ...(matched === titledElsewhere ? { titled: true } : {}) });
    if (boundRollouts.size > 64) boundRollouts.delete(boundRollouts.keys().next().value!);
    return found;
  }
  if (screen !== null && (listed || crowded) && candidates.length === paths.length && !agent.nestedTerminal && !agent.unlabelled && (resumed === null || resumedPath !== null)
    && !codexProcesses.some(({ argv = [] }) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote=")))) {
    const tied = await lastTurnConversation(paneId, processes, screen.text, candidates, resumedPath, folderRollouts, home, crowded);
    if (tied !== null) {
      if (!await stillAsWeighed(paneId, processes, screen.text, home, tied.known, undefined, view)) return null;
      if (boundHere !== undefined && boundHere.path !== tied.found) boundRollouts.delete(paneId);
      return inferred(tied.found);
    }
  }
  const unsure = [...new Set([...boundNewer, ...(resumedPath !== null ? resumedNewer : [])])];
  if (unsure.length > 0) {
    const own = [boundHere?.path, resumedPath].filter((path): path is string => typeof path === "string");
    const claimed = await claimedByOtherPanes(paneId, cwd, unsure, own, firsts, home, panes);
    boundNewer = theirs(boundNewer, paneId, claimed);
    resumedNewer = theirs(resumedNewer, paneId, claimed);
  }
  // The picker can switch to a thread older than both the process and the binding.
  // Without a current match, neither the launch argv nor the old screen breaks that tie.
  const local = codexProcesses.length > 0 && open.size === 0
    && !codexProcesses.some(({ argv = [] }) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote=")));
  const loaded = local && (boundHere !== undefined || resumedPath !== null) ? await loadedRollouts(home) : null;
  if (screen !== null && loaded !== null && [...loaded.keys()].some((path) => !paths.includes(path))) {
    const found = await loadedConversation(withoutIdleFooter(screen.text), paths, home);
    if (found !== null) return inferred(found);
  }
  // A different pane's cached binding does not prove it still holds the thread.
  // A subagent the conversation started, or a `codex exec` run, stays loaded beside it: neither is what a TUI shows.
  const showable = loaded === null ? [] : [...loaded].flatMap(([path, { child }]) => child ? [] : [path]);
  const plausible = [...new Set([...paths, ...showable])];
  const onlyPlausible = (path: string) => listed && loaded !== null && plausible.every((candidate) => candidate === path);
  const screenHasAnswer = screen !== null && shownAnswers(screen.text).trim() !== "";
  const noLoadedCompetitor = (path: string) => loaded !== null && showable.every((other) => other === path);
  const noAnyLoadedCompetitor = (path: string) => loaded !== null && [...loaded.keys()].every((other) => other === path);
  const withoutAnswer = (path: string) => !screenHasAnswer && noLoadedCompetitor(path)
    && screen !== null && screen.text.trim() !== "";
  const visibleMatch = (path: string) => {
    if (!listed || screen === null || !screenHasAnswer || !noAnyLoadedCompetitor(path)) return false;
    const shortTurn = (candidate: typeof candidates[number]) =>
      footedShortTranscript(screen.text, [candidate], new Set([candidate.path]), readWhole) !== null
      || footedTailTranscript(screen.text, [candidate], new Set([candidate.path]), readWhole) !== null;
    const visible = candidates.filter(shortTurn);
    // A rendering that also fits another complete exchange cannot verify the launch hint.
    return visible.length === 1 && visible[0]!.path === path;
  };
  if (boundHere !== undefined && checkedBound && boundNewer.length === 0 && codexRolloutPath(boundHere.path, home) !== null
    && ((!screenHasAnswer && onlyPlausible(boundHere.path)) || (listed && withoutAnswer(boundHere.path))
      || visibleMatch(boundHere.path) || (listed && loaded !== null && screen !== null && boundHere.screen === bindingScreen(screen.text)
      && plausible.every((path) => {
        const candidate = candidates.find((entry) => entry.path === path);
        return path === boundHere?.path || (candidate !== undefined && readWhole(path) && turnless(candidate));
      })))) {
    boundRollouts.delete(paneId);
    boundRollouts.set(paneId, boundHere);
    return inferred(boundHere.path);
  }
  if (resumed === null && reported !== null && !agent.nestedTerminal && !agent.unlabelled
    && await freshReportedThread(paneId, cwd, home, reported, codexProcesses, panes)) return inferred(reported);
  if (resumed !== null) {
    if (resumedPath === null || resumedNewer.length > 0) return null;
    // A verified launch ID is still useful before any answer is visible (including terminals
    // with tool output only). A visible answer that fits no candidate is not launch evidence.
    if ((!screenHasAnswer && onlyPlausible(resumedPath)) || withoutAnswer(resumedPath) || visibleMatch(resumedPath)) return inferred(resumedPath);
  }
  if (agent.nestedTerminal || agent.unlabelled) return null;
  const short = screen === null ? null : await (async () => {
    if (!listed || candidates.length !== paths.length) return null;
    let cut: boolean[];
    try {
      cut = candidates.map((candidate) => Object.keys(record(rolloutHeader(candidate.path)?.history_base)).length > 0 || statSync(candidate.path).size > 1024 * 1024);
    } catch { return null; }
    const found = matchShortCodexAnswers(screen.text, candidates.map((candidate, index) => ({ ...candidate, cut: cut[index] })));
    if (found !== null && (boundHere === undefined || found === boundHere.path)) return found;
    if (boundHere !== undefined || resumed !== null || titledElsewhere !== null) return null;
    return shortThreadFromProcess(paneId, cwd, home, screen.text, codexProcesses, panes);
  })();
  if (short !== null) return inferred(short);
  // Not for a TUI of an app server elsewhere (--remote), which has
  // its conversation loaded there, nor for one holding rollouts open itself.
  if (!local) return null;
  const shown = screen ?? await paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true });
  const loadedFound = await loadedConversation(withoutIdleFooter(shown.text), paths, home);
  return loadedFound === null ? null : inferred(loadedFound, shown);
}
