import { expect, it } from "bun:test";

import type { AccountSession } from "../../../../../packages/account/store.ts";
import { sameSignIn } from "../../../../../packages/account/service-wire.ts";
import { until } from "../test-helpers.ts";
import { AccountList, READ_HOLDS_MS, SIGNED_OUT } from "./accountList.ts";

const session = (account: string, sign_in_id = account): AccountSession => ({ service: "https://account.test", account, provider: "github",
  access_token: "a", refresh_token: `r-${sign_in_id}`, expires_at: 0, sign_in_id });

/** A list some place shows, whose reads the test answers one by one; `timers` run when the test says. */
function made() {
  const asks: { account: string; answer: (value: string) => void; fail: () => void }[] = [];
  const state: { stored: AccountSession | undefined; storeFails: boolean; now: number; /** while set, reads of the stored sign-in wait here for the test */ held: ((failed?: Error) => void)[] | null } =
    { stored: session("mine"), storeFails: false, now: 0, held: null };
  const timers = new Set<() => void>();
  const ears = new Set<() => void>();
  const list = new AccountList<string>(({ account }) => new Promise((resolve, reject) => { asks.push({ account, answer: resolve, fail: () => reject(new Error("503")) }); }), {
    signIn: async () => {
      if (state.storeFails) throw new Error("no storage");
      const { stored, held } = state;
      if (held !== null) await new Promise<void>((resolve, reject) => { held.push((failed) => { if (failed) reject(failed); else resolve(); }); });
      return stored;
    },
    same: sameSignIn, now: () => state.now,
    hear: (heard) => { ears.add(heard); return () => { ears.delete(heard); }; },
    later: (run) => { timers.add(run); return () => { timers.delete(run); }; },
  });
  const seen: (string | undefined)[] = [];
  const leave = list.watch(() => { seen.push(list.get()?.value); });
  /** Stores a sign-in, or none, and says so. */
  const signs = (stored: AccountSession | undefined) => { state.stored = stored; for (const heard of ears) heard(); };
  return { list, asks, state, timers, ears, signs, seen, leave };
}
type Made = ReturnType<typeof made>;
/** The request the service was asked for as its `n`th. */
async function request({ asks }: Made, n: number): Promise<Made["asks"][number]> {
  await until(() => asks.length >= n, `request ${n}`);
  return asks[n - 1]!;
}
/** Reads the list, its request (the `n`th) ending as `end` says. */
async function reads(on: Made, n: number, end: (ask: Made["asks"][number]) => void) {
  const read = on.list.read();
  end(await request(on, n));
  return (await read)!;
}

it("answers the calls made before it asked with one read, and those made since with one more after it", async () => {
  const on = made();
  const first = [on.list.read(), on.list.read()];
  const one = await request(on, 1);
  const since = [on.list.read(), on.list.read()];
  one.answer("one");
  expect((await Promise.all(first)).map((read) => read?.value)).toEqual(["one", "one"]);
  (await request(on, 2)).answer("two");
  expect((await Promise.all(since)).map((read) => read?.value)).toEqual(["two", "two"]);
  expect(on.asks).toHaveLength(2);
});

it("keeps the list through a read that fails, says so, and says nothing once one answers", async () => {
  const on = made();
  const said = ({ value, error }: { value: string | undefined; error: unknown }) => ({ value, failed: error !== undefined });
  expect(said(await reads(on, 1, (ask) => ask.fail()))).toEqual({ value: undefined, failed: true });
  expect(said(await reads(on, 2, (ask) => ask.answer("one")))).toEqual({ value: "one", failed: false });
  expect(said(await reads(on, 3, (ask) => ask.fail()))).toEqual({ value: "one", failed: true });
  expect(said(await reads(on, 4, (ask) => ask.answer("two")))).toEqual({ value: "two", failed: false });
});

it("shows nothing of a read whose sign-in another took the place of, and answers its call with that one's list", async () => {
  const on = made();
  await reads(on, 1, (ask) => ask.answer("mine"));
  const again = on.list.read();
  const late = await request(on, 2);
  on.state.stored = session("other");
  late.answer("mine, late");
  const theirs = await request(on, 3);
  expect(theirs.account).toBe("other");
  theirs.answer("theirs");
  expect(await again).toMatchObject({ session: { account: "other" }, value: "theirs" });
  // the first account's list went before the other's was read
  expect(on.seen).toEqual(["mine", undefined, "theirs"]);
});

it("keeps the account's list while a new sign-in to the same account reads it", async () => {
  const on = made();
  await reads(on, 1, (ask) => ask.answer("one"));
  on.state.stored = session("mine", "again");
  expect(await reads(on, 2, (ask) => ask.fail())).toMatchObject({ session: { sign_in_id: "again" }, value: "one" });
  expect(on.seen).toEqual(["one", "one"]);
});

it("ends signed out when the sign-in went while its read was on the way, and takes no late answer once a sign-out was heard", async () => {
  const on = made();
  const read = on.list.read();
  const first = await request(on, 1);
  on.state.stored = undefined;
  first.answer("late");
  expect(await read).toBe(SIGNED_OUT);
  on.state.stored = session("mine");
  const ended = on.list.read();
  const second = await request(on, 2);
  on.signs(undefined);
  await until(() => on.list.get() === SIGNED_OUT, "the sign-out");
  second.answer("late");
  expect(await ended).toBe(SIGNED_OUT);
  expect(on.seen).not.toContain("late");
});

