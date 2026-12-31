import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import * as z from "zod/mini";
import { AGENTS, agentOf } from "../agents/index.ts";
import type { Account } from "../agents/agent.ts";
import { digestOf, named, readJson } from "../agents/homes.ts";
import { momentOf, numberOf, shareOf, spanOf } from "../agents/numbers.ts";
import { Limit } from "../wire/v1.ts";
import { Document } from "./private.ts";
import { Turns } from "./turns.ts";

const FRESH_MS = 5 * 60_000;
/** So soon a maker is asked again where a person wants to know. */
const SOON_MS = 30_000;
/** How often it is looked who is signed in on this PC. */
const LOOK_MS = 60_000;
const OLD_MS = 6 * 3_600_000;
const RECENT_MS = 3_600_000;
const DAY_MS = 24 * 3_600_000;

const Hub = z.object({ url: z.string(), management_key: z.string() });
/** What a hub tells in another way counts as not told, and does not lose the account. */
const told = <Schema extends z.ZodMiniType>(schema: Schema) => z.catch(z.nullish(schema), null);
const HubQuota = z.object({ observed_at: told(z.string()), signals: told(z.record(z.string(), z.string())) });
const HubCooldown = z.object({ scope: told(z.string()), reason: told(z.string()), retry_at: told(z.string()) });
const HubFile = z.object({
  provider: z.string(), auth_index: z.string(), name: told(z.string()), email: told(z.string()), disabled: told(z.boolean()), unavailable: told(z.boolean()),
  status: told(z.string()), status_message: told(z.string()), next_retry_after: told(z.string()), cooldowns: told(z.array(HubCooldown)), quota: told(HubQuota),
  account_id: told(z.string()), id_token: told(z.object({ chatgpt_account_id: told(z.string()) })),
});
const HubAnswer = z.object({ status_code: z.number(), body: z.string(), header: z.nullish(z.record(z.string(), z.array(z.string()))) });
const HubHidden = z.object({ hub: z.nullish(z.string()), accounts: z.record(z.string(), z.array(z.string())), keys: z.array(z.string()), blind: z.literal(false), partial: z.nullish(z.array(z.string())) });
/** Kept on disk by digest only — never an address, key or hub URL. */
const SavedEntry = z.object({
  agent: z.optional(z.string()), hub: z.optional(z.string()), listed: z.exactOptional(z.string()), others: z.exactOptional(z.array(z.string())),
  whose: z.array(z.string()), names: z.optional(z.array(z.string())), told: z.optional(z.array(z.string())),
  plan: Limit.shape.plan, read: Limit.shape.read, windows: Limit.shape.windows, extra: Limit.shape.extra, spare: Limit.shape.spare,
  at: z.optional(z.number()), next: z.number(), soonest: z.number(), refused: z.exactOptional(z.number()), problem: z.optional(Limit.shape.problem), until: Limit.shape.until,
});
type SavedData = z.infer<typeof SavedEntry>;
/** By a digest of its id. Each is read by itself. */
const Saved = z.record(z.string(), z.unknown());

const AUTH_ERROR = /\b(?:unauthori[sz]ed|invalid_grant|token expired|refresh token)\b|auth token (?:refresh failed|not found)/i;
const KEEP_PROBLEM = new Set<NonNullable<Limit["problem"]>>(["resting", "signed_out", "hub_signed_out", "hub_refused", "hub_down", "locked"]);
const isHubOutage = (problem: unknown): problem is "hub_down" | "hub_refused" => problem === "hub_down" || problem === "hub_refused";
const hasNumbers = (limit: Pick<Limit, "windows" | "extra" | "spare"> | null | undefined): boolean =>
  !!limit && (limit.windows.length > 0 || limit.extra !== null || !!limit.spare);

/** Reads persisted limit entries one by one so a single broken entry never drops the rest; `strange` has those. */
function readSaved(file: Document<typeof Saved>): { entries: Map<string, SavedData>; strange: Record<string, unknown>; raw: string } {
  const entries = new Map<string, SavedData>(), strange: Record<string, unknown> = {}, all = file.read() ?? {};
  for (const [key, value] of Object.entries(all)) {
    const one = SavedEntry.safeParse(value);
    if (one.success) entries.set(key, one.data); else strange[key] = value;
  }
  file.misses(Object.keys(strange).length);
  return { entries, strange, raw: JSON.stringify(all) };
}

/** Merges two persisted entries for the same account, keeping the newer reading and never overwriting numbers with an empty one. */
function mergeSaved(disk: SavedData, mine: SavedData): SavedData {
  if (!mine.whose.some((one) => disk.whose.includes(one))) return mine;
  const diskHas = hasNumbers(disk) || disk.read !== null, mineHas = hasNumbers(mine) || mine.read !== null;
  const nums = mineHas && (!diskHas || (mine.read ?? 0) >= (disk.read ?? 0)) ? mine : diskHas ? disk : mine;
  const mineCool = mine.problem === "slow_down" && (mine.at ?? -1) > (disk.read ?? -1) && mine.soonest > disk.soonest;
  const diskCool = disk.problem === "slow_down" && (disk.at ?? -1) > (mine.read ?? -1) && disk.soonest > mine.soonest;
  const mineNewer = mineCool || (!diskCool && ((mine.read ?? -1) > (disk.read ?? -1)
    || ((mine.read ?? -1) === (disk.read ?? -1) && Math.max(mine.next, mine.soonest) >= Math.max(disk.next, disk.soonest))
    || mine.soonest > Math.max(disk.soonest, disk.next)));
  const state = mineNewer ? mine : disk, soonest = Math.max(disk.soonest, mine.soonest), at = Math.max(disk.at ?? -1, mine.at ?? -1);
  const union = (a?: readonly string[], b?: readonly string[]): string[] => [...new Set([...a ?? [], ...b ?? []])];
  const names = union(disk.names, mine.names), toldDigests = union(disk.told, mine.told), agent = mine.agent ?? disk.agent, hub = mine.hub ?? disk.hub, { listed, others } = mine.listed ? mine : disk;
  // whoever asked its maker last knows whether that refuses, which may not be who has the newer numbers
  const { refused } = (mine.at ?? -1) >= (disk.at ?? -1) ? mine : disk;
  return {
    ...agent ? { agent } : {}, ...hub ? { hub } : {}, ...listed ? { listed } : {}, ...others ? { others } : {},
    whose: union(disk.whose, mine.whose), ...names.length > 0 ? { names } : {}, ...toldDigests.length > 0 ? { told: toldDigests } : {},
    plan: nums.plan, read: nums.read, windows: nums.windows, extra: nums.extra, ...nums.spare ? { spare: nums.spare } : {},
    ...at >= 0 ? { at } : {}, next: Math.max(state.next, soonest), soonest, ...refused ? { refused } : {}, ...state.problem ? { problem: state.problem } : {}, ...state.until ? { until: state.until } : {},
  };
}

