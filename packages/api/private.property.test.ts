import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest, type Mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { type Allows, COLLIE } from "../wire/v1.ts";
import { runtimeOf } from "./collie.fixture.ts";
import { Collies } from "./collie.ts";
import { core } from "./core.ts";
import { Disk, isDocument, type Refusal } from "./disk.fixture.ts";
import { herdr } from "./herdr.ts";
import type { Host, Next } from "./index.ts";
import { leadsOut, meant } from "./lib/outside.fixture.ts";
import { type Agent, asks, played } from "./played.fixture.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";

const root = mkdtempSync(join(tmpdir(), "documents-")), home = join(root, "home"), kept = { ...process.env }, platform = process.platform;
const DEVICE = { endpoint: "https://push.example/phone", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" }, language: "en", wishes: { questions: true, finished: "always", failed: true } };
const USAGE = { config: { creditUsagePercent: 25, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: 1_900_000_000 } } };
/** One account is signed in to on this PC, whose limit is shown. */
const host: Partial<Host> = { usage: () => true };

let service: Mock<typeof fetch>, warned: Mock<typeof console.warn>, spies: { mockRestore(): void }[], called: number, runs = 0;
beforeAll(() => {
  // nor is the keychain asked of whoever runs this on a Mac
  Object.defineProperty(process, "platform", { value: "linux" });
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "OPENCODE_DB", "OPENCODE_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_APP_DATA_DIR", "KIMI_CODE_HOME"]) delete process.env[name];
  process.env["HOME"] = process.env["USERPROFILE"] = home;
  mkdirSync(join(home, ".grok"), { recursive: true });
  writeFileSync(join(home, ".grok", "auth.json"), JSON.stringify({ main: { key: "key", user_id: "one", email: "one@example.com" } }));
});
afterAll(() => { Object.defineProperty(process, "platform", { value: platform }); Object.assign(process.env, kept); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  called = 0;
  service = spyOn(globalThis, "fetch").mockImplementation((async (url: string, init?: RequestInit) => { if (meant(url, init) !== DEVICE.endpoint) return Response.json(USAGE); called += 1; return new Response(null, { status: 201 }); }) as unknown as typeof fetch);
  warned = spyOn(console, "warn").mockImplementation(() => {});
  spies = [service, leadsOut(), warned, spyOn(console, "error").mockImplementation((...said) => { console.warn(...said); })];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); jest.useRealTimers(); });

const pass = async (seconds: number): Promise<void> => {
  for (let i = 0; i <= seconds; i++) { if (i > 0) jest.advanceTimersByTime(1_000); for (let turn = 0; turn < 60; turn++) await Promise.resolve(); }
};
/** A folder with these files in it. */
function folderOf(files: Iterable<readonly [name: string, text: string]>): string {
  const folder = join(root, `${++runs}`);
  mkdirSync(folder);
  for (const [name, text] of files) writeFileSync(join(folder, name), text);
  return folder;
}
/** Ovis as it begins in this folder, so many hours after it was there first. */
function begins(folder: string, hours: number): { next: Next; now: Agent } {
  jest.clearAllTimers();
  jest.setSystemTime(Date.UTC(2027, 0, 1, hours));
  const now: Agent = { status: "working", since: Date.now(), asks: null, opens: null };
  return { next: played(folder, now, host), now };
}

/** So much happens that Ovis has something to write into each of its documents. Whether the device was called for the question. */
async function minute({ next, now }: ReturnType<typeof begins>): Promise<boolean> {
  const before = called, does = async (method: string, path: string, given?: object): Promise<void> => { await asks(next, method, path, given).catch(() => { /* whoever asked is told */ }); };
  const turns = (status: Agent["status"], question: string | null): void => { Object.assign(now, { status, since: Date.now(), asks: question }); };
  await does("GET", "alerts");
  await does("PUT", "alerts", { ...DEVICE, language: new Date().getUTCHours() % 2 ? "ko" : "en" });
  await does("GET", "limits");
  turns("blocked", `Proceed at ${Date.now()}?`);
  await pass(13);
  const wasCalled = called > before;
  turns("done", null);
  await pass(2);
  await does("POST", "panes/p/seen", { since: now.since });
  now.opens = Date.now() + 3_600_000;
  await does("POST", "panes/p/later", { request: crypto.randomUUID(), conversation: "c", entry: "e", text: "Go on" });
  next.socket(new URL(`http://pc/v1/panes/p/terminal?viewer=${runs}&columns=90&rows=30&fit=always`), true)!.bind({ send() {}, close() {} });
  await pass(17);
  return wasCalled;
}

