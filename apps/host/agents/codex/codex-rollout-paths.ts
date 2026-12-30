/** A Codex store's rollout files: their names, headers and paths, read only inside the store. */
import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import nodePath, { join, type PlatformPath } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { directoryKey, sameDirectory, storedCwds, withoutVerbatimPrefix } from "../../platform/directory-key.ts";
import { ConversationReadPending, openBound } from "../common/conversation-shared.ts";
import { resolveAgent } from "../common/pane-context.ts";
import { type RecordValue, record, UUID } from "./codex-transcript-parser.ts";

export function rolloutMetaLine(path: string): RecordValue | null {
  // refused where a read bound the path to another file (openBound)
  const fd = openBound(path);
  try {
    const buffer = Buffer.alloc(256 * 1024);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const end = buffer.subarray(0, length).indexOf(0x0a);
    if (end === -1 && length === buffer.length) throw new Error("rollout header longer than the read");
    const header = record(JSON.parse(buffer.subarray(0, end === -1 ? length : end).toString("utf8")));
    return header.type === "session_meta" ? header : null;
  } finally { closeSync(fd); }
}

export function rolloutHeader(path: string): RecordValue | null {
  const header = rolloutMetaLine(path);
  return header === null ? null : record(header.payload);
}

/**
 * The thread UUID a canonical rollout name carries: `rollout-<time>-<thread>.jsonl`, or a
 * paginated rollout's `rollout-<time>-<thread>_<segment>.jsonl` (Codex 0.156).
 */
export const ROLLOUT_NAME = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.jsonl$/i;

/**
 * Whether a rollout's session_meta payload makes it an interactive conversation of its own: the
 * one rule the live chat (codexRolloutPath) and the session history apply. Interactive is a TUI's
 * (`cli`) or an editor's (`vscode`) thread; an older Codex wrote no source, thread_source or
 * session_id, and such a header still counts. A child names its parent (`parent_thread_id`, a
 * subagent source object, `thread_source` other than `user`, `agent_role`) and is never one, even
 * when its own id matches its file.
 *
 * `id` and `session_id` (the root session, which is the thread itself unless it is a child,
 * openai/codex#29327), when present (null included), must be strings that name the same thread, and with a
 * canonical file name that file's UUID, in any letter case. This proves the file is the thread it
 * says, not that a self-consistent child is a parent. A name without a UUID, or a header without
 * ids, has nothing to contradict.
 */
export function interactiveCodexRollout(payload: unknown, fileName: string): boolean {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
  const meta = payload as RecordValue;
  const present = (value: unknown) => value !== undefined && value !== null;
  if (present(meta.source) && meta.source !== "cli" && meta.source !== "vscode") return false;
  if (present(meta.thread_source) && meta.thread_source !== "user") return false;
  if (present(meta.parent_thread_id) || present(meta.agent_role)) return false;
  // a child marker may be null; an identity that is there must name a thread
  const ids = [meta.id, meta.session_id].filter((id) => id !== undefined);
  if (ids.some((id) => typeof id !== "string")) return false;
  const key = (id: string) => UUID.test(id) ? id.toLowerCase() : id;
  const named = ROLLOUT_NAME.exec(fileName)?.[1]?.toLowerCase();
  return (ids as string[]).every((id) => key(id) === (named ?? key(ids[0] as string)));
}

export function codexPeersIn(panes: readonly HerdrPane[], paneId: string, cwd: string): HerdrPane[] {
  return panes.filter((pane) => pane.pane_id !== paneId && resolveAgent(pane).agent === "codex"
    && pane.cwd != null && sameDirectory(pane.cwd, cwd));
}

/**
 * Codex's `WHERE` condition for the threads of a directory, and its parameters: each spelling
 * `storedCwds` gives, with the drive letter in either case. Exact comparisons, so the lookup
 * stays on Codex's own binary cwd index.
 */
export function storedCwdCondition(cwd: string): { where: string; params: string[] } {
  // Windows resolves an existing directory to its on-disk casing. Herdr may report the
  // shell's spelling while Codex stores the canonical spelling in its binary cwd index.
  // Keep both: the original is needed when Codex recorded it before a rename or via a link.
  let canonical = cwd;
  if (process.platform === "win32") {
    try { canonical = realpathSync.native(cwd); } catch {}
  }
  const params = [...new Set([cwd, canonical].flatMap((path) => storedCwds(path)).flatMap((spelling) => {
    const drive = /^((?:\\\\\?\\)?)([A-Za-z])(:\\.*)$/s.exec(spelling);
    return drive ? [`${drive[1]}${drive[2]!.toUpperCase()}${drive[3]}`, `${drive[1]}${drive[2]!.toLowerCase()}${drive[3]}`] : [spelling];
  }))];
  return { where: `cwd IN (${params.map(() => "?").join(", ")})`, params };
}

