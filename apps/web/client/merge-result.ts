/** The older direct merge route returns {ok:true}. A coordinator always supplies a request id. */
export type MergeReply = { state: string; id: string | null; pending: boolean; retry: boolean; detail: string };
const live = new Set(["waiting", "submitting", "enqueued", "unknown"]);
const stopped = new Set(["removed", "blocked", "failed"]);
const operation = /^mr-\d{10,25}-[1-9]\d{0,9}-[0-9a-f]{12}-\d{1,42}$/;

export function mergeReply(raw: unknown, expected?: string): MergeReply | null {
  if (!raw || typeof raw !== "object") return null;
  const { state, operation_id: id, ok, needs_verification, detail, merge_commit } = raw as Record<string, unknown>;
  if (id === undefined && expected === undefined && (state === "merged" || (state === undefined && ok === true))) {
    return { state: "merged", id: null, pending: false, retry: false, detail: "" };
  }
  if (typeof state !== "string" || typeof id !== "string" || !operation.test(id) || (expected !== undefined && expected !== id)) return null;
  if (state === "merged" && (typeof merge_commit !== "string" || !/^[0-9a-f]{40}$/.test(merge_commit))) return null;
  if (!live.has(state) && !stopped.has(state) && !["closed", "superseded", "merged"].includes(state)) return null;
  const pending = live.has(state) && !(state === "unknown" && needs_verification === true);
  return { state, id, pending, retry: stopped.has(state), detail: typeof detail === "string" ? detail : "" };
}

/** Retain only the id. A reload reads status and cannot repeat the submission. */
export function saveMerge(key: string, result: MergeReply): void {
  try {
    if (result.id && result.pending) sessionStorage.setItem(key, result.id);
    else if (sessionStorage.getItem(key) === result.id) sessionStorage.removeItem(key);
  } catch { /* Storage may be unavailable. Keep tracking while mounted. */ }
}
export function savedMerge(key: string): string | null {
  try {
    const id = sessionStorage.getItem(key);
    return id && operation.test(id) ? id : null;
  } catch { return null; }
}