function hubState(data: z.infer<typeof HubFile>): { auth?: true; resting?: { until: number | undefined } } {
  if (!data.unavailable) return {};
  const reasons = (data.cooldowns ?? []).map(({ reason }) => reason);
  if (reasons.some((one) => one === "unauthorized" || one === "invalid_grant") || AUTH_ERROR.test(data.status_message ?? "")) return { auth: true };
  if (!reasons.some((one) => one === "credential_quota" || one === "quota") && !/\bquota\b/i.test(data.status_message ?? "")) return {};
  const times = [data.next_retry_after, ...(data.cooldowns ?? []).map(({ retry_at }) => retry_at)].map(momentOf).filter((at): at is number => at !== null && at > Date.now());
  return { resting: { until: times.length > 0 ? Math.min(...times) : undefined } };
}

/** What the hub itself noted from upstream headers passing through it, without asking the usage endpoint. */
function hubShown(agent: string, quota: z.infer<typeof HubQuota> | null | undefined): { windows: Limit["windows"]; read: number; plan: string | null } | null {
  const read = momentOf(quota?.observed_at) ?? 0;
  if (!quota?.signals || !read || Date.now() - read >= OLD_MS) return null;
  const map = new Map(Object.entries(quota.signals).map(([key, value]) => [key.toLowerCase(), value]));
  const windows: Limit["windows"] = [];
  const push = (span: Limit["windows"][number]["span"], used: number | null, resets: number | null): void => {
    if (used !== null) windows.push({ span, of: null, used, resets });
  };
  if (agent === "claude") {
    for (const [span, tag] of [["session", "5h"], ["week", "7d"]] as const) {
      const raw = numberOf(map.get(`anthropic-ratelimit-unified-${tag}-utilization`));
      push(span, raw === null ? null : Math.min(1, Math.max(0, raw)), momentOf(map.get(`anthropic-ratelimit-unified-${tag}-reset`)));
    }
  } else if (agent === "codex") {
    for (const [part, fallback] of [["primary", 300], ["secondary", 10_080]] as const) {
      const used = numberOf(map.get(`x-codex-${part}-used-percent`)), rawMins = numberOf(map.get(`x-codex-${part}-window-minutes`));
      if (used === null || (rawMins !== null && rawMins <= 0)) continue;
      const after = numberOf(map.get(`x-codex-${part}-reset-after-seconds`)), resets = momentOf(map.get(`x-codex-${part}-reset-at`)) ?? (after !== null && after > 0 ? read + after * 1000 : null);
      push(spanOf((rawMins ?? fallback) * 60), shareOf(used), resets);
    }
  }
  return windows.length > 0 ? { windows, read, plan: named(map.get("x-codex-plan-type")) } : null;
}

/** Why an account is not read now, and for how long not to ask again. */
class Fault extends Error {
  /** `quiet`: so long the maker wants to hear no more of this account, whoever asks. `status`: what it said, or would have said of a key that is none. */
  constructor(readonly problem: NonNullable<Limit["problem"]>, readonly wait = FRESH_MS, readonly quiet = 0, readonly status = 0) { super(problem); }
}
/** `isOver`: a 403 is of a sign-in that is over. */
const problemOf = (status: number, isOver: boolean): NonNullable<Limit["problem"]> => status === 401 || (status === 403 && isOver) ? "signed_out" : status === 429 ? "slow_down" : status >= 500 ? "down" : "failed";

/** What went wrong, without what it was about: that may be an address. */
const kindOf = (error: unknown): string => error instanceof Fault ? error.problem : error instanceof Error ? error.name : typeof error;

/** What `retry-after` says: seconds, or a date, capped at a day. */
const waitOf = (said: string | null): number => {
  if (said === null) return 0;
  const ms = /^\s*\d+\s*$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now();
  return ms > 0 ? Math.min(ms, DAY_MS) : 0;
};

/** An account, the `names` it may be hidden by, and how it is asked: with the key on this PC, or through the hub, which has the key and tells it to nobody. */
interface Source {
  agent: string; account: Pick<Account, "name" | "workspace" | "here" | "shown" | "renew">; names: readonly string[]; hub: boolean;
  /** By any of these it is still the same one, where its names are others now. */
  whose: readonly string[];
  /** Its plan, as it stood beside the key that was used. */
  plan?: string | null;
  /** Set when the hub set this account aside while its limit is used up, or when its hub sign-in expired. */
  resting?: { until: number | undefined };
  auth?: true;
  /** `check` throws where the account was hidden meanwhile, by whichever name. */
  get(check: () => void, url: string, headers: Record<string, string>, body?: unknown): Promise<Response>;
}

/** What the hub lists, nothing where there is none; `hidden`: the names by which somebody had hidden accounts there by then. */
interface Told { sources: readonly Source[]; hidden: readonly string[] }
/** That, or why nobody knows: it is still being asked, it does not tell, or it is lost which of its accounts are hidden (`hub`). */
type Listed = Told | "late" | "hub" | "hub_down" | "hub_refused";
const NOTHING: Told = { sources: [], hidden: [] };

/** Which accounts are known by which marks: a mark says that it is still the same one, whatever its file in the hub is called. */
type Marked = Iterable<readonly [name: string, marks: readonly string[]]>;
/**
 * Tells the host, which keeps by which marks the hidden accounts of the hub are known, all that the hub lists now, and answers
 * what it knows by that. `hub` says which one, as in the host's own list.
 */
export type Lists = (hub: string, files: readonly { key: string; marks: readonly string[] }[]) => Marked;

