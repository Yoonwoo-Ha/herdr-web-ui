/** The usage providers clients before Devin know. */
const LEGACY_USAGE_PROVIDER_IDS = ["claude", "codex", "cursor", "copilot", "grok", "antigravity", "opencode"] as const;
export const USAGE_PROVIDER_IDS = [...LEGACY_USAGE_PROVIDER_IDS, "devin", "kimi"] as const;

/** The subscriptions whose plan limits GET /api/usage can read from a CLI's own sign-in. */
export type UsageProviderId = typeof USAGE_PROVIDER_IDS[number];

/**
 * Only an account named by its provider's unique person-scoped account ID can be matched across PCs:
 * place-keyed (`id@hash`), hub (`id:cliproxy:...`), workspace-only Codex keys without a user+workspace
 * pair (`codex:<user>__<workspace>`), and org/row-only OpenCode keys without an account+org pair
 * (`opencode:[<consoleHash>:]<account>__<org>`) stay local.
 */
export function isSharedUsageKey(usage: Pick<ProviderUsage, "id" | "key">): boolean {
  if (!usage.key.startsWith(`${usage.id}:`) || usage.key.startsWith(`${usage.id}:cliproxy:`)) return false;
  if (usage.id === "devin") return /^devin:[0-9a-f]{64}:.+$/u.test(usage.key);
  if (usage.id === "codex") {
    const rest = usage.key.slice("codex:".length);
    const sep = rest.indexOf("__");
    return sep > 0 && sep + 2 < rest.length;
  }
  if (usage.id === "opencode") {
    const rest = usage.key.slice("opencode:".length);
    const pair = rest.includes(":") ? rest.slice(rest.lastIndexOf(":") + 1) : rest;
    const sep = pair.indexOf("__");
    return sep > 0 && sep + 2 < pair.length;
  }
  return true;
}

/**
 * Subset of shared keys safe to advertise in peer discovery hashes: excludes guessable usernames
 * (`copilot:<login>`) and email-derived identifiers (`devin:<email>`) so an unmatched peer cannot
 * probe or link low-entropy identities outside the intersection.
 */
export function isPeerDiscoverableUsageKey(usage: Pick<ProviderUsage, "id" | "key">): boolean {
  if (!isSharedUsageKey(usage)) return false;
  if (usage.id === "copilot") return false;
  const rest = usage.key.slice(usage.id.length + 1);
  return !rest.includes("@");
}

export function knownUsageProviders(query: URLSearchParams): ReadonlySet<UsageProviderId> {
  const providers = query.get("providers");
  if (providers === null) return new Set(LEGACY_USAGE_PROVIDER_IDS);
  const advertised = new Set(providers.split(","));
  return new Set(USAGE_PROVIDER_IDS.filter((id) => advertised.has(id)));
}

/** One limit of a plan: how much of it is used and when it starts over. */
export interface UsageWindow {
  /** the span the limit counts over: a rolling session (5 hours), a day, a week or a billing month */
  readonly kind: "session" | "day" | "week" | "month";
  /** the model or quota a plan limits on its own ("Sonnet", "Premium"); null for the plan-wide limit */
  readonly scope: string | null;
  /** 0 to 100 */
  readonly used_percent: number;
  /** ISO 8601; null when the provider does not say */
  readonly resets_at: string | null;
  /** ISO 8601 time this window began counting; null when the provider states neither it nor the window's length */
  readonly starts_at: string | null;
  /**
   * ISO 8601 time this window was observed, set only when it comes from an older source than
   * `ProviderUsage.checked_at` (for example, a supplemental status-line window beside a live read).
   */
  readonly checked_at?: string;
  /**
   * Display name of the peer PC that supplied this individual window when `ProviderUsage.read_on`
   * is unset (so browser storage never caches peer-derived windows as this PC's native readings).
   */
  readonly read_on?: string;
}

/** One-off resets of a plan's limits that the account can still use, as the provider lists them (Codex). */
export interface UsageResets {
  /** how many are left to use; sent only when at least one is */
  readonly available: number;
  /** ISO 8601 time the soonest of them expires; null when the provider does not say */
  readonly expires_at: string | null;
}

/**
 * Usage paid for beyond the plan's limits, as the provider states it. `spend`: money spent this
 * billing period, in `currency` (ISO 4217) and its major units, against a monthly `limit` (null when
 * uncapped; Claude's extra usage). `balance`: credits left to spend (Codex); `balance` is null when
 * the provider says only that there are some, and `unlimited` when they do not run out. A `currency`
 * (ISO 4217) marks the balance as money in its major units rather than credits (Devin's extra-usage
 * wallet, which can go negative when the account owes).
 */
