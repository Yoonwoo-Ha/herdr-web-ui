import { expect, it, spyOn } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FED, FRONTS, LAUNCHERS, STARTS, TOLD } from "../../../packages/agents/starts.fixture.ts";
import { Chats } from "../../../packages/api/chats.ts";
import { herdr } from "../../../packages/api/herdr.ts";
import { Questions } from "../../../packages/api/questions.ts";
import { Receipts } from "../../../packages/api/receipts.ts";
import { pasted, type Runtime } from "../../../packages/api/runtime.ts";
import { Talk } from "../../../packages/api/talk.ts";
import { type Told, telling, whoFor } from "../../../packages/api/told.fixture.ts";
import { Turns } from "../../../packages/api/turns.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import { hostBootAt, omoHeldRecord, omoSessionFolder } from "../agents/omo/omo.ts";
import { holdRecord } from "../agents/omo/session.fixture.ts";
import * as processStart from "../platform/process-start.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import * as held from "./next-held.ts";

/** As the server builds it (herdr-core/next.ts). */
const ovis = (socket: string, windows = false): Runtime => held.proving(herdr(socket, undefined, windows, null, null, held.omoIn)), CLAUDE = FED["claude"]![0]!, cwd = process.cwd();

/** A home of its own for a test, with the folder in it where OmO notes what it does here. */
const inHome = (test: (home: string, sessions: string) => Promise<void>) => () => withTempDir("held-by-", async (folder) => {
  const before = process.env["HOME"], home = process.env["HOME"] = realpathSync(folder);
  try { await test(home, join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd))); } finally { if (before === undefined) delete process.env["HOME"]; else process.env["HOME"] = before; }
});
function writes(sessions: string, id: string, said: readonly (readonly [string, string])[]): void {
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `2026-12-28T00-00-00-000Z_${id}.jsonl`), [{ type: "session", id, cwd, timestamp: "2026-12-28T00:00:00.000Z" }, ...said.map(([role, text], at) => ({ type: "message", id: `m${at}`, parentId: at ? `m${at - 1}` : null, message: { role, content: [{ type: "text", text }] } }))].map((line) => `${JSON.stringify(line)}\n`).join(""));
}

it.skipIf(process.platform !== "linux")("keeps OmO's own record across clock steps but never one from another boot or a reused pid (#9032)", inHome(async (home, sessions) => {
  const pid = process.pid, started = processStart.processStartedAt(pid);
  if (started === null) throw new Error("Missing Linux process start");
  const stat = readFileSync("/proc/self/stat", "utf8");
  const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  writes(sessions, "one", [["user", "First"]]);
  writes(sessions, "two", [["user", "Second"]]);
  fc.assert(fc.property(fc.integer({ min: -600_000, max: 600_000 }), fc.constantFrom("same", "reused", "reboot", "malformed"), (step, kind) => {
    const exactStart = kind === "malformed" ? "" : `linux:${kind === "reboot" ? "another" : boot}:${kind === "reused" ? ticks - 1 : ticks}`;
    holdRecord(sessions, "one", pid, { pid, cwd, exactStart, processStartedAtMs: started - step, bootAtMs: started - ticks * 10 - step });
    const held = omoHeldRecord(cwd, [{ pid, argv: ["omo"] }], home);
    expect(held).toBe(kind === "same" ? join(sessions, "2026-12-28T00-00-00-000Z_one.jsonl") : undefined);
  }), { examples: [[334_000, "same"], [-334_000, "same"], [0, "reused"], [0, "reboot"], [0, "malformed"]] });
}));

it.skipIf(process.platform === "win32")("knows an OmO under any name that a launcher gives it by the conversation that it notes for itself, also where it started late, and takes nobody else's note for its own (#923, #2424)", inHome(async (_, sessions) => {
  const began = processStart.processStartedAt(process.pid)!, boot = hostBootAt()!;
  // OmO reckons its own start by its clock, which may come up late; what another process left at this number began before
  const note = fc.oneof(fc.record({ own: fc.constant(true), late: fc.integer({ min: -2_900, max: 55_000 }), pid: fc.constant(process.pid), cwd: fc.constant(cwd) }), fc.constantFrom({ own: false, late: -10_000, pid: process.pid, cwd }, { own: false, late: 90_000, pid: process.pid, cwd }, { own: false, late: 0, pid: process.pid + 1, cwd }, { own: false, late: 0, pid: process.pid, cwd: "/elsewhere" }));
  writes(sessions, "one", [["user", "Fix the login"], ["assistant", "It works again."]]);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...LAUNCHERS), note, fc.constantFrom(null, "pi", "claude"), fc.boolean(), async (argv, { own, late, pid, cwd: at }, told, asks) => {
    rmSync(join(sessions, "session-holders"), { recursive: true, force: true });
    holdRecord(sessions, "one", process.pid, { pid, bootAtMs: boot, processStartedAtMs: began + late, cwd: at });
    using there = telling("herdr", [{ told, commands: [argv, ...asks ? [CLAUDE] : []], pids: [process.pid] }], cwd);
    const runtime = ovis(there.socket), [who] = await whoFor(runtime, there.ids), known = own ? "omo" : told === "claude" && asks ? null : told;
    expect(who).toEqual({ list: known, chat: known, card: known });
    if (own) expect((await new Chats(runtime).read(there.ids[0]!)).entries.map((entry) => "text" in entry && entry.text)).toEqual(["Fix the login", "It works again."]);
  }), { numRuns: 60, examples: [[LAUNCHERS[0]!, { own: true, late: 6_958, pid: process.pid, cwd }, "pi", false]] });
}), 60_000);