/** Each document as Ovis wrote it, by its name. */
let written: ReadonlyMap<string, string> | undefined;
async function documents(): Promise<ReadonlyMap<string, string>> {
  if (written) return written;
  const folder = folderOf([]), ovis = begins(folder, 0);
  await minute(ovis);
  await ovis.next.stop();
  using disk = new Disk(folder);
  return written = new Map([...disk.files()].filter(([name]) => isDocument(name)));
}

/** `part`: a newer Ovis has written one of its parts. */
type Damage = { is: "empty" | "bytes" | "other"; text: string } | { is: "cut"; at: number } | { is: "part"; at: number };
/** JSON that no document of ours is, as that of a newer Ovis may be. */
const NEWER = { v: 2, rows: [{ id: "one" }] }, OTHERS = [5, null, [null], [[1]], NEWER, { v: 2, rows: { p: [] } }];
const isJson = (text: string): boolean => { try { JSON.parse(text); return true; } catch { return false; } };
const damage: fc.Arbitrary<Damage> = fc.oneof(
  fc.constantFrom("\0\0\0\0", "\n").map((text): Damage => ({ is: "empty", text })), { weight: 4, arbitrary: fc.double({ min: 0, max: 1, noNaN: true }).map((at): Damage => ({ is: "cut", at })) }, fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }).map((at): Damage => ({ is: "part", at })),
  fc.string({ maxLength: 40, unit: "binary" }).filter((text) => /[^\s\0]/.test(text)).map((text): Damage => ({ is: isJson(text) ? "other" : "bytes", text })),
);
/** Each of the documents as one that a power cut has emptied, as each of the others, and with a part of a newer Ovis. */
const each = (names: readonly string[]): [string, Damage][] => names.flatMap((name) => [...["", ...OTHERS.map((value) => JSON.stringify(value))].map((text): Damage => ({ is: text ? "other" : "empty", text })), { is: "part" as const, at: 0 }].map((how): [string, Damage] => [name, how]));
/** The parts of a document that are read by themselves. */
const partsOf = (text: string): string[] => { try { const value: unknown = JSON.parse(text); return value !== null && typeof value === "object" ? Object.values(value).map((part) => JSON.stringify(part)) : [text]; } catch { return [text]; } };
/** The document with one of its parts as a newer Ovis has it. */
function withNewer(whole: string, at: number): string {
  const all = JSON.parse(whole) as Record<string, unknown>, names = Object.keys(all);
  all[names[Math.floor(at * names.length)] ?? 0] = NEWER;
  return JSON.stringify(all);
}
/** What stands in the document now, and what of that nobody can read: null where nothing is lost. */
function damaged(name: string, whole: string, how: Damage): { text: string; lost: string[] | null } {
  const isLines = name.endsWith(".jsonl"), text = how.is === "cut" ? whole.slice(0, Math.floor(how.at * whole.length)) : how.is === "part" ? isLines ? JSON.stringify(NEWER) : withNewer(whole, how.at) : how.text;
  if (how.is === "part" && !isLines) return { text, lost: [JSON.stringify(NEWER)] };
  // one with a line for each thing goes on behind a line that is cut, with which nothing is lost
  if (isLines) return how.is === "cut" ? { text, lost: null } : { text: `${text}\n${whole}`, lost: text.split("\n").some(Boolean) ? partsOf(text) : null };
  return { text, lost: how.is === "empty" ? [] : text === whole ? null : partsOf(text) };
}
/** Checks that the log names the document. */
function says(name: string, isLost: boolean): void { expect(warned.mock.calls.flat().map(String).some((said) => said.includes(name)), `The log says: ${warned.mock.calls.flat().join("\n")}`).toBe(isLost); }
/** Checks that what nobody can read is there still. */
function keeps(lost: readonly string[], disk: Disk): void {
  const left = [...disk.files().values()];
  for (const part of lost) expect(left.some((one) => one.includes(part)), `${part} is gone`).toBe(true);
}