export type UsageCredits =
  | { readonly kind: "spend"; readonly currency: string; readonly used: number | null; readonly limit: number | null; readonly used_percent: number | null }
  | { readonly kind: "balance"; readonly balance: number | null; readonly unlimited: boolean; readonly currency?: string };

/**
 * Why a provider's numbers are missing or old: its sign-in expired or was refused; the provider
 * asked to slow down; the request failed; the macOS keychain holding the sign-in could not be
 * read from this server's session.
 */
export type UsageProblem = "expired" | "rate_limited" | "failed" | "locked";

/**
 * What a `failed` read ran into, where the server could tell: the provider answered with a server error (5xx, Claude's
 * 529 overload); it did not answer within the time allowed; it answered something that is not its usage (an HTML page,
 * no JSON); this PC could not reach it at all (DNS, a refused or dropped connection); the hub could not read the
 * account for us (it set the account aside, or its request failed).
 */
export type UsageFailure = "upstream" | "timeout" | "bad_response" | "network" | "hub";

/** A tool on the server's PC whose own record of an account's limits the server reads: Oh My Pi, Gajae Code. */
export type UsageRecorder = "omp" | "gjc";

/**
 * How long a tool may go without reading an account's limits before its record is one it has stopped updating. Either
 * tool reads again five minutes after its last read, give or take a quarter: this is three reads missed. The server
 * says so in `stale` with each report; a page ages the records of the report it holds against the same time.
 */
export const RECORDED_STALE_AFTER_MS: Readonly<Record<UsageRecorder, number>> = { omp: 15 * 60_000, gjc: 15 * 60_000 };

/**
 * Numbers the server did not read itself: another tool on its PC read them with that tool's own sign-in and kept
 * them in its store, and the server read that record. No sign-in of that tool is read and nothing is asked of the
 * provider for it, so the numbers are as old as that tool's last read.
 */
export interface UsageRecorded {
  readonly by: UsageRecorder;
  /** that tool has not read the limits for longer than it leaves between reads while it runs: they may have moved since */
  readonly stale: boolean;
  /**
   * Whether the server's PC also holds a sign-in of this account. True: `plan` and `problem` are that sign-in's, and
   * the record stands in for its numbers only. False: the account is known from the record alone.
   */
  readonly signed_in: boolean;
}

export interface ProviderUsage {
  readonly id: UsageProviderId;
  /**
   * One account of one provider, stable across reads: the provider and its account id, or, for a
   * sign-in that does not say whose it is, the provider and where it was found. A PC signed in to
   * two accounts of one provider lists both.
   */
  readonly key: string;
  /** whose plan this is, as its owner knows the account: an email, or a GitHub login; null when unknown */
  readonly account: string | null;
  /** the plan's name as the provider states it ("max", "pro"), when it does */
  readonly plan: string | null;
  /** the last numbers read; kept through a later failure, which `problem` then names */
  readonly windows: readonly UsageWindow[];
  /** limit resets left to use; absent when there are none. Kept through a later failure, like `windows` */
  readonly resets?: UsageResets;
  /** usage beyond the plan's limits; absent when the provider has none to show. Kept like `windows` */
  readonly credits?: UsageCredits;
  readonly problem: UsageProblem | null;
  /** With `problem` "failed": what the read ran into, when the server could tell. Absent otherwise, and from an older server. */
  readonly failure?: UsageFailure | undefined;
  /** ISO 8601 time `windows` were read; null when they never were */
  readonly checked_at: string | null;
  /**
   * Present when `windows` are another tool's record of this account's limits, read at `checked_at` by that tool, and
   * not a reading the server made with a sign-in of its own: `resets` and `credits`, no part of a record, are then absent.
   * Absent for every reading the server made itself.
   */
  readonly recorded?: UsageRecorded;
  /**
   * Claude's endpoint could not give this sign-in's limits (a 403 to a token that has not expired, as a blocked network
   * answers, a 429, or a failed read), and Claude's limits are not read from its status line on this PC yet: turning
   * that on (POST /api/usage/statusline) can stand in. Absent otherwise.
   */
  readonly statusline_offer?: true;
  /**
   * Present when this server substituted a newer reading of the same account from a connected peer PC.
   * Names that PC; `checked_at` is already translated onto this PC's clock. Absent when read on this PC
   * itself, and from older servers.
   */
  readonly read_on?: string;
  /**
   * Opaque group id shared by two or more rows in this report that meter the same account and quota
   * pool (for example, a local CLI sign-in and a connected hub credential for the same email and
   * Codex workspace). Present only when at least two rows in the report match; absent otherwise and
   * from older servers.
   */
  readonly same_account?: string;
}

