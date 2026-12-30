/**
 * Where each sign-in lives and which endpoint states its limits follows OpenUsage
 * (github.com/robinebers/openusage, MIT, at 2d2eabe).
 *
 * Read only, on purpose: an OAuth token is never refreshed here. Claude, Codex, Cursor and Grok
 * rotate refresh tokens, so a refresh the CLI did not make logs the CLI out. An expired token is
 * reported as `expired` instead; the CLI refreshes its own file the next time it runs.
 * Antigravity's limits come from its own CLI's `/usage` alone: its sign-in is never read (its terms allow no other use).
 *
 * A sign-in another tool on this PC holds is never read at all. Where that tool keeps its own record of the limits
 * it read, the record is listed instead, named as that tool's (usage-recorded.ts).
 *
 * Nothing runs in the background: a provider is asked only when a client asks this server, at
 * most every FRESH_MS unless the client forces it, which is still limited to one ask per
 * MIN_REFRESH_MS. A provider that answered 429 is not asked again before it said to.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { STALE_MS } from "../../agents/claude/statusline.ts";
import { installStatusline, removeStatusline, StatuslineInstallError, statuslineInstallState, type StatuslineInstallState } from "../../agents/claude/statusline-install.ts";
import type { ProviderUsage, UsageCredits, UsageFailure, UsageProblem, UsageProviderId, UsageReport, UsageResets, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { knownUsageProviders } from "../../../../packages/protocol/usage.ts";
import { jsonResponse } from "../../platform/http.ts";
import { kimiUsage } from "./usage-kimi.ts";
import { recordedUsages, type RecordedReading, type RecordedSource, type RecordedUsage } from "./usage-recorded.ts";
import { FRESH_MS, keychainOrFile, type UsageContext, type Account, type SignIn, type Found, type CredentialHome, type Reading, type UsageProvider, UsageFailed, UsageHttpError, readText } from "./usage-read.ts";
import { claude, claudeAccount, claudeHome, claudeSignIn } from "./usage-claude.ts";
import { codex, codexSignIn } from "./usage-codex.ts";
import { cursor } from "./usage-cursor.ts";
import { copilot } from "./usage-copilot.ts";
import { grok } from "./usage-grok.ts";
import { antigravity, antigravityUsesApiKey } from "./usage-antigravity.ts";
import { opencode } from "./usage-opencode.ts";
import { devin } from "./usage-devin.ts";
import { systemUsageContext } from "./usage-system.ts";

export const MIN_REFRESH_MS = 30_000;
/** after a failure or an expired sign-in: soon enough to pick up the CLI's next refresh */
export const RETRY_MS = 60_000;

/** What a failed read ran into, as the meter names it; null when it is none of those (an HTTP status other than 5xx). */
export function failureOf(error: unknown): UsageFailure | null {
  if (error instanceof UsageFailed) return error.failure;
  return error instanceof UsageHttpError && error.status >= 500 ? "upstream" : null;
}

const extras = (from: { resets?: UsageResets | null; credits?: UsageCredits | null }): { resets?: UsageResets; credits?: UsageCredits } =>
  ({ ...(from.resets ? { resets: from.resets } : {}), ...(from.credits ? { credits: from.credits } : {}) });

export const USAGE_PROVIDERS: readonly UsageProvider[] = [claude, codex, cursor, copilot, grok, antigravity, opencode, devin, kimiUsage];

interface Entry {
  usage: ProviderUsage | null;
  readAt: number;
  nextAt: number;
  holder: string;
  /** when the endpoint was last asked for this account: beside a status line that stands in, once per STALE_MS (#4908) */
  askedAt: number | null;
  /** pre-upgrade key (e.g. `grok:default` or `codex:<workspace>`) for a now place-keyed local-only credential */
  legacyKey?: string;
  /** the sign-in says which person it is, so that a renewed token is told from another sign-in at the same place */
  person?: boolean;
  /** opaque cross-source identity hash (email + Codex workspace) used to match duplicates in the same report */
  sameAccount?: string;
  gone?: true;
}

interface Search {
  readAt: number;
  nextAt: number;
  sources: string[];
}

export class UsageService {
  /**
   * A local CLI login of `provider` ended: look its sign-ins up again and read them anew, preserving account
   * rate-limit backoffs. Only that provider, and not its hidden accounts while their place still holds them:
   * their credentials stay unread (#3333).
   */
  invalidate(provider: UsageProviderId): void {
    this.searches.delete(provider);
    this.providers.find((each) => each.id === provider)?.forget?.(this.ctx);
    // the hidden list as it is now: hiding an account starts no report, so the last report's may not name it yet
    const skipped = expandSkipped(this.skipped());
    for (const [source, entry] of this.entries) {
      if (source.startsWith(`${provider}|`) && !(entry.usage && skipped.has(entry.usage.key))) this.entries.delete(source);
    }
    for (const key of this.refusals.keys()) {
      if (key.startsWith(`${provider}:`) || key.startsWith(`${provider}#`)) this.refusals.delete(key);
    }
  }
  statusline(): StatuslineInstallState {
    return statuslineInstallState(this.statuslineOptions());
  }

  setStatusline(enabled: boolean): StatuslineInstallState {
    try {
      if (enabled) installStatusline(this.statuslineOptions());
      else removeStatusline(this.statuslineOptions());
    } finally {
      this.invalidate("claude");
    }
    return this.statusline();
  }

  private switchesConfigOf(source: string): boolean {
    const configured = this.ctx.env["CLAUDE_CONFIG_DIR"]?.trim();
    const defaultDir = join(this.ctx.home, ".claude");
    return resolve(source === "default" ? defaultDir : source) === resolve(configured || defaultDir);
  }

