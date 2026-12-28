import { afterEach, beforeEach, expect, it } from "bun:test";
import { begin, endVisit, guided, leadTo, toGuide, visiting } from "./newScreens.ts";
import { countBack, goOnToNext, nextAddress, nextPane, nextShows, setReady } from "../../../../next/bridge/lib/nextShell.ts";

const PC = "a".repeat(32), OTHER = "b".repeat(32), at = `https://app.test/s/${PC}/`;
const leads = (url: string): string | null => nextAddress(url, (id) => id === PC);

it("leads from today's address of a pane to the same one on the new screens, whichever PC it is on", () => {
  expect(leads(at)).toBe(`/s/${PC}/next/#/`);
  expect(leads(`${at}#machine=local&pane=w1%3Ap2&view=chat`)).toBe(`/s/${PC}/next/#/pc/${PC}/pane/w1%3Ap2`);
  expect(leads(`${at}?machine=shell-pc-${OTHER}&pane=w1%3Ap2&view=terminal`)).toBe(`/s/${PC}/next/#/pc/${OTHER}/pane/w1%3Ap2/terminal`);
  expect(leads(`${at}#machine=local&pane=p1&view=chat&file=notes%2Fa.md`)).toBe(`/s/${PC}/next/#/pc/${PC}/pane/p1/file/notes%2Fa.md`);
  // one that the page's PC reaches, and no device of its own
  expect(nextPane(PC, "build-box", "p1")).toBe(`/pc/${PC}/pc/build-box/pane/p1`);
});

it("leads a link to a file in a tab of its own to its page there", () => {
  expect([`${at}#read=%2Fsrv%2Fa%20b.md%23L3&machine=local`, `${at}?read=~%2Fa.md&machine=shell-pc-${OTHER}`].map(leads)).toEqual([`/s/${PC}/next/#/pc/${PC}/file/%2Fsrv%2Fa%20b.md%23L3`, `/s/${PC}/next/#/pc/${OTHER}/file/~%2Fa.md`]);
});

it("leads a link for new work to the form there, with all that it says", () => {
  expect(leads(`${at}?new=workspace&cwd=%2Fsrv&name=Fix&agent=codex&first=Go`)).toBe(`/s/${PC}/next/#/pc/${PC}/new?cwd=%2Fsrv&name=Fix&agent=codex&first=Go`);
  expect(leads(`${at}#machine=shell-pc-${OTHER}&ws=w2-shop&pane=w2%3Ap1&view=chat&new=tab&agent=shell`)).toBe(`/s/${PC}/next/#/pc/${OTHER}/new/w2-shop?agent=shell`);
  expect(leads(`${at}?new=tab&ws=&pane=w2%3Ap1`)).toBe(`/s/${PC}/next/#/pc/${PC}/new/w2`);
  // whoever has begun to write one here goes on here, on that machine of that PC
  stand("sessionStorage", { [`ovis:new-session-draft:${PC}\nlocal\ntab:w2`]: "{}", [`ovis:new-session-draft:${OTHER}\nbox\nworkspace`]: "{}" });
  expect(["?new=tab&ws=w2-shop&name=Logs", "?new=workspace&machine=local", "?new=workspace&machine=", "?new=workspace&machine=box"].map((link) => leads(at + link))).toEqual([null, null, null, `/s/${PC}/next/#/pc/${PC}/pc/box/new`]);
});

it("leaves today's page what only that can do, and the PCs without the new screens", () => {
  for (const own of ["#offer=x", "#settings=devices", "?file=a.md", "#read=a.md&settings=usage", "#new=1", "?pane=p1#offer=x"]) expect(leads(at + own)).toBeNull();
  expect(leads(`https://app.test/s/${OTHER}/`)).toBeNull();
  expect(leads("https://app.test/#my-pcs")).toBeNull();
});

const had = new Map(["window", "history", "location", "document", "localStorage", "sessionStorage", "navigator"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
/** Today's page at `place`, a fragment or a query. It says where that went. */
function todays(place = "", id = PC): string[] {
  const went: string[] = [];
  const go = (url: string): void => { went.push(url); };
  const { href, origin, pathname, search, hash } = new URL(`https://app.test/s/${id}/${place}`);
  stand("location", { href, origin, pathname, search, hash, replace: go, assign: go });
  return went;
}
const has = { fetch: async () => new Response("", { headers: { "content-type": "text/event-stream" } }) };
beforeEach(() => {
  const storage = (): object => { const kept = new Map<string, string>(); return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } }; };
  stand("history", { state: null, replaceState: () => {} });
  stand("window", Object.assign(new EventTarget(), { history }));
  stand("document", { querySelector: (what: string) => what.includes(`"ovis-next"`) ? {} : null, documentElement: { dataset: {} } });
  stand("localStorage", storage());
  stand("sessionStorage", storage());
});
afterEach(() => { for (const [name, was] of had) { if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); } });