it.skipIf(process.platform === "win32")("sends a message into the conversation that an OmO has open, whoever started it, also while its Claude ends and another one begins (#2186, #7286)", inHome(async (_, sessions) => {
  const recorded = readFileSync(new URL("../../../packages/agents/omo/recordings/5.1.188-draft-56.ansi", import.meta.url), "utf8"), line = (words: string): string => recorded.replace("a word for you", () => words);
  writes(sessions, "one", [["user", "Fix the login"], ["assistant", "It works again."]]);
  holdRecord(sessions, "one", process.pid, { pid: process.pid, bootAtMs: hostBootAt(), processStartedAtMs: processStart.processStartedAt(process.pid), cwd });
  const argv = fc.constantFrom(...LAUNCHERS, ...STARTS.filter(({ id }) => id === "omo").map(({ argv }) => argv)), text = fc.stringMatching(/^[a-z]{3,9}( [a-z가-힣]{2,9}){1,4}$/);
  // herdr has a word for it only while a Claude is there, which is another one each time. It comes and goes while somebody looks at the screen, at every second look
  const pane = ({ argv, there }: { argv: readonly string[]; there: readonly boolean[] }): Told => {
    let looks = 0;
    const asks = (): boolean => there[Math.min(looks >> 1, there.length - 1)]!;
    return { get told() { return asks() ? "claude" : null; }, get commands() { return [argv, ...asks() ? [CLAUDE] : []]; }, get pids() { return [process.pid, 2 ** 29 + looks]; }, screen: ([paste, enter]) => { looks++; const words = paste?.slice(6, -6) ?? ""; return enter ? `${words}\n\n${line("")}` : line(words); } };
  };
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ argv, there: fc.array(fc.boolean(), { minLength: 2, maxLength: 12 }), text }), { minLength: 10, maxLength: 10 }), async (sent) => {
    using there = telling("herdr", sent.map(pane), cwd);
    const runtime = ovis(there.socket), chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    const got = await Promise.all(sent.map(async ({ text }, at) => { const id = there.ids[at]!, { conversation } = await chats.read(id); return [conversation, (await talk.message(id, { request: crypto.randomUUID(), text, files: [], conversation })).result]; }));
    expect(got.map((one, at) => [...one, ...there.typed[at]!])).toEqual(sent.map(({ text }) => [expect.any(String), "delivered", pasted(text), "enter"]));
  }), { numRuns: 3, endOnFailure: true });
}), 60_000);

it.skipIf(process.platform === "win32")("shows in the chat of an OmO what the person said and nothing that the Claude which works for it was told, whatever herdr calls it and whichever hook spoke (#2310, #2322)", inHome(async (home, sessions) => {
  const hidden = join(home, ".claude", "projects", claudeProjectDir(cwd)), id = "01a11758-0000-7000-8000-000000000000";
  mkdirSync(hidden, { recursive: true });
  // what OmO told Claude Code 2.1.292 and 2.1.295 stands there as a person's: results of tools, notices, reports of tasks
  const recorded = ["claude-senpi-notices-2.1.292.jsonl", "claude-senpi-host-tools-2.1.295.jsonl"].map((name) => new URL(`../fixtures/${name}`, import.meta.url));
  const words = fc.stringMatching(/^[a-z]{3,9}( [a-z가-힣]{2,9}){1,5}$/), omo = fc.constantFrom(...STARTS.filter(({ id }) => id === "omo"));
  await fc.assert(fc.asyncProperty(fc.constantFrom(...recorded), fc.array(words, { minLength: 1, maxLength: 4 }), omo, fc.constantFrom(...FRONTS), fc.constantFrom(...TOLD), fc.boolean(), async (fixture, asked, { argv }, before, told, hook) => {
    copyFileSync(fixture, join(hidden, `${id}.jsonl`));
    const said = (readFileSync(fixture, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) as { type: string; message: { content: { type: string; text: string }[] } }[]).filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content.flatMap((block) => block.type === "text" ? [block.text] : []));
    writes(sessions, "one", [...asked.map((text) => ["user", text] as const), ...said.map((text) => ["assistant", text] as const)]);
    holdRecord(sessions, "one", process.pid, { pid: process.pid, bootAtMs: hostBootAt(), processStartedAtMs: processStart.processStartedAt(process.pid), cwd });
    // its terminal shows the words that both records have
    using there = telling("herdr", [{ told, commands: [...before, argv, CLAUDE], pids: [...before.map(() => undefined), process.pid], title: "OmO - Fix the login - shop", screen: () => [...asked, ...said].join("\n\n"), ...hook && { session: { agent: "claude", source: "herdr:claude", kind: "id", value: id } } }], cwd);
    const { from, entries } = await new Chats(ovis(there.socket)).read(there.ids[0]!, { once: true });
    expect([from, entries.flatMap((entry) => entry.type === "user" ? [entry.text] : [])]).toEqual(["record", asked]);
  }), { numRuns: 40, examples: [[recorded[0]!, ["Review the open pull requests"], { id: "omo", argv: ["node", "/usr/local/bin/omo"] }, [], "claude", true]] });
}), 60_000);

