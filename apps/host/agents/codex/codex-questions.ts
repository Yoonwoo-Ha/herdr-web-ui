/** Incremental scanner for unanswered request_user_input_async questions in a Codex rollout. */
import { stat } from "node:fs/promises";
import { type RecordValue, record, string, contentText } from "./codex-transcript-parser.ts";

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

export function forgetCodexQuestionScanFor(path: string): void {
  questionScanEpoch += 1;
  questionScans.delete(path);
  questionScansInFlight.delete(path);
}

export function forgetAllCodexQuestionScans(): void {
  questionScanEpoch += 1;
  questionScans.clear();
  questionScansInFlight.clear();
}
