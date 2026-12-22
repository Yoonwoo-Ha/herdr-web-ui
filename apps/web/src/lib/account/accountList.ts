import type { AccountSession } from "../../../../../packages/account/store.ts";

/** How long a read may keep the next one waiting. A later one then takes its place, so an answer that never comes (a phone that slept) stops nothing. */
export const READ_HOLDS_MS = 10_000;

/** One of the account's lists as last read. All three undefined: no sign-in is stored. With a sign-in alone: another account's list went, and its own is being read. */
export interface AccountRead<T> {
  /** the sign-in it was read with; undefined too when no stored one could be read yet */
  readonly session: AccountSession | undefined;
  /** the last answer, kept through reads that fail; undefined while there was none */
  readonly value: T | undefined;
  /** why the last read failed; undefined once one answered */
  readonly error: unknown;
}

export const SIGNED_OUT: AccountRead<never> = { session: undefined, value: undefined, error: undefined };

export interface AccountListHost {
  /** the stored sign-in (AccountService.session) */
  readonly signIn: () => Promise<AccountSession | undefined>;
  /** whether two copies are one sign-in (service-wire.ts, sameSignIn); given, as the model (formal/account-list.tla.ts) cannot load that module */
  readonly same: (a: AccountSession, b: AccountSession) => boolean;
  /** calls `heard` whenever another sign-in may be stored, or none, in this tab or another one; answers how to stop */
  readonly hear: (heard: () => void) => () => void;
  readonly now: () => number;
  /** runs `run` after `ms`; answers how to call it off */
  readonly later: (run: () => void, ms: number) => () => void;
}

/** A read under way: `serves` is the last call it answers, and `over` ends with it, landed or not. */
interface Out {
  readonly session: AccountSession;
  readonly serves: number;
  readonly over: PromiseWithResolvers<void>;
  /** `over`, or READ_HOLDS_MS gone by */
  readonly free: PromiseWithResolvers<void>;
  readonly cancel: () => void;
  slow: boolean;
}

/**
 * One of the account's lists, for everything on the page that shows it (accountLists.ts), under the rules a read of the
 * account has (relay/accountRefresh.ts):
 * - only the stored sign-in's answer is shown: one that comes after a sign-out or another sign-in goes unseen, and
 *   another account's list goes before its own is read, which is as soon as the change of sign-in is heard;
 * - a stored sign-in that cannot be read changes nothing shown but that the read failed;
 * - one read at a time. It answers every call made before it asked the service, and one more answers those made since;
 * - a read that fails keeps the list last read, and says that it failed.
 * It is read and kept only while something shows it.
 */
export class AccountList<T> {
  private shown: AccountRead<T> | null = null;
  private out: Out | null = null;
  private calls = 0;
  /** the last call answered */
  private served = 0;
  private last: { readonly at: number; readonly read: Promise<AccountRead<T> | null> } | null = null;
  /** changes of the stored sign-in heard of: a read of it begun before the last one may say what was stored before */
  private changes = 0;
  private readonly watchers = new Set<() => void>();
  private deafen: (() => void) | null = null;

  constructor(private readonly ask: (session: AccountSession) => Promise<T>, private readonly host: AccountListHost) {}

  /** The list as last read; null until a read ended. */
  readonly get = (): AccountRead<T> | null => this.shown;

  readonly watch = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    this.deafen ??= this.host.hear(() => { void this.heard(); });
    return () => {
      this.watchers.delete(changed);
      if (this.watchers.size > 0) return;
      this.deafen?.();
      this.deafen = null;
      this.end();
      this.show(null);
    };
  };

  /** Reads the list again, and answers what is shown once a read that began after this call ended: that list, or the one of a sign-in stored since, which may still be on its way. Never rejects. */
  read(): Promise<AccountRead<T> | null> {
    const read = this.answer(++this.calls);
    this.last = { at: this.host.now(), read };
    return read;
  }

  /** `read`, or the read last asked for when that was within `ms`: for a window that came back. */
  readAfter(ms: number): Promise<AccountRead<T> | null> {
    return this.last !== null && this.host.now() - this.last.at < ms ? this.last.read : this.read();
  }

  /** Ends once the read under way has, and any that took its place; at once while none is. */
  async settled(): Promise<void> {
    for (let out = this.out; out !== null; out = this.out) await out.over.promise;
  }

  private async answer(call: number): Promise<AccountRead<T> | null> {
    while (this.watchers.size > 0) {
      const { changes } = this;
      let session: AccountSession | undefined;
      let unread: AccountRead<T> | undefined;
      try { session = await this.host.signIn(); } catch (error) { unread = this.kept(error); }
      if (this.watchers.size === 0 || this.served >= call) break;
      if (changes !== this.changes) continue;
      if (unread !== undefined) { this.show(unread); break; }
      if (session === undefined) { this.signedOut(); break; }
      const under = this.out;
      const out = under !== null && this.host.same(under.session, session) && (!under.slow || under.serves >= call) ? under : this.start(session);
      await (out.serves >= call ? out.over : out.free).promise;
      if (this.served >= call) break;
    }
    return this.shown;
  }

  /** The stored sign-in may have changed: the list of one that is stored no more goes now, and the one stored since has its own read. */
  private async heard(): Promise<void> {
    const change = ++this.changes;
    let session: AccountSession | undefined;
    try { session = await this.host.signIn(); } catch { return; }
    if (change !== this.changes) return;
    const of = this.out?.session ?? this.shown?.session;
    // nothing was read yet: nothing asked for it
    if (this.out === null && this.shown === null) return;
    if (session === undefined) this.signedOut();
    else if (of === undefined || !this.host.same(of, session)) this.start(session);
  }

  /** What is shown, said to have failed. */
  private kept(error: unknown): AccountRead<T> {
    return { session: this.shown?.session, value: this.shown?.value, error };
  }

  /** No sign-in is stored any more: its list goes now, with any answer still on its way. */
  private signedOut(): void {
    this.end();
    this.show(SIGNED_OUT);
  }

  private start(session: AccountSession): Out {
    this.end();
    if (this.shown !== null && this.shown.session?.account !== session.account) this.show({ session, value: undefined, error: undefined });
    const free = Promise.withResolvers<void>();
    const out: Out = { session, serves: this.calls, over: Promise.withResolvers<void>(), free, slow: false,
      cancel: this.host.later(() => { out.slow = true; free.resolve(); }, READ_HOLDS_MS) };
    this.out = out;
    void this.land(out);
    return out;
  }

  private async land(out: Out): Promise<void> {
    let value = this.shown?.value;
    let error: unknown;
    try { value = await this.ask(out.session); } catch (failed) { error = failed; }
    let landed: AccountRead<T> = { session: out.session, value, error };
    let still: AccountSession | undefined = out.session;
    try { still = await this.host.signIn(); } catch (unread) { landed = this.kept(unread); }
    if (this.out !== out) return;
    // the answer was on its way while another sign-in was stored, or none: its calls are answered by a read of that one
    if (still === undefined) this.signedOut();
    else if (!this.host.same(still, out.session)) this.start(still);
    else {
      this.served = out.serves;
      this.show(landed);
      this.end();
    }
  }

  /** Ends the read under way: an answer it still gets goes unseen. */
  private end(): void {
    const out = this.out;
    this.out = null;
    out?.cancel();
    out?.free.resolve();
    out?.over.resolve();
  }

  private show(read: AccountRead<T> | null): void {
    if (read === this.shown) return;
    this.shown = read;
    for (const changed of [...this.watchers]) changed();
  }
}
