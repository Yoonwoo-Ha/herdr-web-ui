import type { AgentSessionInfo, PaneInfo } from "../../../packages/protocol/runtime-api.ts";
import { STORED_SESSION_ARG, STORED_SESSION_ID, type SessionHistoryAgent } from "../../../packages/protocol/session-history.ts";

export { STORED_SESSION_ARG, STORED_SESSION_ID };

export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const FILE_ID = /(?:^|[_-])([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;

export function storedSessionOfLaunch(harness: string, args: readonly string[]): string | null {
  if (!Object.hasOwn(STORED_SESSION_ARG, harness)) return null;
  const flag = STORED_SESSION_ARG[harness as SessionHistoryAgent];
  for (const [at, arg] of args.entries()) {
    if (arg === "--") break;
    const equal = arg.indexOf("=");
    const key = equal < 0 ? arg : arg.slice(0, equal);
    if (key !== flag && !(key === "-r" && (harness === "claude" || harness === "omp")) && !(key === "--session" && harness === "omo")) continue;
    const id = equal < 0 ? args[at + 1] : arg.slice(equal + 1);
    if (id !== undefined && STORED_SESSION_ID.test(id)) return id;
  }
  return null;
}

/** Some readers report the transcript path instead of the CLI's native id. */
export function resumeSessionId(harness: string, info: AgentSessionInfo | null | undefined): string | null {
  if (info?.agent !== harness) return null;
  if (info.kind === "id") return SESSION_ID.test(info.value) ? info.value : null;
  return info.kind === "path" ? FILE_ID.exec(info.value.split(/[/\\]/).at(-1) ?? "")?.[1] ?? null : null;
}

/** Whether a live pane of this PC names this session: a launch resuming it is refused then (beginPersonResume). */
export function sessionInUse(harness: string, session: string, panes: readonly PaneInfo[]): boolean {
  return panes.some((pane) => !pane.pane_id.includes("/") && resumeSessionId(harness, pane.agent_session) === session);
}

const launching = new Set<string>();
export interface ResumeLock extends Disposable {
  matches(harness: string, session: string): boolean;
}

/** Held from before the live-pane check until launch (and any cleanup) finishes. */
export function lockSessionResume(harness: string, session: string): ResumeLock | null {
  const key = `${harness}\0${session}`;
  if (launching.has(key)) return null;
  launching.add(key);
  let held = true;
  return {
    matches: (kind, id) => held && kind === harness && id === session,
    [Symbol.dispose]() { if (held) launching.delete(key); held = false; },
  };
}

/** For launches without a store-specific resume route. The caller holds the returned lock until launch settles. */
export async function beginPersonResume(harness: string, session: string, snapshot: () => Promise<{ panes: readonly PaneInfo[] }>): Promise<
  { lock: ResumeLock } | { agent_started: false; error: { code: string; message: string } }
> {
  const lock = lockSessionResume(harness, session);
  if (!lock) return { agent_started: false, error: { code: "resume_in_progress", message: "This session is being resumed." } };
  let starting = false;
  try {
    if (sessionInUse(harness, session, (await snapshot()).panes)) {
      return { agent_started: false, error: { code: "session_in_use", message: "A live pane already runs this session." } };
    }
    starting = true;
    return { lock };
  } finally { if (!starting) lock[Symbol.dispose](); }
}
