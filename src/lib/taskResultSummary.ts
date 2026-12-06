import type { OmoTaskResult } from "../../shared/protocol.ts";

export interface TaskBatchSummary {
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly totalDurationMs: number | null;
}

const PREVIEW_MAX_CHARS = 140;

const LEADING_EXIT_CODE = /^\s*Command exited with code\s+(-?\d+)\.?(?:\r?\n|\s|$)/i;
const EXIT_CODE_LINE = /^Command exited with code\s+-?\d+\.?$/i;
const COMMAND_OUTPUT_HEADING = /^Command output:$/i;
const CODE_FENCE_LINE = /^(?:`{3,}|~{3,})/;
const STANDALONE_XML_TAG = /^<\/?[a-zA-Z][\w:-]*(?:\s+[^<>]*)?\/?>$/;
const BOILERPLATE_BLOCK = /<(system-reminder|SYSTEM_MESSAGE|system_instruction|thinking|usage|task-id|tool-use-id|status|output-file)\b[^>]*>[\s\S]*?<\/\1>/gi;
const PAIRED_XML_TAG = /<([a-zA-Z][\w:-]*)(?:\s+[^<>]*)?>([^<>]*)<\/\1>/g;
const LEADING_XML_TAG = /^(?:\s*<\/?[a-zA-Z][\w:-]*(?:\s+[^<>]*)?\/?>)+/;
const TRAILING_CLOSING_XML_TAG = /(?:<\/[a-zA-Z][\w:-]*>\s*)+$/;
const SELF_CLOSING_XML_TAG = /<[a-zA-Z][\w:-]*(?:\s+[^<>]*)?\/>/g;
const MARKDOWN_IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)]*\)/g;
const MARKDOWN_BOLD = /\*\*([^*]+)\*\*/g;
const LEADING_MD_MARKER = /^\s*(?:>+\s*|#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/;
const DIVIDER_ONLY = /^[-*_=\u2500-\u257f\s]+$/;

/** Extracts exit code N from a leading `Command exited with code N` line (Agy/shell style). */
export function extractCommandExitCode(result: string): number | null {
  const match = LEADING_EXIT_CODE.exec(result);
  if (match === null) return null;
  const code = Number.parseInt(match[1]!, 10);
  return Number.isFinite(code) ? code : null;
}

function capPreview(text: string, max = PREVIEW_MAX_CHARS): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const head = lastSpace >= Math.floor((max - 1) * 0.7) ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`;
}

function cleanLine(raw: string): string {
  let text = raw;
  // Unwrap paired XML/HTML tags (up to 3 passes for light nesting) without touching TS generics like Array<string>.
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text.replace(PAIRED_XML_TAG, " $2 ");
    if (next === text) break;
    text = next;
  }
  text = text.replace(SELF_CLOSING_XML_TAG, " ");
  text = text.replace(LEADING_XML_TAG, "");
  text = text.replace(TRAILING_CLOSING_XML_TAG, "");
  text = text.replace(MARKDOWN_IMAGE, "$1");
  text = text.replace(MARKDOWN_LINK, "$1");
  text = text.replace(/`+/g, "");
  text = text.replace(MARKDOWN_BOLD, "$1");
  let prev: string;
  do {
    prev = text;
    text = text.replace(LEADING_MD_MARKER, "");
  } while (text !== prev);
  return text.replace(/\s+/g, " ").trim();
}

/** The first meaningful line of a work-log delivery, without transport boilerplate. */
export function workLogPreview(raw: string): string | null {
  if (raw.trim().length === 0) return null;
  const withoutBoilerplate = raw.replace(BOILERPLATE_BLOCK, "\n");
  for (const line of withoutBoilerplate.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (EXIT_CODE_LINE.test(trimmed)) continue;
    if (COMMAND_OUTPUT_HEADING.test(trimmed)) continue;
    if (CODE_FENCE_LINE.test(trimmed)) continue;
    if (STANDALONE_XML_TAG.test(trimmed)) continue;
    const cleaned = cleanLine(trimmed);
    if (cleaned.length === 0 || DIVIDER_ONLY.test(cleaned)) continue;
    return capPreview(cleaned);
  }
  return null;
}

/** Summarizes a batch of ended background tasks into status counts and total known duration. */
export function summarizeTaskBatch(tasks: readonly OmoTaskResult[]): TaskBatchSummary {
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let durationSum = 0;
  let hasDuration = false;
  for (const task of tasks) {
    if (task.status === "completed") completed += 1;
    else if (task.status === "failed") failed += 1;
    else if (task.status === "cancelled") cancelled += 1;
    if (task.duration_ms !== null && Number.isFinite(task.duration_ms) && task.duration_ms >= 0) {
      durationSum += task.duration_ms;
      hasDuration = true;
    }
  }
  return { completed, failed, cancelled, totalDurationMs: hasDuration ? durationSum : null };
}