it("stays where a worker from before the new page would keep that as today's", async () => {
  const went = todays(), worker = (answers: boolean): void => { stand("navigator", { serviceWorker: { getRegistration: async () => ({ active: { postMessage: ({ type }: { type: string }, [port]: MessagePort[]) => { if (answers) port!.postMessage({ type }); } } }) } }); };
  worker(false);
  await goOnToNext(PC, has, "");
  expect([went, localStorage.getItem("ovis:next-ready")]).toEqual([[], null]);
});

it("goes on to the list once, also when the line broke first and today's page has picked a pane meanwhile", async () => {
  todays();
  await goOnToNext(PC, { fetch: async () => { throw new Error("the line broke"); } }, "");
  const went = todays("#machine=local&pane=w1%3Ap1");
  await goOnToNext(PC, has, "");
  await goOnToNext(PC, has, "");
  expect(went).toEqual([`/s/${PC}/next/#/`]);
});

it("does not go round for ever with a new page that cannot reach the PC, and goes on again once it could", async () => {
  countBack(PC, false);
  countBack(PC, false);
  todays();
  await goOnToNext(PC, has, "");
  expect(localStorage.getItem("ovis:next-ready")).toBe(JSON.stringify([[PC, null]]));
  countBack(PC, true);
  await goOnToNext(PC, has, "");
  expect(localStorage.getItem("ovis:next-ready")).toBe(JSON.stringify([[PC, ""]]));
});

/** A page's own copy of it, as each load has one. */
const load = (): Promise<typeof import("../../../../next/bridge/lib/nextShell.ts")> => import(`../../../../next/bridge/lib/nextShell.ts?${Math.random()}`);

it("leaves today's page to who uses it by then, and opens the new one at the next start", async () => {
  const went = todays(), page = await load();
  page.stayOnceUsed();
  window.dispatchEvent(new Event("pointerdown"));
  await page.goOnToNext(PC, has, "");
  expect(went).toEqual([]);
  (await load()).openNext();
  expect(went).toEqual([`/s/${PC}/next/#/`]);
});

it("opens today's page once after a start at which the new one showed nothing", async () => {
  setReady(PC, "");
  const went = todays();
  (await load()).openNext();
  localStorage.setItem("ovis:next-opened", String(Date.now() - 60_000));
  (await load()).openNext();
  // the app, which has a copy of its own
  await (await load()).goOnToNext(PC, has, "");
  expect(went.length).toBe(1);
  (await load()).openNext();
  nextShows();
  (await load()).openNext();
  expect(went.length).toBe(3);
});

it("leads back from the settings to the new page they were opened from, also from another PC's, and nowhere from today's page that is to stay", async () => {
  const from = `/s/${OTHER}/next/#/pc/${OTHER}/pane/w1%3Ap2`, went = todays(`#${new URLSearchParams({ settings: "menu", today: from }).toString()}`);
  (await load()).openNext();
  expect([went, visiting()]).toEqual([[], true]);
  endVisit();
  expect(went).toEqual([from]);
  setReady(PC, "");
  for (const to of ["", "//elsewhere.test/"]) for (const mark of ["#", "?"]) {
    todays(`${mark}${new URLSearchParams({ today: to }).toString()}`);
    (await load()).openNext();
    begin();
    expect(visiting()).toBe(false);
  }
});

it("leads whoever came from the new page for the settings to the terminal of a sign-in they began there", async () => {
  const went = todays(`#${new URLSearchParams({ settings: "menu", today: `/s/${OTHER}/next/#/` }).toString()}`);
  (await load()).openNext();
  expect(leadTo("local", "w1:p4")).toBe(true);
  endVisit();
  expect(went).toEqual([`/s/${PC}/next/#/pc/${PC}/pane/w1%3Ap4/terminal`]);
});

it("leads whoever opened the first run's guide from the settings to the pane it made", async () => {
  const went = todays(`#${new URLSearchParams({ settings: "menu", today: `/s/${OTHER}/next/#/` }).toString()}`);
  (await load()).openNext();
  toGuide();
  guided("w1:p9");
  expect(went).toEqual([`/s/${PC}/next/#/pc/${PC}/pane/w1%3Ap9`]);
});

it("leads a link for new work to its form also where today's page had to ask the PC first", async () => {
  const went = todays("#new=workspace&name=Fix");
  await (await load()).goOnToNext(PC, has, "");
  expect(went).toEqual([`/s/${PC}/next/#/pc/${PC}/new?name=Fix`]);
});

it("stays with today's page that somebody asked for also in a browser that keeps nothing", async () => {
  const went = todays("#today=&machine=local&pane=p1");
  stand("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("no storage"); } });
  (await load()).openNext();
  await (await load()).goOnToNext(PC, has, "");
  expect(went).toEqual([]);
});