it("finds on Windows the OmO below the shell that herdr names there, whatever started it, and none that another agent runs, that has a window of its own, or whose number another process has by now (#4044, #886, #7286, #8900)", async () => {
  const SHELL = 9_000, STEPS = { "cmd.exe": "/d /s /c omo.cmd", "pwsh.exe": "-c omo", "node.exe": '"C:\\npm\\node_modules\\npm\\bin\\npx-cli.js" omo-ai' } as const;
  const path = (name: string): string => `C:\\tools\\${name}`, omo = fc.constantFrom('node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"', 'bun.exe "C:\\node_modules\\omo-ai\\bin\\cli.js" --session-id session-123');
  const started = fc.record({ steps: fc.array(fc.constantFrom(...Object.keys(STEPS) as (keyof typeof STEPS)[]), { maxLength: 3 }), omo, by: fc.constantFrom("the person", "the person", "a launcher", "Claude", "another shell"), window: fc.boolean(), told: fc.constantFrom(null, "pi", "claude", "agent"),
    // what the table says of its start, some seconds old, and what the process of that number says by now
    began: fc.constantFrom({}, { started: 2_000 }, { started: 2_000, startedFromCim: true as const }), now: fc.constantFrom("not told" as const, undefined, 2_000, 2_000, 3_000) });
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  let rows: windowsProcesses.ProcessRow[] = [], current: number | undefined | "not told";
  const spies = [spyOn(windowsProcesses, "tryWindowsProcessTable").mockImplementation(async () => rows), spyOn(processStart, "processAlive").mockReturnValue(true), spyOn(windowsProcesses, "windowsProcessStarted").mockImplementation(() => {
    if (current === "not told") throw new Error("GetProcessTimes failed");
    return current;
  })];
  try {
    await fc.assert(fc.asyncProperty(started, async ({ steps, omo, by, window, told, began, now }) => {
      const first = by === "a launcher" ? ["pi.exe"] : by === "Claude" ? ["claude.exe"] : [], names = [...first, ...steps], line = (name: string): string => `${name} ${STEPS[name as keyof typeof STEPS] ?? ""}`;
      rows = [{ pid: SHELL, parent: 1, path: path("powershell.exe"), commandLine: "powershell.exe" }, ...names.map((name, n) => ({ pid: SHELL + n + 1, parent: by === "another shell" && n === 0 ? 2 : SHELL + n, path: path(name), commandLine: line(name) }))];
      const own = SHELL + names.length + 1;
      rows.push({ pid: own, parent: by === "another shell" && names.length === 0 ? 2 : own - 1, path: path(omo.split(" ")[0]!), commandLine: omo, ...began });
      current = now;
      if (window) rows.push({ pid: own + 1, parent: own, path: "C:\\Windows\\System32\\conhost.exe", commandLine: "conhost.exe 0x4" });
      windowsProcesses.forgetWindowsProcessTable();
      // it names what the shell started, where that is an agent for it, or the shell
      using there = telling("herdr", [{ told, commands: [first.length > 0 ? [path(first[0]!)] : [path("powershell.exe")]], pids: [first.length > 0 ? SHELL + 1 : SHELL], shell: SHELL }]);
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      // only two starts that the process itself tells can say that it is another one
      const another = now === 3_000 && "started" in began && !("startedFromCim" in began), is = !window && !another && by !== "Claude" && by !== "another shell" ? "omo" : by === "a launcher" ? "pi" : by === "Claude" ? "claude" : told, known = is === "agent" ? null : is;
      try { expect(await whoFor(ovis(there.socket, true), there.ids)).toEqual([{ list: is, chat: known, card: known }]); } finally { Object.defineProperty(process, "platform", platform); }
    }), { numRuns: 60, examples: [[{ steps: [], omo: 'node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"', by: "the person", window: false, told: "pi", began: {}, now: undefined }], [{ steps: [], omo: 'node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"', by: "the person", window: false, told: null, began: { started: 2_000 }, now: 3_000 }], [{ steps: [], omo: 'node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"', by: "the person", window: false, told: "pi", began: { started: 2_000 }, now: "not told" }]] });
  } finally { for (const spy of spies) spy.mockRestore(); windowsProcesses.forgetWindowsProcessTable(); }
}, 60_000);