it("drops another account's list as soon as that sign-in is heard of, and reads its own unasked", async () => {
  const on = made();
  on.signs(session("mine"));
  await reads(on, 1, (ask) => ask.answer("mine"));
  // the same sign-in written again (its tokens were refreshed) is no change
  on.signs(session("mine"));
  on.signs(session("other"));
  const theirs = await request(on, 2);
  expect(on.list.get()).toEqual({ session: session("other"), value: undefined, error: undefined });
  theirs.answer("theirs");
  await until(() => on.list.get()?.value === "theirs", "the other account's list");
  expect(on.seen).toEqual(["mine", undefined, "theirs"]);
  // a sign-in that cannot be read says nothing of the list shown
  on.state.storeFails = true;
  on.signs(undefined);
  on.state.storeFails = false;
  expect(on.list.get()?.value).toBe("theirs");
  on.signs(undefined);
  await until(() => on.list.get() === SIGNED_OUT, "the sign-out");
  expect(on.asks).toHaveLength(2);
});

it.each(["a sign-out heard", "a call made while signed out"])("keeps the sign-in stored since when the older read of %s answers last", async (older) => {
  const on = made();
  await reads(on, 1, (ask) => ask.answer("mine"));
  const held: NonNullable<Made["state"]["held"]> = on.state.held = [];
  if (older === "a sign-out heard") on.signs(undefined);
  else { on.state.stored = undefined; void on.list.read(); }
  on.signs(session("other"));
  on.state.held = null;
  held[1]!();
  const theirs = await request(on, 2);
  held[0]!();
  theirs.answer("theirs");
  await until(() => on.list.get()?.value === "theirs", "the other account's list");
});

it("says nothing of an older read of the sign-in that fails after a later call was answered, or once nothing shows the list", async () => {
  const on = made();
  const held: NonNullable<Made["state"]["held"]> = on.state.held = [];
  const older = [on.list.read(), on.list.read()];
  on.state.held = null;
  await reads(on, 1, (ask) => ask.answer("one"));
  held[0]!(new Error("no storage"));
  await older[0];
  expect(on.list.get()).toMatchObject({ value: "one", error: undefined });
  on.leave();
  held[1]!(new Error("no storage"));
  await older[1];
  expect(on.list.get()).toBeNull();
});

it("lets a later call past a read that outlasted its hold, whose answer then goes unseen", async () => {
  const on = made();
  const stuck = on.list.read();
  const old = await request(on, 1);
  const next = on.list.read();
  for (const run of on.timers) run();
  (await request(on, 2)).answer("new");
  expect(await Promise.all([stuck, next])).toMatchObject([{ value: "new" }, { value: "new" }]);
  old.answer("old");
  expect(await reads(on, 3, (ask) => ask.fail())).toMatchObject({ value: "new" });
  expect(on.seen).not.toContain("old");
  // the service's own reads of the devices end within 8 s: a hold as short would let two of them run at once
  expect(READ_HOLDS_MS).toBeGreaterThan(8_000);
});

it("says a stored sign-in that cannot be read as a failed read, keeping the list", async () => {
  const on = made();
  on.state.storeFails = true;
  expect(await on.list.read()).toMatchObject({ session: undefined, value: undefined, error: { message: "no storage" } });
  on.state.storeFails = false;
  await reads(on, 1, (ask) => ask.answer("one"));
  on.state.storeFails = true;
  expect(await on.list.read()).toMatchObject({ session: { account: "mine" }, value: "one", error: { message: "no storage" } });
});

it("shows nothing new of an answer whose sign-in could not be read again, and says that it failed", async () => {
  const on = made();
  const first = on.list.read();
  const unknown = await request(on, 1);
  on.state.storeFails = true;
  unknown.answer("whose?");
  expect(await first).toMatchObject({ value: undefined, error: { message: "no storage" } });
  on.state.storeFails = false;
  await reads(on, 2, (ask) => ask.answer("one"));
  const again = on.list.read();
  const late = await request(on, 3);
  on.state.storeFails = true;
  late.answer("two");
  expect(await again).toMatchObject({ session: { account: "mine" }, value: "one", error: { message: "no storage" } });
});

it("is forgotten once nothing shows it, and is not read then", async () => {
  const on = made();
  const read = on.list.read();
  const late = await request(on, 1);
  on.leave();
  late.answer("late");
  expect(await read).toBeNull();
  expect(await on.list.read()).toBeNull();
  expect({ asks: on.asks.length, shown: on.list.get(), seen: on.seen, timers: on.timers.size, ears: on.ears.size }).toEqual({ asks: 1, shown: null, seen: [], timers: 0, ears: 0 });
});

it("reads for a window that came back only once the last call is old enough", async () => {
  const on = made();
  await reads(on, 1, (ask) => ask.answer("one"));
  on.state.now = 29_999;
  expect((await on.list.readAfter(30_000))?.value).toBe("one");
  expect(on.asks).toHaveLength(1);
  on.state.now = 30_000;
  void on.list.readAfter(30_000);
  const second = await request(on, 2);
  // back again while that read is on its way: its answer is waited for, not the one before
  const again = on.list.readAfter(30_000);
  second.answer("two");
  expect((await again)?.value).toBe("two");
  expect(on.asks).toHaveLength(2);
});