  private statuslineOptions() {
    return { home: this.ctx.home, configDir: this.ctx.env["CLAUDE_CONFIG_DIR"] };
  }
  private readonly searches = new Map<UsageProviderId, Search>();
  private readonly entries = new Map<string, Entry>();
  private readonly backoffs = new Map<string, number>();
  /** When a 403 refusal to a non-expired token fell back to a local status line, wait STALE_MS before auto-reprobing. */
  private readonly refusals = new Map<string, number>();
  private pending: Promise<UsageReport> | null = null;
  private pendingRefresh = false;
  private readonly records = new Map<RecordedSource, { readAt: number; readings: RecordedReading[] }>();
  private skipped: () => ReadonlySet<string> = () => new Set();
  private legacyExempt: () => ReadonlySet<string> = () => new Set();
  private lastSkipped: ReadonlySet<string> = new Set();
  private lastExempt: ReadonlySet<string> = new Set();
  /** Maps discovered place-keyed local-only keys (`grok@<hash>`, `codex@<hash>`) to their pre-upgrade `id:legacy` keys. */
  private readonly aliases = new Map<string, string>();
  /**
   * The hidden accounts whose kept reading was evicted (#3391), by key: their provider, whose sign-in held them
   * (holderOf) and their name. Only the reading goes: a sign-in that names no account is known as hidden again by its
   * holder, so it is never read to learn whose it is. Kept only while the hidden list names the key, so it is bounded
   * by that list and holds no numbers.
   */
  private dropped = new Map<string, { provider: UsageProviderId; holder: string; account: string | null }>();

  constructor(private readonly ctx: UsageContext = systemUsageContext(), private readonly providers: readonly UsageProvider[] = USAGE_PROVIDERS,
    private readonly additional: (refresh: boolean, skipped: ReadonlySet<string>) => Promise<readonly ProviderUsage[]> = async () => []) {}

  report(refresh = false): Promise<UsageReport> {
    if (this.pending && (!refresh || this.pendingRefresh)) return this.pending;
    const pass: Promise<UsageReport> = (this.pending ?? Promise.resolve())
      .then(() => this.collect(refresh))
      .finally(() => { if (this.pending === pass) { this.pending = null; this.pendingRefresh = false; } });
    this.pending = pass;
    this.pendingRefresh = refresh;
    return pass;
  }

  /**
   * Synchronous snapshot of readings already held in memory, without discovering credentials or
   * contacting any provider.
   */
  cachedReport(): UsageReport {
    const now = this.ctx.now();
    const byKey = new Map<string, ProviderUsage>();
    for (const provider of this.providers) {
      for (const source of this.searches.get(provider.id)?.sources ?? []) {
        const usage = this.entries.get(source)?.usage ?? null;
        if (!usage) continue;
        const held = byKey.get(usage.key);
        if (!held || (held.problem !== null && usage.problem === null)) byKey.set(usage.key, usage);
      }
    }
    return { server_time: new Date(now).toISOString(), providers: [...byKey.values()] };
  }

  /**
   * A provider whose every listed account is among `keys` is not searched again: hiding or removing an
   * account must stop reading its credentials, not only showing them (#3333). Its last numbers stay, so it
   * can be shown or restored. An account without the plan is never listed, so it cannot hold a provider
   * back; a provider not searched yet is searched once, whatever `keys` names, so a new account is still found.
   */
  skipAccounts(keys: () => ReadonlySet<string>, legacyExempt?: () => ReadonlySet<string>): void {
    this.skipped = keys;
    this.legacyExempt = legacyExempt ?? (() => new Set());
  }

  /**
   * Whether the place an account is listed by (accountKey) still holds the sign-in it was read from, as its files say: no
   * provider is asked. One that holds another, or none, by now is forgotten, so that the next report says how it is. True
   * for an account listed by its own id, which names the same one wherever it is signed in. `justRead`: a report was made
   * since it was last asked.
   */
  async stands(key: string, justRead = false): Promise<boolean> {
    // a report that began before may still write down what it found then
    while (this.pending) await this.pending.catch(() => undefined);
    const [source, entry] = [...this.entries].find(([, held]) => held.usage?.key === key && key.startsWith(`${held.usage.id}@`)) ?? [];
    const provider = this.providers.find(({ id }) => id === entry?.usage?.id);
    if (source === undefined || !entry || !provider) return true;
    // its CLI alone knows whose sign-in it holds (usage-antigravity.ts): the next report asks it again
    if (provider.forget) { if (!justRead) this.invalidate(provider.id); return true; }
    let found: Found[];
    try { found = await provider.signIns(this.ctx); } catch { return true; }
    const now = found.find((signIn) => `${provider.id}|${signIn.source}` === source);
    // a locked keychain says nothing of another account (collect), and one that stays locked must not keep its row for good
    if (now && "locked" in now) return true;
    // the workspace stands beside the token in Codex's file, so that one token can be there for another one; and a token
    // that was only renewed is told by who it is, as others sign in to the same workspace: where nothing says that, it is another one
    const place = now ? legacyKeyOf(provider.id, now) : null;
    if (now && holderOf(now) === entry.holder && (place === null || place === entry.legacyKey)) return true;
    if (entry.person && now?.account?.person && now.account.label === entry.usage?.account && place === entry.legacyKey) return true;
    this.searches.delete(provider.id);
    this.entries.delete(source);
    return false;
  }

  private readonly secret = randomBytes(32);
  /**
   * Whose sign-in was read last at the place of `key` (ProviderUsage.whose): the person and the workspace, or the token
   * where nothing says which person it is; only this server can tell either from it. Undefined for an account listed by its own id.
   */
  whose(key: string): string | undefined {
    const entry = [...this.entries.values()].find((held) => held.usage?.key === key && key.startsWith(`${held.usage.id}@`));
    return entry && createHmac("sha256", this.secret).update(JSON.stringify([entry.person ? "person" : "token", entry.person ? entry.usage?.account : entry.holder, entry.legacyKey])).digest("hex").slice(0, 16);
  }

  /** Maps discovered place-keyed local-only keys (`grok@<hash>`, `codex@<hash>`, `opencode@<hash>`) to their legacy pre-upgrade keys. */
  legacyAliases(): ReadonlyMap<string, string> { return this.aliases; }

  private isSkippedKey(key: string, legacyKey: string | undefined, skipped: ReadonlySet<string>, exempt: ReadonlySet<string>): boolean {
    if (skipped.has(key)) return true;
    return legacyKey !== undefined && !exempt.has(key) && skipped.has(legacyKey);
  }

  private isSkippedEntry(usage: ProviderUsage | null, legacyKey: string | undefined, skipped: ReadonlySet<string>, exempt: ReadonlySet<string>): boolean {
    if (usage === null) return false;
    return this.isSkippedKey(usage.key, legacyKey, skipped, exempt);
  }

