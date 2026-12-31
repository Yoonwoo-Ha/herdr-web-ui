import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pane } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { cutsOf, LOCKED, mayClose, mayEnd, UNREAD } from "./closing.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";

const pane = (id: string, status: Pane["status"], more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, title: "", topic: "", agent: { id: "claude", name: "Claude Code" }, status, ...more } as Pane);
const listOf = (panes: readonly Pane[], isStale = false) => ({ news: async () => {}, pane: (id: string) => panes.find((one) => one.id === id), panesOf: () => [...panes], isStale, isPlaced: () => true });
const quiet = { closes: async () => ({ goesOn: false, record: undefined, unsaid: true }) };
/** Why it is not closed without a question; undefined where it is. */
const why = async (asked: Promise<void>): Promise<string | undefined> => asked.then(() => undefined, (error: Error & { kind?: string }) => cutsOf(error.kind) ?? error.message);

it("ends no locked agent, by its pane, its tab, its workspace or its worktree", async () => {
  const panes = [pane("a", "idle"), pane("moved", "idle", { own: "before" })], locks = { none: false, misses: () => false, guards: ({ id }: { id: string }) => id === "moved" };
  const list = { ...listOf(panes), locks, all: () => ({ type: "all" as const, entities: [{ kind: "workspace" as const, id: "w", name: "w", panes: ["a", "moved"], tabs: ["t"] }, { kind: "workspace" as const, id: "free", name: "free", panes: ["a"], tabs: [] }] }) };
  for (const wanted of [{ do: "close", pane: "moved" }, { do: "close_tab", tab: "t" }, { do: "close_workspace", workspace: "w" }, { do: "delete_worktree", workspace: "w", folder: "/w" }] as const) expect(await why(mayEnd(wanted, list))).toBe(LOCKED);
  for (const wanted of [{ do: "close", pane: "a" }, { do: "close_workspace", workspace: "free" }, { do: "name_tab", tab: "t", name: "x" }] as const) await mayEnd(wanted, list);
  // where the terminals could not be read, or not all of them, nobody can say which ones end
  for (const some of [{ isStale: true }, { panesOf: () => [] }]) expect(await why(mayEnd({ do: "close_tab", tab: "t" }, { ...list, panesOf: () => [panes[0]!], ...some }))).toBe(UNREAD);
  expect(await why(mayEnd({ do: "close", pane: "nobody" }, list))).toBe(UNREAD);
  // one that is closed only at rest was looked at a moment ago, and nothing is read between that and its end
  await mayEnd({ do: "close", pane: "a", resting: true }, { ...list, news: () => Promise.reject(new Error("read again")) });
  // one that came into the tab since the list was read
  const late = [pane("a", "idle")];
  expect(await why(mayEnd({ do: "close_tab", tab: "t" }, { ...list, ...listOf(late), panesOf: () => [...late], news: async () => { late.push(panes[1]!); } }))).toBe(LOCKED);
});

it("closes along with a repository only what is known to work there now", async () => {
  const all = () => ({ type: "all" as const, entities: [{ kind: "workspace" as const, id: "w", name: "fix-pay", panes: ["a"], tabs: [], repo: { id: "/shop/.git", linked: true } }] }), locks = { none: true, misses: () => false, guards: () => false };
  const along = (repo: string | undefined, now: { isStale?: boolean; isPlaced?: () => boolean } = {}, workspace = "w") => why(mayEnd({ do: "close_workspace", workspace, repo }, { ...listOf([pane("a", "idle")]), all, locks, ...now }));
  // by itself it is closed wherever it works
  expect([await along("/shop/.git"), await along("/forge/.git"), await along(undefined), await along(undefined, { isStale: true })]).toEqual([undefined, "fix-pay works in another repository by now, and stays open", undefined, undefined]);
  // what was read before says nothing of now, nor does the repository it was in where the one of now could not be read
  expect([await along("/shop/.git", { isStale: true }), await along("/shop/.git", { isPlaced: () => false }), await along("/shop/.git", {}, "gone")]).toEqual(["The terminals did not answer", "Where fix-pay works could not be read just now. Try again", "There is no workspace gone"]);
});

it("looks at every agent in a tab as it is now, and names what weighs most", async () => {
  const close = (panes: readonly Pane[], stale = false) => why(mayClose({ do: "close_tab", tab: "t", resting: true }, {}, listOf(panes, stale), quiet, new Turns()));
  expect(await close([pane("a", "idle"), pane("b", "done"), pane("c", "working", { agent: null } as Partial<Pane>)])).toBeUndefined();
  expect(await close([pane("a", "idle"), pane("b", "blocked"), pane("c", "working")])).toBe("works");
  expect(await close([pane("a", "unknown"), pane("b", "blocked")])).toBe("asks");
  expect(await close([pane("a", "working", { background: true })])).toBe("goes_on");
  expect(await close([pane("a", "done", { backgroundCount: 1 })])).toBe("goes_on");
  // it waits for a page that a person has, with its turn over
  expect(await close([pane("a", "done", { handed: { at: 1, reason: "Sign in" } })])).toBe("asks");
  expect(await close([pane("a", "idle")], true)).toBe("unknown");
  // it was told something while its record was read, or handed a page over
  for (const now of [pane("a", "working"), pane("a", "idle", { handed: { at: 1, reason: "Sign in" } })]) {
    const busy = [pane("a", "idle")];
    expect(await why(mayClose({ do: "close_tab", tab: "t", resting: true }, {}, listOf(busy), { closes: async () => { busy[0] = now; return quiet.closes(); } }, new Turns()))).toBe("unknown");
  }
  // somebody was asked
  expect(await why(mayClose({ do: "close_tab", tab: "t" }, {}, listOf([pane("c", "working")]), quiet, new Turns()))).toBeUndefined();
});

