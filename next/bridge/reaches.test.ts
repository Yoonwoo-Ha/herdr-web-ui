import { afterAll, expect, it, spyOn } from "bun:test";
import { ACCOUNT_SESSION_EVENT, type AccountSession, memoryAccountStore } from "../../packages/account/store.ts";
import { accountHere } from "./reaches.ts";

const given = globalThis as unknown as Record<string, unknown>, before = { window: given["window"], StorageEvent: given["StorageEvent"] };
afterAll(() => { Object.assign(given, before); });

it("reads it again for whoever asks where it could not be read", async () => {
  const page = new EventTarget(), warn = spyOn(console, "warn").mockImplementation(() => {});
  Object.assign(given, { window: page, StorageEvent: Event });
  let fails = true;
  const account = accountHere({ get: async () => { if (fails) throw new Error("no store"); return { account: "ana" } as never; } });
  const warned = Promise.withResolvers<void>(), heard = Promise.withResolvers<void>();
  warn.mockImplementation(() => { warned.resolve(); });
  page.addEventListener("storage", () => heard.resolve(), { once: true });
  await warned.promise;
  fails = false;
  // the first read is over only a moment after it has failed
  const deadline = Date.now() + 5_000;
  while (account() === undefined) { if (Date.now() > deadline) throw new Error("It was not read again"); await Bun.sleep(5); }
  await heard.promise;
  expect(account()).toBe("ana");
  warn.mockRestore();
});

it("tells whose sign-in it is, not before that is read, and says so when it is another one", async () => {
  const page = new EventTarget();
  Object.assign(given, { window: page, StorageEvent: Event });
  const store = memoryAccountStore(), put = (account: string): Promise<void> => store.set("session", { account } as AccountSession);
  /** Once the page was told that something is otherwise; it is asked for before that is done. */
  const told = (): Promise<void> => new Promise((done) => { page.addEventListener("storage", () => done(), { once: true }); });
  await put("ana");
  let heard = told();
  const account = accountHere(store);
  expect(account()).toBeUndefined();
  await heard;
  expect(account()).toBe("ana");
  heard = told();
  await store.set("session", undefined);
  page.dispatchEvent(new Event(ACCOUNT_SESSION_EVENT));
  await heard;
  expect(account()).toBeNull();
  heard = told();
  await put("ben");
  page.dispatchEvent(new Event(ACCOUNT_SESSION_EVENT));
  await heard;
  expect(account()).toBe("ben");
});