/** What is known of an account; no `limit` where it has none. `problem`: why it was not read last, also while something stands in. */
interface Known {
  limit: Limit | null;
  /** The same as its maker told it last, without what stands in. */
  last: Limit | null;
  problem: Limit["problem"]; until?: number | undefined; /** When it was asked last: the numbers that the program itself shows are no answer of its maker. */ at?: number; next: number; soonest: number; backoff?: number; names: readonly string[]; whose: readonly string[];
  /** What it may be hidden by besides, as its maker said (and their digests when restored from disk). */
  told: readonly string[];
  toldDigests?: readonly string[];
  /** Until then its maker, which refuses a sign-in that holds, is not asked while something stands in: a network that is kept out stays so for long. */
  refused?: number;
  /** The problem before a transient hub outage, restored once the hub answers again. */
  was?: { problem: Limit["problem"]; until: number | undefined } | undefined;
  /** The hub that has it too, by its address and key. */
  hub: string | null;
  /** The hub that had told what it has when this was looked at last. */
  listed: string | null;
  /** By digest, the names of those that somebody had hidden there by then: none of them is this one, but for its own names. */
  others: readonly string[];
  /** The digests of its names of then, as long as they are known from disk alone. */
  nameDigests?: readonly string[] | undefined;
  /** Where it stands among those that nobody has put in an order. */
  place: number;
  /** Nobody is signed in to it any more. It is known on only for how long its maker is to be left alone. */
  gone: boolean;
  /** Shown from disk while the hub is unreachable at startup; never saved back under its neutral id. */
  placeholder?: true;
}

/** What came of the keys here for an account that the hub may have too, which goes on from there. `at`: when it was asked last by then; `isShown`: that is told already. */
interface Tried { problem: Limit["problem"]; wait: number; quiet: number; backoff: number; hasNone: boolean; isRefused: boolean; renew: string | undefined; at: number | undefined; isShown: boolean }
const UNTRIED: Tried = { problem: null, wait: 0, quiet: 0, backoff: 0, hasNone: false, isRefused: true, renew: undefined, at: undefined, isShown: false };

/** An account of which it is not told whose it is, by the digest of its id. */
const unnamed = (agent: string, digest: string): Limit => ({ kind: "limit", id: `${agent}|hub:${digest.slice(0, 12)}|`, agent, account: "", plan: null, read: null, windows: [], extra: null, problem: null });

/** The newest reading of an account that actually holds numbers, whether from its maker or a passive source. */
const keptOf = ({ last, limit }: Pick<Known, "last" | "limit">): Limit | null =>
  hasNumbers(limit) && (!hasNumbers(last) || (limit!.read ?? 0) >= (last!.read ?? 0)) ? limit : last ?? limit;

/** Merges passive windows over older ones from `old`, keeping newer matching windows and omitted ones (including expired). */
function mergeShown(limit: Limit, shown: { windows: Limit["windows"]; read: number }, old: Limit): Limit {
  const prior = old.windows.map((window) => ({ ...window, read: window.read ?? old.read ?? 0 }));
  const fresh = shown.windows.map((window) => {
    const same = prior.find(({ span, of }) => span === window.span && of === window.of);
    return same && same.read > (window.read ?? shown.read) ? same : window;
  });
  const rest = prior.filter(({ span, of }) => !shown.windows.some((window) => window.span === span && window.of === of));
  return { ...limit, windows: [...fresh, ...rest], read: Math.max(shown.read, old.read ?? 0) };
}

/** What the program showed last goes before an older reading, or none, while its maker does not answer. */
async function standIn(sources: readonly Source[], limit: Limit, problem: NonNullable<Limit["problem"]>, before?: Limit | null): Promise<Limit> {
  const base = keptOf({ last: limit, limit: before ?? null }) ?? limit;
  const shown = (await Promise.all(sources.flatMap(({ account }) => account.shown ? [account.shown()] : []))).find((told) => told && told.read >= (base.read ?? 0));
  if (!shown) {
    return { ...base, problem, ...limit.until ? { until: limit.until } : { until: undefined }, ...limit.renew ? { renew: limit.renew } : { renew: undefined } };
  }
  // what the line does not say is as old as it was, also where an earlier line said it
  const keep = KEEP_PROBLEM.has(problem);
  return { ...mergeShown(base, shown, base), ...limit.renew ? { renew: limit.renew } : { renew: undefined }, problem: keep ? problem : null, ...keep && limit.until ? { until: limit.until } : { until: undefined } };
}

/**
 * What is left of each account's allowance. Nobody waits for it: `now` tells what is known and has the makers asked where
 * that is five minutes old, so nobody is asked while nobody looks. An account is never asked with a key that Ovis renewed.
 */
export class Limits {
  #known = new Map<string, Known>();
  #looked = 0;
  #reading: Promise<void> = Promise.resolve();
  /** One thing at a time with each account and each agent, also where somebody wants to know anew while one of them takes its time. */
  readonly #turns = new Turns();
  /** Who is signed in here, by the agent, as it was found last. */
  readonly #here = new Map<string, readonly Source[]>();
  /** What the log was told last. */
  #said = "";
  /** The hub's key as it was refused: a hub locks out who comes with it again and again. */
  #refused = "";
  /** The hub there is now, by its address and key. */
  #hubNow: string | null = null;
  /** What it is asked for just now: whoever looks meanwhile takes the same answer. */
  #listing: { hub: string; listed: Promise<Listed> } | null = null;
  /** Why it did not tell the last time, and the same for the log. */
  #hubFault: { problem: "hub" | "hub_down" | "hub_refused"; note: string } | null = null;
  /** The names under which somebody was hidden, by whose they were: hidden they stay under another name too. */
  #hiders = new Map<string, readonly string[]>();
  /** Last readings and maker backoff times persisted by digest across restarts. */
  #saved = new Map<string, SavedData>();
  readonly #file: Document<typeof Saved>;
  #loaded = false;

  /** `folder` has the hub's address and key. `hidden` are the ids of accounts whose keys nobody may use; null: none is to be read at all. `sorted`: the ids in the order somebody put them in. */
  constructor(private readonly folder: string, private readonly hidden: () => ReadonlySet<string> | null, private readonly sorted: () => readonly string[] = () => [], private readonly lists: Lists | null = null) {
    this.#file = new Document(join(folder, "next-limits.json"), Saved, "An account shows its limits once they are read again.");
  }