/** One usage window exchanged between peer PCs; carries clock-skew-free `age_ms` only when older than the observation. */
export interface PeerUsageWindow extends Omit<UsageWindow, "checked_at"> {
  readonly age_ms?: number;
}

/** One numeric usage observation exchanged between connected peer PCs; carries no tokens, emails, or raw keys. */
export interface PeerUsageObservation {
  /** Stable opaque ID minted when the originating PC made this observation; preserved verbatim across hops. */
  readonly obs_id: string;
  /** Name of the PC where this observation originated. */
  readonly origin_pc: string;
  /** How old this observation was when sent, in ms (clock-skew free). */
  readonly age_ms: number;
  /** Milliseconds from observation to the origin's last confirmation. Relays preserve this offset. */
  readonly confirmed_after_ms?: number;
  readonly plan: string | null;
  readonly windows: readonly PeerUsageWindow[];
  readonly resets?: UsageResets;
  readonly credits?: UsageCredits;
  readonly recorded?: Pick<UsageRecorded, "by" | "stale">;
}

/** One shared account offered by a peer PC, keyed by an opaque SHA-256 hash (`key_hash`) so emails never cross the wire. */
export interface PeerUsageOffer {
  readonly id: UsageProviderId;
  readonly key_hash: string;
  /** Observation ID the sender already holds for this confirmed matched account (echo suppression when `reading` is omitted). */
  readonly have_obs_id?: string;
  /** The same relative confirmation offset, for the observation named by `have_obs_id`. */
  readonly confirmed_after_ms?: number;
  /** Present only after the receiver confirms `key_hash` in `matched` for its current `boot_id`. */
  readonly reading?: PeerUsageObservation;
}

/** POST /api/usage/peer request: a connected peer PC offers opaque shared-account hashes and any confirmed observations. */
export interface PeerUsageSyncRequest {
  readonly pc: string;
  /** Persistent opaque client ID for distinct bridge callers so a one-way receiver retires only the restarted client's prior boot. */
  readonly client_id?: string;
  /** Sender's current boot ID so a receiver can evict this peer's pushed readings if it later opts out, restarts, or is removed. */
  readonly boot_id?: string;
  readonly accounts: readonly PeerUsageOffer[];
  readonly refresh?: boolean;
}

/** One matched shared account returned by POST /api/usage/peer (intersection only). */
export interface PeerUsageMatch {
  readonly id: UsageProviderId;
  readonly key_hash: string;
  readonly reading: PeerUsageObservation;
}

/** POST /api/usage/peer response: opaque intersection hashes, acceptance receipts, readings, boot ID, and opt-in / warming flags. */
export interface PeerUsageSyncResponse {
  readonly boot_id: string;
  readonly enabled: boolean;
  /** False when the caller's credential is authorized for read-only opaque pull only (never publishing into shared peer cache). */
  readonly can_publish?: boolean;
  readonly warming?: boolean;
  /** Hashes from the request's `accounts` that this receiver also holds. */
  readonly matched: readonly string[];
  /** Hashes whose offered `reading` was retained/superseded, or whose `have_obs_id` is still held by this receiver. */
  readonly accepted: readonly string[];
  readonly readings: readonly PeerUsageMatch[];
}

/** GET and POST /api/usage/statusline: whether Claude's limits are read from its status line on this PC. */
export interface StatuslineState {
  /** Claude Code's status line is wrapped (apps/host/agents/claude/statusline-install.ts), and can be put back */
  readonly installed: boolean;
  /** false where the wrapper cannot run (Windows) */
  readonly supported: boolean;
}

/** GET /api/usage: only providers a CLI on this PC is signed in to are listed, once per account. */
export interface UsageReport {
  /**
   * The PC's clock, which the times are on (ISO time). A page ages a record by it: the record's age as the PC saw it
   * (this less `checked_at`) plus the time gone by on the device, never the device's clock against the PC's.
   * Absent from an older server, for whose records the page has only its own clock to ask.
   */
  readonly server_time?: string;
  readonly providers: readonly ProviderUsage[];
  /**
   * Providers with no account found on this PC (a hub's accounts may still be listed) whose sign-in may be kept where this PC cannot look: the
   * command that reads it is not installed (Antigravity's Linux keyring item needed `secret-tool`).
   * Sent by older servers only: a server now reads no Antigravity sign-in. Absent when there are none.
   */
  readonly missing_commands?: readonly MissingCommand[];
  /** Accounts this PC still lists that were removed from Ovis (POST /api/usage/accounts restores one). Absent when there are none. */
  readonly removed?: readonly ProviderUsage[];
}

export interface MissingCommand {
  readonly provider: UsageProviderId;
  readonly command: string;
}
