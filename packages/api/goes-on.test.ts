import { afterEach, expect, it, spyOn } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Chat, Event, Pane } from "../wire/v1.ts";
import { GoesOn } from "./goes-on.ts";
import { createNext, type Host } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const open: GoesOn[] = [];
afterEach(() => { for (const one of open.splice(0)) one.stop(); });
const limited = (id: string, since: number, more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "done", title: id, folder: "/shop", failed: true, since, ...more });

/** A PC whose list tells what the test says. `asked`: the panes that were looked at, `tells` whether each could be told of. */
function pc(word: string | null, panes: Pane[] = [], again: readonly number[] = [1, 1]) {
  const at = { word, tells: true as boolean | Error, listens: 0, dropped: 0, asked: [] as string[] };
  let hear: (event: Event) => void = () => {};
  const list = { async listen(listener: typeof hear) { await Bun.sleep(1); at.listens += 1; hear = listener; listener({ type: "all", entities: panes }); return () => { at.listens -= 1; }; } };
  const later = { async byItself(pane: string, text: string) { at.asked.push(`${pane}: ${text}`); await Bun.sleep(0); if (at.tells instanceof Error) throw at.tells; return at.tells; }, unchosen() { at.dropped += 1; } };
  const goes = new GoesOn(list, later, () => at.word, again);
  open.push(goes);
  return { at, goes, put: async (...put: Pane[]) => { hear({ type: "change", put, gone: [] }); await Bun.sleep(5); }, gone: (...ids: string[]) => { hear({ type: "change", put: [], gone: ids.map((id) => `pane:${id}`) }); } };
}

it("listens to nobody until somebody chooses it, and no more once that is over", async () => {
  const { at, goes } = pc(null, [limited("p", 1)]);
  goes.follow();
  await Bun.sleep(5);
  expect([at.listens, at.asked, at.dropped]).toEqual([0, [], 1]);
  at.word = "계속";
  goes.follow();
  goes.follow();
  await Bun.sleep(10);
  // also for one that stands at its limit already
  expect([at.listens, at.asked]).toEqual([1, ["p: 계속"]]);
  at.word = null;
  goes.follow();
  expect([at.listens, at.dropped]).toEqual([0, 2]);
  // chosen no more before the list had answered
  at.word = "계속";
  goes.follow();
  at.word = null;
  goes.follow();
  await Bun.sleep(5);
  expect([at.listens, at.asked.length]).toEqual([0, 1]);
  // and what it told then does not count as looked at once somebody chooses it again
  at.word = "계속";
  goes.follow();
  await Bun.sleep(5);
  expect([at.listens, at.asked.length]).toEqual([1, 2]);
});

it("looks once at each turn that an error ended, and at no other", async () => {
  const { at, goes, put, gone } = pc("continue");
  goes.follow();
  await Bun.sleep(5);
  await put(limited("p", 1));
  await put(limited("p", 1, { title: "another name" }));
  await put(limited("works", 1, { status: "working" }), limited("asks", 1, { status: "blocked" }), limited("fine", 1, { failed: false }), limited("shell", 1, { agent: null }));
  expect(at.asked).toEqual(["p: continue"]);
  // it went on, and met the next one
  await put(limited("p", 2, { status: "working", failed: false }));
  await put(limited("p", 3));
  // nobody knows when it ended, and another one takes its place
  await put(limited("q", 1, { since: undefined }));
  await put(limited("q", 1, { since: undefined }));
  gone("q");
  await put(limited("q", 1, { since: undefined }));
  expect(at.asked).toEqual(["p: continue", "p: continue", "q: continue", "q: continue"]);
});

it("looks again where nobody can tell yet, a few times, and not once the agent went on", async () => {
  const { at, goes, put } = pc("continue"), warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    goes.follow();
    await Bun.sleep(5);
    at.tells = false;
    await put(limited("p", 1));
    await Bun.sleep(15);
    expect(at.asked.length).toBe(3);
    at.tells = new Error("No herdr");
    await put(limited("p", 2));
    await Bun.sleep(15);
    expect([at.asked.length, warn.mock.calls.length]).toEqual([6, 3]);
  } finally { warn.mockRestore(); }
  const slow = pc("continue", [], [40]);
  slow.goes.follow();
  await Bun.sleep(5);
  slow.at.tells = false;
  await slow.put(limited("p", 1));
  await slow.put(limited("p", 2, { status: "working", failed: false }));
  await Bun.sleep(60);
  expect(slow.at.asked.length).toBe(1);
  // nor for the limit before, where it met the next one meanwhile, or for one that left while nobody knew when its turn ended
  await slow.put(limited("p", 3));
  await slow.put(limited("p", 4));
  await slow.put(limited("q", 1, { since: undefined }));
  slow.gone("q");
  await Bun.sleep(60);
  expect(slow.at.asked.slice(1)).toEqual(["p: continue", "p: continue", "q: continue", "p: continue"]);
});

