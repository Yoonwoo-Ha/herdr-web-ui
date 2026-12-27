import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { UsageReport } from "../../../../packages/protocol/protocol.ts";
import { badRequest, isJsonObject, jsonResponse } from "../../platform/http.ts";
import { OwnerGuardReleaseFailed, withOwnerGuard } from "../../platform/owner-guard.ts";
import { readStateDocument, setAsideDamaged, writeStateDocument } from "../../platform/state-document.ts";
import { legacyGrokPlaceKey, type UsageService } from "./usage.ts";

const EXCLUDED_MS = 1000;

export interface PartitionedUsageReport {
  readonly report: UsageReport;
  /** False when `usage-removed.json` could not be read, so removed accounts could not be filtered out. */
  readonly removedReadable: boolean;
}

/**
 * Accounts removed from Ovis, not signed out of their CLIs. Only public account keys are saved;
 * no credential home, keychain item or token is changed. Restore (POST) or a successful followed
 * sign-in of that account brings it back; token refreshes and server restarts do not.
 */
export class UsageAccountList {
  private readonly dir: string;
  private readonly path: string;
  private readonly shownPath: string;
  private excludedLately: { readonly at: number; readonly hidden: string; readonly keys: ReadonlySet<string> | null } | null = null;

  constructor(stateDir: string, private readonly usage: Pick<UsageService, "report"> & Partial<Pick<UsageService, "cachedReport" | "legacyAliases" | "stands" | "whose">>, private readonly changed: () => void = () => {}) {
    this.dir = stateDir;
    this.path = join(stateDir, "usage-removed.json");
    this.shownPath = join(stateDir, "usage-legacy-shown.json");
  }

  legacyAliases(): ReadonlyMap<string, string> {
    return this.usage.legacyAliases ? this.usage.legacyAliases() : new Map();
  }

