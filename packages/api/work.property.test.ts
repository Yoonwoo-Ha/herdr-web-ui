/** Which earlier conversations the new work of a folder offers, and where one of them goes on, with real records and stand-ins for the terminals (fast-check). */
import { afterAll, beforeAll, expect, it, jest, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Found, Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";
import { change, conversations } from "./work.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-resumes-"))), shop = join(root, "shop"), claude = agentOf("claude")!, was = { ...claude }, env = { ...process.env };
/** Two conversations of the folder, by the id that each goes on with, and what was said first in it. */
const SAID = { "11111111-2222-4333-8444-555555555555": "Fix the login", "66666666-7777-4888-9999-aaaaaaaaaaaa": "Draw the cart" } as const, [LOGIN, CART] = Object.keys(SAID) as [keyof typeof SAID, keyof typeof SAID];
// a program that is on every PC stands for the agent: which one it is, is not asked here
const PROGRAM = process.platform === "win32" ? "whoami" : "expr", warn = spyOn(console, "warn").mockImplementation(() => {});
const SET = { CLAUDE_CONFIG_DIR: join(root, "claude"), HOME: root, USERPROFILE: root, SHELL: "/bin/sh" };
/** The name that Claude makes of a folder. */
const madeOf = (folder: string): string => folder.replace(/[^A-Za-z0-9]/g, "-");
/** A conversation as Claude keeps it: `under` the name that it makes of its folder, or one that it was told. */
function says(folder: string, id: string, words: string, under = madeOf(folder), secondsAgo = 0): void {
  const place = join(process.env["CLAUDE_CONFIG_DIR"]!, "projects", under);
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: "1", cwd: folder, message: { content: words } })}\n`);
  if (secondsAgo > 0) utimesSync(join(place, `${id}.jsonl`), new Date(), new Date(Date.now() - secondsAgo * 1_000));
}
beforeAll(() => {
  mkdirSync(shop);
  Object.assign(process.env, SET);
  for (const [id, words] of Object.entries(SAID)) says(shop, id, words);
  Object.assign(claude, { start: ({ resume = "" }: { resume?: string }) => [PROGRAM, "--resume", resume] });
});
afterAll(() => { warn.mockRestore(); Object.assign(claude, was); for (const name of Object.keys(SET)) if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; rmSync(root, { recursive: true, force: true }); });

let made = 0;
/** Terminals in which an agent runs from when it was typed there, and is known for one, with its conversation, only after `late` milliseconds: nobody can know it sooner. */
class Desk {
  readonly panes = new Map<string, { runs?: { readonly id: string; readonly from: number; /** A person started it, in a sandbox. */ readonly boxed?: true } }>();
  readonly #chats: Chats;
  constructor(private readonly late: number) { this.#chats = new Chats(this.runtime); }
  #known(pane: string): string | null { const runs = this.panes.get(pane)?.runs; return runs && Date.now() - runs.from >= this.late ? runs.id : null; }
  readonly runtime = {
    kind: "herdr",
    read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [...this.panes.keys()].map((id): Found => ({ kind: "pane", id, agent: this.#known(id) ? { id: "claude", name: "Claude Code" } : null, status: "idle", folder: shop, given: null, titled: null, terminal: id })) }),
    state: async (pane: string) => this.#known(pane) ? { agent: "claude", status: "idle", mark: "1", since: 1 } : null,
    history: async (pane: string) => SAID[this.#known(pane) as keyof typeof SAID] ?? "$ ",
    screen: async () => "$ ",
    running: async (pane: string) => { const runs = this.panes.get(pane)?.runs; return { folder: shop, processes: [{ pid: 2 ** 30, argv: runs ? ["claude", "--resume", runs.id] : ["-bash"] }], session: this.#known(pane), wrapped: async (agent: string) => agent === "claude" && runs?.boxed === true }; },
    change: async () => { const id = `r${++made}`; this.panes.set(id, {}); return id; },
    type: async (pane: string, input: { command: string }) => { this.panes.set(pane, { runs: { id: input.command.split(" ").at(-1)!, from: Date.now() } }); },
  } as unknown as Runtime;

  /** Where the list of earlier conversations says that this one is open. */
  async listed(id: string): Promise<string | null> { return (await conversations(this.runtime, this.#chats, shop)).conversations.find(({ resume }) => resume === id)!.pane; }
  /**
   * As the page does it (apps/web/client/new.tsx): whoever presses asks once more whether that is open, is led there, and else begins it; null where that
   * is refused for a sandbox. Of several who press at once each has asked before the first one begins it.
   */
  async resumes(id: string, presses: number): Promise<(string | null)[]> {
    const open = await Promise.all(Array.from({ length: presses }, () => this.listed(id)));
    return await Promise.all(open.map(async (pane) => pane ?? await change(this.runtime, { do: "new_workspace", folder: shop, start: { agent: "claude", resume: id } }, new Turns(), new AbortController().signal).catch((error: Error) => { if (/sandbox/.test(error.message)) return null; throw error; })));
  }
  /** Where that conversation goes on. */
  where(id: string): string[] { return [...this.panes].flatMap(([pane, { runs }]) => runs?.id === id ? [pane] : []); }
  /** Whether whoever wants that one can be led there: what a person started themself nobody knows sooner. */
  leads(pane: string): boolean { return !this.panes.get(pane)!.runs!.boxed || this.#known(pane) !== null; }
  get boxed(): string[] { return [...this.panes].flatMap(([pane, { runs }]) => runs?.boxed ? [pane] : []); }
  /** In a sandbox somebody goes on with this one, where it goes on nowhere else, or with another one. */
  boxes(id: string): void { if (this.boxed.length === 0 && this.where(id).length === 0) this.panes.set(`r${++made}`, { runs: { id, from: Date.now(), boxed: true } }); }
  /** Not in the moment in which it was typed: then nobody knows yet whether its shell has begun. */
  ends(id: string): void {
    const [pane] = this.where(id);
    if (!pane) return;
    jest.advanceTimersByTime(Math.max(0, this.panes.get(pane)!.runs!.from + 2_000 - Date.now()));
    this.panes.set(pane, {});
  }
  closes(id: string): void { for (const pane of this.where(id)) this.panes.delete(pane); }
}

it("an earlier conversation goes on in one place, however often Resume is pressed for it and wherever, in a new one once that has ended, and in none beside a sandbox that Claude runs in there (#1497, #4796)", async () => {
  jest.useFakeTimers();
  // what waits for a shell takes no time of ours
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { jest.advanceTimersByTime(Number(ms)); });
  const does = fc.constantFrom("resume", "resume", "resume", "resume twice at once", "resume the other", "its agent ends", "its terminal is closed", "a sandbox begins", "a sandbox begins with it", "the sandbox ends"), waits = fc.oneof(fc.integer({ min: 0, max: 2_000 }), fc.integer({ min: 0, max: 5 * 60_000 }));
  try {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 60_000 }), fc.array(fc.tuple(does, waits), { minLength: 1, maxLength: 6 }), async (late, steps) => {
      const desk = new Desk(late);
      for (const [what, ms] of steps) {
        if (what === "its agent ends") desk.ends(LOGIN);
        else if (what === "its terminal is closed") desk.closes(LOGIN);
        else if (what === "a sandbox begins") desk.boxes("one that is kept in it");
        else if (what === "a sandbox begins with it") desk.boxes(LOGIN);
        else if (what === "the sandbox ends") for (const pane of desk.boxed) desk.panes.set(pane, {});
        else {
          const id = what === "resume the other" ? CART : LOGIN, [there] = desk.where(id), isLed = there !== undefined && desk.leads(there), isBoxed = desk.boxed.length > 0, before = desk.panes.size;
          const led = await desk.resumes(id, what.endsWith("at once") ? 2 : 1), goes = desk.where(id), opened = desk.panes.size - before;
          if (isLed) expect([led, goes, opened]).toEqual([led.map(() => there), [there], 0]);
          else if (isBoxed) expect([led, goes, opened]).toEqual([led.map(() => null), there === undefined ? [] : [there], 0]);
          else expect([led, goes.length, opened]).toEqual([led.map(() => goes[0]!), 1, 1]);
        }
        for (const id of [LOGIN, CART]) { const [pane] = desk.where(id); expect([what, await desk.listed(id)]).toEqual([what, pane !== undefined && desk.leads(pane) ? pane : null]); }
        jest.advanceTimersByTime(ms);
      }
    }), { numRuns: 60, examples: [
      [260, [["resume", 0], ["resume", 0]]], [260, [["resume twice at once", 0]]],
      [260, [["a sandbox begins", 0], ["resume twice at once", 0], ["the sandbox ends", 0], ["resume", 0]]], [260, [["resume", 0], ["a sandbox begins", 0], ["resume", 0]]], [260, [["a sandbox begins with it", 0], ["resume", 1_000], ["resume", 0]]],
    ] });
  } finally { sleep.mockRestore(); jest.useRealTimers(); }
}, 30_000);

/** A name that Claude takes for the place it keeps its conversations in, unless it begins as one that is made of a folder of this disk does: nobody can tell the two apart then. */
const tops = process.platform === "win32" ? [] : readdirSync("/").map((top) => madeOf(`/${top}-`));
const given = fc.oneof(fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), fc.stringMatching(/^-[A-Za-z0-9_-]{1,12}$/)).filter((name) => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name) && !(process.platform === "win32" ? /^(?:[a-z]-|-)-/i.test(name) : tops.some((top) => `${name}-`.startsWith(top))));
const folder = fc.constantFrom("my-shop", "my_shop", "My Shop 2", "상점", "a.b/c");

/** So many the list has at most. */
const LISTED = 50;

it("offers what was said to Claude in a folder, the newest of it, and nothing of another one, under whatever name it was told to keep that, and however much was said elsewhere since (#5275)", async () => {
  let stores = 0;
  const said = fc.record({ here: fc.boolean(), under: fc.option(given, { nil: undefined }), /** Claude names the folder by a link to it. */ byLink: fc.boolean() }), more = fc.record({ much: fc.constantFrom(0, 0, 0, 0, 0, 120), here: fc.boolean(), under: fc.option(given, { nil: undefined }), isNewer: fc.boolean() });
  try {
    await fc.assert(fc.asyncProperty(fc.uniqueArray(folder, { minLength: 2, maxLength: 2 }), fc.array(said, { maxLength: 8 }), more, async ([here, there], some, { much, isNewer, ...many }) => {
      const at = join(root, `store-${++stores}`), link = `${at}-link`, all = Array.from({ length: much }, () => ({ ...many, byLink: false }));
      process.env["CLAUDE_CONFIG_DIR"] = at;
      for (const name of [here!, there!]) mkdirSync(join(at, name), { recursive: true });
      // Windows lets not everybody make one, and what a record names there is not followed
      const isLinked = process.platform !== "win32";
      if (isLinked) symlinkSync(at, link);
      const wanted = (isNewer ? [...all, ...some] : [...some, ...all]).flatMap(({ here: isHere, under, byLink }, n) => {
        // under the name that Claude makes of a folder it looks for that alone, however somebody came there
        says(join(byLink && isLinked && under !== undefined ? link : at, isHere ? here! : there!), `talk-${n}`, `Look at part ${n}`, under, n + 1);
        return isHere ? [`talk-${n}`] : [];
      });
      const { runtime } = new Desk(0), { conversations: found } = await conversations(runtime, new Chats(runtime), join(at, here!));
      expect(found.flatMap(({ agent, resume }) => agent.id === "claude" ? [resume] : [])).toEqual(wanted.slice(0, LISTED));
    }), { numRuns: 60, examples: [
      [["my-shop", "my_shop"], [{ here: true, under: "my-project", byLink: false }], { much: 0, here: false, under: undefined, isNewer: false }], [["my-shop", "my_shop"], [{ here: true, under: "-named", byLink: true }], { much: 0, here: false, under: undefined, isNewer: false }],
      // what is newer is of another folder, under a name of somebody's own or under the very one that Claude makes of this folder too
      [["my-shop", "my_shop"], [{ here: true, under: "my-project", byLink: false }], { much: 120, here: false, under: "my-project", isNewer: true }], [["my-shop", "my_shop"], [{ here: true, under: undefined, byLink: false }], { much: 120, here: false, under: undefined, isNewer: true }],
      // more than the list has are of this one
      [["my-shop", "my_shop"], [{ here: true, under: undefined, byLink: false }], { much: 120, here: true, under: "my-project", isNewer: true }], [["my-shop", "my_shop"], [{ here: true, under: "my-project", byLink: false }], { much: 120, here: true, under: undefined, isNewer: false }],
    ] });
  } finally { Object.assign(process.env, SET); }
});