  private async collect(refresh: boolean): Promise<UsageReport> {
    const now = this.ctx.now();
    // The configured mode must win over a fresh or hidden OAuth reading, not only over discovery.
    const apiKey = this.providers.some((provider) => provider.id === "antigravity") && await antigravityUsesApiKey(this.ctx);
    if (apiKey) this.invalidate("antigravity");
    const providers = apiKey ? this.providers.filter((provider) => provider.id !== "antigravity") : this.providers;
    const skipped = expandSkipped(this.skipped());
    const exempt = new Set(this.legacyExempt());
    // an account shown again is looked up and read anew now, its provider's last search no longer standing for it;
    // the provider's other accounts keep their readings, so one still hidden is not read for it
    const shownAgain = new Set([...this.lastSkipped].filter((key) => !skipped.has(key)));
    for (const [source, entry] of this.entries) {
      if (entry.usage === null) continue;
      const wasSkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt);
      const nowSkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, skipped, exempt);
      if (wasSkipped && !nowSkipped) {
        this.searches.delete(entry.usage.id);
        this.entries.delete(source);
      }
    }
    // one whose kept reading was dropped (#3391) is known by its key alone, never by a prefix: a Hub account's key
    // starts with its provider's id too, and must not send a fully hidden provider to its credentials
    for (const [key, { provider }] of this.dropped) {
      const legacy = this.aliases.get(key);
      const nowSkipped = this.isSkippedKey(key, legacy, skipped, exempt);
      if (shownAgain.has(key) || !nowSkipped) this.searches.delete(provider);
      if (!nowSkipped) this.dropped.delete(key);
    }
    this.lastSkipped = skipped;
    this.lastExempt = exempt;
    const usages = await Promise.all(providers.map(async (provider) => {
      const entries = (this.searches.get(provider.id)?.sources ?? []).flatMap((source) => {
        const entry = this.entries.get(source);
        return entry?.usage ? [entry] : [];
      });
      return entries.length > 0 && entries.every((entry) => this.isSkippedEntry(entry.usage, entry.legacyKey, skipped, exempt))
        ? entries.map((entry) => entry.usage!)
        : this.collectProvider(provider, now, refresh);
    }));
    const byKey = new Map<string, ProviderUsage>();
    for (const usage of usages.flat()) {
      const held = byKey.get(usage.key);
      if (!held || (held.problem !== null && usage.problem === null)) byKey.set(usage.key, usage);
    }
    const localTags = new Map<string, string>();
    for (const provider of providers) {
      for (const source of this.searches.get(provider.id)?.sources ?? []) {
        const entry = this.entries.get(source);
        if (entry?.usage && entry.sameAccount && !localTags.has(entry.usage.key)) localTags.set(entry.usage.key, entry.sameAccount);
      }
    }
    // No sign-in is read for a record, so a hidden account's is read as well
    for (const record of providers.flatMap((provider) => recordedUsages(provider.id, provider.recorded ?? [], this.ctx, (source) => this.recordOf(source, now)))) {
      const own = byKey.get(record.key);
      if (!own) {
        byKey.set(record.key, record);
        const tag = sameAccountTag(record.id, record.account, null);
        if (tag) localTags.set(record.key, tag);
      } else if (!ownStands(own, record, now)) byKey.set(record.key, standingIn(own, record));
    }
    const unnamed = new Map<UsageProviderId, ProviderUsage[]>();
    for (const usage of byKey.values()) if (usage.account === null) unnamed.set(usage.id, [...unnamed.get(usage.id) ?? [], usage]);
    for (const group of unnamed.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => a.key.localeCompare(b.key)).forEach((usage, i) => byKey.set(usage.key, { ...usage, account: `#${i + 1}` }));
    }
    const additional = await this.additional(refresh, skipped);
    const raw = [...byKey.values(), ...additional];
    const tagFor = (row: ProviderUsage): string | null => localTags.get(row.key) ?? row.same_account ?? null;
    const counts = new Map<string, number>();
    for (const row of raw) {
      const tag = tagFor(row);
      if (tag !== null) counts.set(`${row.id}:${tag}`, (counts.get(`${row.id}:${tag}`) ?? 0) + 1);
    }
    const tagged = raw.map((row): ProviderUsage => {
      const tag = tagFor(row);
      if (tag !== null && (counts.get(`${row.id}:${tag}`) ?? 0) >= 2) {
        return row.same_account === tag ? row : { ...row, same_account: tag };
      }
      if (row.same_account !== undefined) {
        const { same_account: _dropped, ...rest } = row;
        return rest;
      }
      return row;
    });
    return { server_time: new Date(this.ctx.now()).toISOString(), providers: tagged };
  }

  private recordOf(source: RecordedSource, now: number): RecordedReading[] {
    const kept = this.records.get(source);
    if (kept && now - kept.readAt < MIN_REFRESH_MS) return kept.readings;
    const readings = source.read(this.ctx);
    this.records.set(source, { readAt: now, readings });
    return readings;
  }

  private async collectProvider(provider: UsageProvider, now: number, refresh: boolean): Promise<ProviderUsage[]> {
    const search = this.searches.get(provider.id);
    const forced = refresh && search !== undefined && now - search.readAt >= MIN_REFRESH_MS;
    const usages = (sources: readonly string[]) => sources.map((source) => this.entries.get(source)?.usage ?? null).filter((usage): usage is ProviderUsage => usage !== null);
    if (search && now < search.nextAt && !forced) return usages(search.sources);

    let found: Found[];
    let searched = true;
    try { found = await provider.signIns(this.ctx); } catch { found = []; searched = false; }
    const tokens = new Set<string>();
    found = found.filter((signIn) => "locked" in signIn || (!tokens.has(signIn.token) && Boolean(tokens.add(signIn.token))));
    // a hidden account its sign-in names keeps its last reading wherever it is found now, so its credentials are not used (#3333)
    const keptFor = (signIn: Found): Entry | undefined => {
      const ours = (source: string) => source.startsWith(`${provider.id}|`);
      // one that names no shared account is the hidden one whose sign-in it holds, wherever that reading is kept, so the
      // order sign-ins are judged in cannot read it before its old place lets the reading go
      if (!signIn.account || signIn.account.localOnly) {
        if ("locked" in signIn) return undefined;
        const holder = holderOf(signIn);
        return [...this.entries].find(([source, entry]) => ours(source) && entry.holder === holder && this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt))?.[1];
      }
      const key = accountKey(provider.id, signIn.account, signIn.source);
      if (!this.lastSkipped.has(key)) return undefined;
      return [...this.entries].find(([source, entry]) => ours(source) && entry.usage?.key === key)?.[1];
    };
    // which hidden account a sign-in is, from the hidden list alone, never from whether a reading of it is kept: the key
    // it names, a legacy pre-upgrade key for a now place-keyed local-only credential, or the holder of an evicted reading
    const hiddenAs = (signIn: Found): { key: string; account: string | null; legacyKey?: string } | undefined => {
      if ("locked" in signIn) return undefined;
      const own = accountKey(provider.id, signIn.account, signIn.source);
      const legacy = legacyKeyOf(provider.id, signIn);
      if (legacy !== null && own !== legacy) this.aliases.set(own, legacy);
      if (signIn.account && !signIn.account.localOnly) {
        if (this.lastSkipped.has(own)) return { key: own, account: signIn.account.label };
      } else if (legacy !== null && this.isSkippedKey(own, legacy, this.lastSkipped, this.lastExempt)) {
        return { key: own, account: signIn.account?.label ?? null, legacyKey: legacy };
      }
      const holder = holderOf(signIn);
      const evicted = [...this.dropped].find(([, drop]) => drop.provider === provider.id && drop.holder === holder);
      return evicted === undefined ? undefined : { key: evicted[0], account: evicted[1].account };
    };
    const read = await Promise.all(found.map(async (signIn): Promise<[string, Entry]> => {
      const source = `${provider.id}|${signIn.source}`;
      const legacy = legacyKeyOf(provider.id, signIn);
      const ownPlace = accountKey(provider.id, signIn.account, signIn.source);
      if (legacy !== null && ownPlace !== legacy) this.aliases.set(ownPlace, legacy);
      const kept = keptFor(signIn);
      if (kept) return [source, { usage: kept.usage, readAt: kept.readAt, nextAt: kept.nextAt, holder: kept.holder, askedAt: kept.askedAt, ...(kept.legacyKey ? { legacyKey: kept.legacyKey } : {}), ...(kept.sameAccount ? { sameAccount: kept.sameAccount } : {}) }];
      const entry = this.entries.get(source);
      // Reuse a reading only for the same holder, including during its Retry-After.
      // Hidden or removed accounts keep their last reading without using their credentials (#3333).
      const hidden = this.isSkippedEntry(entry?.usage ?? null, entry?.legacyKey ?? legacy ?? undefined, this.lastSkipped, this.lastExempt);
      const locked = "locked" in signIn;
      const sameHolder = entry !== undefined && entry.holder === holderOf(signIn);
      // A temporarily locked keychain is an unreadable credential, not a confirmed replacement: keep the prior
      // account identity, numbers, and holder unless the place explicitly names a different account.
      const lockedSamePlace = locked && entry !== undefined && (!signIn.account || entry.usage?.key === ownPlace);
      const current = (sameHolder || (lockedSamePlace && hidden)) &&
        // a forced refresh reads a rate-limited one again too: its backoff keeps the endpoint unasked, and a status-line
        // reading that came meanwhile can stand in
        (hidden || (now < entry.nextAt && !forced));
      if (current) return [source, { usage: entry.usage, readAt: entry.readAt, nextAt: entry.nextAt, holder: entry.holder, askedAt: entry.askedAt, ...(entry.legacyKey ? { legacyKey: entry.legacyKey } : {}), ...(entry.sameAccount ? { sameAccount: entry.sameAccount } : {}) }];
      if (hidden && entry?.usage) this.dropped.set(entry.usage.key, { provider: provider.id, holder: entry.holder, account: entry.usage.account });
      // a hidden account with no reading kept (evicted, or never read by this server) is listed unread, never read
      const as = hiddenAs(signIn);
      if (as !== undefined) {
        const sameAccount = sameAccountTag(provider.id, as.account, "locked" in signIn ? null : signIn.chatgptAccount ?? null);
        return [source, { usage: { id: provider.id, key: as.key, account: as.account, plan: "locked" in signIn ? null : signIn.plan ?? null, windows: [], problem: null, checked_at: null }, readAt: now, nextAt: now, holder: holderOf(signIn), askedAt: null, ...(as.legacyKey ? { legacyKey: as.legacyKey } : {}), ...(sameAccount ? { sameAccount } : {}) }];
      }
      // Drop prior identity and numbers when the credential holder changed (e.g. a different token in an unnamed home like Kimi),
      // while preserving prior identity, reading, and holder across a temporarily locked keychain.
      const reuseEntry = !hidden && (sameHolder || lockedSamePlace);
      const next = await this.read(provider, signIn, reuseEntry ? entry.usage : null, reuseEntry ? entry.askedAt : null, now, forced, lockedSamePlace ? entry.holder : undefined, lockedSamePlace ? entry.sameAccount : undefined);
      const nextLegacy = legacy ?? (next.usage ? this.aliases.get(next.usage.key) : undefined) ?? (lockedSamePlace ? entry?.legacyKey : undefined);
      return [source, nextLegacy !== undefined ? { ...next, legacyKey: nextLegacy } : next];
    }));
    // only a search that completed drops the places it did not find, a hidden one kept past invalidate (no search) included;
    // a hidden account it did not name (gone, or a lookup that failed) keeps one reading for one such search, so it is not
    // read when found again soon after; one still not named by the search after that is dropped, so gone accounts do not
    // pile up (#3391), and is read again only as a first sighting is
    if (searched) {
      const named = new Set(read.flatMap(([, entry]) => entry.usage ? [entry.usage.key] : []));
      for (const [source, entry] of this.entries) {
        if (!source.startsWith(`${provider.id}|`) || read.some(([found]) => found === source)) continue;
        const key = entry.usage?.key;
        const entrySkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt);
        if (key !== undefined && entrySkipped && !named.has(key) && entry.gone !== true) {
          named.add(key);
          entry.gone = true;
          continue;
        }
        if (key !== undefined && entrySkipped && !named.has(key)) this.dropped.set(key, { provider: provider.id, holder: entry.holder, account: entry.usage?.account ?? null });
        this.entries.delete(source);
      }
      for (const key of named) this.dropped.delete(key);
    }
    read.forEach(([source, entry], i) => {
      const signIn = found[i]!;
      // what the CLI alone knows comes with its reading; a locked keychain leaves it as it was
      entry.person = provider.forget ? entry.usage?.account != null : "locked" in signIn ? this.entries.get(source)?.person === true : signIn.account?.person === true;
      this.entries.set(source, entry);
    });
    const sources = read.map(([source]) => source);
    const timed = read.filter(([, entry]) => !this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt));
    this.searches.set(provider.id, { readAt: now, nextAt: Math.min(now + FRESH_MS, ...timed.map(([, entry]) => entry.nextAt)), sources });
    return usages(sources);
  }

  private async read(provider: UsageProvider, found: Found, previous: ProviderUsage | null, previousAskedAt: number | null, now: number, forced = false, lockedHolder?: string, lockedSameAccount?: string): Promise<Entry> {
    // an account is known by its id; one the sign-in does not name, by where it was found (hashed:
    // the key reaches the browser, the credential's path must not)
    const identity = (account: Account | null | undefined) => {
      const known = account ?? found.account ?? null;
      const key = accountKey(provider.id, known, found.source);
      if (known?.legacyId) this.aliases.set(key, `${provider.id}:${known.legacyId}`);
      return { key, account: known?.label ?? null };
    };
    // the last numbers stay, named by what went wrong since - unless the place now holds another
    // account's sign-in: those numbers and that name were someone else's
    const kept = previous !== null && (!found.account || previous.key === identity(null).key) ? previous : null;
    let askedAt = kept ? previousAskedAt : null;
    const settle = (usage: ProviderUsage | null, wait: number): Entry => {
      const sameAccount = sameAccountTag(provider.id, usage?.account ?? found.account?.label, "locked" in found ? null : found.chatgptAccount ?? null) ?? lockedSameAccount;
      return { usage, readAt: now, nextAt: now + wait, holder: lockedHolder ?? holderOf(found), askedAt, ...(sameAccount ? { sameAccount } : {}) };
    };
    const keep = (problem: UsageProblem, plan: string | null, wait: number, more: Pick<ProviderUsage, "failure" | "statusline_offer"> = {}) => settle({
      id: provider.id, ...(kept ? { key: kept.key, account: kept.account } : identity(null)),
      plan: kept?.plan ?? plan, windows: kept?.windows ?? [], ...extras(kept ?? {}), problem, ...more, checked_at: kept?.checked_at ?? null,
    }, wait);
    if ("locked" in found) return keep("locked", null, FRESH_MS);
    const signIn: SignIn = found;
    const local = provider.readLocal?.(this.ctx, signIn) ?? null;
    const localAt = local?.checkedAt ?? now;
    const keptAt = kept?.checked_at ? Date.parse(kept.checked_at) : NaN;
    const windowObservedAt = (window: UsageWindow, parentAt: number): number => {
      const own = window.checked_at ? Date.parse(window.checked_at) : NaN;
      return Number.isFinite(own) ? own : parentAt;
    };
    const fromLocal = (reading: Reading, endpoint: { windows: readonly UsageWindow[]; resets?: UsageResets | null; credits?: UsageCredits | null; checked_at?: string | null } | null = kept): Entry => {
      const readingAt = reading.checkedAt ?? now;
      const endpointAt = endpoint?.checked_at ? Date.parse(endpoint.checked_at) : NaN;
      // what the status line is not handed (a model's own week, extra usage) is as the endpoint last gave it;
      // keep an older endpoint window's own observation time when the status line is newer
      const named = (window: UsageWindow) => reading.windows.some((own) => own.kind === window.kind && own.scope === window.scope);
      const others = (endpoint?.windows ?? [])
        .filter((window) => !named(window) && (window.resets_at === null || Date.parse(window.resets_at) > now))
        .map((window): UsageWindow => {
          if (window.checked_at !== undefined) return window;
          return Number.isFinite(endpointAt) && endpointAt < readingAt
            ? { ...window, checked_at: new Date(endpointAt).toISOString() }
            : window;
        });
      const resets = [...reading.windows, ...others].flatMap((window) => window.resets_at === null ? [] : [Date.parse(window.resets_at)]);
      // read again by the time a current capture ages past FRESH_MS, a fallback ages past STALE_MS, or a window starts over
      const expiry = readingAt + (reading.current ? FRESH_MS : STALE_MS);
      const until = [...resets, expiry].map((at) => Math.max(1_000, at - now));
      return settle({ id: provider.id, ...identity(reading.account), plan: reading.plan ?? signIn.plan ?? null,
        windows: [...reading.windows, ...others], ...extras(endpoint ?? {}), problem: null, checked_at: new Date(readingAt).toISOString() }, Math.min(FRESH_MS, ...until));
    };
    // Never let an older local status line regress a newer reading already held from the live endpoint.
    // Check recency per window so an older overlapping window never disqualifies an unrelated missing window.
    const windowRegressesKept = (window: UsageWindow): boolean => {
      if (kept === null || !Number.isFinite(keptAt)) return false;
      const prior = kept.windows.find((held) => held.kind === window.kind && held.scope === window.scope);
      return prior !== undefined && windowObservedAt(prior, keptAt) > localAt;
    };
    const localRegressesKept = local !== null && local.windows.some(windowRegressesKept);
    const canStandIn = local !== null && !localRegressesKept && !(Number.isFinite(keptAt) && keptAt > localAt);
    // A status line drawn within FRESH_MS skips the endpoint while the endpoint was asked within STALE_MS
    // (for what the line is not handed: a model's own week, extra usage: #4908), unless the user forced a refresh.
    const current = canStandIn && local.current ? local : null;
    if (current && !forced && askedAt !== null && now - askedAt < STALE_MS) return fromLocal(current);
    // A fresh status line can supplement any missing window from a partial live response whose own observation is not regressed.
    const supplement = local !== null && local.current ? local : null;
    // Claude's endpoint could not give the limits but its status line can stand in: offered only where it can be turned
    // on (never on Windows, never once it is on), and only for the sign-in in the config directory the switch changes:
    // another one's status line is not wrapped
    const offer = (): Pick<ProviderUsage, "statusline_offer"> => {
      if (provider.id !== "claude") return {};
      const statusline = this.statusline();
      return statusline.supported && !statusline.installed && this.switchesConfigOf(found.source) ? { statusline_offer: true } : {};
    };
    const fallback = canStandIn ? local : null;
    if (signIn.expiresAt !== null && signIn.expiresAt <= now) return fallback ? fromLocal(fallback) : keep("expired", signIn.plan ?? null, RETRY_MS);
    const backoff = found.account && !found.account.localOnly ? `${provider.id}:${found.account.id}` : `${provider.id}#${createHash("sha256").update(signIn.token).digest("hex")}`;
    const until = this.backoffs.get(backoff);
    // looked at again within FRESH_MS though the backoff runs longer: a status-line reading may come meanwhile, and the
    // backoff still keeps the endpoint unasked
    if (until !== undefined && now < until) return fallback ? fromLocal(fallback) : keep("rate_limited", signIn.plan ?? null, Math.min(until - now, FRESH_MS), offer());
    this.backoffs.delete(backoff);
    // On a network where the endpoint refuses a live token with 403, keep falling back to the status line for STALE_MS
    // without hammering the endpoint on every poll; an explicit refresh still probes again.
    const refusedUntil = this.refusals.get(backoff);
    if (fallback && !forced && refusedUntil !== undefined && now < refusedUntil) return fromLocal(fallback);
    const keptAccount: Account | null = kept && kept.key.startsWith(`${provider.id}:`)
      ? { id: kept.key.slice(provider.id.length + 1), label: kept.account }
      : null;
    askedAt = now;
    try {
      const reading = await provider.read(this.ctx, signIn, keptAccount);
      this.refusals.delete(backoff);
      if (reading === null) return current ? fromLocal(current, kept) : settle(null, FRESH_MS);
      // A live 200 response from the endpoint is always at least as fresh as a prior local status line, so its windows win.
      // Only supplement windows the live response omitted with a fresh (`supplement`) status line, checking recency per
      // missing window and stamping each with its own older observation time so consecutive live reads still advance `checked_at`.
      if (reading.windows.length === 0) {
        if (current) return fromLocal(current, reading);
        if (supplement && !localRegressesKept) return fromLocal(supplement, reading);
      }
      const present = (window: UsageWindow) => reading.windows.some((own) => own.kind === window.kind && own.scope === window.scope);
      const supplementAt = supplement?.checkedAt ?? now;
      const missing = supplement
        ? supplement.windows
            .filter((window) => !present(window) && !windowRegressesKept(window))
            .map((window): UsageWindow => supplementAt < now ? { ...window, checked_at: new Date(supplementAt).toISOString() } : window)
        : [];
      const windows = missing.length > 0 ? [...missing, ...reading.windows] : reading.windows;
      const upcoming = missing.length > 0
        ? [...windows.flatMap((window) => window.resets_at === null ? [] : [Date.parse(window.resets_at)]), supplementAt + FRESH_MS].filter((at) => Number.isFinite(at) && at > now)
        : [];
      const wait = Math.min(FRESH_MS, ...upcoming.map((at) => Math.max(1_000, at - now)));
      return settle({
        id: provider.id, ...identity(reading.account), plan: reading.plan ?? signIn.plan ?? null, windows, ...extras(reading), problem: null, checked_at: new Date(now).toISOString(),
      }, wait);
    } catch (error) {
      const settledAt = this.ctx.now();
      const wait = Math.max(RETRY_MS, error instanceof UsageHttpError ? error.retryAfterMs ?? FRESH_MS : 0);
      if (error instanceof UsageHttpError && error.status === 429) this.backoffs.set(backoff, settledAt + wait);
      const refused = error instanceof UsageHttpError && error.status === 403 && (signIn.expiresAt === null || signIn.expiresAt > settledAt);
      if (refused && fallback) this.refusals.set(backoff, settledAt + STALE_MS);
      if (fallback) return fromLocal(fallback);
      if (error instanceof UsageHttpError && (error.status === 401 || error.status === 403)) {
        // a 403 for a token that has not expired is a refusal, not an expiry: the status line can stand in
        if (refused && provider.id === "claude") {
          const retryWait = signIn.expiresAt === null ? RETRY_MS : Math.min(RETRY_MS, Math.max(0, signIn.expiresAt - now));
          return keep("failed", signIn.plan ?? null, retryWait, offer());
        }
        return keep("expired", signIn.plan ?? null, RETRY_MS, refused ? offer() : {});
      }
      if (error instanceof UsageHttpError && error.status === 429) return keep("rate_limited", signIn.plan ?? null, Math.min(wait, FRESH_MS), offer());
      const failure = failureOf(error);
      console.warn(`usage: ${provider.id} could not be read${failure ? ` (${failure})` : ""}: ${error instanceof Error ? error.message : String(error)}`);
      return keep("failed", signIn.plan ?? null, RETRY_MS, { ...(failure ? { failure } : {}), ...offer() });
    }
  }
}

