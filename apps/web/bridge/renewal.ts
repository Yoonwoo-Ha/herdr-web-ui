import { renewsTo } from "../../../packages/wire/renew.ts";
import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import type { Updates } from "../../../packages/wire/updates.ts";
import type { Reached } from "../client/way.ts";

/** So long a PC has for an answer, and to begin with what it took on. */
const ANSWER_MS = 10_000, BEGINS_MS = 60_000;
/** A PC with nothing to offer is asked again only so often. */
const IDLE_MS = 30_000;
/** One that has not come back by then is not at it any more, as for a PC that another one updates (OWN_UPDATE_LIMIT_MS). */
const LIMIT_MS = 15 * 60_000;

/** The release whose update went wrong, kept on this device: the PC itself forgets that as it next looks for releases, and a page as it is loaded again. */
export interface Failures { get(): string | null; set(revision: string | null): void }
const inMemory = (): Failures => { let failed: string | null = null; return { get: () => failed, set: (revision) => { failed = revision; } }; };

type Ask = (target: string, init?: RequestInit) => Promise<Response>;

/**
 * The update of a PC that this device reaches by itself and whose Ovis is too old for these screens. Whoever opens such a
 * PC has it updated, once and only to a release that is seen here. Where that went wrong, the next try is somebody's press.
 */
export class Renewal {
  state: Reached["update"];
  #looks: Promise<void> | undefined;
  #idle = 0;
  #limit: ReturnType<typeof setTimeout> | undefined;
  /** What was asked for from here, when, and what the PC said was wrong before that. */
  #asked: { readonly at: number; readonly error: string | null } | undefined;

  /** The release that it is at. */
  #wanted: string | null = null;

  constructor(private readonly changed: () => void, private readonly failures = inMemory(), private readonly now: () => number = Date.now) {}

  /** Finds out how it stands, and begins it where nobody has. One look at a time. */
  look(ask: Ask): Promise<void> {
    if (this.now() < this.#idle) return Promise.resolve();
    return this.#looks ??= this.#look(ask, false).catch(() => { /* its connection goes as it starts anew: it is asked again */ }).finally(() => { this.#looks = undefined; });
  }

  /** Somebody pressed. Whether the PC took it on. */
  async press(ask: Ask): Promise<boolean> {
    await this.#looks;
    if (this.state === "runs") return true;
    this.#asked = undefined;
    await (this.#looks = this.#look(ask, true).catch(() => {}).finally(() => { this.#looks = undefined; }));
    return (this.state as Reached["update"]) === "runs";
  }

  /** It is seen: whatever was wrong is over. */
  done(): void { if (this.failures.get() !== null) this.failures.set(null); this.#asked = undefined; this.#idle = 0; this.#say(undefined); }

  /** Nobody asks for this PC any more. */
  close(): void { clearTimeout(this.#limit); }

  #say(state: Reached["update"]): void {
    if (this.state === state) return;
    this.state = state;
    clearTimeout(this.#limit);
    if (state === "runs") this.#limit = setTimeout(() => { this.#fail(this.#wanted); }, LIMIT_MS);
    this.changed();
  }

  #fail(revision: string | null): void {
    if (revision !== null && this.failures.get() !== revision) this.failures.set(revision);
    this.#say("failed");
  }

  async #look(ask: Ask, pressed: boolean): Promise<void> {
    const answer = await ask("/api/updates", { signal: AbortSignal.timeout(ANSWER_MS) });
    const told = answer.ok && !answer.headers.get("content-type")?.startsWith("text/html") ? await answer.json() as Updates : null;
    if (told?.phase === "building" || told?.phase === "restarting") {
      // it is at it: once it is not any more and still offers the same, that went wrong
      this.#asked = { at: -Infinity, error: null };
      this.#wanted = told.latest_revision;
      return this.#say("runs");
    }
    if (told?.phase === "checking") return;
    const revision = renewsTo(told);
    if (!told || revision === null) {
      this.#idle = this.now() + IDLE_MS;
      return this.#say(undefined);
    }
    const wrong = told.phase === "error" ? told.error ?? "" : null;
    if (this.#asked) {
      // what it says may still be from before it was asked
      if (wrong === this.#asked.error && this.now() - this.#asked.at < BEGINS_MS) return;
      return this.#fail(revision);
    }
    // one that went wrong before is not begun again by every page that is opened
    if (!pressed && (wrong !== null || this.failures.get() === revision)) return this.#fail(revision);
    this.#wanted = revision;
    // before it goes out: where no answer comes, the PC may have taken it on all the same, and is not asked twice
    this.#asked = { at: this.now(), error: wrong };
    const taken = await ask("/api/updates/install", { method: "POST", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, body: JSON.stringify({ expected_revision: revision }), signal: AbortSignal.timeout(ANSWER_MS) });
    const { code } = taken.ok ? {} : (await taken.json().catch(() => null) as { error?: { code?: string } } | null)?.error ?? {};
    if (taken.ok || code === "update_busy") return this.#say("runs");
    // this device may not have it updated, and nobody is told of a try that they did not make
    if (taken.status === 403) {
      this.#asked = undefined;
      this.#idle = this.now() + IDLE_MS;
      return this.#say(undefined);
    }
    this.#asked = { at: -Infinity, error: wrong };
    this.#fail(revision);
  }
}
