import { afterAll, beforeAll, expect, it, jest, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
beforeAll(() => {
  const place = join(root, "claude", "projects", shop.replace(/[^A-Za-z0-9]/g, "-"));
  for (const folder of [shop, place]) mkdirSync(folder, { recursive: true });
  for (const [id, words] of Object.entries(SAID)) writeFileSync(join(place, `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: "1", cwd: shop, message: { content: words } })}\n`);
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(root, "claude"), HOME: root, SHELL: "/bin/sh" });
  Object.assign(claude, { start: ({ resume = "" }: { resume?: string }) => [PROGRAM, "--resume", resume] });
});
afterAll(() => { warn.mockRestore(); Object.assign(claude, was); for (const name of ["CLAUDE_CONFIG_DIR", "HOME", "SHELL"]) if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; rmSync(root, { recursive: true, force: true }); });

let made = 0;
/** Terminals in which an agent runs from when it was typed there, and is known for one, with its conversation, only after `late` milliseconds: nobody can know it sooner. */
class Desk {
  readonly panes = new Map<string, { runs?: { readonly id: string; readonly from: number } }>();
  readonly #chats: Chats;
  constructor(private readonly late: number) { this.#chats = new Chats(this.runtime); }
  #known(pane: string): keyof typeof SAID | null { const runs = this.panes.get(pane)?.runs; return runs && Date.now() - runs.from >= this.late ? runs.id as keyof typeof SAID : null; }
  readonly runtime = {
    kind: "herdr",
    read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [...this.panes.keys()].map((id): Found => ({ kind: "pane", id, agent: this.#known(id) ? { id: "claude", name: "Claude Code" } : null, status: "idle", folder: shop, given: null, titled: null, terminal: id })) }),
    state: async (pane: string) => this.#known(pane) ? { agent: "claude", status: "idle", mark: "1", since: 1 } : null,
    history: async (pane: string) => { const id = this.#known(pane); return id ? SAID[id] : "$ "; },
    screen: async () => "$ ",
    running: async (pane: string) => { const id = this.panes.get(pane)?.runs?.id; return { folder: shop, processes: [{ pid: 2 ** 30, argv: id ? ["claude", "--resume", id] : ["-bash"] }], session: this.#known(pane) }; },
    change: async () => { const id = `r${++made}`; this.panes.set(id, {}); return id; },
    type: async (pane: string, input: { command: string }) => { this.panes.set(pane, { runs: { id: input.command.split(" ").at(-1)!, from: Date.now() } }); },
  } as unknown as Runtime;

  /** As the page does it (apps/web/client/new.tsx): it asks once more whether that is open, leads there, and else begins it. */
  async resumes(id: string): Promise<string | null> {
    const open = (await conversations(this.runtime, this.#chats, shop)).conversations.find(({ resume }) => resume === id);
    return open!.pane ?? await change(this.runtime, { do: "new_workspace", folder: shop, start: { agent: "claude", resume: id } }, new Turns(), new AbortController().signal);
  }
  /** Where that conversation goes on. */
  where(id: string): string[] { return [...this.panes].flatMap(([pane, { runs }]) => runs?.id === id ? [pane] : []); }
  /** Not in the moment in which it was typed: then nobody knows yet whether its shell has begun. */
  ends(id: string): void {
    const [pane] = this.where(id);
    if (!pane) return;
    jest.advanceTimersByTime(Math.max(0, this.panes.get(pane)!.runs!.from + 2_000 - Date.now()));
    this.panes.set(pane, {});
  }
  closes(id: string): void { for (const pane of this.where(id)) this.panes.delete(pane); }
}

it("an earlier conversation goes on in one place, however often Resume is pressed for it and wherever, and in a new one once that has ended (#1497)", async () => {
  jest.useFakeTimers();
  // what waits for a shell takes no time of ours
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { jest.advanceTimersByTime(Number(ms)); });
  const does = fc.constantFrom("resume", "resume", "resume twice at once", "resume the other", "its agent ends", "its terminal is closed"), waits = fc.oneof(fc.integer({ min: 0, max: 2_000 }), fc.integer({ min: 0, max: 5 * 60_000 }));
  try {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 60_000 }), fc.array(fc.tuple(does, waits), { minLength: 1, maxLength: 6 }), async (late, steps) => {
      const desk = new Desk(late);
      for (const [what, ms] of steps) {
        if (what === "its agent ends") desk.ends(LOGIN);
        else if (what === "its terminal is closed") desk.closes(LOGIN);
        else {
          const id = what === "resume the other" ? CART : LOGIN, led = await Promise.all(Array.from({ length: what.endsWith("at once") ? 2 : 1 }, () => desk.resumes(id)));
          expect([desk.where(id).length, new Set(led).size]).toEqual([1, 1]);
          expect(desk.where(id)).toEqual([led[0]!]);
        }
        jest.advanceTimersByTime(ms);
      }
    }), { numRuns: 60, examples: [[260, [["resume", 0], ["resume", 0]]], [260, [["resume twice at once", 0]]]] });
  } finally { sleep.mockRestore(); jest.useRealTimers(); }
}, 30_000);