it("starts and goes on whatever is in one of its documents, also time and again, says which it could not read, and loses neither that nor the first of them (#3438)", async () => {
  jest.useFakeTimers();
  const all = await documents(), names = [...all.keys()].sort();
  expect(names).toEqual(["next-alerts.json", "next-called.json", "next-later.json", "next-limits.json", "next-requests.jsonl", "next-seen.json", "next-sizes.json", "vapid.json"]);
  // `more`: what becomes of it after that, while no Ovis runs; null: nothing
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), damage, fc.array(fc.option(damage, { freq: 3 }), { maxLength: 2 }), async (name, how, more) => {
    const folder = folderOf(all), isLines = name.endsWith(".jsonl");
    let lost: string[] | null = null, first: string[] = [], stays = false;
    using disk = new Disk(folder);
    for (const [before, now] of [how, ...more].entries()) {
      if (now) {
        const { text, lost: gone } = damaged(name, all.get(name)!, now);
        writeFileSync(join(folder, name), text);
        [lost, stays] = [gone, now.is === "other" || now.is === "part"];
        // one that is no JSON makes room for another one
        if (gone && first.length === 0 && !isLines && /[^\s\0]/.test(text) && !isJson(text)) first = gone;
      } else if (!stays && !isLines) lost = null;
      warned.mockClear();
      const ovis = begins(folder, before + 1);
      try {
        const wasCalled = await minute(ovis);
        // without a key no device can be called, nor where nobody can say which there are
        if (!stays || (name !== "vapid.json" && name !== "next-alerts.json")) expect(wasCalled).toBe(true);
        says(name, lost !== null);
        keeps([...first, ...lost ?? []], disk);
        expect([...disk.files().keys()].filter((file) => file.startsWith(`${name}.`)).length).toBeLessThanOrEqual(2);
      } finally { await ovis.next.stop(); }
    }
  }), { numRuns: 100, examples: [...each(names).map(([name, how]): [string, Damage, (Damage | null)[]] => [name, how, []]), ["next-alerts.json", { is: "cut", at: 0.9 }, [{ is: "cut", at: 0.6 }, { is: "cut", at: 0.3 }]]] });
});

/** More requests than are remembered: with the next one the oldest of them are taken out. */
const MANY = Array.from({ length: 40_000 }, (_, i) => `{"request":"${i}"}\n`).join("");
const isWhole = (name: string, text: string): boolean => name.endsWith(".jsonl") ? text.split("\n").every((line) => !line || isJson(line)) : isJson(text);

it("leaves each document whole, the one before or the new one, wherever the power goes, and writes through no link beside it (#3438, #3948)", async () => {
  jest.useFakeTimers();
  const all = await documents(), names = [...all.keys()];
  // `takes`: so many bytes the disk takes at once. To look at many requests at each step takes its time: once is enough
  await fc.assert(fc.asyncProperty(fc.constantFrom(50, 4_096, Infinity).map((takes) => ({ takes, requests: "few" })), fc.double({ min: 0, max: 1, noNaN: true }), async ({ takes, requests }, at) => {
    const elsewhere = join(root, "elsewhere"), isLong = requests === "many", folder = folderOf(isLong ? new Map([...all, ["next-requests.jsonl", MANY]]) : all);
    writeFileSync(elsewhere, "");
    // whoever may write there knows the number of the process
    for (const name of names) for (const guess of ["tmp", "new", `${process.pid}.tmp`, `${process.pid}`]) symlinkSync(elsewhere, join(folder, `${name}.${guess}`));
    let left: ReadonlyMap<string, string>;
    {
      using disk = new Disk(folder, true);
      disk.takes = takes;
      const ovis = begins(folder, 1);
      expect(await minute(ovis)).toBe(true);
      await ovis.next.stop();
      expect(readFileSync(elsewhere, "utf8")).toBe("");
      expect(names.filter((name) => disk.held.get(name)!.size < 2)).toEqual(["vapid.json"]);
      if (isLong) expect(readFileSync(join(folder, "next-requests.jsonl"), "utf8").length).toBeLessThan(MANY.length);
      expect(names.flatMap((name) => [...disk.held.get(name)!].flatMap((text) => isWhole(name, text) ? [] : [`${name}: ${text}`]))).toEqual([]);
      expect(disk.left.flatMap((left) => names.flatMap((name) => disk.held.get(name)!.has(left.get(name)!) ? [] : [`${name}: ${left.get(name)}`]))).toEqual([]);
      left = disk.left[Math.floor(at * (disk.left.length - 1))]!;
    }
    // the next Ovis finds all of them
    warned.mockClear();
    const ovis = begins(folderOf(left), 2);
    expect(await minute(ovis)).toBe(true);
    await ovis.next.stop();
    expect(warned.mock.calls.flat().map(String).filter((said) => names.some((name) => said.includes(name)))).toEqual([]);
  }), { numRuns: 15, examples: [[{ takes: Infinity, requests: "many" }, 1]] });
});

