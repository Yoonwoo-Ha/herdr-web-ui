import { AGENT_KIND, FIELD_MAX, sanitizeLinkCwd } from "./deepLink.ts";

export interface FapSurfaceLink {
  readonly threadId?: string | undefined;
  readonly harness?: string | undefined;
  readonly cwd?: string | undefined;
  readonly tasks?: true | undefined;
}

const FAP_PARAMS = ["fap", "fap_thread", "fap_harness", "fap_cwd"] as const;
/** A key starts the query (after its one leading `?`) or follows an `&`; a `?` inside a value starts no key. */
const FAP_PARAM_BOUNDARY = /(?:^\??|&)(?:fap|fap_thread|fap_harness|fap_cwd)(?:=|&|$)/;

function hasControlOrWhitespace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /\s/.test(value);
}

function sanitizeThreadId(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > FIELD_MAX.thread || hasControlOrWhitespace(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function sanitizeHarness(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return AGENT_KIND.test(trimmed) ? trimmed : undefined;
}

/** Exact parameter-name boundary check so values like `?file=/work/fap.txt` skip FAP query parsing. */
export function hasFapQueryParam(search: string): boolean {
  return search.length > 1 && FAP_PARAM_BOUNDARY.test(search);
}

export function readFapLink(search: string): FapSurfaceLink | null {
  if (!hasFapQueryParam(search)) return null;
  const query = new URLSearchParams(search);
  const flag = query.get("fap");
  const threadId = sanitizeThreadId(query.get("fap_thread"));
  const enabled = flag === "1" || flag === "true" || flag === "tasks" || threadId !== undefined;
  if (!enabled) return null;

  const harness = sanitizeHarness(query.get("fap_harness"));
  const cwd = sanitizeLinkCwd(query.get("fap_cwd")) ?? undefined;

  return {
    ...(flag === "tasks" && threadId === undefined && { tasks: true as const }),
    ...(threadId !== undefined ? { threadId } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

export function stripFapParams(search: string): string {
  if (!hasFapQueryParam(search)) return search;
  const query = new URLSearchParams(search);
  for (const name of FAP_PARAMS) query.delete(name);
  const text = query.toString();
  return text.length > 0 ? `?${text}` : "";
}

export function writeFapParams(search: string, link: FapSurfaceLink): string {
  const query = new URLSearchParams(search);
  for (const name of FAP_PARAMS) query.delete(name);
  const threadId = sanitizeThreadId(link.threadId);
  query.set("fap", link.tasks && threadId === undefined ? "tasks" : "1");
  if (threadId !== undefined) {
    query.set("fap_thread", threadId);
  }
  const harness = sanitizeHarness(link.harness);
  if (harness !== undefined) {
    query.set("fap_harness", harness);
  }
  const cwd = sanitizeLinkCwd(link.cwd ?? null);
  if (cwd !== null) {
    query.set("fap_cwd", cwd);
  }
  const text = query.toString();
  return text.length > 0 ? `?${text}` : "";
}