  private hasCorruptBackup(): boolean {
    try {
      return readdirSync(this.dir).some((name) => name.startsWith("usage-removed.json.corrupt-"));
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private readWithStatus(): { keys: string[]; restored: string[]; reliable: boolean } {
    const document = readStateDocument(this.path);
    const corrupt = this.hasCorruptBackup();
    if (document.kind === "missing") return { keys: [], restored: [], reliable: !corrupt };
    if (document.kind === "json" && isJsonObject(document.value)) {
      const keys = document.value["accounts"];
      const restoredRaw = document.value["restored"];
      const validKeys = Array.isArray(keys) && keys.every((key): key is string => typeof key === "string" && key.length > 0);
      const validRestored = restoredRaw === undefined
        || (Array.isArray(restoredRaw) && restoredRaw.every((key): key is string => typeof key === "string" && key.length > 0));
      if (validKeys && validRestored) {
        // Keep the list unreliable while any quarantined corrupt backup remains on disk,
        // even after routine removals write a new usage-removed.json.
        return { keys, restored: restoredRaw ?? [], reliable: !corrupt };
      }
    }
    const aside = setAsideDamaged(this.path);
    console.error(`${this.path} is not a list of removed accounts; it was set aside as ${aside}, and every account is listed again`);
    return { keys: [], restored: [], reliable: false };
  }

  private read(): { keys: string[]; restored: string[] } {
    const { keys, restored } = this.readWithStatus();
    return { keys, restored };
  }

  /**
   * Whether an answer other than the usage list may name this account: only where GET /api/usage/shared would list it now,
   * so not with Plan limits off, nor one hidden, removed or not read yet. Every caller is held to that rule, this PC's own
   * browsers too. It reads no credential and asks no provider. The lists behind it are locked files and a chat asks often,
   * so they are read at most once a second; a change made here counts at once.
   */
  tells(key: string, settings: { readonly showUsage?: unknown; readonly usageHidden?: unknown }): boolean {
    if (settings.showUsage !== true || !this.usage.cachedReport?.().providers.some((account) => account.key === key)) return false;
    const hidden = JSON.stringify(settings.usageHidden ?? []);
    const now = performance.now();
    if (this.excludedLately === null || this.excludedLately.hidden !== hidden || now - this.excludedLately.at >= EXCLUDED_MS) {
      this.excludedLately = { at: now, hidden, keys: this.peerExcludedKeys(settings.usageHidden) };
    }
    return this.excludedLately.keys?.has(key) === false;
  }

  private change(next: (held: { keys: string[]; restored: string[] }) => { keys: string[]; restored: string[] }): void {
    let released: OwnerGuardReleaseFailed | null = null;
    try {
      withOwnerGuard(this.path, () => {
        const held = this.read();
        const updated = next(held);
        const sameKeys = updated.keys.length === held.keys.length && updated.keys.every((k, i) => k === held.keys[i]);
        const sameRestored = updated.restored.length === held.restored.length && updated.restored.every((k, i) => k === held.restored[i]);
        if (!sameKeys || !sameRestored) {
          const payload = updated.restored.length > 0 ? { accounts: updated.keys, restored: updated.restored } : { accounts: updated.keys };
          writeStateDocument(this.path, JSON.stringify(payload), false);
        }
      });
    } catch (error) {
      // a guard not let go cleanly may follow a list already written: what depends on the list still hears of it (#3426)
      if (!(error instanceof OwnerGuardReleaseFailed)) throw error;
      released = error;
    }
    this.excludedLately = null;
    // told also when nothing changed: a retried removal is how a save of what depends on it that failed is tried again
    this.changed();
    if (released !== null) throw released;
  }

  private readLegacyShownRaw(): string[] {
    const document = readStateDocument(this.shownPath);
    if (document.kind === "json" && isJsonObject(document.value)) {
      const keys = document.value["accounts"];
      if (Array.isArray(keys) && keys.every((key): key is string => typeof key === "string" && key.length > 0)) return keys;
    }
    return [];
  }

  /** Place keys explicitly un-hidden by the user even though a one-to-many legacy key remains in `usageHidden`. */
  legacyShown(): string[] {
    try { return withOwnerGuard(this.shownPath, () => this.readLegacyShownRaw()); }
    catch { return []; }
  }

  markLegacyShown(key: string): void {
    try {
      withOwnerGuard(this.shownPath, () => {
        const held = this.readLegacyShownRaw();
        if (!held.includes(key)) writeStateDocument(this.shownPath, JSON.stringify({ accounts: [...held, key] }), false);
      });
    } catch { /* fail closed: legacy key still covers it */ }
  }

  clearLegacyShown(key: string): void {
    try {
      withOwnerGuard(this.shownPath, () => {
        const held = this.readLegacyShownRaw();
        const next = held.filter((item) => item !== key);
        if (next.length !== held.length) writeStateDocument(this.shownPath, JSON.stringify({ accounts: next }), false);
      });
    } catch { /* ignore */ }
  }

  removed(): string[] {
    return withOwnerGuard(this.path, () => this.read().keys);
  }

  /** Place keys explicitly restored from a one-to-many legacy removal entry (e.g. `codex:<workspace>`). */
  removedRestored(): string[] {
    return withOwnerGuard(this.path, () => this.read().restored);
  }

  restore(key: string): void {
    const alias = this.legacyAliases().get(key);
    const isOneToOneGrok = alias !== undefined && legacyGrokPlaceKey(alias) === key;
    const placeMatch = /^(codex|opencode)@[0-9a-f]{12}$/.exec(key);
    this.change(({ keys, restored }) => {
      const nextKeys = keys.filter((account) => account !== key && legacyGrokPlaceKey(account) !== key);
      // For one-to-many legacy keys (e.g. `codex:<workspace>`, `opencode:<org>`), keep the legacy entry so
      // sibling and future credential homes remain excluded, and record an explicit per-place restore exception.
      // If called on a cold server before discovery populated `legacyAliases`, detect a matching provider legacy cover.
      const coldLegacyCover = alias === undefined && placeMatch !== null
        && nextKeys.some((account) => account.startsWith(`${placeMatch[1]}:`) && !account.startsWith(`${placeMatch[1]}:cliproxy:`));
      const coveredByLegacy = (alias !== undefined && !isOneToOneGrok && nextKeys.includes(alias)) || coldLegacyCover;
      const nextRestored = coveredByLegacy
        ? (restored.includes(key) ? restored : [...restored, key])
        : restored.filter((account) => account !== key);
      return { keys: nextKeys, restored: nextRestored };
    });
  }

  async reportWithStatus(refresh = false): Promise<PartitionedUsageReport> {
    return this.partitionWithStatus(await this.usage.report(refresh));
  }

  async report(refresh = false): Promise<UsageReport> {
    return (await this.reportWithStatus(refresh)).report;
  }

  /**
   * Returns keys no other PC is told of (removed + hidden, with legacy Grok and Codex expansion),
   * or `null` when the removal list cannot be read reliably (I/O error or quarantined corrupt backup present).
   */
  peerExcludedKeys(hidden?: unknown): ReadonlySet<string> | null {
    let status: { keys: string[]; restored: string[]; reliable: boolean };
    try { status = withOwnerGuard(this.path, () => this.readWithStatus()); }
    catch { return null; }
    if (!status.reliable) return null;
    const removedSet = new Set(status.keys);
    const restoredSet = new Set(status.restored);
    const hiddenSet = new Set(Array.isArray(hidden) ? hidden.filter((key): key is string => typeof key === "string") : []);
    const shownSet = new Set(this.legacyShown());
    const excluded = new Set<string>();
    const addDirect = (key: string) => {
      excluded.add(key);
      const legacyGrok = legacyGrokPlaceKey(key);
      if (legacyGrok !== null) excluded.add(legacyGrok);
    };
    for (const key of removedSet) addDirect(key);
    for (const key of hiddenSet) addDirect(key);
    for (const [placeKey, alias] of this.legacyAliases()) {
      const removedByLegacy = removedSet.has(alias) && !restoredSet.has(placeKey);
      const hiddenByLegacy = hiddenSet.has(alias) && !shownSet.has(placeKey);
      if (removedByLegacy || hiddenByLegacy) excluded.add(placeKey);
    }
    return excluded;
  }

  private partitionWithStatus(report: UsageReport): PartitionedUsageReport {
    let status: { keys: string[]; restored: string[]; reliable: boolean };
    // under the guard too: a damaged file is set aside only while no other server can have replaced it
    try { status = withOwnerGuard(this.path, () => this.readWithStatus()); }
    catch (error) {
      console.warn("Could not read the removed accounts list", error instanceof Error ? error.message : String(error));
      return { report, removedReadable: false };
    }
    const removed = new Set<string>(status.keys);
    const restored = new Set<string>(status.restored);
    for (const key of status.keys) {
      const legacy = legacyGrokPlaceKey(key);
      if (legacy !== null) removed.add(legacy);
    }
    const aliases = this.legacyAliases();
    const isRemoved = (key: string): boolean => {
      if (removed.has(key)) return true;
      if (restored.has(key)) return false;
      const alias = aliases.get(key);
      return alias !== undefined && removed.has(alias);
    };
    const listed = report.providers.filter((account) => !isRemoved(account.key)).map((account) => {
      const whose = this.usage.whose?.(account.key);
      return whose === undefined ? account : { ...account, whose };
    });
    const hidden = report.providers.filter((account) => isRemoved(account.key));
    return {
      report: { ...report, providers: listed, ...(hidden.length > 0 ? { removed: hidden } : {}) },
      removedReadable: status.reliable,
    };
  }

  /** DELETE removes a listed account from Ovis; POST restores a removed one. */
  async handle(request: Request): Promise<Response> {
    if (request.method !== "DELETE" && request.method !== "POST") {
      return jsonResponse({ error: { code: "method_not_allowed", message: "Use DELETE or POST /api/usage/accounts" } }, 405, { allow: "DELETE, POST" });
    }
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || Object.keys(body).some((name) => name !== "account" && name !== "shown") || typeof body["account"] !== "string" || body["account"].length === 0
      || (body["shown"] !== undefined && typeof body["shown"] !== "string")) {
      return badRequest("invalid_account", "Name one listed account");
    }
    const key = body["account"];
    if (request.method === "POST") {
      this.restore(key);
      return new Response(null, { status: 204 });
    }
    const shown = body["shown"], confirmed = shown !== undefined;
    if (confirmed) await this.usage.stands?.(key);
    const listed = (await this.usage.report()).providers.some((account) => account.key === key);
    if (!listed) return jsonResponse({ error: { code: "account_not_found", message: "This PC no longer lists that account" } }, 404);
    // the report may have taken its time: looked at once more, with nothing to wait for between that and the write
    if (confirmed && (await this.usage.stands?.(key, true) === false || this.usage.whose?.(key) !== shown)) {
      return jsonResponse({ error: { code: "account_changed", message: "Another account is signed in there now, and was not removed" } }, 409);
    }
    this.change(({ keys, restored }) => ({
      keys: keys.includes(key) ? keys : [...keys, key],
      restored: restored.filter((account) => account !== key),
    }));
    return new Response(null, { status: 204 });
  }
}
