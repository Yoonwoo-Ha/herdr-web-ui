import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import type { AccountService } from "../../../packages/account/service.ts";
import { AccountServiceError, type DirectoryPc } from "../../../packages/account/service-wire.ts";
import { joins } from "./joins.ts";

const given = globalThis as { localStorage?: unknown }, before = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), kept = new Map<string, string>();
Object.defineProperty(given, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } } });
afterAll(() => { if (before) Object.defineProperty(given, "localStorage", before); else delete given.localStorage; });
beforeEach(() => { kept.clear(); });

const PC = "a".repeat(32), FIRST = "1".repeat(32), SECOND = "2".repeat(32), MINUTE = 60_000;
const listed = (more: Partial<DirectoryPc> = {}): DirectoryPc => ({ server_id: PC, label: "attic", added_at: new Date(Date.now() - MINUTE).toISOString(), last_seen_at: null, public_key: null, relay: null, admitted_at: null, unconfirmed: true, listing_id: FIRST, ...more });
const refuses = (status: number, code: string) => (): never => { throw new AccountServiceError(status, code, "a word of the service with a token in it"); };

let signIns = 0;
/** The account's service with `pcs` that wait, of a sign-in of its own; `did` is what was changed there. */
function account(pcs: DirectoryPc[], { own = true, admit = () => {}, remove = () => {} }: { own?: boolean; admit?: () => void; remove?: () => void | Promise<void> } = {}) {
  const did: string[] = [], session = { account: "acct", sign_in_id: `s${signIns += 1}` };
  const signedIn = {
    ownSignIn: async () => own, listUnconfirmedPcs: async () => [...pcs],
    admitPc: async (id: string, _signal: unknown, listing?: string) => { admit(); did.push(`add ${id} ${listing}`); },
    deletePc: async (id: string, listing?: string) => { await remove(); did.push(`remove ${id} ${listing}`); },
  };
  return { did, pcs, service: { session: async () => session, forSignIn: (of: unknown) => { expect(of).toBe(session); return signedIn; } } as unknown as AccountService };
}

it("adds the PC that was shown on a yes and on nothing before, and refuses that very one on a no", async () => {
  const { service, did } = account([listed()]), [one] = await joins(service);
  expect(did).toEqual([]);
  expect(await one!.add()).toBe("done");
  expect(await one!.refuse()).toBe("done");
  expect(did).toEqual([`add ${PC} ${FIRST}`, `remove ${PC} ${FIRST}`]);
});

it("adds nothing where another request took the place of the one that was shown, or it is gone", async () => {
  const { service, did, pcs } = account([listed()]), [one] = await joins(service);
  pcs[0] = listed({ listing_id: SECOND });
  expect(await one!.add()).toBe("changed");
  pcs.length = 0;
  expect(await one!.add()).toBe("changed");
  expect(did).toEqual([]);
});

it("asks nothing about a request that the service gives no id, as a no could take away another one", async () => {
  expect(await joins(account([listed({ listing_id: undefined as never }), listed({ listing_id: null })]).service)).toEqual([]);
});

it("takes it as replaced, and not as an old sign-in, where that happened while it was proven", async () => {
  const pcs = [listed()], { service } = account(pcs, { admit: () => { all.pcs[0] = listed({ listing_id: SECOND }); refuses(403, "session_not_fresh")(); } }), all = { pcs };
  const [one] = await joins({ session: () => service.session(), forSignIn: (of: Parameters<AccountService["forSignIn"]>[0]) => Object.assign(Object.create(service.forSignIn(of)) as object, { listUnconfirmedPcs: async () => [...all.pcs] }) } as unknown as AccountService);
  expect(await one!.add()).toBe("changed");
});

it("offers ten minutes at the most, less where the service says so, and looks at the clock again at the press", async () => {
  const old = listed({ added_at: new Date(Date.now() - 11 * MINUTE).toISOString() }), over = listed({ asking_until: new Date(Date.now() - 1).toISOString() });
  expect(await joins(account([old, over]).service)).toEqual([]);
  const soon = Date.now() + 30, { service, did } = account([listed({ asking_until: new Date(soon).toISOString() })]), [one] = await joins(service);
  expect(one!.until).toBe(soon);
  const { now } = Date;
  try { Date.now = () => soon + 1; expect(await one!.add()).toBe("expired"); } finally { Date.now = now; }
  expect(did).toEqual([]);
});

it("shows nobody anything who is signed out, or signed in with a code that anybody may have typed", async () => {
  expect(await joins({ session: async () => undefined } as unknown as AccountService)).toEqual([]);
  expect(await joins(account([listed()], { own: false }).service)).toEqual([]);
});

it("shows one that was put away on this device no more, and the next request of the same PC again", async () => {
  const { service, pcs } = account([listed()]), [one] = await joins(service);
  kept.set(one!.id, "1");
  expect(await joins(service)).toEqual([]);
  pcs[0] = listed({ listing_id: SECOND });
  expect((await joins(service)).length).toBe(1);
});

it("tells the name as one plain line, and of who asks only what the service saw", async () => {
  const [plain, seen] = await joins(account([listed({ label: "at\u202etic\nroom" }), listed({ server_id: "b".repeat(32), asking: { os: "linux", country: "KR", city: null } })]).service);
  expect(plain).toMatchObject({ name: "attic room", os: null, country: null, city: null });
  expect(seen).toMatchObject({ os: "Linux", country: "KR", city: null });
});

it.each([[403, "session_not_fresh", "old_sign_in"], [403, "own_sign_in_required", "other_sign_in"], [429, "pc_add_cap", "too_many"], [403, "two_step_required", "two_step"], [409, "listing_expired", "expired"], [409, "listing_changed", "changed"], [400, "unknown_pc", "changed"], [500, "http_error", "failed"]] as const)("says why it was not done: %i %s", async (status, code, why) => {
  const { service, did } = account([listed()], { admit: refuses(status, code), remove: refuses(status, code) }), [one] = await joins(service);
  expect([await one!.add(), await one!.refuse()]).toEqual([why, why]);
  expect(did).toEqual([]);
});

it("says that a no failed where the service never answers it, so that somebody can try again", async () => {
  const over = new AbortController(), timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => over.signal);
  try {
    const { service } = account([listed()], { remove: () => { over.abort(new DOMException("No answer in time", "TimeoutError")); return new Promise(() => {}); } }), [one] = await joins(service);
    expect(await one!.refuse()).toBe("failed");
  } finally { timeout.mockRestore(); }
});