/**
 * Whether the canonical `file` lies inside the canonical store `root`. Either may carry the
 * Windows `\\?\` prefix without the other (a prefixed CODEX_HOME, #587), or its drive letter in
 * another case: it is not another root. Past the drive letter the comparison is exact, as
 * `directoryKey` has it: a case-sensitive directory's `Sessions` is not `sessions`.
 */
export function rolloutInsideStore(root: string, file: string, paths: PlatformPath = nodePath): boolean {
  const key = (path: string) => directoryKey(paths.normalize(withoutVerbatimPrefix(path)));
  const base = key(root);
  const inside = base.endsWith(paths.sep) ? base : `${base}${paths.sep}`;
  const path = key(file);
  return path.length > inside.length && path.startsWith(inside);
}

export function storeRolloutPath(path: string, codexHome: string): string | null {
  try {
    const canonical = realpathSync(withoutVerbatimPrefix(path));
    if (!rolloutInsideStore(realpathSync(join(codexHome, "sessions")), canonical) || !canonical.endsWith(".jsonl")) return null;
    return statSync(canonical).isFile() ? canonical : null;
  } catch { return null; }
}

/**
 * Whether a thread row names a rollout Codex compressed (0.171's age-based worker, `rollout/compress`): its `.jsonl.zst`
 * inside the store, or the `.jsonl` it was made from, gone, with that `.zst` beside it (Codex updates the row later).
 * Codex makes a compressed rollout plain again before it appends to it, so no running Codex writes one: it is no pane's
 * conversation, and a folder's list of threads is not the less complete for it.
 */
export function compressedRollout(path: string, codexHome: string): boolean {
  try {
    const plain = withoutVerbatimPrefix(path).replace(/\.zst$/, "");
    if (!plain.endsWith(".jsonl") || existsSync(plain)) return false;
    // the row's own folder inside the store, and there a regular file Codex wrote (no link out of or into it) that
    // opens as a zstd frame
    const zst = join(realpathSync(nodePath.dirname(plain)), `${nodePath.basename(plain)}.zst`);
    if (!rolloutInsideStore(realpathSync(join(codexHome, "sessions")), zst) || !lstatSync(zst).isFile()) return false;
    const magic = Buffer.alloc(4);
    const fd = openSync(zst, "r");
    try { readSync(fd, magic, 0, 4, 0); } finally { closeSync(fd); }
    // Codex makes it plain again before it appends to it: a `.jsonl` back since the first look is a live rollout
    return magic.equals(ZSTD_MAGIC) && !existsSync(plain);
  } catch { return false; }
}
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** File access is constrained by canonical paths, including symlink targets. */
export function codexRolloutPath(path: string, codexHome: string): string | null {
  try {
    const canonical = storeRolloutPath(path, codexHome);
    if (canonical === null) return null;
    const header = rolloutMetaLine(canonical);
    // A child Codex can be in the foreground process group too. Its rollout
    // is not the conversation of the parent TUI.
    if (header === null || !interactiveCodexRollout(header.payload, nodePath.basename(canonical))) return null;
    return canonical;
  } catch (error) {
    // another file than the one the read is bound to: pending, not a file that is no rollout
    if (error instanceof ConversationReadPending) throw error;
    return null;
  }
}

/** A Windows Codex may hold its own rollout and its workers' rollouts together.
 * Every additional record must lead back to the one interactive thread by ID. */
export function primaryCodexRollout(paths: readonly string[], home: string): string | null {
  const parents = new Map<string, string>();
  let root: { id: string; path: string } | undefined;
  for (const path of paths) {
    const file = storeRolloutPath(path, home);
    if (!file) return null;
    const header = rolloutHeader(file), name = nodePath.basename(file);
    const id = ROLLOUT_NAME.exec(name)?.[1]?.toLowerCase();
    if (!id || typeof header?.id !== "string" || header.id.toLowerCase() !== id || root?.id === id || parents.has(id)) return null;
    if (interactiveCodexRollout(header, name)) {
      if (root) return null;
      root = { id, path };
    } else {
      const parent = header.parent_thread_id;
      if (header.thread_source !== "subagent" || typeof parent !== "string" || !UUID.test(parent)) return null;
      parents.set(id, parent.toLowerCase());
    }
  }
  if (!root) return null;
  for (const child of parents.keys()) {
    let id = child;
    for (let depth = 0; depth < parents.size && id !== root.id; depth++) {
      const parent = parents.get(id);
      if (!parent) return null;
      id = parent;
    }
    if (id !== root.id) return null;
  }
  return root.path;
}