/** What is kept of two Collies: what the first one may do and where its conversations are, and who the other one is. */
const COLLIES = {
  "session.json": '{"session":"one","title":"Count the bolts","earlier":[{"conversation":"zero","title":"Paint","at":1}],"allows":"all","turn":7}',
  "collies.json": '{"others":[{"id":"collie-0a0a0a0a","name":"Shop","about":"Orders","face":"tan","at":1,"state":"there","request":"shop"}]}',
};

/** Ovis is started: where the disk refuses what is written then, and what somebody chooses there that Collie may do. */
interface Start { refuses: Refusal | null; chooses: Allows | null }
const start: fc.Arbitrary<Start> = fc.record({ refuses: fc.constantFrom(null, null, "open", "write", "flush", "rename"), chooses: fc.constantFrom(null, null, "ask", "small", "all") });

it.skipIf(platform === "win32")("has Collie whatever is in what is kept of it, which asks before each thing where nobody can say what was chosen, until somebody chooses anew, however often Ovis starts (#3438)", async () => {
  const names = Object.keys(COLLIES);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), damage, fc.array(start, { minLength: 1, maxLength: 4 }), async (name, how, starts) => {
    const { text, lost } = damaged(name, COLLIES[name as keyof typeof COLLIES], how), isOwn = name === "session.json";
    // each of its parts may be missing, so an object without any is never another version's
    const hasParts = isOwn && how.is === "other" && how.text.startsWith("{"), stays = (how.is === "other" || how.is === "part") && !hasParts;
    const folder = folderOf(new Map([...Object.entries(COLLIES), [name, text]])), homes = folderOf([]);
    const begin = (at: string): Collies => {
      const place = (id: string) => ({ folder: id === COLLIE ? at : join(homes, `notes-${id}`), home: join(homes, id) });
      return new Collies(runtimeOf(), { ...place(COLLIE), closed: [], born: () => null }, () => {}, { list: join(at, "collies.json"), homes, home: (id) => place(id).home, make: place });
    };
    using disk = new Disk(folder, true);
    let allows: Allows = isOwn && lost ? "ask" : "all";
    /** What it may be allowed after each step of the disk. */
    const may: string[][] = [[allows]];
    for (const [before, { refuses, chooses }] of starts.entries()) {
      warned.mockClear();
      disk.refuses = refuses;
      const collies = begin(folder), { panes } = await collies.runtime.read(), was = allows;
      expect(panes.map(({ id, allows }) => [id, allows!.now])).toEqual([[COLLIE, allows], ...!isOwn && lost ? [] : [["collie-0a0a0a0a", "small"]]]);
      if (before === 0) says(name, lost !== null && !hasParts);
      if (chooses) {
        const talk = collies.talk(collies.runtime, collies.questions, collies.chats, new Receipts(null), new Turns()), { result } = await talk.allow(COLLIE, { request: "one", allows: chooses, turn: panes[0]!.allows!.turn });
        expect(result).toBe(refuses || (isOwn && stays) ? "refused" : "delivered");
        if (result === "delivered") allows = chooses;
      }
      expect(await collies.change(COLLIE, { name: "Bori", about: "", face: "tan" }).then(() => true, () => false)).toBe(!refuses && (isOwn || !lost));
      await collies.stop();
      while (may.length < disk.left.length) may.push([was, allows]);
    }
    if (!hasParts) keeps(lost ?? [], disk);
    // nor is it another one's choice after a power cut at any of them
    let last = "";
    for (const [step, left] of disk.left.entries()) {
      const there = [...left].filter(([file]) => !file.endsWith(".tmp")), now = JSON.stringify(there);
      if (now === last) continue;
      last = now;
      const collies = begin(folderOf(there));
      expect(may[step]).toContain((await collies.runtime.read()).panes[0]!.allows!.now);
      await collies.stop();
    }
  }), { numRuns: 80, examples: each(names).map(([name, how]): [string, Damage, Start[]] => [name, how, [{ refuses: null, chooses: null }, { refuses: null, chooses: "small" }]]) });
});