  #load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    for (const [key, entry] of readSaved(this.#file).entries) this.#saved.set(key, entry);
  }

  #restore(id: string, agent: string, account: Source["account"], who: readonly string[]): Known | undefined {
    const saved = this.#saved.get(digestOf(id));
    if (!saved || !who.some((one) => saved.whose.includes(digestOf(one)))) return undefined;
    const has = hasNumbers(saved) || saved.read !== null;
    if (!has && saved.soonest <= Date.now()) return undefined;
    const last: Limit = { kind: "limit", id, agent, account: account.name, plan: saved.plan, read: saved.read, windows: saved.windows, extra: saved.extra, ...saved.spare ? { spare: saved.spare } : {}, problem: null };
    const problem = saved.problem ?? null, until = saved.until, now = this.#hubNow && digestOf(this.#hubNow), hubOf = (digest: string | undefined): string | null => digest === now ? this.#hubNow : null;
    return { limit: { ...last, problem, ...until ? { until } : {} }, last, problem, until, at: saved.at ?? saved.read ?? 0, next: saved.next, soonest: saved.soonest, ...saved.refused ? { refused: saved.refused } : {}, ...!has ? { backoff: saved.soonest } : {}, names: [], whose: who, told: [], toldDigests: saved.told ?? [], hub: hubOf(saved.hub), listed: hubOf(saved.listed ?? saved.hub), others: saved.others ?? [], nameDigests: saved.names ?? [], place: 0, gone: false };
  }

  #save(dropped?: ReadonlySet<string>): void {
    const now = Date.now(), disk = readSaved(this.#file);
    const keep = (entry: SavedData): boolean => entry.soonest > now || (entry.read !== null && now - entry.read < 30 * DAY_MS);
    const out: Record<string, SavedData> = {};
    for (const [key, entry] of disk.entries) if (keep(entry) && !dropped?.has(key)) out[key] = entry;
    for (const [key, entry] of this.#saved) if (keep(entry) && !dropped?.has(key)) out[key] = out[key] ? mergeSaved(entry, out[key]) : entry;
    for (const [id, known] of this.#known) {
      // of one that nobody was asked about yet nothing is known, and what is on disk may be of the hub's account by that address
      if (known.placeholder || known.at === undefined) continue;
      const kept = keptOf(known), { whose, names, next, soonest } = known;
      const has = !!kept && (hasNumbers(kept) || kept.read !== null);
      // never cache an empty failure that has no maker-requested backoff
      if (!has && (known.backoff ?? 0) <= now) continue;
      const problem = isHubOutage(known.problem) ? known.was?.problem : known.problem;
      const until = isHubOutage(known.problem) ? known.was?.until : known.until;
      const toldDigests = [...new Set([...known.told.map(digestOf), ...known.toldDigests ?? []])];
      const key = digestOf(id), agent = kept?.agent, hub = known.hub ? digestOf(known.hub) : undefined;
      const mine: SavedData = {
        ...agent ? { agent } : {}, ...hub ? { hub } : {}, ...known.listed ? { listed: digestOf(known.listed), ...known.others.length > 0 ? { others: [...known.others] } : {} } : {},
        whose: whose.map(digestOf), ...names.length > 0 ? { names: [...new Set([...names.map(digestOf), ...known.nameDigests ?? []])] } : {}, ...toldDigests.length > 0 ? { told: toldDigests } : {},
        plan: kept?.plan ?? null, read: kept?.read ?? null, windows: kept?.windows ?? [], extra: kept?.extra ?? null,
        ...kept?.spare ? { spare: kept.spare } : {}, ...known.at ? { at: known.at } : {}, next, soonest, ...known.refused ? { refused: known.refused } : {}, ...problem ? { problem } : {}, ...until ? { until } : {},
      };
      const all = out[key] ? mergeSaved(out[key], mine) : mine;
      // since the hub has told this Ovis what it has, the names it had there before are those of others
      this.#saved.set(key, out[key] = known.listed && !known.nameDigests && mine.names ? { ...all, names: mine.names } : all);
    }
    // what another version wrote of an account stays, also where this one knows it too
    const all = { ...out, ...disk.strange };
    if (JSON.stringify(all) !== disk.raw) this.#file.keep(all);
  }

  now(): Limit[] {
    const hidden = this.hidden();
    if (!hidden) {
      this.#say("none is read: usage is off, no device that listens shows it, or the list of removed accounts cannot be read");
      // whoever wants it next need not wait
      this.#looked = 0;
      return [];
    }
    if (Date.now() - this.#looked >= LOOK_MS) {
      this.#looked = Date.now();
      this.#reading = this.#read().catch((error: unknown) => this.#say(`could not be read (${kindOf(error)})`));
    }
    const sorted = this.sorted(), placeOf = ({ names, place }: Known): number => {
      const at = sorted.findIndex((name) => names.includes(name));
      return at < 0 ? sorted.length + place : at;
    };
    return [...this.#known].sort(([, one], [, two]) => placeOf(one) - placeOf(two))
      .flatMap(([id, known]) => {
        const isOut = known.gone || this.#isOut(id, known, hidden);
        // of one that waits for a hub which does not tell it is said that, and not whose it is
        return isOut === "maybe" && this.#hubFault ? [{ ...unnamed(id.split("|", 1)[0]!, digestOf(id)), problem: this.#hubFault.problem }] : isOut ? [] : known.limit ?? [];
      })
      .map((limit, place) => ({ ...limit, place }));
  }

  /** The same, once what is being read has come. */
  async whole(): Promise<Limit[]> {
    this.now();
    await this.#reading;
    return this.now();
  }

  /** Somebody wants to know now, and waits for it. Who was asked a moment ago, or wants to be left alone, is not asked. */
  async again(): Promise<void> {
    this.#load();
    for (const known of [...this.#known.values(), ...this.#saved.values()]) if (known.soonest <= Date.now()) known.next = 0;
    this.#looked = 0;
    await this.whole();
  }

  /** Leaves the maker of this account alone from now on for so long, as it wants. */
  #rest(id: string, ms: number): void {
    const known = this.#known.get(id), until = Date.now() + ms;
    if (!known || ms === 0) return;
    Object.assign(known, { next: Math.max(known.next, until), soonest: Math.max(known.soonest, until), backoff: Math.max(known.backoff ?? 0, until) });
    this.#save();
  }

  /** Tells the log how it stands, once until it stands otherwise. Never a name, an address or a key: only how many. */
  #say(text: string): void {
    if (text !== this.#said) console.warn(`limits: ${text}`);
    this.#said = text;
  }

  /** Asked anew before every use of a key: a person may hide an account while it is read. */
  #isHidden(names: readonly string[], digests: readonly string[] = [], hidden = this.hidden()): boolean {
    if (!hidden) return true;
    if (names.some((name) => hidden.has(name))) return true;
    if (digests.length === 0) return false;
    for (const one of hidden) if (digests.includes(digestOf(one))) return true;
    return false;
  }

  /**
   * Those that somebody has hidden in the hub, by their names there, each with the marks that it is known by: a file may have got another name since.
   * The host writes that down at the very moment. Of one that is missing it is lost which account that is.
   */
  #hiddenThere(hub = this.#hubNow): ReadonlyMap<string, readonly string[]> {
    let written: z.infer<typeof HubHidden> | undefined;
    try { written = HubHidden.safeParse(JSON.parse(readFileSync(join(this.folder, "cliproxy-hidden.json"), "utf8"))).data; } catch { /* nobody has hidden any, or it is damaged */ }
    if (!written || written.partial?.includes("*")) return new Map();
    // another hub counts its accounts anew
    const { accounts, keys, partial } = written, isOther = !!written.hub && hub !== null && written.hub !== digestOf(hub);
    return new Map(keys.filter((key) => !partial?.includes(key)).map((key) => [key, (accounts[key] ?? []).filter((mark) => !(isOther && mark.startsWith("index:")))]));
  }

  /**
   * Whether somebody has hidden it, by whichever of its names; "maybe" where they have hidden an account of its agent in the hub, and nobody knows
   * yet whether that is this one: until then it is neither shown nor asked about. Of those that the hub has not told of since, the marks say whose they are.
   */
  #isOut(id: string, { names, told, toldDigests, nameDigests, whose, listed, others }: Known, hidden = this.hidden()): boolean | "maybe" {
    if (!hidden || this.#isHidden([...names, ...told, ...whose.flatMap((one) => this.#hiders.get(one) ?? [])], toldDigests, hidden)) return true;
    const [agent, address, workspace] = id.split("|"), keys = this.#hubNow === null ? [] : [...hidden].filter((key) => key.startsWith(`${agent}:cliproxy:`));
    if (nameDigests && keys.some((key) => nameDigests.includes(digestOf(key)))) return true;
    const isListed = listed === this.#hubNow, open = isListed ? keys.filter((key) => !others.includes(digestOf(key))) : keys;
    if (open.length === 0) return false;
    if (!isListed && !this.#hubFault) return "maybe";
    // one mark is the address, and in another one it is a text. With a workspace it may be another one of the same person
    const there = this.#hiddenThere(), all = open.map((key) => there.get(key) ?? []), marks = all.flat(), text = JSON.stringify(JSON.stringify(address)).slice(1, -1);
    if (marks.some((mark) => mark.toLowerCase() === `email:${agent}:${address}` || mark.toLowerCase().includes(text))) return !workspace || "maybe";
    // of one without a name only the digests of its marks are known
    if (marks.some((mark) => toldDigests?.includes(digestOf(mark)))) return true;
    return all.some(({ length }) => length === 0) && "maybe";
  }

  /** Asks the hub which accounts it has, once for all who look while it takes its time. */
  #list(at: z.infer<typeof Hub>, hub: string): Promise<Listed> {
    if (this.#listing?.hub === hub) return this.#listing.listed;
    const ask = async (): Promise<Listed> => {
      let told: Exclude<Listed, "late">, note = "the hub's are left out: which of them are hidden is not known";
      try { told = await this.#hub(at, hub); } catch (error) {
        told = error instanceof Fault && error.problem === "hub_refused" ? "hub_refused" : "hub_down";
        note = `the hub does not tell (${kindOf(error)})`;
      }
      if (hub === this.#hubNow) this.#hubFault = typeof told === "string" ? { problem: told, note } : null;
      return told;
    };
    const now: { hub: string; listed: Promise<Listed> } = { hub, listed: ask().finally(() => { if (this.#listing === now) this.#listing = null; }) };
    this.#listing = now;
    return now.listed;
  }

  /** Looks who is signed in, and reads what may be read of them. None waits there for another one, nor for the hub, which may take its time: what only that has comes last. */
  async #read(): Promise<void> {
    this.#load();
    const notes: string[] = [], at = await readJson(join(this.folder, "cliproxy.json"), Hub), hub = at && `${at.url}\0${at.management_key}`;
    if (hub !== this.#hubNow) [this.#hubNow, this.#hubFault] = [hub, null];
    const listing = at && hub ? this.#list(at, hub) : Promise.resolve<Listed>(NOTHING);
    const found = (await Promise.all(AGENTS.map(async ({ id: agent, limits }, nth) => {
      this.#here.set(agent, await this.#turns.take(agent, () => this.#own(agent, notes)));
      const first = new Map<string, Promise<Tried | undefined>>();
      const looks = async (listed: Listed): Promise<[id: string, sources: Source[]][]> => {
        // where another hub has come into its place meanwhile, whoever looks since then has asked that one
        const accounts = hub === this.#hubNow ? [...this.#meet(agent, nth, listed)] : [];
        await Promise.all(accounts.map(([id, sources]) => {
          const look = this.#look(id, sources, listed, first.get(id));
          first.set(id, look);
          return look;
        }));
        // how long a maker is to be left alone outlasts this Ovis, whenever that ends
        if (listed === "late") this.#save();
        return accounts;
      };
      const listed = limits?.inHub && hub ? await Promise.race([listing, Promise.resolve("late" as const)]) : NOTHING, now = looks(listed);
      return listed === "late" ? (await Promise.all([now, listing.then(looks)]))[1] : await now;
    }))).flat(), listed = await listing;
    // accounts removed from a live hub are dropped from disk, except when the list is empty or hidden matching was unknown
    const dropped = new Set<string>();
    if (typeof listed !== "string" && listed.sources.length > 0 && hub && hub === this.#hubNow) {
      const hubDigest = digestOf(hub), present = new Set(found.map(([id]) => digestOf(id)));
      for (const [key, entry] of this.#saved) if (entry.hub === hubDigest && !present.has(key) && entry.soonest <= Date.now()) { this.#saved.delete(key); dropped.add(key); }
    }
    this.#save(dropped);
    const sources = found.flatMap(([, sources]) => sources), outs = found.map(([id]) => { const known = this.#known.get(id); return !!known && this.#isOut(id, known); }), hidden = outs.filter((isOut) => isOut === true).length, unsure = outs.filter((isOut) => isOut === "maybe").length;
    const problems = [...this.#known.values()].flatMap(({ limit, gone }) => gone ? [] : limit?.problem ?? []);
    this.#say([
      `${found.length} found, ${sources.filter((source) => !source.hub).length} on this PC and ${sources.filter((source) => source.hub).length} in the hub`, `${hidden} hidden`, ...unsure > 0 ? [`${unsure} left out until the hub tells whether they are hidden`] : [],
      ...[...new Set(problems)].sort().map((problem) => `${problems.filter((one) => one === problem).length} ${problem}`), ...[...notes, ...this.#hubFault ? [this.#hubFault.note] : []].sort(),
    ].join("; "));
  }

  /**
   * How one stands that is new here. Where the hub had one by this address whose maker wants to be left alone, so does this one's, whoever that one was
   * of: only the hub tells whether it is the same one. Nothing else is known of it.
   */
  #anew(id: string, agent: string, account: string): Pick<Known, "limit" | "last" | "problem" | "until" | "next" | "soonest"> {
    const saved = this.#saved.get(digestOf(id)), until = saved?.soonest ?? 0;
    if (!saved?.hub || until <= Date.now()) return { limit: null, last: null, problem: null, next: 0, soonest: 0 };
    const last: Limit = { kind: "limit", id, agent, account, plan: null, read: null, windows: [], extra: null, problem: null };
    return { limit: { ...last, problem: "slow_down", until }, last, problem: "slow_down", until, next: until, soonest: until };
  }

  /** Takes in, all at once, which accounts of `agent` there are and by which names: who is hidden or signed in no more is out of the list, whatever is still on its way. Answers how each can be asked. */
  #meet(agent: string, nth: number, listed: Listed): Map<string, Source[]> {
    const accounts = new Map<string, Source[]>(), hub = this.#hubNow, isKnown = typeof listed !== "string", others = isKnown ? listed.hidden.filter((key) => key.startsWith(`${agent}:`)).map(digestOf) : [];
    for (const source of [...this.#here.get(agent)!, ...isKnown ? listed.sources.filter((source) => source.agent === agent) : []]) {
      const { name, workspace, here } = source.account, one = `${agent}|${name.toLowerCase()}|${workspace ?? ""}${here ? `|${hostname()}` : ""}`;
      accounts.set(one, [...accounts.get(one) ?? [], source]);
    }
    // a hub that does not answer has not lost its accounts
    for (const [id, known] of this.#known) {
      const isHubs = hub !== null && known.hub === hub;
      if (accounts.has(id) || !id.startsWith(`${agent}|`) || (isHubs && listed === "late")) continue;
      if (isHubs && isHubOutage(listed) && !known.placeholder) {
        const base = keptOf(known), was = isHubOutage(known.problem) ? known.was : { problem: known.problem, until: known.until };
        Object.assign(known, { limit: base && { ...base, problem: listed, until: undefined }, problem: listed, until: undefined, was, next: known.soonest });
      } else if (known.placeholder || known.soonest <= Date.now()) this.#known.delete(id);
      else known.gone = true;
    }
    // hub down or refused at startup: restore persisted hub readings under a neutral name so numbers never vanish
    if (hub && isHubOutage(listed)) {
      const hubDigest = digestOf(hub), live = new Set([...accounts.keys(), ...this.#known.keys()].map(digestOf));
      for (const [key, entry] of this.#saved) {
        if (entry.hub !== hubDigest || entry.agent !== agent || !hasNumbers(entry) || live.has(key)) continue;
        const digests = [...entry.names ?? [], ...entry.told ?? [], ...entry.whose];
        if (this.#isHidden([], digests)) continue;
        const base: Limit = { ...unnamed(agent, key), plan: entry.plan, read: entry.read, windows: entry.windows, extra: entry.extra, ...entry.spare ? { spare: entry.spare } : {} };
        this.#known.set(base.id, { limit: { ...base, problem: listed }, last: base, problem: listed, was: { problem: entry.problem ?? null, until: entry.until }, next: entry.soonest, soonest: entry.soonest, names: [], whose: [], told: [], toldDigests: digests, hub, listed: hub, others: entry.others ?? [], place: 2 * AGENTS.length, gone: false, placeholder: true });
      }
    }
    const all = [...accounts];
    for (const [i, [id, sources]] of all.entries()) {
      const { account, hub: isHubs } = sources[0]!, who = sources.flatMap((source) => source.whose), there = this.#known.get(id);
      // somebody else, by the same address: neither the numbers nor the wait are theirs
      const own = there && who.some((one) => there.whose.includes(one)) ? there : undefined;
      // that it is known from disk the hub's marks may tell only now. One that is being asked about just now is not asked about once more for that
      const before = own?.at !== undefined || this.#turns.isTaken(id) ? own : this.#restore(id, agent, account, who) ?? own;
      // whether it is the one that is known of the hub by that address, only the hub tells. Until then the names of both hide it
      if (listed === "late" && there?.hub === hub && !before) {
        there.names = [...new Set([...there.names, ...sources.flatMap((source) => source.names)])];
        accounts.delete(id);
        continue;
      }
      // what the hub told of it the last time holds until it tells something else
      const last = !isKnown && hub !== null && before?.hub === hub ? before : undefined;
      const known: Known = before ?? { ...this.#anew(id, agent, account.name), names: [], whose: [], told: [], hub: null, listed: null, others: [], place: 0, gone: false };
      this.#known.set(id, Object.assign(known, {
        names: [...new Set([...sources.flatMap((source) => source.names), ...last?.names ?? []])], whose: [...new Set([...who, ...last?.whose ?? []])], hub: last || sources.some((source) => source.hub) ? hub : null, ...isKnown && { listed: hub, others, nameDigests: undefined },
        place: isHubs && isKnown ? AGENTS.length + listed.sources.indexOf(sources[0]!) / listed.sources.length : nth + i / all.length, gone: false,
      }));
      // the host keeps that of those in the hub, where another one may come into the place of a hidden one
      for (const source of sources.filter(({ hub }) => !hub)) {
        const by = source.names.filter((name) => this.#isHidden([name]));
        if (by.length > 0) for (const one of source.whose) this.#hiders.set(one, by);
      }
    }
    return accounts;
  }

  /** Reads one account by its `sources`, if that is due. Where the keys here do not do and the hub is still being asked, it answers what came of them (`first` of the next one): the hub's go on from there. */
  #look(id: string, sources: readonly Source[], listed: Listed, first?: Promise<Tried | undefined>): Promise<Tried | undefined> {
    return this.#turns.take(id, async () => {
      const { agent, account } = sources[0]!, came = await first, before = this.#known.get(id);
      if (!before) return;
      // whoever asked since then knows better what came of the keys here
      const tried = came && came.at === before.at ? came : undefined, more = tried ? sources.filter((source) => source.hub) : sources;
      if (tried?.isShown && more.length === 0) return;
      const isHidden = (): boolean => this.#known.get(id) !== before || this.#isOut(id, before) !== false, check = (): void => { if (isHidden()) throw new Fault("failed"); };
      // once the hub answers again, restore the account's earlier state instead of keeping a transient hub outage
      if (typeof listed !== "string" && isHubOutage(before.problem)) {
        const prev = before.was, base = keptOf(before);
        before.problem = prev?.problem ?? null;
        before.until = prev?.until;
        before.was = undefined;
        if (base) before.limit = { ...base, problem: before.problem, ...before.until ? { until: before.until } : { until: undefined } };
        if (before.soonest <= Date.now()) before.next = 0;
      }
      // what is known of a hidden one stays here unseen, with how long its maker is to be left alone
      if (isHidden()) return;
      const resting = sources.find((source) => source.resting)?.resting, hubAuth = sources.every((source) => source.auth), isResting = resting !== undefined || (listed === "late" && before.problem === "resting");
      if (!tried && before.next > Date.now()) {
        const { last, limit } = before;
        // restore or clear the local sign-in target against current sources
        const renew = before.problem === "signed_out"
          ? (last?.renew && sources.some(({ account }) => account.renew === last.renew) ? last.renew : sources.find(({ account }) => account.renew)?.account.renew)
          : undefined;
        if (last && last.renew !== renew) Object.assign(before, { last: { ...last, renew }, limit: limit && { ...limit, renew } });
        if (hubAuth && !before.problem) Object.assign(before, { problem: "hub_signed_out", until: undefined, at: Date.now() });
        else if (resting && (!before.problem || before.problem === "resting")) Object.assign(before, { problem: "resting", until: resting.until });
        else if (!isResting && before.problem === "resting") {
          const base = keptOf(before);
          Object.assign(before, { problem: null, until: undefined, limit: base && { ...base, problem: null, until: undefined } });
        }
        if (before.last && before.problem) before.limit = await standIn(sources, { ...before.last, ...before.until ? { until: before.until } : { until: undefined } }, before.problem, before.limit);
        return;
      }
      // fresh passive numbers (status line, Codex rollout, hub headers) skip an extra usage poll when the last full read is recent
      if (before.next > 0 && before.last?.read && Date.now() - before.last.read < RECENT_MS && !isResting && !sources.some((source) => source.auth)) {
        const passive = (await Promise.all(sources.flatMap(({ account }) => account.shown ? [account.shown()] : []))).find((told) => told && Date.now() - told.read < FRESH_MS && told.read > before.last!.read!);
        if (passive) { Object.assign(before, { limit: { ...mergeShown(before.last, passive, before.limit ?? before.last), problem: null, until: undefined }, problem: null, until: undefined, next: passive.read + FRESH_MS }); return; }
      }
      const { refused = 0 } = before;
      if (!tried && before.last && before.next > 0 && refused > Date.now() && !isResting && !hubAuth) {
        const limit = await standIn(sources, before.last, "failed", before.limit);
        if (!limit.problem) { Object.assign(before, { limit, next: Math.min(Date.now() + FRESH_MS, refused) }); return; }
      }
      const limit: Limit = { kind: "limit", id, agent, account: account.name, plan: null, read: null, windows: [], extra: null, ...keptOf(before), problem: null, until: undefined, renew: undefined };
      limit.plan ??= sources.find((source) => source.plan)?.plan ?? null;
      const put = (known: Partial<Known>): void => { Object.assign(before, { backoff: 0, refused: 0, was: undefined }, known); };
      let { problem, wait, quiet, backoff, hasNone, isRefused, renew } = tried ?? UNTRIED;
      for (const source of more) {
        try {
          let isRead = false;
          const left = await agentOf(agent)!.limits!.read(async (url, headers = {}, body) => {
            check();
            const answer = await source.get(check, url, { accept: "application/json", "user-agent": "ovis", ...headers }, body).catch((error: Error) => {
              if (!(error instanceof Fault)) quiet = Math.max(quiet, SOON_MS);
              throw error instanceof Fault ? error : new Fault(error.name === "TimeoutError" ? "timeout" : source.hub ? "hub_down" : "offline", LOOK_MS);
            });
            // where there was no key nobody was asked, and it may be tried again as soon as somebody signs in
            quiet = Math.max(quiet, SOON_MS);
            if (answer.ok) return await answer.json();
            const said = waitOf(answer.headers.get("retry-after")) || (answer.status === 429 ? FRESH_MS : 0);
            // also where the reader can do without this answer
            quiet = Math.max(quiet, said);
            backoff = Math.max(backoff, said);
            // it did not wait for this one, and what it told is known by now
            if (isRead) this.#rest(id, said);
            const { revoked } = agentOf(agent)!.limits!, kind = problemOf(answer.status, !revoked || (answer.status === 403 && revoked.test(await answer.text().catch(() => ""))));
            throw new Fault(source.hub && kind === "signed_out" ? "hub_signed_out" : kind, Math.max(FRESH_MS, said), said, answer.status);
          }, { ...source.account, ids: source.names }, check);
          isRead = true;
          // this key has none of it, and another one of the same account may
          if (!left) { hasNone = true; if (quiet > SOON_MS) break; continue; }
          const { name, ids, ...numbers } = left;
          const clean: Limit = { ...limit, spare: undefined, ...numbers, account: name ?? account.name, plan: left.plan ?? source.plan ?? null, read: Date.now(), problem: null, until: undefined };
          const state = source.resting ? "resting" : null, until = source.resting?.until, at = Date.now();
          put({ limit: state ? { ...clean, problem: state, ...until ? { until } : {} } : clean, last: clean, told: ids ?? before.told, problem: state, until, at, next: at + Math.max(FRESH_MS, quiet), soonest: at + quiet, ...backoff > 0 ? { backoff: at + backoff } : {} });
          return;
        } catch (error) {
          const fault = error instanceof Fault ? error : new Fault("unreadable");
          problem = fault.problem;
          isRefused &&= problem === "failed" && fault.status === 403;
          if (problem === "signed_out") renew ??= source.account.renew;
          wait = Math.max(wait, fault.wait);
          // its maker has had enough, by whichever key
          if (fault.quiet > 0) break;
        }
      }
      const at = Date.now(), goesOn = listed === "late" && backoff === 0, now = { problem, wait, quiet, backoff, hasNone, isRefused, renew };
      // where the hub had it the last time, what is known of it stays until that has told whether it has it still
      if (goesOn && before.hub !== null && before.limit) {
        Object.assign(before, { next: at + wait, soonest: at + quiet });
        return { ...now, at: before.at, isShown: false };
      }
      if (hasNone) put({ limit: null, last: null, problem: null, until: undefined, at, next: at + Math.max(FRESH_MS, quiet), soonest: at + quiet, ...backoff > 0 ? { backoff: at + backoff } : {} });
      else {
        let until: number | undefined;
        if (resting && !isHubOutage(problem) && problem !== "hub_signed_out" && problem !== "signed_out") { problem = "resting"; until = resting.until; }
        else if (problem === "slow_down") until = at + Math.max(wait, quiet);
        const last: Limit = problem === "signed_out" && renew ? { ...limit, renew } : limit;
        const shown = await standIn(sources, { ...last, ...until ? { until } : {} }, problem!, before.limit);
        put({ limit: shown, last, problem, until, at, next: at + wait, soonest: at + quiet, ...backoff > 0 ? { backoff: at + backoff } : {}, ...isRefused ? { refused: at + OLD_MS } : {} });
      }
      return goesOn ? { ...now, at, isShown: true } : undefined;
    });
  }

  /** The accounts that the program of `agent` is signed in to on this PC. */
  async #own(agent: string, notes: string[]): Promise<Source[]> {
    return (await agentOf(agent)?.limits?.accounts().catch((error: unknown) => void notes.push(`${agent} cannot be looked through (${kindOf(error)})`)) ?? []).map((account): Source => ({
      agent, account, names: account.ids, whose: [account.whose ?? account.ids[0]!], hub: false,
      async get(check, url, headers, body) {
        const key = await account.key();
        // nobody was asked: as soon as somebody signs in again, it is read
        if ("none" in key) throw new Fault(key.none, LOOK_MS, 0, key.none === "signed_out" ? 401 : 0);
        check();
        this.plan = key.plan ?? null;
        return await fetch(url, {
          ...body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, redirect: "error", signal: AbortSignal.timeout(15_000),
          headers: { ...body === undefined ? {} : { "content-type": "application/json" }, ...headers, ...key.as === null ? {} : { authorization: `${key.as ?? "Bearer"} ${key.key}` } },
        });
      },
    }));
  }

  /** The accounts of the hub (CLIProxyAPI), which asks in our place. */
  async #hub(hub: z.infer<typeof Hub>, secret: string): Promise<Told | "hub"> {
    const call = async (path: string, body?: unknown): Promise<unknown> => {
      if (this.#refused === secret) throw new Fault("hub_refused");
      const answer = await fetch(`${hub.url}/v8/management${path}`, {
        method: body ? "POST" : "GET", ...body ? { body: JSON.stringify(body) } : {}, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${hub.management_key}` },
      });
      if (answer.status === 401 || answer.status === 403) { this.#refused = secret; throw new Fault("hub_refused"); }
      if (!answer.ok) throw new Fault(body && AUTH_ERROR.test(await answer.text().catch(() => "")) ? "hub_signed_out" : body ? "hub" : "hub_down");
      return await answer.json();
    };
    /** Null where any of its accounts may be a hidden one, as it is lost which that was, or where none is to be read. */
    const marked = (): ReadonlyMap<string, readonly string[]> | null => {
      const there = this.#hiddenThere(secret), hidden = this.hidden();
      return !hidden || [...hidden].some((key) => key.includes(":cliproxy:") && !there.has(key)) ? null : there;
    };
    const isHidden = (names: readonly string[]): boolean => this.#isHidden(names);
    // the host may find that out by what the hub lists
    if (!this.lists && !marked()) return "hub";
    // asked anew each time: it gives an index that is free to somebody else
    const { files } = z.object({ files: z.array(z.unknown()) }).parse(await call("/credentials")), listed = files.flatMap((file) => {
      const { data } = HubFile.safeParse(file);
      if (!data || data.disabled || !agentOf(data.provider)?.limits?.inHub) return [];
      const { provider: agent, auth_index: index, email } = data, of = data.id_token?.chatgpt_account_id ?? named(data.account_id);
      // as the host writes them down
      const marks = [...email != null || of !== null ? [JSON.stringify([agent, JSON.stringify([email ?? null, of])])] : [], ...email != null ? [`email:${agent}:${email}`] : [], `index:${agent}:${index}`];
      return [{ data, of, key: `${agent}:cliproxy:${encodeURIComponent(data.name ?? index)}`, marks }];
    });
    const known = [...this.lists?.(digestOf(secret), listed.map(({ key, marks }) => ({ key, marks }))) ?? []];
    // somebody may have hidden one while the hub answered
    const moved = marked();
    if (!moved) return "hub";
    return { hidden: [...moved.keys()], sources: listed.map(({ data, of, key: id, marks }): Source => {
      const { provider: agent, auth_index: index, email } = data, name = email ?? data.name ?? index, workspace = agent === "codex" ? of : null;
      const noted = hubShown(agent, data.quota), state = hubState(data);
      const namesIn = (written: Marked): string[] => [id, ...[...written].filter(([, own]) => own.some((mark) => marks.includes(mark))).map(([key]) => key)];
      return {
        agent, account: { name, workspace, ...noted ? { shown: () => Promise.resolve({ windows: noted.windows, read: noted.read }) } : {} }, hub: true, plan: noted?.plan ?? null,
        ...state.resting ? { resting: state.resting } : {}, ...state.auth ? { auth: true } : {},
        names: [...new Set([...namesIn(moved), ...namesIn(known)])], whose: email || of ? marks.filter((mark) => email || !mark.startsWith("email:")) : marks.slice(-1),
        async get(check, url, header) {
          if (state.auth) throw new Fault("hub_signed_out");
          // somebody may have hidden it under the name it had before
          const written = marked();
          if (!written || isHidden(namesIn(written))) throw new Fault("failed");
          check();
          const answer = HubAnswer.parse(await call("/requests/api-call", { auth_index: index, method: "GET", url, header: { ...header, authorization: "Bearer $TOKEN$" } }));
          return new Response(answer.body, { status: answer.status_code, headers: Object.entries(answer.header ?? {}).filter(([name]) => name.toLowerCase() === "retry-after").map(([name, [value]]) => [name, value ?? ""]) });
        },
      };
    }) };
  }
}