it("tries the list again where it could not be listened to, and does nothing after it ended", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let tries = 0;
    const goes = new GoesOn({ async listen() { tries += 1; throw new Error("not yet"); } }, { byItself: async () => true, unchosen() {} }, () => "continue");
    goes.follow();
    await Bun.sleep(2);
    goes.follow();
    await Bun.sleep(2);
    expect(tries).toBe(2);
    goes.stop();
    goes.follow();
    await Bun.sleep(2);
    expect(tries).toBe(2);
  } finally { warn.mockRestore(); }
});

it("keeps it for a Claude that meets its limit while no page is open, tells the chat, and lets it be where somebody turns that off or takes it back", async () => {
  const kept = mkdtempSync(join(tmpdir(), "goes-on-")), home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "goes-on-claude-")), none = (): never => { throw new Error("Only looks"); };
  const until = async (is: () => boolean | Promise<boolean>): Promise<void> => { for (const end = Date.now() + 10_000; !await is();) { if (Date.now() > end) throw new Error("It did not come to that"); await Bun.sleep(20); } };
  let next: ReturnType<typeof createNext> | undefined;
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const opens = Math.ceil(Date.now() / 1_000) * 1_000 + 3_600_000, reached = "You've hit your session limit", file = join(kept, "next-later.json"), at: { status: "working" | "idle"; mark: string; word: string | null; reads: number } = { status: "working", mark: "1", word: null, reads: 0 };
    const put = (uuid: string, type: string, text: string, more = {}): void => appendFileSync(join(home, "projects/-shop/a.jsonl"), `${JSON.stringify({ type, uuid, timestamp: new Date().toISOString(), message: { content: [{ type: "text", text }] }, ...more })}\n`);
    const meets = (uuid: string): void => { put(uuid, "assistant", reached, { isApiErrorMessage: true, apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { resetsAt: opens / 1_000 } } }); at.status = "idle"; at.mark = uuid; };
    put("1", "user", "Fix the login");
    const runtime: Runtime = {
      kind: "herdr", type: none, open: none, change: none, watched: none, screen: async () => "", seen: async () => false, state: async () => ({ agent: "claude", status: at.status, background: false, mark: at.mark, since: null }),
      read: async () => { at.reads += 1; return { version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }], panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: at.status, given: null, titled: "Fix", terminal: "1", folder: "/shop" }], marks: new Map([["p", at.mark]]) }; },
      history: async () => `❯ Fix the login\n\n● ${reached}\n\n──────────\n❯ \n──────────`, running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    const host = { usage: () => false, hidden: () => null, order: () => [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], pulls: () => false, callsTrees: () => false, goesOn: () => at.word } as unknown as Host;
    next = createNext(runtime, kept, host);
    const ask = async (what: string, body?: object): Promise<Chat> => (await next!.fetch(new Request(`http://ovis/v1/panes/p/${what}`, body && { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), ...body }) })))!.json() as Promise<Chat>;
    const wishes = (): unknown => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    next.chosen();
    // nobody chose it, and no page is open: nothing asks the runtime for anything
    expect(at.reads).toBe(0);
    at.word = "계속";
    next.chosen();
    await until(() => at.reads > 1);
    meets("2");
    await until(() => existsSync(file));
    const { conversation, entries, later } = await ask("chat");
    expect([wishes(), later]).toEqual([{ p: { conversation, entry: entries.at(-1)!.id, text: "계속", at: opens + 120_000, owner: null, chosen: true } }, opens + 120_000]);
    at.word = null;
    next.chosen();
    expect([wishes(), (await ask("chat")).later]).toEqual([{}, undefined]);
    // it stands at the limit still as somebody chooses it again
    at.word = "계속";
    next.chosen();
    await until(async () => (await ask("chat")).later === opens + 120_000);
    // taken back at this one, it is not kept again by the next Ovis either
    await ask("later", { off: true });
    expect((await ask("chat")).later).toBeUndefined();
    await next.stop();
    const before = at.reads;
    let reads = 0;
    next = createNext({ ...runtime, read: () => { reads += 1; return runtime.read(); } }, kept, host);
    await until(() => reads > 2);
    // and the one before asks for nothing any more
    expect([wishes(), at.reads - reads]).toEqual([{}, before]);
    // but it is at the next one
    at.status = "working"; at.mark = "3";
    put("3", "user", "Go on then");
    await until(() => reads > 4);
    meets("4");
    await until(async () => (await ask("chat")).later === opens + 120_000);
  } finally { await next?.stop(); for (const folder of [home, kept]) rmSync(folder, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
}, 30_000);