/** The runtimes that keep something themselves, each with what stands in for its program and what it had written. */
const cells = { width: 80, height: 24 };
const RUNTIMES = {
  herdr: {
    make: (socket: string, folder: string): Runtime => herdr(socket, ["herdr"], false, join(folder, "next-moved.json"), join(folder, "next-ended.json")),
    kept: { "next-moved.json": '[{"own":"w1:p1","terminal":"t1","id":"w1:p1"}]', "next-ended.json": '[["w1:p1",{"terminal":"t1","change":1,"worked":true,"done":false,"end":null}]]' },
    /** The pane goes to another workspace as its agent ends its turn. */
    answers: (_method: string, went: boolean): object => { const id = went ? "w2:p1" : "w1:p1", workspace_id = went ? "w2" : "w1"; return { snapshot: {
      version: "0.9.5", focused_pane_id: id, workspaces: [{ workspace_id, label: "shop", active_tab_id: "t" }], tabs: [{ tab_id: "t", workspace_id, label: "1" }], layouts: [{ tab_id: "t", zoomed: false, area: cells, focused_pane_id: id, panes: [{ pane_id: id }], splits: [] }],
      panes: [{ pane_id: id, terminal_id: "t1", workspace_id, tab_id: "t", agent: "claude", agent_status: went ? "idle" : "working" }], agents: [{ pane_id: id, terminal_id: "t1", agent_status: went ? "idle" : "working", state_change_seq: went ? 2 : 1, completion_seq: went ? 1 : null }],
    } }; },
  },
  "herdr-core": {
    make: (socket: string, folder: string): Runtime => core(socket, undefined, null, undefined, join(folder, "next-widths.json")),
    kept: { "next-widths.json": '{"t1":{"columns":120,"rows":40,"made":1}}' },
    answers: (method: string, went: boolean): object => method === "doc.get" ? { version: 0 } : method === "server.status" ? { version: "0.1.23" } : { terminals: [{ address: "t1", state: "live", cwd: "/shop", cols: 80, rows: 24, created_ms: 1, status: { app: "claude-code", state: went ? "idle" : "working" } }] },
  },
} as const;

it("tells the panes of herdr and of herdr-core whatever is in what it keeps of them (#3438)", async () => {
  for (const { make, kept, answers } of Object.values(RUNTIMES)) {
    const socket = platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(root, `${++runs}.sock`);
    let went = false;
    using _server = (({ stop }) => ({ [Symbol.dispose]: () => stop(true) }))(((server) => ({ stop: (now: boolean) => server.stop(now) }))(Bun.listen({ unix: socket, socket: { data(connection, line) {
      const { id, method } = JSON.parse(line.toString()) as { id: string; method: string };
      connection.write(`${JSON.stringify({ id, result: answers(method, went) })}\n`);
    } } })));
    const names = Object.keys(kept), whole = new Map(Object.entries<string>(kept)), told = async (runtime: Runtime) => (await runtime.read()).panes.map(({ id, agent, status }) => [id, agent?.id, status]);
    await fc.assert(fc.asyncProperty(fc.constantFrom(...names), damage, async (name, how) => {
      const { text, lost } = damaged(name, whole.get(name)!, how);
      warned.mockClear();
      const folder = folderOf(new Map([...whole, [name, text]])), runtime = make(socket, folder);
      using disk = new Disk(folder);
      went = false;
      const [[id] = []] = await told(runtime);
      went = true;
      // it is told by the id that it had
      expect(await told(runtime)).toEqual([[id, "claude", name === "next-widths.json" ? "idle" : "done"]]);
      says(name, lost !== null);
      keeps(lost ?? [], disk);
    }), { numRuns: 60, examples: each(names) });
  }
});
