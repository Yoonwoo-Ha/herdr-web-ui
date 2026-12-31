import { Database } from "bun:sqlite";
import { expect, it, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BESIDE } from "../agents/agy/records.ts";
import { forgetPresenceCache } from "../agents/agy/presence.ts";
import { agentOf } from "../agents/index.ts";
import { Chats } from "./chats.ts";
import { createNext, type Host } from "./index.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

/** A program that was given this folder, once it stands there. */
async function given(home: string): Promise<Bun.Subprocess> {
  const one = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60_000)"], { env: { ...process.env, CLAUDE_CONFIG_DIR: home } });
  // for a moment it still shows what this process was given, and then nothing
  while (process.platform === "linux" && !readFileSync(`/proc/${one.pid}/environ`, "utf8").split("\0").includes(`CLAUDE_CONFIG_DIR=${home}`)) await Bun.sleep(5);
  return one;
}

it("knows a conversation that nobody has begun, also under what is left of another one", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-"));
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(join(home, "projects/-shop/a.jsonl"), ["Fix the login", "The login works again."].map((text, at) => `${JSON.stringify({ type: at ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    const head = " ▐▛███▛█   Claude Code v2.1.357\n▝▜██████▀  Opus 5.6", line = "──────────\n❯ \n──────────", said = "❯ Fix the login\n\n● The login works again.\n";
    let terminal = "", status: "idle" | "working" = "idle";
    const none = (): never => { throw new Error("Only looks"); };
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background: false, mark: status, since: 1 }),
      history: async () => terminal,
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    });
    const found: unknown[] = [];
    for (const [shows, does] of [[[head, line], "idle"], [[head, said, line], "idle"], [[head, said, "$ claude", head, line], "idle"], [[head, line], "working"], [[head, "❯ 1. Yes, I trust this folder"], "idle"], [["$ claude"], "idle"], [[head, "❯ /compact\n  ⎿  Compacted", line], "idle"]] as const) {
      [terminal, status] = [shows.join("\n"), does];
      const { from, conversation, entries } = await chats.read("p");
      found.push([from, conversation !== null, entries.length]);
    }
    expect(found).toEqual([["record", false, 0], ["record", true, 2], ["record", false, 0], ["record", false, 0], ["screen", false, 1], ["screen", false, 1], ["screen", false, 1]]);
  } finally { rmSync(home, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("takes a program that is not seen for a moment for the same one, and another one for another", async () => {
  const agent = agentOf("codex")!, original = agent.records!, words = ["Look at the login page", "It has two forms now"];
  Object.assign(agent, { records: { of: async () => ["/tmp/a.jsonl"], mark: async () => "1", read: async () => ({ entries: words.map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: words, before: null, after: "2" }) } });
  try {
    let pid: number | undefined;
    const chats = new Chats({
      kind: "herdr-core", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => words.join("\n"),
      running: async () => ({ folder: "/shop", processes: pid ? [{ pid, argv: ["codex"] }] : [], session: null }),
    } as unknown as Runtime), { conversation } = await chats.read("p");
    // it is seen, not seen again, and seen: each time what was known before is asked against what is there now
    const left: boolean[] = [];
    for (pid of [2 ** 30, undefined, 2 ** 30, 2 ** 30 + 1]) left.push(await chats.hasLeft("p", conversation));
    expect(left).toEqual([false, false, false, true]);
  } finally { Object.assign(agent, { records: original }); }
});

it("goes on in the file that a conversation has since somebody went back in it, before anything new is said there", async () => {
  const agent = agentOf("codex")!, original = agent.records!, all = ["Look at the login page", "It has two forms now", "Look at the invoice page", "It has one form now"];
  // the folder is a link, as of two accounts that share their conversations: the new file is named by where it really is
  const home = realpathSync(mkdtempSync(join(tmpdir(), "chats-"))), name = "sessions/2026/12/29/rollout-2026-12-29T12-00-00-01a2bafa-662b-77b2-8bff-916be58afbb1", root = join(home, "team", `${name}.jsonl`), since = join(home, "own", `${name}_01a2bfd6-4a2b-7fd0-a521-000000000001.jsonl`);
  mkdirSync(dirname(since), { recursive: true });
  symlinkSync(join(home, "own"), join(home, "team"));
  for (const path of [root, since]) writeFileSync(path, "");
  let record = root;
  const of = (path: string): string[] => path === root ? all : all.slice(0, 2);
  Object.assign(agent, { records: { of: async () => [record], mark: async () => "1", read: async (path: string) => ({ entries: of(path).map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: of(path), before: null, after: "1" }) } });
  try {
    const chats = new Chats({
      kind: "herdr-core", state: async () => ({ agent: "codex", status: "idle", mark: record, since: 1 }), history: async () => of(record).join("\n"),
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    } as unknown as Runtime), before = await chats.read("p");
    record = since;
    const { from, conversation, entries } = await chats.read("p");
    expect([before.entries.length, from, conversation !== null, entries.length]).toEqual([4, "record", true, 2]);
  } finally { Object.assign(agent, { records: original }); rmSync(home, { recursive: true }); }
});

it("gives a conversation to the pane that goes on with it once the agent of the one before has ended, though nobody looked there since", async () => {
  const agent = agentOf("codex")!, original = agent.records!, words = ["Look at the login page", "It has two forms now"];
  Object.assign(agent, { records: { of: async () => ["/tmp/a.jsonl"], mark: async () => "1", read: async () => ({ entries: words.map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: words, before: null, after: "2" }) } });
  try {
    let seen = true;
    const runs = new Set(["p"]), chats = new Chats({
      kind: "herdr", state: async (pane: string) => { if (pane === "p" && !seen) throw new Error("Not now"); return runs.has(pane) ? { agent: "codex", status: "idle", mark: "1", since: 1 } : null; }, history: async () => words.join("\n"),
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    } as unknown as Runtime);
    expect((await chats.read("p")).from).toBe("record");
    // while both run nobody can tell whose it is
    runs.add("q");
    expect((await chats.read("q")).from).toBe("screen");
    runs.delete("p");
    seen = false;
    expect((await chats.read("q")).from).toBe("screen");
    seen = true;
    expect((await chats.read("q")).from).toBe("record");
  } finally { Object.assign(agent, { records: original }); }
});

it("lets go of the conversation before as soon as the screen says that a new one has begun, whatever is proven then", async () => {
  // Codex still has only the record of the one before open, and OpenCode names that one. Of Grok, Hermes, omp and Antigravity nobody
  // has tried what they say then, so nothing old counts. Of Pi nothing is proven for a while, or two things are
  const recorded = async (name: string): Promise<string> => Bun.stripANSI(await Bun.file(join(import.meta.dir, `../agents/${name}-start.ansi`)).text());
  const rule = "─".repeat(40), starts = { grok: ` │ >_ Grok Build 1.0.92 │\n\n ❯ `, hermes: await recorded("hermes/recordings/0.21.5"), omp: await recorded("omp/recordings/19.4.5"), agy: `  ▄▀▀▄ Antigravity CLI 1.6.4\n\n${rule}\n>\n${rule}\n  ? for shortcuts`, opencode: `  ▀▀▀▀ █▀▀▀ ▀▀▀▀\n\n  ┃\n  ┃  Ask anything… "Fix a TODO in the codebase"\n  ┃\n  ┃  Build · Stub\n  ╹${"▀".repeat(20)}`, codex: " >_ OpenAI Codex (v0.180.0)\n\n› Ask Codex to do anything\n\n  gpt-6 · /shop", pi: `✓ New session started\n${"─".repeat(20)}\n\n${"─".repeat(20)}\n/shop\n0.0%/200k (auto)` };
  for (const [id, then] of [...(["codex", "opencode", "grok", "hermes", "omp", "agy"] as const).map((id) => [id, "/tmp/old.jsonl"] as const), ["pi", undefined], ["pi", null]] as const) {
    const agent = agentOf(id)!, original = agent.records!, words = ["Look at the login page", "It has two forms now"];
    Object.assign(agent, { records: { of: async () => ["/tmp/old.jsonl"], mark: async () => "1", read: async () => ({ entries: words.map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: words, before: null, after: "2" }) } });
    try {
      let terminal = words.join("\n"), held: string | null | undefined = "/tmp/old.jsonl";
      const chats = new Chats({
        kind: "herdr", state: async () => ({ agent: id, status: "idle", mark: "1", since: 1 }), history: async () => terminal,
        running: async () => ({ folder: "/shop", processes: [], session: null, held: () => held }),
      } as unknown as Runtime);
      const old = await chats.read("p");
      expect([id, old.entries.length, await chats.hasLeft("p", old.conversation)]).toEqual([id, 2, false]);
      [terminal, held] = [starts[id], then];
      const now = await chats.read("p");
      expect([id, then, now.conversation, now.entries.filter((entry) => "text" in entry && words.includes(entry.text)).length, await chats.hasLeft("p", now.conversation), await chats.hasLeft("p", old.conversation)]).toEqual([id, then, null, 0, false, true]);
    } finally { Object.assign(agent, { records: original }); }
  }
});

/** Codex at rest on a server that other panes share, where the display names the record that `selected` gives: false is one that nothing proves, null a line that cannot be read. `heard`: before that is told. */
const sharing = (terminal: string, selected: () => string | false | null | undefined, heard?: () => Promise<void>): Chats => new Chats({
  kind: "herdr-core", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => terminal,
  running: async () => ({ folder: "/shop", processes: [{ pid: 42, argv: ["codex"] }], session: null }),
  displayed: async (_pane: string, _agent: string, pid: number) => {
    const record = selected(), check = async (): Promise<boolean> => selected() === record;
    await heard?.();
    return pid !== 42 ? null : record == null ? record : record ? { record, check } : { names: () => false, check };
  },
} as unknown as Runtime);

it.each(["list", "lock"])("takes words for the live thread where the folder of its record is a link, as of two accounts that share their conversations, by the %s", async (by) => {
  const agent = agentOf("codex")!, original = agent.records!, home = realpathSync(mkdtempSync(join(tmpdir(), "chats-"))), name = "sessions/2026/12/31/rollout-2026-12-31T12-00-00-01a2bafa-662b-77b2-8bff-916be58afbb1.jsonl";
  mkdirSync(dirname(join(home, "own", name)), { recursive: true });
  mkdirSync(join(home, "team"));
  symlinkSync(join(home, "own/sessions"), join(home, "team/sessions"));
  writeFileSync(join(home, "own", name), "");
  // Codex lists it by the link. A lock tells where the file really is
  const record = join(home, "own", name), listed = join(home, "team", name), all = ["Look at the login page", "It has two forms now"];
  Object.assign(agent, { records: { of: async () => [listed], mark: async () => "1", read: async () => ({ entries: all.map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: all, before: null, after: "1" }) } });
  let isHidden = false;
  const chats = new Chats({
    kind: "herdr-core", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => all.join("\n"),
    running: async () => ({ folder: "/shop", processes: [{ pid: 42, argv: ["codex"] }], session: null, ...by === "lock" && { held: async () => ({ among: [record] }) } }),
    displayed: async () => isHidden ? null : { record, listed, check: async () => true },
  } as unknown as Runtime);
  try {
    const { from, conversation } = await chats.read("p"), left = async (said = "") => [await chats.hasLeft("p", conversation, said), await chats.hasLeft("p", "another", said)];
    expect([from, await left(), await left("And the next one")]).toEqual(["record", [false, true], [false, true]]);
    // the words in its line stand over what names the thread
    isHidden = true;
    expect(await left("And the next one")).toEqual([false, true]);
  } finally { Object.assign(agent, { records: original }); rmSync(home, { recursive: true }); }
});

it("follows the live thread across identical screens without scanning or authorizing a send", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", b = "/tmp/two.jsonl";
  const notice = "You received this notice because you subscribed to build results.";
  let scans = 0, selected: string | null | undefined = a, switchDuringRead = false;
  const reads: string[] = [];
  Object.assign(agent, { records: {
    of: async () => { scans++; return [b]; }, mark: async () => "1",
    read: async (path: string) => {
      reads.push(path);
      if (switchDuringRead) selected = b;
      return { entries: [{ type: "text", id: "1", at: null, text: path }], shown: [notice], before: null, after: "2" };
    },
    detail: async (path: string) => ({ given: {}, answer: path }),
  } });
  try {
    const chats = sharing(notice + "\n› Ask Codex to do anything", () => selected);
    const first = await chats.read("p"), marks = await chats.marks(["p"]);
    expect(first).toMatchObject({ from: "record", entries: [{ text: a }] });
    expect(await chats.detail("p", first.conversation!, "1")).toEqual({ given: {}, answer: a });
    selected = b;
    expect((await chats.marks(["p"])).get("p")).not.toBe(marks.get("p"));
    expect(await chats.detail("p", first.conversation!, "1")).toBeNull();
    const next = await chats.read("p", { conversation: first.conversation!, after: "2" });
    expect(next).toMatchObject({ from: "record", fresh: true, entries: [{ text: b }] });
    expect(next.conversation).not.toBe(first.conversation);
    selected = a;
    switchDuringRead = true;
    expect((await chats.read("p")).from).toBe("screen");
    expect(reads).toEqual([a, b, a]);
    expect(scans).toBe(0);
    // the list tells the one from the other, or it would keep the title of the one before
    expect(chats.selection("p")).toBe(first.conversation!);
    switchDuringRead = false;
    await chats.read("p");
    expect(chats.selection("p")).toBe(next.conversation!);
    selected = a;
    expect(await chats.hasLeft("p", first.conversation)).toBe(true);
    // The text would authorize b, but the live thread has switched back to a.
    expect(await chats.hasLeft("p", next.conversation)).toBe(true);
    // Only a launch without an identity provider uses the ordinary text fallback.
    selected = undefined;
    expect(await chats.read("p")).toMatchObject({ from: "record", entries: [{ text: b }] });
    expect(chats.selection("p")).toBe(next.conversation!);
    selected = a;
    expect((await chats.read("p")).conversation).toBe(first.conversation);
    expect(chats.selection("p")).toBe(first.conversation!);
  } finally { Object.assign(agent, { records: original }); }
});

it("stays in a conversation while the line that names it cannot be read, and shows and sends nothing there once that names another one, though nothing proves which", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", words = "Look at the login page";
  let selected: string | false | null = a;
  Object.assign(agent, { records: { of: async () => [a], mark: async () => "1", read: async () => ({ entries: [{ type: "text", id: "1", at: null, text: words }], shown: [words], before: null, after: "2" }) } });
  try {
    const chats = sharing(words + "\n› Ask Codex to do anything", () => selected), { conversation } = await chats.read("p"), { program } = await chats.find("p");
    /** What Chat shows, and whether what names that conversation, or none, is kept from it before and after it was typed. */
    const told = async (): Promise<unknown[]> => {
      const shown = (await chats.read("p")).conversation, left: boolean[] = [];
      for (const [to, said] of [[conversation, ""], [conversation, "Fix it"], [null, ""], [null, "Fix it"]] as const) left.push(await chats.hasLeft("p", to, said, { program }));
      return [shown, ...left];
    };
    expect(await told()).toEqual([conversation, false, false, true, true]);
    selected = null;
    expect(await told()).toEqual([conversation, false, false, true, true]);
    // Chat shows the terminal then, and what is sent from there names no conversation
    selected = false;
    expect(await told()).toEqual([null, true, true, false, false]);
    // that it cannot be read again brings nothing back but by its words
    selected = null;
    expect(await told()).toEqual([conversation, false, false, true, true]);
  } finally { Object.assign(agent, { records: original }); }
});

it("takes no conversation for a pane's own that the display of another pane names, though its words stand there", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", words = "Look at the login page";
  Object.assign(agent, { records: { of: async () => [a], mark: async () => "1", read: async () => ({ entries: [], shown: [words], before: null, after: "2" }) } });
  try {
    const look = async (...panes: string[]): Promise<unknown[]> => {
      const chats = new Chats({
        kind: "herdr", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => words + "\n› Ask Codex to do anything",
        running: async (pane: string) => ({ folder: "/shop", processes: [{ pid: pane === "its own" ? 42 : 43, argv: ["codex"] }], session: null }),
        displayed: async (pane: string) => pane === "its own" ? { record: a, check: async () => true } : null,
      } as unknown as Runtime), found: unknown[] = [];
      for (const pane of panes) found.push((await chats.find(pane)).chat?.sure ?? false);
      return found;
    };
    expect([await look("another"), await look("its own", "another")]).toEqual([[true], [true, false]]);
  } finally { Object.assign(agent, { records: original }); }
});

it("drops what a record says of its work, end and title when the live thread switches during the read", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", b = "/tmp/two.jsonl";
  let selected = a, switches = false;
  const then = <T>(value: T): T => { if (switches) selected = b; return value; };
  Object.assign(agent, { records: {
    of: async () => [a, b], mark: async () => "1", about: async () => then({ title: "The login" }),
    read: async () => then({ entries: [{ type: "text", id: "1", at: null, text: "Done" }], shown: ["Done"], before: null, after: "2" }),
    work: async () => then({ calls: new Map([["1", "Bash"]]), queue: () => [], tasks: () => [], plan: [{ text: "Fix it", state: "runs" }], worked: 0, whole: true, goesOn: () => ({ background: false }) }),
  } });
  try {
    const chats = sharing("Done", () => selected);
    const asks = [() => chats.work("p"), () => chats.calls("p"), () => chats.called("p"), () => chats.last("p", true)];
    const told: unknown[] = [];
    for (switches of [false, true]) for (const ask of asks) { selected = a; told.push(await ask()); }
    expect(told).toMatchObject([
      { plan: [{ text: "Fix it" }] }, { calls: ["Bash"] }, { record: a, title: "The login" }, { entries: [{ text: "Done" }] },
      { plan: [], tasks: [] }, null, null, { entries: [], background: "unknown" },
    ]);
  } finally { Object.assign(agent, { records: original }); }
});

it("does not bring back the conversation before when a slow look ends after a later one saw another", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", b = "/tmp/two.jsonl", words = "Look at the login page";
  let selected: string | false | null = a, scan = Promise.withResolvers<void>(), waits: ReturnType<typeof Promise.withResolvers<void>> | null = null, slowAt = "the records";
  // the slow look alone waits
  const reaches = async (at: string): Promise<void> => { if (at !== slowAt) return; const slow = waits; waits = null; scan.resolve(); await slow?.promise; };
  Object.assign(agent, { records: {
    of: async () => { await reaches("the records"); return [a]; }, mark: async () => "1",
    read: async (path: string) => ({ entries: [{ type: "text", id: "1", at: null, text: path }], shown: [words], before: null, after: "2" }),
  } });
  try {
    const chats = sharing(words + "\n› Ask Codex to do anything", () => selected, () => reaches("the line")), { conversation } = await chats.read("p");
    // a line that only could not be read then is no other conversation
    for (slowAt of ["the records", "the line"]) for (const later of [b, false, null] as const) {
      selected = a;
      expect(await chats.hasLeft("p", conversation)).toBe(false);
      const held = waits = Promise.withResolvers<void>();
      scan = Promise.withResolvers<void>();
      const slow = chats.hasLeft("p", conversation);
      await scan.promise;
      selected = later;
      const { conversation: now } = await chats.read("p"), listed = chats.selection("p");
      held.resolve();
      expect([slowAt, later, now === conversation, await slow, chats.selection("p")]).toEqual([slowAt, later, later === null, later !== null, listed]);
    }
  } finally { Object.assign(agent, { records: original }); }
});

it("gives away no page of a conversation that a line only named, however it was found, once that names another one", async () => {
  const agent = agentOf("codex")!, original = agent.records!, a = "/tmp/one.jsonl", words = "Look at the login page", since = Date.now();
  let named: string | null = null, terminal = "", leaves = false;
  Object.assign(agent, { records: { of: async () => [a], mark: async () => "1", read: async (_: string, from?: { files?: boolean }) => {
    if (from?.files && leaves) named = "/tmp/two.jsonl";
    return { entries: [{ type: "text", id: "1", at: null, text: words }], shown: [words], before: null, after: "2" };
  } } });
  try {
    for (const way of ["by its words", "while somebody looks further up", "as nothing has changed there"]) for (const switches of [false, true]) {
      const chats = new Chats({
        kind: "herdr", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => terminal, running: async () => ({ folder: "/shop", processes: [{ pid: 42, argv: ["codex"] }], session: null }),
        displayed: async () => { const told = named; return told && { names: (record: string) => record === told, check: async () => named === told }; },
      } as unknown as Runtime);
      terminal = `${words}\n› Ask Codex to do anything`;
      // it was known by its words before, as long as nothing could be read there
      const looks = way === "by its words" ? [] : way === "as nothing has changed there" ? [0, 1_000, 10_000] : [10_000];
      named = null;
      leaves = false;
      for (const at of looks) { setSystemTime(since + at); expect((await chats.read("p")).from).toBe("record"); }
      setSystemTime(since + 11_500);
      if (way === "while somebody looks further up") terminal = "row 1\n        ↓ Back to bottom · esc\n\n› Ask Codex to do anything";
      named = a;
      leaves = switches;
      expect([way, switches, (await chats.read("p")).from]).toEqual([way, switches, switches ? "screen" : "record"]);
    }
  } finally { setSystemTime(); Object.assign(agent, { records: original }); }
});

it("shows neither the queue nor the limit of a conversation that the pane left during the read", async () => {
  const agent = agentOf("codex")!, original = { ...agent }, a = "/tmp/one.jsonl", b = "/tmp/two.jsonl", at = Date.now() + 60_000;
  let selected = a, switches = false;
  Object.assign(agent, { readsNow: () => false, records: {
    of: async () => [a], mark: async () => "1", work: async () => ({ calls: new Map(), queue: () => ["Go on"], tasks: () => [] }),
    read: async (_: string, from?: object) => { if (from && switches) selected = b; return { entries: [{ type: "note", id: "1", at: null, text: "Limit", limit: { opens: at - 1_000 } }], shown: ["Limit"], before: null, after: "2" }; },
  } });
  try {
    const chats = sharing("Limit", () => selected), { conversation } = await chats.read("p");
    chats.later = new Map([["p", { conversation: conversation!, entry: "1", at }]]);
    expect(await chats.read("p")).toMatchObject({ from: "record", later: at, queue: ["Go on"] });
    switches = true;
    const left = await chats.read("p");
    expect([left.from, left.later, left.queue]).toEqual(["screen", undefined, undefined]);
  } finally {
    // Codex has none of its own, and the agent is shared with the tests after this one
    delete (agent as { readsNow?: unknown }).readsNow;
    Object.assign(agent, original);
  }
});

it("uses the lowest interactive Codex rollout when an older one remains open", async () => {
  const codex = agentOf("codex")!, original = codex.records!, a = "/tmp/codex-old.jsonl", b = "/tmp/codex-new.jsonl";
  const records = {
    of: async () => [a, b], mark: async () => "1",
    read: async (record: string) => ({ entries: [{ type: "text" as const, id: "1", at: null, text: record === a ? "old" : "new" }], shown: [record === a ? "old" : "new"], before: null, after: "2" }),
  } as unknown as typeof original;
  Object.assign(codex, { records });
  try {
    const runtime: Runtime = {
      kind: "herdr", read: async () => { throw new Error("Only looks"); }, type: async () => {}, open: async () => { throw new Error("Only looks"); }, change: async () => { throw new Error("Only looks"); }, watched: async () => true, seen: async () => true,
      state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }),
      history: async () => "old\nnew\n› Ask Codex to do anything",
      running: async () => ({ folder: "/shop", processes: [], session: null, held: () => ({ among: [a, b] }) }),
      screen: async () => "",
    };
    const found = await new Chats(runtime).find("p", "", true);
    expect(found.disputed).not.toBe(true);
    expect(found.chat?.record).toBe(b);
  } finally { Object.assign(codex, { records: original }); }
});

it("stays with a pane's own conversation while words that begin like what was said in another one stand in its line, and once they are sent", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-"));
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const path = "/home/sam/shop/.ovis/worktrees/quiet-river/uploads/", write = (name: string, ...said: string[]): void => writeFileSync(join(home, `projects/-shop/${name}.jsonl`), said.map((text, at) => `${JSON.stringify({ type: at % 2 ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    const own = ["Look at the door", "Done."], other = [`${path}a1.png`, "Done."], sent = `${path}b2.png`;
    write("own", ...own);
    write("other", ...other);
    const wide = (text: string): string => text.match(/.{1,38}/g)?.join("\n  ") ?? "", said = (text: string, at: number): string => `${at % 2 ? "●" : "❯"} ${wide(text)}\n`;
    let line = "", shows = own, status: "idle" | "working" = "idle";
    const none = (): never => { throw new Error("Only looks"); };
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background: false, mark: status, since: 1 }),
      history: async () => [...shows.map(said), "─".repeat(40), `❯ ${wide(line)}`, "─".repeat(40), "  ⏵⏵ auto mode on"].join("\n"),
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    });
    const look = async (): Promise<unknown[]> => { const { chat } = await chats.find("p"); return [/[a-z]+(?=\.jsonl$)/.exec(chat?.record ?? "")?.[0], chat?.sure]; };
    expect(await look()).toEqual(["own", true]);
    // typed by a person, who has no more than the beginning yet, and from here
    line = path;
    expect(await look()).toEqual(["own", true]);
    line = sent;
    chats.sent.set("p", { text: sent, at: Date.now() });
    expect(await look()).toEqual(["own", true]);
    // sent: it is on the screen, and then in the record. A timeout does not prove that a different record is right
    [line, shows] = ["", [...own, sent]];
    expect(await look()).toEqual(["own", false]);
    setSystemTime(Date.now() + 5_000);
    expect(await look()).toEqual(["own", false]);
    write("own", ...own, sent);
    expect(await look()).toEqual(["own", true]);
    // a whole exchange from another conversation can be quoted, too
    chats.sent.set("p", { text: "Go on", at: Date.now() });
    write("begun", "Go on", "It is open.");
    shows = [...own, sent, "Fine.", "Go on", "It is open."];
    expect(await look()).toEqual(["own", false]);
    setSystemTime(Date.now() + 5_000);
    expect(await look()).toEqual(["own", false]);
    // nor is one in doubt held as the one of this turn, where a long answer leaves nothing else on the screen
    [shows, status] = [[...own, sent], "working"];
    expect(await look()).toEqual(["own", true]);
    chats.sent.set("p", { text: "Go on", at: Date.now() });
    shows = [...own, sent, "Fine.", "Go on", "It is open."];
    expect(await look()).toEqual(["own", false]);
    shows = Array.from({ length: 60 }, (_, at) => `Nobody has written this down yet, ${at}`);
    expect((await look())[1]).not.toBe(true);
  } finally { setSystemTime(); rmSync(home, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("takes the new OmO model's effort from its footer on a switch, until the record gives a choice", async () => {
  const home = mkdtempSync(join(tmpdir(), "switch-")), record = join(home, "session.jsonl");
  const of = spyOn(agentOf("omo")!.records!, "of").mockResolvedValue([record]);
  const none = (): never => { throw new Error("Only looks"); };
  const prompt = "Weigh the green apples", current = readFileSync(new URL("../agents/omo/recordings/5.1.195-effort-69.txt", import.meta.url), "utf8");
  let footer = current.replace("stub-large:medium", "small:low");
  const chats = new Chats({
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
    state: async () => ({ agent: "omo", status: "idle", mark: "1", since: 1 }), history: async () => `${prompt}\n${footer}`,
    running: async () => ({ folder: home, processes: [], session: null }),
  });
  const add = (row: object) => appendFileSync(record, JSON.stringify(row) + "\n");
  try {
    add({ type: "message", message: { role: "user", content: prompt } });
    add({ type: "thinking_level_change", provider: "stub", modelId: "small", thinkingLevel: "low" });
    const first = await chats.read("p");
    expect(first.runs?.effort).toBe("low");
    const from = { conversation: first.conversation!, after: first.after! };
    add({ type: "model_change", provider: "stub", modelId: "stub-large" });
    // The change is written before the footer catches up, and the client advances its cursor.
    const switched = await chats.read("p", from);
    expect(switched.runs?.model?.id).toBe("stub/stub-large");
    expect(switched.runs?.effort).toBeUndefined();
    from.after = switched.after!;
    footer = current;
    expect(await chats.read("p", from)).toMatchObject({ fresh: false, entries: [], runs: { effort: "medium" } });
    add({ type: "thinking_level_change", provider: "stub", modelId: "stub-large", thinkingLevel: "high" });
    expect((await chats.read("p", from)).runs?.effort).toBe("high");
    expect((await chats.read("p")).runs?.effort).toBe("high");
    add({ type: "model_change", provider: "stub", modelId: "plain" });
    footer = current.replace("stub-large:medium", "plain");
    expect((await chats.read("p", from)).runs?.effort).toBeNull();
  } finally { of.mockRestore(); rmSync(home, { recursive: true }); }
});

it("says that messages wait in the agent's queue, and not that some did further up", async () => {
  let terminal = "";
  const none = (): never => { throw new Error("Only looks"); };
  const chats = new Chats({
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
    state: async () => ({ agent: "pi", status: "idle", background: false, mark: "1", since: 1 }),
    history: async () => terminal,
    running: async () => ({ folder: "/nowhere", processes: [], session: null }),
  });
  const waiting = "\n Follow-up: And this\n ↳ Alt+Up to edit all queued messages\n", line = "──────────\n\n──────────\n/nowhere\n";
  const found: unknown[] = [];
  for (terminal of [line, waiting + line, waiting + "a line\n".repeat(60) + line]) found.push((await chats.read("p")).waits);
  expect(found).toEqual([undefined, true, undefined]);
});

it("says what changes only of the eight chats that were read last, and forgets those whose pane is gone", async () => {
  const none = (): never => { throw new Error("Only looks"); }, asked: string[] = [];
  const chats = new Chats({
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
    state: async (pane) => { asked.push(pane); return { agent: "claude", status: "idle", mark: "1", since: 1 }; }, history: async () => "", running: async () => ({ folder: "/nowhere", processes: [], session: null }),
  });
  const all = Array.from({ length: 10 }, (_, at) => `p${at}`), marked = async (panes = all): Promise<string[]> => [...(await chats.marks(panes)).keys()];
  for (const pane of all) await chats.read(pane);
  expect(await marked()).toEqual(["p9", "p8", "p7", "p6", "p5", "p4", "p3", "p2"]);
  // one that is read again is the last one, and one more goes for one that comes back
  await chats.read("p4");
  await chats.read("p0");
  expect(await marked()).toEqual(["p0", "p4", "p9", "p8", "p7", "p6", "p5", "p3"]);
  asked.length = 0;
  expect(await marked(["p0", "p3"])).toEqual(["p0", "p3"]);
  expect(asked.sort()).toEqual(["p0", "p3"]);
});

it("keeps the conversation of an agent at work whose screen shows nothing of it only where the agent is known to stay in it, and its turn is not over", async () => {
  const before = process.env["CLAUDE_CONFIG_DIR"], home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), claude = agentOf("claude")!, stays = claude.staysAtWork;
  let agent: Bun.Subprocess | undefined;
  try {
    const words = ["Fix the login", "The login works again."];
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(join(home, "projects/-shop/a.jsonl"), words.map((text, at) => `${JSON.stringify({ type: at ? "assistant" : "user", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    let terminal = "", background = false, status: "working" | "unknown" | "blocked" | "idle" = "working", mark = "1", processes: { pid: number; argv: string[] }[] = [], session: string | null = null;
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, background, mark, since: 1 }),
      history: async () => terminal,
      running: async () => ({ folder: "/shop", processes, session }),
    };
    for (const [known, over, from] of [[true, false, "record"], [true, true, "screen"], [undefined, false, "screen"]] as const) {
      Object.assign(claude, { staysAtWork: known });
      background = over;
      const chats = new Chats(runtime);
      terminal = words.join("\n");
      expect((await chats.read("p")).from).toBe("record");
      terminal = "Ask anything…";
      expect([known, over, (await chats.read("p")).from]).toEqual([known, over, from]);
    }
    // only of a chat that somebody looks at the list tells what is new
    const looks = new Chats(runtime), marked = async (once: boolean): Promise<string[]> => { await looks.read("p", { once }); return [...(await looks.marks(["p"])).keys()]; };
    expect([await marked(true), await marked(false)]).toEqual([[], ["p"]]);
    // a long answer fills the screen, and herdr does not know for a while what the agent does
    Object.assign(claude, { staysAtWork: true });
    background = false;
    const chats = new Chats(runtime), found: string[] = [];
    terminal = words.join("\n");
    await chats.read("p");
    terminal = "The third paragraph.";
    for (const says of ["unknown", "working"] as const) {
      [status, mark] = [says, says];
      found.push((await chats.read("p")).from);
    }
    // so it says of one at rest too, which may go to another conversation
    for (const [says, shows] of [["idle", words.join("\n")], ["unknown", "Ask anything…"]] as const) {
      [status, mark, terminal] = [says, says, shows];
      found.push((await chats.read("p")).from);
    }
    expect(found).toEqual(["record", "record", "record", "screen"]);
    // one that may leave its conversation at work is known by the words that it tells itself
    chats.writes.set(join(home, "projects/-shop/a.jsonl"), "One reason.\n\nAnother reason.\n\nThe last reason.");
    terminal = "Another reason.\nThe last reason.";
    expect((await chats.read("p")).from).toBe("record");
    // after a start of ours in the middle of a long answer only the program itself tells, and at rest in a terminal that is too small
    if (process.platform !== "linux") return;
    const { pid } = agent = await given(home);
    const id = "11111111-2222-4333-8444-555555555555", start = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
    const note = (more: object): void => writeFileSync(join(home, `sessions/${pid}.json`), JSON.stringify({ sessionId: id, procStart: start, ...more }));
    mkdirSync(join(home, "sessions"));
    writeFileSync(join(home, `projects/-shop/${id}.jsonl`), JSON.stringify({ type: "user", uuid: "0", message: { content: "Count to sixty" } }));
    note({});
    processes = [{ pid: 1, argv: ["claude.sh"] }, { pid, argv: ["claude"] }];
    terminal = "Fifty nine of them are done\nand sixty is the last";
    const anew = new Chats(runtime), after: unknown[] = [];
    for (const says of ["unknown", "unknown", "working", "working", "blocked", "working", "idle"] as const) {
      [status, mark] = [says, `${after.length}`];
      after.push((await anew.find("p")).chat?.sure);
    }
    expect(after).toEqual([true, true, true, true, true, true, true]);
    // its note stays on the old conversation when that went on in the background; and it may be one of a dead process
    status = "working";
    for (const more of [{ parkedJobId: "1a2b3c4d" }, { procStart: "1" }]) {
      note(more);
      expect((await new Chats(runtime).find("p")).chat).toBeNull();
    }
    // another agent writes the same at the same time, and has it in its record first
    note({});
    writeFileSync(join(home, "projects/-shop/a.jsonl"), terminal.split("\n").map((text, at) => `${JSON.stringify({ type: "assistant", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    status = "working";
    expect((await anew.find("p")).chat?.record).toEndWith(`${id}.jsonl`);
    // At rest the live PID record still names the conversation. A quote cannot replace it.
    status = "idle";
    expect((await anew.find("p")).chat?.record).toEndWith(`${id}.jsonl`);
    // but not where that is only a row or two of many
    writeFileSync(join(home, "projects/-shop/a.jsonl"), [...Array.from({ length: 10 }, (_, at) => `Something else, number ${at}, that is nowhere on this terminal`), ...terminal.split("\n")].map((text, at) => `${JSON.stringify({ type: "assistant", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    expect((await anew.find("p")).chat).toMatchObject({ sure: true, record: expect.stringMatching(`${id}.jsonl$`) });
    // herdr may still name the one before, which says the same
    const both = [...Array.from({ length: 12 }, (_, at) => `Step ${at} is done`), ...terminal.split("\n")];
    for (const [name, said] of [["before", both], [id, [...both, "sed -n 1,20p a.ts"]]] as const) writeFileSync(join(home, `projects/-shop/${name}.jsonl`), said.map((text, at) => `${JSON.stringify({ type: "assistant", uuid: `${at}`, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    [session, terminal] = ["before", both.slice(-6).join("\n")];
    expect((await new Chats(runtime).find("p")).chat?.record).toEndWith(`${id}.jsonl`);
  } finally {
    agent?.kill();
    Object.assign(claude, { staysAtWork: stays });
    rmSync(home, { recursive: true, force: true });
    if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before;
  }
});

it("follows an agent at work into the conversation it began, and into none that another pane is in", async () => {
  const before = process.env["CLAUDE_CONFIG_DIR"], home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), old = "11111111-2222-4333-8444-555555555555";
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const write = (name: string, at: number, ...words: string[]): void => {
      const path = join(home, `projects/-shop/${name}.jsonl`);
      writeFileSync(path, words.map((text, n) => `${JSON.stringify({ type: n % 2 ? "assistant" : "user", uuid: `${n}`, cwd: "/shop", message: { content: [{ type: "text", text }] } })}\n`).join(""));
      utimesSync(path, at, at);
    };
    const none = (): never => { throw new Error("Only looks"); }, terminals: Record<string, string> = {};
    let status: "working" | "idle" = "working";
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "claude", status, mark: status, since: 1 }),
      history: async (pane) => terminals[pane]!,
      running: async (pane) => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: pane === "p" ? ["claude", "--resume", old] : ["claude"] }], session: null }),
    }), of = async (pane: string): Promise<string | undefined> => /([^/\\]+)\.jsonl$/.exec((await chats.find(pane)).chat?.record ?? "")?.[1];
    write(old, 1, "Fix the login", "The login works again.");
    terminals["p"] = "Fix the login\nThe login works again.\n/clear\nWrite the invoice";
    expect(await of("p")).toBe(old);
    expect(await chats.called("p")).toEqual({ record: expect.stringContaining(old), title: "Fix the login" });
    write("new", 2, "/clear", "", "Write the invoice", "The invoice is in out/invoice.pdf.");
    terminals["p"] += "\nThe invoice is in out/invoice.pdf.";
    // A quoted command in a tool's output does not prove the clear. Once
    // the program redraws the new chat alone it can be identified.
    expect((await chats.find("p")).chat).toMatchObject({ record: expect.stringContaining(old), sure: false });
    terminals["p"] = "Write the invoice\nThe invoice is in out/invoice.pdf.";
    expect(await of("p")).toBe("new");
    // the command it began with says nothing of it
    expect(await chats.called("p")).toEqual({ record: expect.stringContaining("new"), title: "Write the invoice" });
    // nor where the first words are long and stand behind it
    write("long", 1, "/clear", "", `Look at this: ${"x".repeat(300_000)}`, "y".repeat(300_000));
    expect((await agentOf("claude")!.records!.about(join(home, "projects/-shop/long.jsonl")))?.title).toStartWith("Look at this:");
    rmSync(join(home, "projects/-shop/long.jsonl"));
    // another agent gives the same answer, and has it in its record first
    write("other", 3, "Write the invoice", "The invoice is in out/invoice.pdf.", "Write the reminder", "The reminder is in out/reminder.pdf.");
    terminals["q"] = "Write the invoice\nThe invoice is in out/invoice.pdf.\nWrite the reminder\nThe reminder is in out/reminder.pdf.";
    expect(await of("q")).toBe("other");
    terminals["p"] = terminals["q"]!;
    expect(await of("p")).toBe("new");
    // The other pane is still there. Neither idleness nor waiting transfers its record.
    setSystemTime(Date.now() + 4_000);
    expect(await of("p")).toBe("new");
    status = "idle";
    expect(await of("p")).toBe("new");
    expect((await chats.find("p")).chat?.sure).toBe(false);
    setSystemTime(Date.now() + 4_000);
    expect(await of("p")).toBe("new");
    expect((await chats.find("p")).chat?.sure).toBe(false);

    // two begin with the same words: neither is known until it says something else
    status = "working";
    write("x", 6, "Read the plan and build it");
    write("y", 7, "Read the plan and build it");
    terminals["r"] = terminals["s"] = "Read the plan and build it";
    expect(await of("r")).toBeUndefined();
    write("x", 8, "Read the plan and build it");
    expect(await of("s")).toBeUndefined();
    write("x", 9, "Read the plan and build it", "The door comes first.");
    write("y", 9, "Read the plan and build it", "The window comes first.");
    terminals["r"] += "\nThe door comes first.";
    terminals["s"] += "\nThe window comes first.";
    for (const pane of ["r", "s", "r"]) await of(pane);
    expect([await of("r"), await of("s")]).toEqual(["x", "y"]);
  } finally { setSystemTime(); rmSync(home, { recursive: true, force: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; }
});

/** Two panes in one folder, on a clock of its own, whose screens, programs and Claude records a test writes. `looks`: how often all records were looked through. */
async function still(test: (here: {
  panes: Record<string, { agent: string; status: "idle" | "working"; pid: number; session: string | null; screen: string; turn?: number }>;
  write: (name: string, ...said: string[]) => void; later: (ms: number) => void; looks: () => number; chats: Chats;
  /** The record a pane is found in, and whether that is certain. */
  of: (pane?: string, said?: string, fresh?: boolean) => Promise<[string | undefined, boolean | undefined]>;
}) => Promise<void>): Promise<void> {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), none = (): never => { throw new Error("Only looks"); };
  const records = agentOf("claude")!.records!, spy = spyOn(records, "of");
  let now = Date.now();
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const one = { agent: "claude", status: "idle" as const, pid: 2 ** 30, session: null, screen: "" }, panes: Parameters<typeof test>[0]["panes"] = { p: { ...one }, q: { ...one, pid: 2 ** 30 + 1 } };
    const chats = new Chats({
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async (pane) => { const { agent, status, turn } = panes[pane]!; return { agent, status, background: false, mark: `${status} ${turn}`, since: 1 }; },
      history: async (pane) => panes[pane]!.screen,
      running: async (pane) => ({ folder: "/shop", processes: [{ pid: panes[pane]!.pid, argv: ["claude"] }], session: panes[pane]!.session }),
    });
    setSystemTime(now);
    await test({
      panes, chats, looks: () => { const { length } = spy.mock.calls; spy.mockClear(); return length; },
      write: (name, ...said) => writeFileSync(join(home, `projects/-shop/${name}.jsonl`), said.map((text, at) => `${JSON.stringify({ type: at % 2 ? "assistant" : "user", uuid: `${at}`, cwd: "/shop", message: { content: [{ type: "text", text }] } })}\n`).join("")),
      later: (ms) => { setSystemTime(now += ms); },
      of: async (pane = "p", said, fresh) => { const { chat } = await chats.find(pane, said, fresh); return [/([^/\\]+)\.jsonl$/.exec(chat?.record ?? "")?.[1], chat?.sure]; },
    });
  } finally { spy.mockRestore(); setSystemTime(); rmSync(home, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
}
const LOGIN = ["Fix the login", "The login works again."], INVOICE = ["Write the invoice", "The invoice is in out/invoice.pdf."], shows = (...said: string[]): string => said.map((text, at) => `${at % 2 ? "●" : "❯"} ${text}\n`).join("\n");

it("looks through all records each second after a change, and seldom where a pane has stood still for a while", () => still(async ({ panes, write, later, looks, of }) => {
  write("a", ...LOGIN);
  panes["p"]!.screen = shows(...LOGIN);
  const seconds = async (n: number): Promise<number> => { looks(); for (let i = 0; i < n; i++) { later(1_000); expect(await of()).toEqual(["a", true]); } return looks(); };
  expect(await of()).toEqual(["a", true]);
  expect(await seconds(10)).toBe(10);
  expect(await seconds(30)).toBeLessThanOrEqual(4);
  // whatever tells of its record is looked at each second all the same, and counts as a change
  for (const change of [
    () => { panes["p"]!.screen += "\n❯ "; }, () => { panes["p"]!.screen += "\n12:01"; }, () => { panes["p"]!.pid++; }, () => { panes["p"]!.session = "a"; }, () => write("a", ...LOGIN, "Thanks"), () => { panes["p"]!.status = "working"; },
  ]) {
    change();
    expect(await seconds(10)).toBeGreaterThanOrEqual(9);
    expect(await seconds(30)).toBeLessThanOrEqual(4);
  }
  // before something is typed nothing is taken from an earlier look
  looks();
  await of("p", "", true);
  await of("p", "Fix");
  expect(looks()).toBe(2);
}));

it("looks through all records once at each change of an agent at work, and not for the numbers that count on in its line", () => still(async ({ panes, write, later, looks, of }) => {
  const pane = panes["p"]!, begin = "Fix the login", says = [begin];
  let second = 0;
  const seconds = async (n: number, record = "a"): Promise<number> => {
    looks();
    for (let i = 0; i < n; i++) { later(1_000); pane.screen = `${shows(...says)}\n${"·✢✳✶✻✽"[++second % 6]} Reading… (${second}s · ↓ ${second * 70} tokens)\n`; expect(await of()).toEqual([record, true]); }
    return looks();
  };
  write("a", begin);
  pane.status = "working";
  // the record of what it was told may come late: each second counts at the beginning of a turn
  expect(await seconds(10)).toBe(10);
  const often = await seconds(50);
  expect(often).toBeGreaterThanOrEqual(4);
  expect(often).toBeLessThanOrEqual(6);
  for (const change of [() => { says.push("The login is in src/login.ts."); }, () => write("a", ...says), () => write("a", ...says, "and more"), () => { says.push("It works again."); }]) {
    change();
    expect(await seconds(1)).toBe(1);
    expect(await seconds(8)).toBe(0);
    await seconds(11);
  }
  // another turn, in a conversation that began with it
  pane.status = "idle";
  await seconds(1);
  write("b", "Write the invoice");
  Object.assign(pane, { status: "working" });
  says.splice(0, says.length, "Write the invoice");
  expect(await seconds(9, "b")).toBe(9);
  await seconds(20, "b");
  // and one that it goes on to while the turn goes on
  write("c", "Write the invoice", "The invoice is in out/invoice.pdf.");
  says.push("The invoice is in out/invoice.pdf.");
  await seconds(20, "c");
  // a turn that follows at once
  pane.turn = 2;
  expect(await seconds(9, "c")).toBe(9);
  // an agent that may go to another conversation while it works
  const claude = agentOf("claude")!, { staysAtWork } = claude;
  try {
    Object.assign(claude, { staysAtWork: undefined });
    await seconds(20, "c");
    expect(await seconds(10, "c")).toBe(10);
  } finally { Object.assign(claude, { staysAtWork }); }
}));

it("sees a number in the words of an agent at work at once, and not only in what it says", () => still(async ({ panes, write, later, looks, of }) => {
  const pane = panes["p"]!, ask = "Review what is open";
  let second = 0, words = "Reading…";
  const seconds = async (n: number, screen: string): Promise<(string | undefined)[]> => {
    const found: (string | undefined)[] = [];
    looks();
    for (let i = 0; i < n; i++) { later(1_000); pane.screen = `${screen}\n${"·✢✳✶✻✽"[++second % 6]} ${words} (${second}s · ↓ ${second * 70} tokens)\n`; found.push((await of())[0]); }
    return found;
  };
  write("b", ask, "Reviewing PR #8390");
  write("a", ask, "Reviewing PR #8389");
  pane.status = "working";
  await seconds(5, shows(ask, "Reviewing PR #8389"));
  expect(new Set(await seconds(30, shows(ask, "Reviewing PR #")))).toEqual(new Set(["a"]));
  expect(looks()).toBeLessThan(10);
  expect(await seconds(3, shows(ask, "Reviewing PR #8390"))).toEqual(["b", "b", "b"]);
  // each row in which something else counts, and what it is at
  for (const [now, then] of [["Reviewing PR #1…", "Reviewing PR #2…"], ["Reading (1) a.ts…", "Reading (2) a.ts…"]] as const) {
    words = now;
    await seconds(30, shows(ask, "Reviewing PR #8390"));
    words = then;
    await seconds(1, shows(ask, "Reviewing PR #8390"));
    expect(looks()).toBe(1);
  }
  for (const row of ["● * 1 of 3… (4s)", "  ✻ 1 of 3… (4s)", "❯ ✻ 1 of 3… (4s)", "✻ Worked for 4s", "  ⎿  4 passed"]) {
    const screen = shows(ask, "Reviewing PR #8390");
    await seconds(30, `${screen}\n${row}\n`);
    await seconds(1, `${screen}\n${row.replace("4", "5")}\n`);
    expect([row, looks()]).toEqual([row, 1]);
  }
}));

it("finds the conversation a pane went on to as soon as that can be told, however long it had stood still", () => still(async ({ panes, write, later, of }) => {
  write("a", ...LOGIN);
  write("b", ...INVOICE);
  panes["p"]!.screen = shows(...LOGIN);
  const rests = async (record: string): Promise<void> => { for (let i = 0; i < 25; i++) { later(1_000); expect(await of()).toEqual([record, true]); } };
  await rests("a");
  // /resume
  panes["p"]!.screen = shows(...INVOICE);
  expect((await of())[0]).toBe("b");
  await rests("b");
  // /clear, whose record comes some seconds after the words are on the screen
  const next = ["Write the reminder", "The reminder is in out/reminder.pdf.", "Send it", "It is on its way."];
  panes["p"]!.screen = shows(...INVOICE, "/clear", "", ...next);
  for (let i = 0; i < 8; i++) { later(1_000); await of(); }
  write("c", ...next);
  later(1_000);
  expect(await of()).toEqual(["b", false]);
  panes["p"]!.screen = shows(...next);
  expect((await of())[0]).toBe("c");
  await rests("c");
}));

it("sees within ten seconds that another record fits a screen that stands still", () => still(async ({ panes, write, later, of }) => {
  write("a", ...LOGIN);
  panes["p"]!.screen = shows(...LOGIN, ...INVOICE);
  for (let i = 0; i < 25; i++) { later(1_000); await of(); }
  write("b", ...LOGIN, ...INVOICE);
  let seconds = 0;
  while ((await of())[0] !== "b") { later(1_000); expect(++seconds).toBeLessThanOrEqual(10); }
}));

it("keeps nothing that was not certain, nor what was found for another agent", () => still(async ({ panes, write, later, looks, chats, of }) => {
  write("a", ...LOGIN);
  panes["p"]!.screen = shows(...LOGIN);
  for (let i = 0; i < 25; i++) { later(1_000); await of(); }
  // it is at work and stays in its conversation, of which the screen shows nothing
  Object.assign(panes["p"]!, { status: "working", screen: shows(...LOGIN) });
  await of();
  panes["p"]!.screen = "Compiling, 12 of 40";
  looks();
  for (let i = 0; i < 25; i++) { later(1_000); expect((await of())[0]).toBe("a"); }
  expect(looks()).toBe(25);
  Object.assign(panes["p"]!, { status: "idle", screen: shows(...LOGIN) });
  for (let i = 0; i < 25; i++) { later(1_000); await of(); }
  panes["p"]!.agent = "pi";
  expect((await chats.find("p")).chat?.records).not.toBe(agentOf("claude")!.records!);
}));

it("never transfers an open pane's record just because its words stayed visible in another", () => still(async ({ panes, write, later, of }) => {
  write("a", ...LOGIN);
  write("b", ...INVOICE);
  panes["p"]!.screen = shows(...LOGIN);
  panes["q"]!.screen = shows(...INVOICE);
  for (let i = 0; i < 25; i++) { later(1_000); expect([await of("p"), await of("q")]).toEqual([["a", true], ["b", true]]); }
  panes["q"]!.screen = shows(...LOGIN);
  // it is not believed that two are in one without a new selection
  expect([await of("p"), await of("q")]).toEqual([["a", true], ["b", false]]);
  for (let i = 0; i < 6; i++) { later(5_000); await of("q"); }
  expect([await of("p"), await of("q")]).toEqual([["a", true], ["b", false]]);
}));

it.each([["has stood still", 25], ["was looked at once", 1]])("does not take for certain again what a later look has doubted, as an earlier one is done after it, where the pane %s", (_, seconds) => still(async ({ panes, write, later, of }) => {
  write("a", ...LOGIN);
  panes["p"]!.screen = shows(...LOGIN, ...INVOICE);
  for (let i = 0; i < seconds; i++) { later(1_000); expect(await of()).toEqual(["a", true]); }
  // it has listed the records before the other one was there
  const records = agentOf("claude")!.records!, before = await records.of({ folder: "/shop", processes: [], session: null }), begins = Promise.withResolvers<true>(), ends = Promise.withResolvers<typeof before>();
  spyOn(records, "of").mockImplementationOnce(() => { begins.resolve(true); return ends.promise; });
  let first: Promise<unknown>;
  do { later(500); first = of(); } while (await Promise.race([first, begins.promise]) !== true);
  write("b", ...LOGIN, ...INVOICE);
  panes["q"]!.screen = panes["p"]!.screen;
  later(500);
  expect([await of("q"), await of("p")]).toEqual([["b", true], ["a", false]]);
  ends.resolve(before);
  await first;
  // A late answer and the passage of time cannot renew a lost proof.
  for (let i = 0; i < 25; i++) { later(500); expect(await of()).not.toEqual(["a", true]); }
}));

it("looks anew where the clock was put back or on", () => still(async ({ panes, write, later, looks, of }) => {
  write("a", ...LOGIN);
  panes["p"]!.screen = shows(...LOGIN);
  for (let i = 0; i < 15; i++) { later(1_000); await of(); }
  // also where that is still after it had begun to stand still
  for (const jump of [-3_600_000, -5_000, 7_200_000]) {
    looks();
    later(jump);
    expect(await of()).toEqual(["a", true]);
    expect(looks()).toBe(1);
    for (let i = 0; i < 30; i++) { later(1_000); await of(); }
    expect(looks()).toBeLessThanOrEqual(14);
  }
}));

it("shows each of two agents its own conversation where the last message is longer than the screen", async () => {
  const home = mkdtempSync(join(tmpdir(), "chats-")), before = process.env["CODEX_HOME"], list = new Database(join(home, "state_5.sqlite"));
  process.env["CODEX_HOME"] = home;
  try {
    list.run("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
    const idOf = (name: string): string => `01a2a9bf-0000-7000-8000-${name.padStart(12, "0")}`, exchange = ["Thanks, now run the tests too", "They all pass."];
    const long = (of: string): string => Array.from({ length: 200 }, (_, at) => `${of} ${at}`).join(", "), rows = (line: string): string => line.match(/.{1,120}/g)!.join("\n");
    /** What was said in it, last at that time. */
    const write = (name: string, at: number, folder: string, ...said: string[]): void => {
      const path = join(home, `rollout-${idOf(name)}.jsonl`);
      writeFileSync(path, said.map((text, n) => `${JSON.stringify({ type: "response_item", payload: { type: "message", id: `${n}`, role: n % 2 ? "assistant" : "user", content: [{ type: "text", text }] } })}\n`).join(""));
      list.run("DELETE FROM threads WHERE id = ?", [idOf(name)]);
      list.run("INSERT INTO threads VALUES (?, ?, ?, 'cli', 0, ?)", [idOf(name), path, folder, at]);
    };
    const none = (): never => { throw new Error("Only looks"); }, panes: Record<string, { folder: string; named: string | null; said: string[]; /** So many rows are below the screen. */ up?: number }> = {};
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "codex", status: "idle", background: false, mark: "1", since: 1 }),
      // a screen, and nothing of what stood above it
      history: async (pane) => [...panes[pane]!.said.map(rows).join("\n\n").split("\n").slice(-30 - (panes[pane]!.up ?? 0), -panes[pane]!.up! || undefined), panes[pane]!.up ? "        ↓ Back to bottom · esc " : "", "› Ask Codex to do anything", "  gpt-6 · /shop"].join("\n"),
      running: async (pane) => ({ folder: panes[pane]!.folder, processes: [], session: panes[pane]!.named && idOf(panes[pane]!.named!) }),
    };
    const of = async (chats: Chats, pane: string): Promise<string> => /0*([a-z\d]+)\.jsonl$/.exec((await chats.find(pane)).chat?.record ?? "none.jsonl")![1]!;
    write("a", 9, "/old", "hi", "Hello!", ...exchange);
    for (const [name, folder] of [["b", "/shop"], ["c", "/blog"]] as const) {
      panes[name] = { folder, named: name, said: ["Fix it", "What is wrong?", long(`${folder} says`), "I see."] };
      write(name, 1, folder, ...panes[name]!.said);
    }
    const chats = new Chats(runtime);
    for (const named of [true, false]) {
      for (const name of ["b", "c"]) panes[name]!.named = named ? name : null;
      expect([await of(chats, "b"), await of(chats, "c")]).toEqual(["b", "c"]);
    }
    for (const name of ["b", "c"]) {
      panes[name]!.said.push(...exchange);
      write(name, 2, panes[name]!.folder, ...panes[name]!.said);
    }
    for (const named of ["its own", null, "c"]) {
      for (const name of ["b", "c"]) panes[name]!.named = named === "its own" ? name : named;
      expect([named, await of(chats, "b"), await of(chats, "c")]).toEqual([named, "b", "c"]);
      if (named === "its own") expect([await of(new Chats(runtime), "b"), await of(new Chats(runtime), "c")]).toEqual(["b", "c"]);
    }
    // A shared Codex daemon can send the hook of one viewer to another.
    // With identical contents, that hint alone cannot choose between them.
    for (const name of ["b", "c"]) {
      panes[name] = { ...panes[name]!, named: name, said: ["Build it", long("Both say"), ...exchange] };
      write(name, 3, "/shop", ...panes[name]!.said);
    }
    expect([await of(new Chats(runtime), "b"), await of(new Chats(runtime), "c")]).toEqual(["none", "none"]);
    // one goes on in another conversation, and the one before stays named for a while
    write("d", 4, "/shop", "Read the plan", long("The plan"), "Go on", "It is done.");
    panes["b"]!.said = ["Read the plan", long("The plan"), "Go on", "It is done."];
    expect(await of(chats, "b")).toBe("d");
    // where the screen shows nothing of any, the terminal, and not the one that is named
    panes["b"]!.said = [long("Nobody wrote this down")];
    expect([await of(chats, "b"), await of(new Chats(runtime), "b")]).toEqual(["none", "none"]);
    // somebody looks further up in it: it stays the one it was just now, also where what stands there is only in the record of
    // the one it goes on from. Where nobody looked for a while, nobody can tell
    const steps = Array.from({ length: 200 }, (_, at) => `Step ${at} of the shop: look at it, and then go on`), known = new Chats(runtime), said = [...steps, "Now the other way", ...steps.slice(0, 40).map((step) => `Again: ${step}`)];
    const at = async (up: number, seconds = 1): Promise<string> => { panes["b"]!.up = up; setSystemTime(Date.now() + seconds * 1000); return await of(known, "b"); };
    panes["b"] = { folder: "/shop", named: null, said };
    write("b", 5, "/shop", ...said.slice(steps.length));
    write("e", 6, "/shop", ...steps);
    expect([await at(0), await at(10), await at(200), await at(200), (await known.find("b")).chat?.sure]).toEqual(["b", "b", "b", "b", true]);
    expect([await at(200, 60), await at(200), await at(0), await at(200)]).toEqual(["none", "none", "b", "b"]);
    // a side chat of it shows nothing of it, and may have a record of its own
    panes["b"].said = [" Side chat  ×                               +  ›", "What is the other way?", "It is the way over the hill, and then through the long tunnel.", "Shall I look?"];
    expect(await at(0)).toBe("none");
    write("s", 7, "/shop", ...panes["b"].said.slice(1));
    expect([await at(0), await at(10)]).toEqual(["s", "none"]);
    panes["b"].said = said;
    expect([await at(0), await at(10)]).toEqual(["b", "b"]);
  } finally {
    setSystemTime();
    list.close();
    if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});

it("tells with the end of a record in a long turn when a person wrote last, which stands before that end", async () => {
  const home = mkdtempSync(join(tmpdir(), "chats-")), before = process.env["CODEX_HOME"], list = new Database(join(home, "state_5.sqlite"));
  process.env["CODEX_HOME"] = home;
  try {
    list.run("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
    const id = "01a2a9bf-0000-7000-8000-00000000000a", path = join(home, `rollout-${id}.jsonl`), line = (payload: object, at = 0): string => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: "response_item", payload })}\n`;
    const commands = Array.from({ length: 200 }, (_, n) => `ls part${n}`);
    writeFileSync(path, line({ type: "message", role: "user", content: [{ type: "input_text", text: "Build the till" }] }, 5_000)
      + commands.map((cmd, n) => line({ type: "function_call", call_id: `c${n}`, name: "exec_command", arguments: JSON.stringify({ cmd }) }) + line({ type: "function_call_output", call_id: `c${n}`, output: "x".repeat(9_000) })).join(""));
    list.run("INSERT INTO threads VALUES (?, ?, '/shop', 'cli', 0, 1)", [id, path]);
    const runtime = { kind: "herdr", state: async () => ({ agent: "codex", status: "working", background: false, mark: "1", since: 1 }), history: async () => [...commands.slice(-30), "› Ask Codex to do anything", "  gpt-6 · /shop"].join("\n"), running: async () => ({ folder: "/shop", processes: [], session: id }) } as unknown as Runtime;
    const chats = new Chats(runtime), told = async (): Promise<unknown[]> => { const { entries, wrote } = await chats.last("p", false); return [entries.length > 0 && entries.length < 200, entries.some(({ type }) => type === "user"), wrote]; };
    // the second time from what it kept of the first
    expect([await told(), await told()]).toEqual([[true, false, 5_000], [true, false, 5_000]]);
  } finally {
    list.close();
    if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});

it("looks at which record a Codex pane is in without a page of each that may be its own: of one that grew it reads what that got", async () => {
  const home = mkdtempSync(join(tmpdir(), "chats-")), NAMES = ["HOME", "USERPROFILE", "CODEX_HOME"], before = NAMES.map((name) => process.env[name]), list = new Database(join(home, "state_5.sqlite"));
  // the person's own folder too: their real rollouts would be read as well
  for (const name of NAMES) process.env[name] = home;
  try {
    list.run("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
    const idOf = (name: string): string => `01a2a9bf-0000-7000-8000-00000000000${name}`, at = (name: string): string => join(home, `rollout-${idOf(name)}.jsonl`), line = (payload: object, type = "response_item"): string => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`;
    const command = (name: string, n: number): string => line({ type: "function_call", call_id: `${name}${n}`, name: "exec_command", arguments: JSON.stringify({ cmd: `ls ${name}${n}` }) }) + line({ type: "function_call_output", call_id: `${name}${n}`, output: "x".repeat(9_000) });
    // its own, and another agent's of the same folder, 3 MB each
    for (const [n, name] of ["a", "b"].entries()) {
      writeFileSync(at(name), line({ type: "task_started" }, "event_msg") + line({ type: "message", role: "user", content: [{ type: "input_text", text: `Build the till of ${name}` }] }) + Array.from({ length: 300 }, (_, m) => command(name, m)).join(""));
      list.run("INSERT INTO threads VALUES (?, ?, '/shop', 'cli', 0, ?)", [idOf(name), at(name), n]);
    }
    let status = "idle";
    const runtime = { kind: "herdr", state: async () => ({ agent: "codex", status, background: false, mark: "1", since: 1 }), history: async () => [...Array.from({ length: 30 }, (_, n) => `ls a${270 + n}`), "› Ask Codex to do anything", "  gpt-6 · /shop"].join("\n"), running: async () => ({ folder: "/shop", processes: [], session: null }) } as unknown as Runtime;
    const chats = new Chats(runtime);
    /** Which one it is in, and how many tenths of a megabyte were read to tell. */
    const look = async (): Promise<unknown[]> => {
      await using handle = await open(at("a"));
      using spy = spyOn(Object.getPrototypeOf(handle) as { read(bytes: Buffer, offset: number, size: number, at: number): Promise<unknown> }, "read");
      const { chat } = await chats.find("p");
      return [chat?.record === at("a"), Math.ceil(spy.mock.calls.reduce((sum, [, , size]) => sum + size, 0) / 100_000)];
    };
    const first = await look();
    // the other agent goes on: a command more in its rollout
    appendFileSync(at("b"), command("b", 300));
    const then = await look();
    // at work it is in no other one than that whose turn goes on: only its own is looked at, once back to where that began
    status = "working";
    const grows = async (n: number): Promise<unknown[]> => { for (const name of ["a", "b"]) appendFileSync(at(name), command(name, n)); return await look(); };
    expect([first, then, await grows(301), await grows(302)]).toEqual([[true, 23], [true, 2], [true, 42], [true, 1]]);
  } finally {
    list.close();
    for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
    rmSync(home, { recursive: true, force: true });
  }
});

it("tells the end of a pane's record and what goes on after it, both anew once it has more", async () => {
  const before = process.env["CLAUDE_CONFIG_DIR"], home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), file = join(home, "projects/-shop/a.jsonl");
  try {
    const line = (type: string, content: unknown, more: object = {}): string => `${JSON.stringify({ type, uuid: crypto.randomUUID(), timestamp: new Date(Date.now() - 5_000).toISOString(), message: { content }, ...more })}\n`;
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    writeFileSync(file, line("user", "Run the tests", { permissionMode: "default" }) + line("assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } }])
      + line("user", [{ type: "tool_result", tool_use_id: "t1", content: "" }], { toolUseResult: { backgroundTaskId: "b1" } }) + line("assistant", [{ type: "text", text: "The tests are running now." }]));
    let terminal = "Run the tests\nThe tests are running now.", processes: { pid: number; argv: string[] }[] = [];
    const runtime = { kind: "herdr", state: async () => ({ agent: "claude", status: "idle", mark: "1", since: 1 }), history: async () => terminal, running: async () => ({ folder: "/shop", processes, session: null }) } as unknown as Runtime, chats = new Chats(runtime);
    const told = async (): Promise<unknown[]> => { const { entries, background } = await chats.last("p", true), last = entries.at(-1); return [last && "text" in last && last.text, background]; };
    expect([await told(), await told()]).toEqual([["The tests are running now.", true], ["The tests are running now.", true]]);
    const tasks = async (): Promise<unknown[]> => (await chats.work("p")).tasks.map(({ title, state }) => `${title} ${state}`);
    expect(await tasks()).toEqual(["bun test runs"]);
    // a program that began before it may have started it, and one that began later has not
    const later = process.platform === "win32" ? undefined : await given(home), began = later ? [{ pid: later.pid, argv: [] }] : [];
    processes = [{ pid: 1, argv: [] }, ...began];
    expect([await told(), await tasks()]).toEqual([["The tests are running now.", true], ["bun test runs"]]);
    if (later) {
      processes = began;
      expect([await told(), await tasks()]).toEqual([["The tests are running now.", undefined], ["bun test lost"]]);
      later.kill();
    }
    processes = [];
    appendFileSync(file, `${JSON.stringify({ type: "queue-operation", content: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Done</summary>\n</task-notification>" })}\n` + line("assistant", [{ type: "text", text: "They all passed." }]));
    expect(await told()).toEqual(["They all passed.", undefined]);
    // the pages it put on the web are looked for only for who wants them
    appendFileSync(file, line("assistant", [{ type: "tool_use", id: "t9", name: "Artifact", input: { file_path: "/shop/plan.html" } }]) + line("user", [{ type: "tool_result", tool_use_id: "t9", content: "" }], { toolUseResult: { url: "https://claude.ai/artifact/a1" } }));
    expect([(await chats.work("p")).pages, (await chats.work("p", { pages: true })).pages?.map(({ title }) => title)]).toEqual([undefined, ["plan.html"]]);
    // a helper has a record of its own
    appendFileSync(file, line("assistant", [{ type: "tool_use", id: "t2", name: "Agent", input: { description: "Read the till" } }]) + line("user", [{ type: "tool_result", tool_use_id: "t2", content: "" }], { toolUseResult: { status: "async_launched", agentId: "a1" } }));
    expect((await chats.work("p", { steps: true })).tasks[0]).toEqual({ id: "a1", title: "Read the till", state: "runs", began: expect.any(Number), ended: null, kind: "helper" });
    expect(await chats.helper("p", "a1", {})).toBeNull();
    const its = join(home, "projects/-shop/a/subagents/agent-a1.jsonl"), reads = (id: string, path: string): string => line("assistant", [{ type: "tool_use", id, name: "Read", input: { file_path: path } }], { isSidechain: true });
    mkdirSync(join(its, ".."), { recursive: true });
    writeFileSync(its, line("user", "How does the till round?", { isSidechain: true }) + reads("r1", "/shop/till.ts"));
    const step = async (steps: boolean): Promise<unknown> => { const { talks, step } = (await chats.work("p", { steps })).tasks[0]!; return [talks, step]; };
    expect([await step(false), await step(true)]).toEqual([[true, undefined], [true, "/shop/till.ts"]]);
    const { conversation, after, entries, task } = (await chats.helper("p", "a1", {}))!;
    expect([entries.map(({ type }) => type), task?.title, task?.state]).toEqual([["user", "tool"], "Read the till", "runs"]);
    appendFileSync(its, reads("r2", "/shop/tax.ts"));
    expect(await step(true)).toEqual([true, "/shop/tax.ts"]);
    appendFileSync(its, line("assistant", null, { isSidechain: true, message: { model: "claude-opus-5-6", usage: { input_tokens: 200, cache_read_input_tokens: 41_000 }, content: [] } }));
    expect((await chats.work("p", { steps: true })).tasks[0]).toMatchObject({ model: "Opus 5.6", tokens: 41_200, step: "/shop/tax.ts" });
    const more = (await chats.helper("p", "a1", { conversation: conversation!, after: after! }))!, tool = more.entries.at(-1)!;
    expect([more.fresh, tool]).toEqual([false, expect.objectContaining({ type: "tool", summary: "/shop/tax.ts" })]);
    // it is no entry of the pane's own conversation, and no way to another file
    expect([(await chats.detail("p", conversation!, tool.id, "a1"))?.given, await chats.detail("p", conversation!, tool.id), await chats.helper("p", "x/../../../a", {}), await chats.helper("p", "b1", {})]).toEqual([{ file_path: "/shop/tax.ts" }, null, null, null]);
    const next = createNext(runtime, null, null, chats), ask = async (path: string): Promise<unknown> => { const answer = (await next.fetch(new Request(`http://pc/v1/panes/p/chat${path}`)))!; return answer.ok ? await answer.json() : answer.status; };
    expect(await ask("?helper=a1")).toMatchObject({ conversation, helper: "a1", task: { id: "a1" }, clock: expect.any(Number) });
    expect(await ask(`/${tool.id}?helper=a1&conversation=${conversation}`)).toMatchObject({ given: { file_path: "/shop/tax.ts" } });
    expect([await ask("?helper=b1"), await ask(`/${tool.id}?conversation=${conversation}`)]).toEqual([404, 404]);
    // nothing agrees with it
    terminal = "Another program";
    expect(await told()).toEqual([undefined, "unknown"]);
    expect(await chats.helper("p", "a1", {})).toBeNull();
  } finally { rmSync(home, { recursive: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; }
});

it("tells what waits for Claude, and whether it can read that now", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), none = (): never => { throw new Error("Only looks"); }, program = await given(home);
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const file = join(home, "projects/-shop/a.jsonl"), put = (line: object, at = Date.now()): void => appendFileSync(file, `${JSON.stringify({ uuid: crypto.randomUUID(), timestamp: new Date(at).toISOString(), ...line })}\n`), waits = (content: string, operation = "enqueue", at?: number): void => put({ type: "queue-operation", operation, content }, at);
    put({ type: "user", message: { content: "busy sleepy 20" } });
    put({ type: "assistant", message: { content: [{ type: "text", text: "I run it." }] } });
    // as in a terminal that is higher than its chat is long
    const runs = Bun.stripANSI(readFileSync(new URL("../agents/claude/recordings/2.1.357-queued-runs.ansi", import.meta.url), "utf8"));
    let screen = runs.replace("* Clauding", `${"\n".repeat(60)}* Clauding`), mark = "1";
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none, state: async () => ({ agent: "claude", status: "working", background: false, mark, since: 1 }),
      history: async () => screen, running: async () => ({ folder: "/shop", processes: [{ pid: program.pid, argv: ["claude"] }], session: null }),
    }, chats = new Chats(runtime), marked = async (): Promise<string | undefined> => (await chats.marks(["p"])).get("p"), told = async (by = chats): Promise<unknown[]> => { const { queue, now } = await by.read("p"); return [queue, now]; };
    // what waited in the program before this one is gone; on Windows nobody knows when that began
    if (process.platform !== "win32") waits("lost", "enqueue", Date.now() - 86_400_000);
    expect(await told()).toEqual([undefined, undefined]);
    waits("and the tests too");
    expect(await told()).toEqual([["and the tests too"], undefined]);
    put({ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command: "make" } }] } });
    expect(await told()).toEqual([["and the tests too"], true]);
    const before = await marked(), there = screen;
    screen = there.replace("(ctrl+b to run in background)", "");
    expect([await told(), await marked() === before]).toEqual([[["and the tests too"], undefined], false]);
    // what another agent of herdr-core typed there is told as its own once it is read
    waits('<hc from="t2">Done</hc>');
    expect(await told()).toEqual([["and the tests too"], undefined]);
    waits('<hc from="t2">Done</hc>', "remove");
    // another conversation there went on with the same words, for who looks only now too
    const other = join(home, "projects/-shop/b.jsonl");
    writeFileSync(other, [["user", "busy sleepy 9"], ["assistant", "I run it."], ["user", "and the tests too"]].map(([type, text], at) => `${JSON.stringify({ uuid: `${at}`, type, message: { content: [{ type: "text", text }] } })}\n`).join(""));
    utimesSync(other, new Date(), new Date(Date.now() + 10_000));
    for (const by of [chats, new Chats(runtime)]) expect(await told(by)).toEqual([["and the tests too"], undefined]);
    // nothing of its conversation is in sight: it may be another one
    [screen, mark] = ["(ctrl+b to run in background)\n  ⎿  Queued · ctrl+enter to send now", "2"];
    expect(await told()).toEqual([["and the tests too"], undefined]);
  } finally { program.kill(); rmSync(home, { recursive: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("stays with a pane's own record, though much waits there that is not in sight", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), none = (): never => { throw new Error("Only looks"); }, program = await given(home);
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const all = Array.from({ length: 8 }, (_, i) => [["user", `Look into file number ${i}`], ["assistant", `File number ${i} is in order.`]] as const).flat(), file = join(home, "projects/-shop/a.jsonl");
    const put = (name: string, lines: readonly (readonly [string, string])[], more: object[] = []): void => writeFileSync(join(home, "projects/-shop", name), [...lines.map(([type, text]) => ({ type, message: { content: [{ type: "text", text }] } })), ...more].map((line, at) => `${JSON.stringify({ uuid: `${at}`, ...line })}\n`).join(""));
    // the one it was forked from has all but the last two
    put("b.jsonl", all.slice(0, -2));
    put("a.jsonl", all);
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none, state: async () => ({ agent: "claude", status: "working", background: false, mark: "1", since: 1 }),
      history: async () => all.map(([type, text]) => type === "user" ? `❯ ${text}` : `● ${text}`).join("\n"), running: async () => ({ folder: "/shop", processes: [{ pid: program.pid, argv: ["claude"] }], session: null }),
    }, own = (await new Chats(runtime).find("p")).chat?.record;
    expect(own).toBe(file);
    put("a.jsonl", all, Array.from({ length: 6 }, (_, i) => ({ type: "queue-operation", operation: "enqueue", content: Array.from({ length: 12 }, (_, n) => `Row ${n} of paste ${i}`).join("\n") })));
    expect((await new Chats(runtime).find("p")).chat).toMatchObject({ record: file, sure: true });
  } finally { program.kill(); rmSync(home, { recursive: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("says by the clock what was asked for, for a device that may type by then, and nothing for others", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), kept = mkdtempSync(join(tmpdir(), "later-")), file = join(kept, "next-later.json"), none = (): never => { throw new Error("Only looks"); };
  const clocks = new Map<unknown, () => void>(), set = spyOn(globalThis, "setInterval").mockImplementation(((act: () => void, ms: number) => { const one = {}; if (ms === 15_000) clocks.set(one, act); return one; }) as never), clear = spyOn(globalThis, "clearInterval").mockImplementation((one) => { clocks.delete(one); });
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const opens = Date.now() - 180_000, reached = "You've hit your weekly limit";
    writeFileSync(join(home, "projects/-shop/a.jsonl"), [{ type: "user", uuid: "1", message: { content: "Fix the login" } }, { type: "assistant", uuid: "2", isApiErrorMessage: true, apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { resetsAt: opens / 1_000 } }, message: { content: [{ type: "text", text: reached }] } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
    let looks = 0, screen: string | null = null;
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: async () => { looks++; return screen ?? none(); }, state: async () => ({ agent: "claude", status: "idle", background: false, mark: "1", since: 1 }),
      history: async () => `❯ Fix the login\n\n● ${reached}\n\n──────────\n❯ \n──────────`, running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    const { conversation, entries } = await new Chats(runtime).read("p"), host = (access: "all" | "watch"): Host => ({ usage: () => false, hidden: () => null, order: () => [], run: () => undefined, access: (owner: string | null) => owner === "phone" ? access : "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [] }) as unknown as Host;
    for (const [access, typed, left] of [["watch", false, "{}"], ["all", true, expect.stringContaining("Go on")]] as const) {
      writeFileSync(file, JSON.stringify({ p: { conversation, entry: entries.at(-1)!.id, text: "Go on", at: opens + 120_000, owner: "phone" } }));
      const next = createNext(runtime, kept, host(access));
      looks = 0;
      expect(clocks.size).toBe(1);
      for (const tick of clocks.values()) tick();
      await Bun.sleep(200);
      expect([access, looks > 0, readFileSync(file, "utf8")]).toEqual([access, typed, left]);
      await next.stop();
      expect(clocks.size).toBe(0);
    }
    // what somebody sends there drops it at once, though the record does not have that yet
    screen = readFileSync(new URL("../agents/claude/recordings/2.1.354-input-draft.ansi", import.meta.url), "utf8").replace("leftover 글", "");
    const next = createNext(runtime, kept, host("all")), sent = await next.fetch(new Request("http://ovis/v1/panes/p/message", { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), conversation, text: "Write the changelog", files: [] }) }));
    expect([(await sent!.json() as { result: string }).result, readFileSync(file, "utf8")]).toEqual(["unclear", "{}"]);
    await next.stop();
  } finally { set.mockRestore(); clear.mockRestore(); for (const folder of [home, kept]) rmSync(folder, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it("tells until when it waits to go on after a limit, as long as nobody has said anything there since and it will", async () => {
  const kept = mkdtempSync(join(tmpdir(), "later-")), home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "chats-")), none = (): never => { throw new Error("Only looks"); };
  try {
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const opens = Math.ceil(Date.now() / 1_000) * 1_000 + 3_600_000, reached = "You've hit your weekly limit", file = join(home, "projects/-shop/a.jsonl");
    const put = (uuid: string, type: string, text: string, more = {}): void => appendFileSync(file, `${JSON.stringify({ type, uuid, message: { content: [{ type: "text", text }] }, ...more })}\n`);
    const limit = (uuid: string, at = opens): void => put(uuid, "assistant", reached, { isApiErrorMessage: true, apiError: "usage_limit_reached", apiErrorParams: { rate_limit_info: { resetsAt: at / 1_000 } } });
    put("1", "user", "Fix the login");
    limit("2");
    let under = "";
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none, state: async () => ({ agent: "claude", status: "idle", background: false, mark: "1", since: 1 }),
      history: async () => `❯ Fix the login\n\n● ${reached}\n\n──────────\n❯ \n──────────${under}`, running: async () => ({ folder: "/shop", processes: [], session: null }),
    }, chats = new Chats(runtime), marked = async (): Promise<string | undefined> => (await chats.marks(["p"])).get("p");
    const next = createNext(runtime, kept, { usage: () => false, hidden: () => null, order: () => [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [] } as unknown as Host, chats);
    const ask = async (what: string, body?: object): Promise<{ conversation: string; entries: { id: string; limit?: object }[]; later?: number | null; result: string; error: { code: string } }> => (await next.fetch(new Request(`http://ovis/v1/panes/p/${what}`, body && { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), ...body }) }), undefined, "phone"))!.json() as never;
    const { conversation, entries, ...first } = await ask("chat"), last = entries.at(-1)!, entry = last.id;
    expect([first.later, last.limit]).toEqual([undefined, { opens }]);
    expect((await ask("later", { conversation, entry, text: " " })).error.code).toBe("invalid");
    expect([(await ask("now", { request: 1 })).error.code, (await ask("now", {})).result]).toEqual(["invalid", "refused"]);
    expect((await ask("later", { conversation, entry: entries[0]!.id, text: "Go on" })).result).toBe("refused");
    const before = await marked();
    expect((await ask("later", { conversation, entry, text: "Go on" })).result).toBe("delivered");
    expect((await ask("chat")).later).toBe(opens + 120_000);
    expect(await marked()).not.toBe(before);
    expect(JSON.parse(readFileSync(join(kept, "next-later.json"), "utf8"))).toEqual({ p: { conversation, entry, text: "Go on", at: opens + 120_000, owner: "phone" } });
    // in another conversation the entry may have the same name
    const wish = chats.later;
    chats.later = new Map([["p", { ...wish.get("p")!, conversation: "other" }]]);
    expect((await ask("chat")).later).toBeUndefined();
    chats.later = wish;
    // what its program notes by itself is nobody's word
    put("n", "system", "", { subtype: "away_summary", content: "While you were away" });
    expect((await ask("chat")).later).toBe(opens + 120_000);
    // woken by what ended in the background it met the limit again
    limit("3");
    expect((await ask("chat")).later).toBe(opens + 120_000);
    limit("w", opens + 86_400_000);
    expect((await ask("chat")).later).toBeUndefined();
    limit("3b");
    expect((await ask("chat")).later).toBe(opens + 120_000);
    put("4", "user", "Are you there?");
    limit("5");
    expect((await ask("chat")).later).toBeUndefined();
    // nor after a word of another session
    const again = await ask("chat");
    expect((await ask("later", { conversation, entry: again.entries.at(-1)!.id, text: "Go on" })).result).toBe("delivered");
    limit("6");
    expect((await ask("chat")).later).toBe(opens + 120_000);
    const sixth = (await ask("chat")).entries.at(-1)!.id;
    put("7", "user", "Another Claude session sent a message:\nI took it over", { isMeta: true, origin: { kind: "peer", from: "a1", name: "helper", body: "I took it over" } });
    expect((await ask("later", { conversation, entry: sixth, text: "Go on" })).result).toBe("refused");
    limit("8");
    expect((await ask("chat")).later).toBeUndefined();
    // nor once somebody has stopped it
    expect((await ask("later", { conversation, entry: (await ask("chat")).entries.at(-1)!.id, text: "Go on" })).result).toBe("delivered");
    expect((await ask("chat")).later).toBe(opens + 120_000);
    put("9", "user", "[Request interrupted by user]");
    expect((await ask("chat")).later).toBeUndefined();
    const still = await marked();
    under = "\n  Continuing automatically at 7pm · esc to cancel";
    expect((await ask("chat")).later).toBeNull();
    expect(await marked()).not.toBe(still);
    await next.stop();
  } finally { for (const folder of [home, kept]) rmSync(folder, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
});

it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("finds each Antigravity pane's own record by process lock immediately, across switches, same-folder twins, empty start, helpers, side questions and gone processes", async () => {
  const before = process.env["ANTIGRAVITY_APP_DATA_DIR"], home = realpathSync(mkdtempSync(join(tmpdir(), "chats-agy-")));
  process.env["ANTIGRAVITY_APP_DATA_DIR"] = home;
  forgetPresenceCache();
  const holderScript = `
    import { closeSync, openSync } from "node:fs";
    const fds = [];
    const drop = () => { while (fds.length) { try { closeSync(fds.pop()); } catch {} } };
    process.stdin.setEncoding("utf8");
    let buf = "";
    process.stdin.on("data", (chunk) => {
      buf += chunk;
      for (let nl; (nl = buf.indexOf("\\n")) >= 0;) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        drop();
        for (const path of line ? line.split("\\t") : []) fds.push(openSync(path, "r"));
        process.stdout.write("ok\\n");
      }
    });
    process.stdout.write("ready\\n");
  `;
  const startProc = async () => {
    const child = Bun.spawn([process.execPath, "-e", holderScript], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    const reader = child.stdout.getReader(), dec = new TextDecoder();
    let buf = "";
    const line = async () => {
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl >= 0) { const out = buf.slice(0, nl); buf = buf.slice(nl + 1); return out; }
        const { value, done } = await reader.read();
        if (done) throw new Error("exited");
        buf += dec.decode(value, { stream: true });
      }
    };
    expect(await line()).toBe("ready");
    return {
      pid: child.pid,
      hold: async (...locks: string[]) => { await child.stdin.write(`${locks.join("\t")}\n`); await child.stdin.flush(); expect(await line()).toBe("ok"); },
      stop: async () => { child.kill(); await child.exited; },
    };
  };
  const conv = (n: number, atSec: number, prompts?: [string, string?][]) => {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const lock = join(home, "presence", `${id}.lock`);
    const path = join(home, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, "");
    if (prompts !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      const lines: object[] = [];
      let step = 0;
      for (const [u, a] of prompts) {
        lines.push({ step_index: step++, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>\n${u}\n</USER_REQUEST>` });
        if (a !== undefined) lines.push({ step_index: step++, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: a });
      }
      writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
      utimesSync(path, atSec, atSec);
    }
    return { id, lock, path };
  };
  const p1 = await startProc(), p2 = await startProc();
  try {
    // 45 newer unrelated records push `paused` out of the 40-newest window
    const paused = conv(1, 100, [["Paused Dec 22 prompt", "Old answer from days ago."]]);
    for (let i = 10; i < 55; i++) conv(i, 1_000 + i, [[`Noise ${i}`, `Reply ${i}`]]);
    const fresh = conv(2, 2_000, [["Explain this repository structure"]]);
    const twinA = conv(3, 2_100, [["Build the widget", "Working on it."]]);
    const twinB = conv(4, 2_200, [["Build the widget", "Working on it."], ["Next step", "Done."]]);
    const unwritten = conv(5, 2_300);
    const side = conv(6, 2_400, [[`${BESIDE}\nExplain this repository structure`, "Side answer"]]);
    const helper = conv(7, 2_500);
    mkdirSync(dirname(helper.path), { recursive: true });
    writeFileSync(helper.path, `${JSON.stringify({ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "[Message] sender=parent content=Explain this repository structure" })}\n`);
    const startScreen = Bun.stripANSI(readFileSync(new URL("../agents/agy/recordings/1.6.3-input-idle-46.ansi", import.meta.url), "utf8"));
    const trustScreen = Bun.stripANSI(readFileSync(new URL("../agents/agy/recordings/1.6.3-trust-46.ansi", import.meta.url), "utf8"));

    const screens: Record<string, string> = {}, procs: Record<string, { pid: number; argv: string[] }[]> = {};
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, screen: none,
      state: async () => ({ agent: "agy", status: "working", background: false, mark: "1", since: 1 }),
      history: async (pane) => screens[pane]!,
      running: async (pane) => ({ folder: "/shop", processes: procs[pane] ?? [], session: null }),
    }, chats = new Chats(runtime);

    // 1. Session before first message (no lock yet -> screen matching knows the unsaid start)
    screens["a"] = startScreen;
    procs["a"] = [{ pid: p1.pid, argv: ["agy"] }];
    expect(await chats.read("a")).toMatchObject({ from: "record", conversation: null, entries: [] });
    // Trust dialog with no lock -> terminal text (not empty chat and not an unrelated record)
    screens["a"] = trustScreen;
    expect((await chats.read("a")).from).toBe("screen");
    // Live agy with no lock (e.g. shared server / already open elsewhere) still matches by screen
    screens["a"] = "Explain this repository structure";
    expect((await chats.find("a")).chat?.record).toBe(fresh.path);
    expect(await chats.read("a")).toMatchObject({ from: "record", entries: [{ type: "user", text: "Explain this repository structure" }] });

    // 2. Fresh first turn whose screen shows only a spinner (no transcript text visible yet)
    await p1.hold(fresh.lock);
    screens["a"] = "⠋ Thinking… (12s)";
    expect(await chats.read("a")).toMatchObject({ from: "record", entries: [{ type: "user", text: "Explain this repository structure" }] });

    // 3. Old paused pane outside top 40 whose screen no longer shows its last words
    await p1.hold(paused.lock);
    screens["a"] = "some unrelated terminal scrollback";
    expect((await chats.find("a")).chat).toMatchObject({ record: paused.path, sure: true });

    // 4. Conversation switched inside the same process (/resume and /clear) even while old words stay in scrollback
    screens["a"] = "Paused Dec 22 prompt\nOld answer from days ago.\n/resume";
    await p1.hold(fresh.lock);
    expect((await chats.find("a")).chat?.record).toBe(fresh.path);
    // /clear acquires an unwritten lock -> empty chat even without start banner
    await p1.hold(unwritten.lock);
    const begun = await chats.read("a");
    expect(begun).toMatchObject({ from: "record", conversation: expect.any(String), entries: [] });
    // first message creates transcript -> immediately visible, in the same conversation
    mkdirSync(dirname(unwritten.path), { recursive: true });
    writeFileSync(unwritten.path, `${JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nHello after clear\n</USER_REQUEST>" })}\n`);
    expect(await chats.read("a")).toMatchObject({ from: "record", conversation: begun.conversation, entries: [{ type: "user", text: "Hello after clear" }] });

    // 5. Two panes in one folder saying the same words (even when twinB has more matching lines)
    await p1.hold(twinA.lock);
    await p2.hold(twinB.lock);
    procs["b"] = [{ pid: p2.pid, argv: ["agy"] }];
    screens["a"] = screens["b"] = "Build the widget\nWorking on it.\nNext step\nDone.";
    expect([(await chats.find("a")).chat?.record, (await chats.find("b")).chat?.record]).toEqual([twinA.path, twinB.path]);

    // 6. Side question and helper are never taken even if locked or when process is gone
    await p1.hold(side.lock);
    screens["a"] = "Side answer";
    expect((await chats.find("a")).chat?.record).not.toBe(side.path);
    await p1.hold(helper.lock);
    screens["a"] = "do work";
    expect((await chats.find("a")).chat?.record).not.toBe(helper.path);

    // 7. Two open locks cannot be resolved by a quote, even on a cold start.
    const fallback = conv(8, 2_600, [["Fallback screen question", "Fallback screen answer."]]);
    await p1.hold(fresh.lock, fallback.lock);
    screens["a"] = "Fallback screen question\nFallback screen answer.";
    expect((await chats.read("a")).from).toBe("screen");
    expect((await new Chats(runtime).read("a")).from).toBe("screen");

    // 8. Losing a proven process cannot authorize a different conversation.
    await p1.hold(fresh.lock);
    expect((await chats.find("a")).chat?.record).toBe(fresh.path);
    await p1.stop();
    screens["a"] = "Fallback screen question\nFallback screen answer.";
    expect((await chats.read("a")).from).toBe("screen");
    procs["a"] = [];
    screens["a"] = "nothing matches this screen";
    expect((await chats.read("a")).from).toBe("screen");
  } finally {
    await Promise.all([p1.stop().catch(() => {}), p2.stop().catch(() => {})]);
    forgetPresenceCache();
    if (before === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});

it("refuses a message on macOS when the agy conversation changed within the 5-second lock cache", async () => {
  const before = process.env["ANTIGRAVITY_APP_DATA_DIR"], home = realpathSync(mkdtempSync(join(tmpdir(), "chats-agy-mac-")));
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  process.env["ANTIGRAVITY_APP_DATA_DIR"] = home;
  forgetPresenceCache();
  const make = (n: number, prompt: string, reply: string) => {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const lock = join(home, "presence", `${id}.lock`);
    const path = join(home, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, "");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>` },
      { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: reply },
    ].map((line) => `${JSON.stringify(line)}\n`).join(""));
    return { lock, path };
  };
  const a = make(1, "Alpha prompt", "Alpha reply."), b = make(2, "Beta prompt", "Beta reply.");
  let currentLock = a.lock, lsofCalls = 0;
  const typed: Input[] = [];
  const rawIdle = readFileSync(new URL("../agents/agy/recordings/1.6.3-input-idle-46.ansi", import.meta.url), "utf8");
  const realSpawn = Bun.spawn;
  const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((cmd: unknown, opts?: unknown) => {
    if (Array.isArray(cmd) && cmd[0] === "/usr/sbin/lsof") {
      lsofCalls++;
      return { stdout: new Response(`p4242\nf3\nn${currentLock}\n`).body!, exited: Promise.resolve(0) } as unknown as ReturnType<typeof Bun.spawn>;
    }
    return realSpawn(cmd as Parameters<typeof Bun.spawn>[0], opts as Parameters<typeof Bun.spawn>[1]);
  }) as typeof Bun.spawn);
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  try {
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, open: none, change: none, watched: none, seen: none,
      state: async () => ({ agent: "agy", status: "idle", background: false, mark: "1", since: 1 }),
      screen: async () => rawIdle,
      history: async () => "Alpha prompt\nAlpha reply.\n",
      running: async () => ({ folder: "/shop", processes: [{ pid: 4242, argv: ["agy"] }], session: null }),
      type: async (_, input) => { typed.push(input); },
    };
    const chats = new Chats(runtime), questions = new Questions(runtime, chats);
    const talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());

    const first = await chats.read("a");
    expect(first).toMatchObject({ from: "record", entries: [{ type: "user", text: "Alpha prompt" }, { type: "text", text: "Alpha reply." }] });
    expect(lsofCalls).toBe(1);

    // Conversation switches within 5 s: drawn read still reuses cache, but sending asks anew and refuses
    currentLock = b.lock;
    expect((await chats.read("a")).conversation).toBe(first.conversation);
    expect(lsofCalls).toBe(1);

    const receipt = await talk.message("a", { request: "r1", conversation: first.conversation!, text: "Still in A?", files: [] });
    expect(receipt).toMatchObject({ result: "refused", why: "conversation" });
    expect(typed).toEqual([]);
    expect(lsofCalls).toBe(2);
    expect((await chats.read("a")).entries).toMatchObject([{ type: "user", text: "Beta prompt" }, { type: "text", text: "Beta reply." }]);
  } finally {
    spawnSpy.mockRestore();
    if (platform) Object.defineProperty(process, "platform", platform);
    forgetPresenceCache();
    if (before === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});
