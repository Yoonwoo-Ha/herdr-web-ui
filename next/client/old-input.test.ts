import { afterAll, expect, it } from "bun:test";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
if (navigator.language === undefined) Object.defineProperty(navigator, "language", { value: "en", configurable: true });

const KEY = "export TOKEN=ghp_0123456789abcdefghijklmnopqrstuvwxyz", held = (text: string, v?: number): string => JSON.stringify({ text, at: 1_000, ...v && { v } });
const names = ["localStorage", "window"], had = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(() => { for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });

/** A browser's storage: what it holds are its own fields, and its methods are not. `read` hears of each that is asked for. */
function stand(holds: Record<string, string>, read: (name: string) => void = () => {}): Record<string, string> {
  const storage = Object.create({
    getItem: (name: string) => { read(name); return storage[name] ?? null; }, setItem: (name: string, value: string) => { storage[name] = value; }, removeItem: (name: string) => { delete storage[name]; },
  }) as Record<string, string>;
  Object.defineProperty(globalThis, "localStorage", { value: Object.assign(storage, holds), configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });
  return storage;
}

const LINE = "ovis:terminal-line:", PC = [{ address: "", connection: "live", entities: new Map([["pc", { kind: "pc", run: "first" }]]) } as unknown as PcView];
/** As a browser tells of what another tab wrote, null for what it took away. */
const wrote = (storage: Record<string, string>, key: string, newValue: string): void => { storage[key] = newValue; window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue })); };

/** What finds a key is loaded at its first use, which takes longer on a busy machine. */
const until = async (is: () => boolean): Promise<void> => { for (let left = 300; left > 0 && !is(); left -= 1) await Bun.sleep(10); };

// first, while nothing had to be looked at yet
it("shows no key that another tab writes later, however this one comes to read it, and shows a line that is none", async () => {
  const storage = stand({ "ovis:pane-lifetime:local": "first" }), { Drafts } = await import("./drafts.ts"), drafts = await Drafts.open(), seen = new Set<string>(), line = (pane: string): string => drafts.of(`|${pane}|line`).text;
  drafts.follow(PC);
  drafts.subscribe(() => { seen.add(line("w1:p1")); });
  expect(line("w1:p1")).toBe("");
  // with what finds a key still to be loaded, then with that there
  for (const text of ["ls -la", "ls -l"]) {
    wrote(storage, `${LINE}w1:p1`, KEY);
    expect(line("w1:p1")).toBe("");
    await until(() => storage[`${LINE}w1:p1`] === undefined);
    expect([line("w1:p1"), storage[`${LINE}w1:p1`]]).toEqual(["", undefined]);
    wrote(storage, `${LINE}w1:p1`, text);
    expect(line("w1:p1")).toBe(text);
  }
  // of a pane that is opened only then, without a word of it, and as a page that was put aside comes back
  storage[`${LINE}w1:p2`] = KEY;
  expect([line("w1:p2"), storage[`${LINE}w1:p2`]]).toEqual(["", undefined]);
  Object.assign(storage, { [`${LINE}w1:p1`]: KEY, [`${LINE}w1:p3`]: KEY });
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect([line("w1:p1"), Object.keys(storage)]).toEqual(["", ["ovis:pane-lifetime:local"]]);
  // nor does it stay among what left its pane, which this page would then speak of
  wrote(storage, "ovis:unsent:1", JSON.stringify({ machine_id: "local", kind: "line", text: KEY }));
  await until(() => storage["ovis:unsent:1"] === undefined);
  expect([drafts.left(""), storage["ovis:unsent:1"]]).toEqual([false, undefined]);
  wrote(storage, "ovis:unsent:2", JSON.stringify({ machine_id: "local", kind: "line", text: "git status" }));
  await until(() => drafts.left("") !== false);
  expect(drafts.left("")).toBe("restarted");
  expect([...seen].sort()).toEqual(["", "ls -l", "ls -la"]);
});

it("takes a key and what may be a password from this device before a draft can be read, and leaves all else as it is", async () => {
  const stays = {
    "ovis:pane-lifetime:local": "first",
    "ovis:settings": KEY, "ovis:composer-draft:w1:p1": KEY, "ovis:terminal-line:w1:p1": "ls -la", "ovis:terminal-draft:w1:p1": held("echo ", 2),
    "ovis:unsent:1": JSON.stringify({ kind: "line", text: "git status" }), "ovis:unsent:2": JSON.stringify({ kind: "held", text: "echo ", v: 2 }), "ovis:unsent:3": JSON.stringify({ kind: "message", text: KEY }), "ovis:unsent:4": "{",
    "ovis:pane-carried:1": JSON.stringify({ "ovis:composer-draft:w1:p1": "a word" }),
  };
  const storage = stand({
    ...stays, "ovis:terminal-line:w1:p2": KEY, "ovis:terminal-draft:w1:p2": held("hunter2"), "ovis:terminal-draft:w1:p3": "hunter2",
    "ovis:unsent:5": JSON.stringify({ kind: "line", text: KEY }), "ovis:unsent:6": JSON.stringify({ kind: "held", text: "hunter2" }),
    "ovis:pane-carried:2": JSON.stringify({ "ovis:composer-draft:w1:p1": "a word", "ovis:terminal-draft:w1:p1": held("hunter2"), "ovis:terminal-draft:w1:p2": held("echo ", 2) }), "ovis:pane-carried:3": JSON.stringify({ "ovis:terminal-draft:w1:p1": held("hunter2") }),
  });
  const { Drafts } = await import("./drafts.ts"), drafts = await Drafts.open();
  expect({ ...storage }).toEqual({ ...stays, "ovis:pane-carried:2": JSON.stringify({ "ovis:composer-draft:w1:p1": "a word", "ovis:terminal-draft:w1:p2": held("echo ", 2) }) });
  drafts.follow(PC);
  expect(["|w1:p1|line", "|w1:p2|line"].map((pane) => drafts.of(pane).text)).toEqual(["ls -la", ""]);
});

it("opens the drafts where a browser keeps nothing", async () => {
  Object.defineProperty(globalThis, "localStorage", { get: () => { throw new DOMException("", "SecurityError"); }, configurable: true });
  const { Drafts } = await import("./drafts.ts");
  expect((await Drafts.open()).of("|w1:p1|line").text).toBe("");
});