function ownStands(own: ProviderUsage, recorded: RecordedUsage, now: number): boolean {
  if (own.checked_at === null) return false;
  const readAt = Date.parse(own.checked_at);
  return (own.problem === null && now - readAt < FRESH_MS) || readAt >= Date.parse(recorded.checked_at);
}

function standingIn(own: ProviderUsage, record: RecordedUsage): ProviderUsage {
  return {
    id: own.id, key: own.key, account: own.account ?? record.account, plan: own.plan, windows: record.windows, problem: own.problem,
    checked_at: record.checked_at, recorded: { ...record.recorded, signed_in: true }, ...(own.failure ? { failure: own.failure } : {}),
    ...(own.statusline_offer ? { statusline_offer: true as const } : {}),
  };
}

/** Whose sign-in a place holds: the account it names, else its token, hashed (kept in memory only, never reported). */
function holderOf(found: Found): string {
  if (found.account && !found.account.localOnly) return `account:${found.account.id}`;
  if ("locked" in found) return "locked";
  const credential = found.devinServer ? JSON.stringify([found.devinServer, found.token]) : found.token;
  return `token:${createHash("sha256").update(credential).digest("hex")}`;
}

/** The key an account is listed by: its id, or, for a sign-in that names none (or is local-only), where it was found, hashed. */
function accountKey(id: UsageProviderId, account: Account | null | undefined, source: string): string {
  return account && !account.localOnly ? `${id}:${account.id}` : `${id}@${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;
}

/**
 * Opaque identity hash shared by rows that meter the same quota pool across sources (e.g. a local
 * CLI sign-in and a connected hub credential). Codex requires both a normalized email and a ChatGPT
 * workspace id (`chatgpt_account_id`) so two workspaces under one email never merge; Claude matches
 * on a normalized email. Returns null when no verified cross-source identity is available.
 */
export function sameAccountTag(id: UsageProviderId, email: string | null | undefined, workspace: string | null | undefined = null): string | null {
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalizedEmail || !normalizedEmail.includes("@")) return null;
  if (id === "codex") {
    const normalizedWorkspace = typeof workspace === "string" ? workspace.trim() : "";
    if (!normalizedWorkspace) return null;
    return createHash("sha256").update(`codex\0${normalizedEmail}\0${normalizedWorkspace}`).digest("hex").slice(0, 16);
  }
  if (id === "claude") {
    return createHash("sha256").update(`claude\0${normalizedEmail}`).digest("hex").slice(0, 16);
  }
  return null;
}

/** Pre-upgrade key for a credential that switched to a local place key (`grok:<slot>` or `codex:<workspace|user|email>`). */
function legacyKeyOf(id: UsageProviderId, found: Found): string | null {
  if (found.account?.localOnly) return `${id}:${found.account.id}`;
  if (id === "grok" && !found.account) return `grok:${found.source}`;
  return null;
}

/**
 * Before ID-less Grok slots became place-keyed (`grok@<hash>`), they were keyed as `grok:<slot>`.
 * Maps a legacy `grok:<slot>` key to its current place key so upgraded hidden and removed lists still match.
 */
export function legacyGrokPlaceKey(key: string): string | null {
  if (!key.startsWith("grok:") || key.startsWith("grok:cliproxy:")) return null;
  const slot = key.slice("grok:".length);
  return slot.length > 0 ? accountKey("grok", null, slot) : null;
}

function expandSkipped(raw: ReadonlySet<string>): Set<string> {
  const expanded = new Set<string>(raw);
  for (const key of raw) {
    const place = legacyGrokPlaceKey(key);
    if (place !== null) expanded.add(place);
  }
  return expanded;
}

/**
 * Where the Claude or Codex account listed as `key` keeps its sign-in now (its CredentialHome),
 * read from its files without asking any provider: a key is all the browser names,
 * never a place. Their reading names no account, so the key the list showed is the one its files
 * give. Null when no sign-in here has that key now: a hub's, another provider's, or one whose home
 * holds another account since. One account signed in in several homes (each its own token) is
 * `ambiguous`: the list shows it once, so which home the user meant cannot be told.
 */
export async function localSignInPlace(ctx: UsageContext, key: string): Promise<{ provider: "claude" | "codex"; home: CredentialHome } | { provider: "claude" | "codex"; ambiguous: true } | null> {
  for (const provider of [claude, codex]) {
    const id = provider.id === "claude" ? "claude" : "codex";
    if (!key.startsWith(`${id}:`) && !key.startsWith(`${id}@`)) continue;
    const tokens = new Set<string>();
    const places = (await provider.signIns(ctx))
      .filter((found) => "locked" in found || (!tokens.has(found.token) && Boolean(tokens.add(found.token))))
      .filter((found) => accountKey(id, found.account, found.source) === key);
    if (places.length > 1) return { provider: id, ambiguous: true };
    if (places[0]?.home) return { provider: id, home: places[0].home };
  }
  return null;
}

/** Whether a credential's text is JSON at all: one that is not cannot be told from a sign-in. */
function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

/**
 * A credential file's sign-in; none when there is no file or it holds no sign-in (a Codex API key, a Claude
 * file with only MCP sign-ins); "unknown" when it will not read, is too large or is not JSON.
 */
function credentialFile(path: string, parse: (source: string | null) => SignIn | null): SignIn | "unknown" | null {
  try { statSync(path); }
  catch (error) { return error instanceof Error && "code" in error && error.code === "ENOENT" ? null : "unknown"; }
  const text = readText(path);
  return text === null || !isJson(text) ? "unknown" : parse(text);
}

/**
 * A keychain service's sign-ins, read under each account name the CLI may use: `inUse` the first that holds
 * one (as fromKeychain takes it), `all` every one found, whichever is in use; "unknown" when any item is
 * locked or is not JSON, even if another one reads.
 */
async function keychainState(ctx: UsageContext, service: string, accounts: Array<string | undefined>, parse: (value: string) => SignIn | null): Promise<{ inUse: SignIn | null; all: SignIn[] } | "unknown"> {
  const all: SignIn[] = [];
  if (ctx.platform !== "darwin") return { inUse: null, all };
  for (const account of accounts) {
    const found = await ctx.keychain(service, account);
    if (found.status === "locked") return "unknown";
    if (found.status !== "found") continue;
    if (!isJson(found.value)) return "unknown";
    const signIn = parse(found.value);
    if (signIn !== null) all.push(signIn);
  }
  return { inUse: all[0] ?? null, all };
}

const tokenDigest = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A followed sign-in's home as its CLI left it: the account as the list keys and names it, never a token or a path. */
export interface HomeSignIn {
  readonly key: string;
  readonly label: string | null;
  /** a digest of the token in use: a sign-in the CLI wrote has a token of its own, one it left keeps one from before */
  readonly digest: string;
  /** the digests of every token the home's sources hold (its file and its keychain item), the one in use among them */
  readonly digests: readonly string[];
  readonly expiresAt: number | null;
}

/**
 * The sign-in a Claude or Codex CLI keeps in `home`, read from there alone as that CLI writes it, never
 * refreshed: Claude's default home or directory, each with its keychain item; Codex's default home
 * (~/.codex, or its keychain item when that has no auth.json) or directory. Null when it holds none;
 * "unknown" when any of its sources cannot be read (a keychain item locked or not JSON, a credential file
 * that will not read, is too large or is not JSON), even when another source reads: then it can be told
 * from neither none nor another sign-in. A source that reads but holds no sign-in holds none.
 * Other homes are not looked at: their sign-ins are no login's into this one.
 */
export async function homeSignIn(ctx: UsageContext, provider: "claude" | "codex", home: CredentialHome): Promise<HomeSignIn | "unknown" | null> {
  // every source of the home is read on its own: one that cannot be read leaves the home unknown, whatever
  // another gives, and only then are they weighed as the list weighs them
  let signIn: (SignIn & { source: string }) | undefined;
  // every token a source holds, whichever one is in use: a token only moved between sources is not new
  const held: SignIn[] = [];
  if (provider === "claude") {
    const claudeAt = claudeHome(ctx, home);
    const user = ctx.env["USER"];
    const keychain = await keychainState(ctx, claudeAt.service, user ? [user, undefined] : [undefined], claudeSignIn);
    const file = credentialFile(join(claudeAt.dir, ".credentials.json"), claudeSignIn);
    if (keychain === "unknown" || file === "unknown") return "unknown";
    held.push(...keychain.all, ...(file === null ? [] : [file]));
    signIn = keychainOrFile(keychain.inUse, file, claudeAt.source, claudeAccount(claudeAt.config)).find((entry): entry is Found & SignIn => !("locked" in entry));
  } else {
    const dir = home.kind === "dir" ? home.dir : join(ctx.home, ".codex");
    const file = credentialFile(join(dir, "auth.json"), codexSignIn);
    // the default home's keychain item is read too, file or not: a file in use does not make it readable
    const keychain = home.kind === "default" ? await keychainState(ctx, "Codex Auth", [undefined], codexSignIn) : { inUse: null, all: [] };
    if (file === "unknown" || keychain === "unknown") return "unknown";
    held.push(...(file === null ? [] : [file]), ...keychain.all);
    if (file !== null) signIn = { ...file, source: dir };
    else if (keychain.inUse !== null) signIn = { ...keychain.inUse, source: "keychain" };
  }
  if (signIn === undefined) return null;
  return {
    key: accountKey(provider, signIn.account, signIn.source),
    label: signIn.account?.label ?? signIn.account?.id ?? null,
    digest: tokenDigest(signIn.token),
    digests: held.map((entry) => tokenDigest(entry.token)),
    expiresAt: signIn.expiresAt,
  };
}

export interface UsageRequestOptions {
  readonly onReport?: (report: UsageReport) => void;
}

export async function handleUsageRequest(
  request: Request,
  url: URL,
  service: Pick<UsageService, "report">,
  options?: UsageRequestOptions,
): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET /api/usage" } }, 405, { allow: "GET" });
  const known = knownUsageProviders(url.searchParams);
  const fetched = await service.report(url.searchParams.get("refresh") === "1");
  options?.onReport?.(fetched);
  const { providers, removed, ...report } = fetched;
  const visibleRemoved = removed?.filter(({ id }) => known.has(id));
  return jsonResponse({
    ...report,
    providers: providers.filter(({ id }) => known.has(id)),
    ...(visibleRemoved?.length ? { removed: visibleRemoved } : {}),
  } satisfies UsageReport, 200, { "cache-control": "no-store" });
}

export interface SharedUsageRequestOptions extends UsageRequestOptions {
  readonly isEnabled: () => boolean;
  readonly excludedKeys: () => ReadonlySet<string> | null;
  readonly order?: () => readonly string[];
}

/**
 * GET /api/usage/shared: read-only, consent-gated snapshot of this PC's visible plan limits for
 * another connected PC that chose this PC as its usage source. Never reads credentials when Plan
 * limits (`showUsage`) is off or when `usage-removed.json` cannot be read reliably; excludes hidden
 * and removed accounts, applies this PC's saved account order, and strips local-only management fields.
 */
export async function handleSharedUsageRequest(
  request: Request,
  url: URL,
  service: Pick<UsageService, "report"> & { reportWithStatus?(refresh?: boolean): Promise<{ readonly report: UsageReport; readonly removedReadable: boolean }> },
  options: SharedUsageRequestOptions,
): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET /api/usage/shared" } }, 405, { allow: "GET" });
  if (!options.isEnabled()) {
    return jsonResponse({ error: { code: "usage_disabled", message: "Plan limits are turned off on this PC." } }, 403, { "cache-control": "no-store" });
  }
  const excludedBefore = options.excludedKeys();
  if (excludedBefore === null) {
    return jsonResponse({ error: { code: "usage_unavailable", message: "Plan limits could not be read reliably on this PC." } }, 503, { "cache-control": "no-store" });
  }
  const known = knownUsageProviders(url.searchParams);
  const refresh = url.searchParams.get("refresh") === "1";
  const fetched = service.reportWithStatus
    ? await service.reportWithStatus(refresh)
    : { report: await service.report(refresh), removedReadable: true };
  if (!options.isEnabled()) {
    return jsonResponse({ error: { code: "usage_disabled", message: "Plan limits are turned off on this PC." } }, 403, { "cache-control": "no-store" });
  }
  const excludedAfter = options.excludedKeys();
  if (!fetched.removedReadable || excludedAfter === null) {
    return jsonResponse({ error: { code: "usage_unavailable", message: "Plan limits could not be read reliably on this PC." } }, 503, { "cache-control": "no-store" });
  }
  options.onReport?.(fetched.report);
  const order = options.order?.() ?? [];
  const rank = new Map(order.map((key, index) => [key, index]));
  const providers = fetched.report.providers
    .filter((account) => known.has(account.id) && !excludedAfter.has(account.key))
    .map(({ statusline_offer: _offer, whose: _whose, ...account }): ProviderUsage => account)
    .sort((a, b) => {
      const left = rank.get(a.key);
      const right = rank.get(b.key);
      if (left !== undefined && right !== undefined) return left - right;
      if (left !== undefined || right !== undefined) return left !== undefined ? -1 : 1;
      return 0;
    });
  return jsonResponse({
    ...(fetched.report.server_time !== undefined ? { server_time: fetched.report.server_time } : {}),
    providers,
  } satisfies UsageReport, 200, { "cache-control": "no-store" });
}

/**
 * GET /api/usage/statusline: whether Claude's limits are read from its status line on this PC.
 * POST /api/usage/statusline `{ "enabled": boolean }`: turns that on or off. The body names nothing
 * else (no path, no command): what is installed and where is this server's own decision.
 */
export async function handleStatuslineRequest(request: Request, service: UsageService): Promise<Response> {
  if (request.method === "GET") return jsonResponse(service.statusline(), 200, { "cache-control": "no-store" });
  if (request.method !== "POST") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET or POST /api/usage/statusline" } }, 405, { allow: "GET, POST" });
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1 || typeof (body as Record<string, unknown>)["enabled"] !== "boolean") {
    return jsonResponse({ error: { code: "invalid_body", message: "Send { \"enabled\": true } or { \"enabled\": false }" } }, 400);
  }
  try {
    return jsonResponse(service.setStatusline((body as { enabled: boolean }).enabled), 200, { "cache-control": "no-store" });
  } catch (error) {
    // only the installer's own refusals are told: anything else (a settings.json that will not parse, a
    // filesystem error) could quote the user's settings, and a saved command can carry a secret
    if (error instanceof StatuslineInstallError) return jsonResponse({ error: { code: "statusline_failed", message: error.message } }, 409);
    console.warn(`usage: Claude's status line could not be changed: ${error instanceof Error ? error.message : String(error)}`);
    return jsonResponse({ error: { code: "statusline_failed", message: "Claude's status line could not be changed; the server's log says why" } }, 500);
  }
}
