/**
 * Merging this PC's account state with a sibling state folder at start (T48), before anything is served, with
 * OVIS_ACCOUNT_OPENS_ALL on. Each file by its own rule, and none by time:
 * - `account-pc.json` is read with its sibling by `PcAccountState.takeSibling` (P12), not merged here.
 * - `account-removed.json` (P13): markers by (key, account) with the union of their removals by id (one id in both is
 *   one record, whose `over` is the union of its copies); Revokes and their unrevokes as a union by id.
 * - the enrollment barrier stands when either folder has one, and the held keys are a union (S13, T48).
 * - the signed records waiting to apply (`account-pending.json`) are a union by record id (T41).
 * A file that cannot be read in either folder is reported, and the PC fails closed (S19).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateState } from "../platform/private-state.ts";
import { inspectSavedServerId, relayIdentityPath } from "../relay/identity.ts";
import { ACCOUNT_MOVE_FILE, readMoveJournal } from "./account-move-journal.ts";
import { withFileLock } from "./pc-binding.ts";

const PENDING_FILE = "account-pending.json";

/** The union of waiting records by id (T41, T48), checked before either folder is written. */
function mergePending(active: string, sibling: string): unknown[] | null {
  const lists = [active, sibling].flatMap((dir) => {
    const path = join(dir, PENDING_FILE);
    if (!existsSync(path)) return [];
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!Array.isArray(value)) throw new Error(`${path} is not a list of waiting records`);
    return [value as unknown[]];
  });
  if (lists.length === 0) return null;
  const merged = new Map<string, unknown>();
  for (const record of lists.flat()) {
    if (typeof record !== "object" || record === null || !("kind" in record) || record.kind !== "remove") continue;
    const id = typeof record === "object" && record !== null && "id" in record && typeof record.id === "string" ? record.id : null;
    const key = id === null ? `json:${JSON.stringify(record)}` : `id:${id}`;
    if (id !== null && merged.has(key) && !Bun.deepEquals(merged.get(key), record, true)) {
      throw new TypeError(`${PENDING_FILE} contains conflicting records with the same id`);
    }
    merged.set(key, record);
  }
  return [...merged.values()];
}

/** Merges the account state of `sibling` into `active` and back; why it could not, or null. */
export function mergeAccountState(active: string, sibling: string): string | null {
  try {
    const pending = mergePending(active, sibling);
    const ownId = inspectSavedServerId(active);
    const otherId = inspectSavedServerId(sibling);
    if (ownId.kind === "unreadable") throw new Error(`${relayIdentityPath(active)} cannot be read (${ownId.reason})`);
    if (otherId.kind === "unreadable") throw new Error(`${relayIdentityPath(sibling)} cannot be read (${otherId.reason})`);
    if (ownId.kind === "id" && otherId.kind === "id" && ownId.id !== otherId.id) {
      throw new Error(`relay identities differ between ${active} and ${sibling}`);
    }
    const serverId = ownId.kind === "id" ? ownId.id : otherId.kind === "id" ? otherId.id : undefined;
    const movePaths = [join(active, ACCOUNT_MOVE_FILE), join(sibling, ACCOUNT_MOVE_FILE)].sort();
    const [a, b] = movePaths;
    if (serverId !== undefined && a !== undefined && b !== undefined && a !== b
      && (existsSync(a) || existsSync(b))) {
      withFileLock(a, () => withFileLock(b, () => {
        const one = readMoveJournal(a), other = readMoveJournal(b);
        // An unreadable intent is not account authority. Leave it intact for that server to
        // quarantine and report; never overwrite it with a sibling copy.
        if (typeof one === "string" || typeof other === "string") return;
        if (one !== null && other !== null && !Bun.deepEquals(one, other, true)) {
          throw new Error(`${ACCOUNT_MOVE_FILE} contains conflicting moves`);
        }
        if (one?.server_id === serverId && other === null) writePrivateState(b, one);
        if (other?.server_id === serverId && one === null) writePrivateState(a, other);
      }));
    }
    if (pending !== null) for (const dir of [active, sibling]) writePrivateState(join(dir, PENDING_FILE), pending);
    return null;
  } catch (error) {
    return `Cannot merge the account state of ${sibling} into ${active} (${error instanceof Error ? error.message : String(error)}): only this PC itself gets in until it is restored.`;
  }
}