it("asks about an agent at rest beside a watch, and ends it for no yes while it is locked", async () => {
  const panes = [pane("a", "done", { backgroundCount: 1 })], list = { ...listOf(panes), all: () => ({ type: "all" as const, entities: panes }), locks: { none: false, misses: () => false, guards: () => true } };
  const end = async (wanted: { do: "close"; pane: string; resting?: true }): Promise<void> => { await mayClose(wanted, {}, list, quiet, new Turns()); await mayEnd(wanted, list); };
  expect([await why(end({ do: "close", pane: "a", resting: true })), await why(end({ do: "close", pane: "a" }))]).toEqual(["goes_on", LOCKED]);
});

it("does not close a pane that a message goes into, though its agent still seems to rest", async () => {
  const turns = new Turns(), close = () => why(mayClose({ do: "close_tab", tab: "t", resting: true }, {}, listOf([pane("a", "idle"), pane("b", "idle")]), quiet, turns));
  const { promise: typed, resolve: isTyped } = Promise.withResolvers<void>(), goesIn = turns.take("b", () => typed);
  expect(await close()).toBe("works");
  isTyped();
  await goesIn;
  expect(await close()).toBeUndefined();
  // it went in while the list was read
  const { promise: again, resolve: isIn } = Promise.withResolvers<void>(), goesOn = turns.take("b", () => again), list = listOf([pane("a", "idle"), pane("b", "idle")]);
  expect(await why(mayClose({ do: "close_tab", tab: "t", resting: true }, {}, { ...list, news: async () => { isIn(); await goesOn; } }, quiet, turns))).toBe("works");
});

it("does not end what an agent at rest has started, however long ago, nor a conversation that is not found again", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "closing-"))), before = process.env["CLAUDE_CONFIG_DIR"];
  process.env["CLAUDE_CONFIG_DIR"] = root;
  try {
    const shop = join(root, "shop"), place = join(root, "projects", shop.replace(/[^A-Za-z0-9]/g, "-"));
    for (const folder of [shop, place]) mkdirSync(folder, { recursive: true });
    const at = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
    const user = (uuid: string, text: string, minutes: number) => ({ type: "user", uuid, cwd: shop, timestamp: at(minutes), message: { content: text } }), says = (uuid: string, text: string, minutes: number) => ({ type: "assistant", uuid, timestamp: at(minutes), message: { content: [{ type: "text", text }] } });
    const write = (...lines: object[]): void => writeFileSync(join(place, "a.jsonl"), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    const started = [user("1", "Build it", 60), { type: "assistant", uuid: "2", timestamp: at(60), message: { content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "make all", run_in_background: true } }] } },
      { type: "user", uuid: "3", timestamp: at(60), message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "Command running in background with ID: b1." }] }, toolUseResult: { backgroundTaskId: "b1" } }, says("4", "It builds now.", 59)];
    let terminal = "";
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status: "idle", background: false, mark: "1", since: 1 }), history: async () => terminal, running: async () => ({ folder: shop, processes: [], session: null }),
    };
    const close = () => why(mayClose({ do: "close", pane: "p", resting: true }, runtime, listOf([pane("p", "idle")]), new Chats(runtime), new Turns()));
    write(user("1", "Fix the login", 60), says("2", "The login works again.", 59));
    terminal = "❯ Fix the login\n\n● The login works again.\n";
    expect(await close()).toBeUndefined();
    // it has been building for an hour, and other turns have gone by since, longer than what is read of a record at first
    write(...started, ...Array.from({ length: 3 }, (_, i) => [user(`u${i}`, `And ${i}?`, 40), says(`s${i}`, "word ".repeat(40_000), 39)]).flat(), user("5", "What is a login?", 2), says("6", "A name and a password.", 1));
    terminal = "❯ Build it\n\n● It builds now.\n\n❯ What is a login?\n\n● A name and a password.\n";
    expect(await close()).toBe("goes_on");
    // it wakes on its own at certain hours, until that is taken back
    const tool = (id: string, name: string, says: string) => [{ type: "assistant", uuid: `${id}a`, timestamp: at(50), message: { content: [{ type: "tool_use", id, name, input: {} }] } }, { type: "user", uuid: `${id}b`, timestamp: at(50), message: { content: [{ type: "tool_result", tool_use_id: id, content: says }] } }];
    const wakes = [user("1", "Look at it each hour", 60), ...tool("c1", "CronCreate", "Scheduled recurring job 4f2a11c9 (Every hour). Session-only."), says("2", "I will.", 49)];
    terminal = "❯ Look at it each hour\n\n● I will.\n";
    write(...wakes);
    expect(await close()).toBe("goes_on");
    write(...wakes.slice(0, -1), ...tool("c2", "CronDelete", "Cancelled job 4f2a11c9."), says("2", "I will.", 49));
    expect(await close()).toBeUndefined();
    // its record cannot be told
    terminal = "● Something else entirely, which no record has.\n";
    expect(await close()).toBe("not_found_again");
  } finally { rmSync(root, { recursive: true, force: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; }
});
