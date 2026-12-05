import { AccountSnapshotError, assembleSnapshot, parseSnapshotPage, SNAPSHOT_GONE, type AccountSnapshot, type AccountSnapshotPage } from "../../shared/account-snapshot.ts";

/** One page of the snapshot as the service sent it. */
export type PageAnswer = { readonly page: unknown } | { readonly snapshot_gone: true };

/** What a read is judged under: noted when it starts and asked again in the commit turn. */
export interface ReadScope {
  readonly account: string;
  readonly serverId: string;
  readonly binding: string;
  readonly gen: number;
}

export interface SnapshotPorts {
  scope(): ReadScope | null;
  lastVersion(): number | null;
  widen?(): Promise<boolean>;
  narrow?(snapshot: AccountSnapshot): void;
  commit(snapshot: AccountSnapshot): void;
  step2Off?(): void;
}

export class SnapshotWriteRefused extends Error {}

export type ReadRefusal = "unbound" | typeof SNAPSHOT_GONE | "mixed_snapshot" | "scope_mismatch" | "stale" | "malformed" | "incomplete" | "page_failed" | "scope_changed" | "generation_changed" | "commit_failed" | "unconfirmed";

export type ReadOutcome =
  | { readonly committed: true; readonly snapshot: string }
  | { readonly committed: false; readonly reason: ReadRefusal };

export const SNAPSHOT_MAX_PAGES = 20;

export async function readSnapshot(
  fetchPage: (cursor: { snapshot: string | null; page: number }) => Promise<PageAnswer>,
  ports: SnapshotPorts,
  maxPages = SNAPSHOT_MAX_PAGES,
): Promise<ReadOutcome> {
  const noted = ports.scope();
  const refused = (reason: ReadRefusal): ReadOutcome => ({ committed: false, reason });
  if (noted === null) return refused("unbound");

  const pages: AccountSnapshotPage[] = [];
  for (let index = 0; ; index++) {
    if (index === maxPages) return refused("incomplete");
    let answer: PageAnswer;
    try { answer = await fetchPage({ snapshot: pages[0]?.snapshot ?? null, page: index }); } catch { return refused("page_failed"); }
    if ("snapshot_gone" in answer) return refused(SNAPSHOT_GONE);
    let page: AccountSnapshotPage;
    try { page = parseSnapshotPage(answer.page); } catch (error) {
      if (error instanceof AccountSnapshotError) return refused("malformed");
      throw error;
    }
    if (page.account !== noted.account || page.server_id !== noted.serverId) return refused("scope_mismatch");
    const first = pages[0];
    if (first === undefined) {
      const last = ports.lastVersion();
      if (last !== null && page.version < last) return refused("stale");
    } else if (page.snapshot !== first.snapshot || page.version !== first.version || page.methods_version !== first.methods_version) {
      return refused("mixed_snapshot");
    }
    if (page.page !== index) return refused("malformed");
    // The service may still send old block/lift metadata. It neither grants nor revokes access.
    pages.push({ ...page, blocks: [], freezes: [], lifts: [] });
    if (page.last) break;
  }

  let snapshot: AccountSnapshot;
  try { snapshot = assembleSnapshot(pages, { account: noted.account, server_id: noted.serverId, lastApplied: ports.lastVersion() }); } catch (error) {
    if (error instanceof AccountSnapshotError) return refused("malformed");
    throw error;
  }

  if (ports.widen !== undefined && !await ports.widen()) {
    const still = ports.scope();
    if (still !== null && still.account === noted.account && still.serverId === noted.serverId && still.binding === noted.binding && still.gen === noted.gen) ports.narrow?.(snapshot);
    return refused("unconfirmed");
  }
  // the commit turn: nothing below awaits, so no denial can land between these checks and the write
  const now = ports.scope();
  if (now === null || now.account !== noted.account || now.serverId !== noted.serverId || now.binding !== noted.binding) return refused("scope_changed");
  if (now.gen !== noted.gen) return refused("generation_changed");
  const last = ports.lastVersion();
  if (last !== null && snapshot.version < last) return refused("stale");
  try { ports.commit(snapshot); } catch (error) {
    if (error instanceof SnapshotWriteRefused) return refused("commit_failed");
    throw error;
  }
  return { committed: true, snapshot: snapshot.snapshot };
}
