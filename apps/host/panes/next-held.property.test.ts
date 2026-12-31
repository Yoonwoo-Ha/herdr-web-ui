/**
 * Which conversation the chat of a Claude pane shows, in generated scenes of one terminal: where its own Claude runs, what that and the
 * programs inside it tell herdr and in which order, and what stands on the screen. What Claude writes down is there as files, and the
 * processes run; only the runtime, and the process table of Windows, are stand-ins.
 */
import { afterAll, afterEach, beforeAll, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../../../packages/agents/index.ts";
import { Chats, nameOf } from "../../../packages/api/chats.ts";
import { createNext } from "../../../packages/api/index.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import * as agentProcesses from "../agents/common/agent-processes.ts";
import * as core from "../herdr-core/runtime.ts";
import * as herdr from "../herdr/client.ts";
import * as served from "../runtime/capabilities.ts";
import { proving } from "./next-held.ts";

interface Process { pid: number; argv: string[] }
const isLinux = process.platform === "linux", NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"], before = NAMES.map((name) => process.env[name]), running: number[] = [];
let root = "", count = 0;
/** Programs that stand in for a Claude, for what starts one, and for the `hc attach` of another terminal. Of a script also the number of its Claude. */
let front = 0, beside = 0, wrapper = 0, viewer = 0, workers: number[] = [], script: number[] = [], ownStore: number[] = [];

const start = (pid: number): string => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]!;
/** One that waits, once it stands there with what it was given: its number, and the one that it says first. */
async function waits(env: Record<string, string> = {}, command = "echo $$; read -r line"): Promise<[number, number]> {
  const one = Bun.spawn(["bash", "-c", command], { env: { PATH: process.env["PATH"] ?? "", HOME: root, ...env }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  running.push(one.pid);
  const said = Number(new TextDecoder().decode((await one.stdout.getReader().read()).value));
  running.push(said);
  return [one.pid, said];
}
/** A script that stays in front of its Claude. */
const launches = (env: string, more = ""): string => `exec 3<&0; ${more} (${env} exec -a claude bash -c 'echo $$; read -r line' <&3) & wait`;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "claude-panes-")));
  for (const name of NAMES) delete process.env[name];
  process.env["HOME"] = process.env["USERPROFILE"] = root;
  forgetClaudeSessions();
  if (!isLinux) return;
  [[front], [beside], [wrapper], [viewer], script, ownStore] = await Promise.all([
    waits(), waits(), waits({ HERDR_AGENT: "claude" }), waits({ XDG_RUNTIME_DIR: "/run/user/1000", XDG_CONFIG_HOME: "/nonexistent/config" }),
    waits({}, launches("", "(exec -a claude bash -c 'read -r line' -p 'Name this session' <&3) &")), waits({}, launches(`CLAUDE_CONFIG_DIR='${join(root, "stores", "of the script")}'`)),
  ]);
  workers = (await Promise.all([waits(), waits()])).map(([pid]) => pid);
});
afterEach(() => { mock.restore(); setSystemTime(); });
afterAll(() => {
  forgetClaudeSessions();
  for (const pid of running) try { process.kill(pid, "SIGKILL"); } catch { /* it has ended */ }
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});

/** A new conversation, in which nobody has said anything. By the first eight letters it is told from every other one, as Claude names a job by them. */
const talk = (): string => `${(++count).toString(16).padStart(8, "0")}-4b5c-4d6e-8f70-81a2b3c4d5e6`;
const words = (of: string, turns: number): string[] => Array.from({ length: turns }, (_, at) => [`What does part ${at} of ${of} say?`, `Part ${at} of ${of} names three late ships and a pilot.`]).flat();
/** What Claude writes in one home, of one folder. */
const store = (at: string, cwd: string) => {
  const folder = join(at, "projects", claudeProjectDir(cwd)), path = (id: string): string => join(folder, `${id}.jsonl`);
  for (const name of [folder, join(at, "sessions")]) mkdirSync(name, { recursive: true });
  return {
    name: (id: string): string => nameOf(path(id)),
    write: (id: string, said: readonly string[], entrypoint = "cli", ...more: object[]) => writeFileSync(path(id), [
      ...said.map((text, n) => ({ type: n % 2 ? "assistant" : "user", sessionId: id, cwd, entrypoint, uuid: `${id}-${n}`, parentUuid: n ? `${id}-${n - 1}` : null, timestamp: "2026-12-30T10:00:00.000Z", message: { role: n % 2 ? "assistant" : "user", content: [{ type: "text", text }] } })), ...more,
    ].map((line) => `${JSON.stringify(line)}\n`).join("")),
    note: (pid: number, procStart: string, fields: object, isHalf = false) => { const all = JSON.stringify({ pid, cwd, procStart, kind: "interactive", ...fields }); writeFileSync(join(at, "sessions", `${pid}.json`), isHalf ? all.slice(0, all.length / 2) : all); },
  };
};

const rule = "─".repeat(60), box = [rule, "❯ ", rule, "  ? for shortcuts"];
/** The screen of a Claude in which this was said, and under it what one of its tools printed. */
const screen = (said: readonly string[], printed: readonly string[] = []): string => [" ▐▛███▛█   Claude Code v2.1.357", "▝▜██████▀  Opus 5.6", "", ...said.flatMap((text, n) => [`${n % 2 ? "●" : "❯"} ${text}`, ""]), ...printed.map((text) => `  ⎿  ${text}`), ...box].join("\n");
const filled = [...Array.from({ length: 60 }, (_, at) => `row ${at} of a long output that nobody wrote down yet`), ...box].join("\n");

interface Now { folder: string; processes: Process[]; terminal: string; report?: string | undefined; busy?: boolean; turn: number }
/** The runtime of the server over one pane, which stands as `now` says. */
function over(kind: Runtime["kind"], now: Now): Runtime {
  const none = (): never => { throw new Error("Only looks"); };
  spyOn(served, "capabilities").mockReturnValue(kind === "herdr-core" ? served.HERDR_CORE : served.HERDR);
  return proving({
    kind, read: none, open: none, change: none, watched: none, seen: none, type: none, screen: async () => now.terminal, history: async () => now.terminal,
    state: async () => ({ agent: "claude", status: now.busy ? "working" : "idle", mark: `${now.turn}`, since: 1 }),
    running: async () => ({ folder: now.folder, processes: now.processes, session: now.report ?? null, ...now.report && { report: { agent: "claude", source: "herdr:claude", kind: "id", value: now.report } } }),
  });
}
/** What the page shows, and whether a message that is written for that goes into the terminal; or where nobody `writes` one, whether that look was certain of it. */
async function shown(chats: Chats, writes = true) {
  const { from, conversation, entries } = await chats.read("p", { once: true });
  return { from, conversation, isEmpty: entries.length === 0, takes: conversation !== null && (writes ? !await chats.hasLeft("p", conversation) : chats.selection("p") === conversation) };
}
type Shown = Awaited<ReturnType<typeof shown>>;
/** What was written for the `page` of before goes nowhere once the terminal is in another conversation: at every other step it comes in before the page has looked again. */
async function refuses(chats: Chats, step: number, page: string | null, own: string | null): Promise<void> {
  if (step % 2 === 1 && page !== null && page !== own) expect([step, page, await chats.hasLeft("p", page)]).toEqual([step, page, true]);
}
const certain = (conversation: string, isEmpty = false): Shown => ({ from: "record", conversation, isEmpty, takes: true }), TERMINAL: Shown = { from: "screen", conversation: null, isEmpty: false, takes: false };

const SHELL: Process = { pid: 73_244, argv: ["C:\\Program Files\\PowerShell\\7\\pwsh.exe"] }, EXE = "C:\\Users\\demo\\.local\\bin\\claude.exe", BEGAN = 1_793_000_000_000;
const row = (pid: number, parent: number, path: string, more = "") => ({ pid, parent, path, commandLine: `"${path}"${more}`, started: BEGAN + pid });
const fileTime = (ms: number): string => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n);
/** Where the pane's own Claude runs, and what the runtime names of that. */
const PLACES: Readonly<Record<string, () => { kind: Runtime["kind"]; processes: Process[]; pid: number; at?: string; elsewhere?: true; table?: ReturnType<typeof row>[] }>> = {
  "in front": () => ({ kind: "herdr", processes: [{ pid: front, argv: ["claude"] }], pid: front }),
  "in front, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: front, argv: ["claude"] }], pid: front }),
  "in front, and a hook runs `claude -p`": () => ({ kind: "herdr", processes: [{ pid: front, argv: ["claude"] }, { pid: beside, argv: ["claude", "-p", "Name this session"] }], pid: front }),
  "behind a script with a store of its own, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: ownStore[0]!, argv: ["bash", "/home/u/bin/claude-work"] }], pid: ownStore[1]!, at: join(root, "stores", "of the script") }),
  "behind a script, and a hook runs `claude -p`, on herdr-core": () => ({ kind: "herdr-core", processes: [{ pid: script[0]!, argv: ["bash", "/home/u/bin/claude-dev"] }], pid: script[1]! }),
  "in the terminal that `hc attach` shows in another folder": () => ({ kind: "herdr-core", processes: [{ pid: viewer, argv: ["/usr/local/bin/hc", "attach", "t5"] }], pid: front, elsewhere: true }),
  "below a shell of Windows": () => ({ kind: "herdr", processes: [SHELL], pid: 73_310, table: [row(73_244, 900, SHELL.argv[0]!), row(73_310, 73_244, EXE), row(73_311, 73_310, EXE, " -p \"Name this session\"")] }),
  "below a claude.exe that only starts it, on herdr-core of Windows": () => ({ kind: "herdr-core", processes: [SHELL], pid: 73_310, table: [row(73_244, 900, SHELL.argv[0]!), row(73_309, 73_244, EXE), row(73_310, 73_309, EXE)] }),
};
/** One look at the pane: which of its conversations it is in by now, how much was said in that at least, what stands on the screen, and whose word herdr has. */
const moment = fc.record({
  talk: fc.nat({ max: 1 }), turns: fc.nat({ max: 2 }), busy: fc.boolean(), shows: fc.constantFrom("its words", "a long output", "what a child said too"),
  told: fc.constantFrom("nothing", "its own", "a child's", "one that is written nowhere", "an earlier one"),
  /** Claude writes its note anew just then, and nobody can read it: where herdr has its own word that still tells. */ torn: fc.boolean(),
});

it.skipIf(!isLinux)("shows the conversation that the pane's own Claude is in, wherever that runs, whatever else tells herdr of itself, says the same or fills the screen (#3264, #3023, #2903, #3047)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!, once = { talk: 0, turns: 1, busy: false, shows: "its words", told: "nothing", torn: false } as const;
  let rows: ReturnType<typeof row>[] = [];
  spyOn(core, "coreSocketPath").mockReturnValue("/run/user/1000/herdr-core/default.sock");
  spyOn(agentProcesses, "recentProcessTable").mockImplementation(async () => rows);
  spyOn(herdr, "herdrRpc").mockImplementation((async (_: string, { pane_id }: { pane_id: string }) => ({ process_info: { pane_id, shell_pid: 1, foreground_processes: pane_id === "t5" ? [{ pid: front, name: "claude", argv: ["claude"] }] : [] } })) as unknown as typeof herdr.herdrRpc);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(PLACES)), fc.array(moment, { minLength: 1, maxLength: 3 }), async (where, moments) => {
    const { kind, processes, pid, at = join(root, ".claude"), elsewhere, table } = PLACES[where]!(), cwd = `/work/${count}`, claude = store(at, cwd);
    rows = table ?? [];
    const talks = [talk(), talk()], turns = [0, 0], child = talk(), earlier = talk(), now: Now = { folder: elsewhere ? "/elsewhere" : cwd, processes, terminal: "", turn: 0 }, runtime = over(kind, now), chats = new Chats(runtime);
    claude.write(child, words("the child", 1), "sdk-cli");
    // it ended on the same words
    claude.write(earlier, words("talk 0", 2));
    if (table) Object.defineProperty(process, "platform", { value: "win32" });
    try {
      let page: string | null = null, wasCertain = false;
      // all of it within a moment
      setSystemTime(Date.now());
      for (const [step, next] of moments.entries()) {
        const own = talks[next.talk]!, said = words(`talk ${next.talk}`, turns[next.talk] = Math.max(turns[next.talk]!, next.turns)), told = { "nothing": undefined, "its own": own, "a child's": child, "one that is written nowhere": talk(), "an earlier one": earlier }[next.told];
        const isTorn = next.torn && next.told === "its own" && kind === "herdr" && said.length > 0, isLong = said.length > 0 && next.shows === "a long output";
        claude.note(pid, table ? fileTime(BEGAN + pid) : start(pid), { sessionId: own }, isTorn);
        if (said.length > 0) claude.write(own, said);
        Object.assign(now, { turn: now.turn + 1, busy: next.busy, report: kind === "herdr" ? told : undefined, terminal: isLong ? filled : screen(said, next.shows === "what a child said too" && said.length > 0 ? words("the child", 1) : []) });
        await refuses(chats, step, page, claude.name(own));
        for (const look of [chats, new Chats(runtime)]) {
          const found = await shown(look), name = claude.name(own);
          // herdr alone does not make it certain, but where its record was so just now it still is
          expect(found).toEqual({ ...certain(name, said.length === 0), takes: !(isTorn && isLong) || (look === chats && wasCertain && page === name) });
          if (look === chats) [wasCertain, page] = [found.takes && said.length > 0, name];
        }
      }
    } finally { Object.defineProperty(process, "platform", platform); }
  }), { numRuns: 50, examples: [
    ["below a shell of Windows", [{ ...once, told: "a child's" }]], ["behind a script with a store of its own, on herdr-core", [once]], ["in the terminal that `hc attach` shows in another folder", [once]],
    ["below a shell of Windows", [{ ...once, shows: "a long output" }]], ["below a claude.exe that only starts it, on herdr-core of Windows", [{ ...once, turns: 2 }]],
    ["in front", [{ ...once, shows: "a long output", told: "its own" }, { ...once, shows: "a long output", told: "its own", torn: true }]],
  ] });
});

/** What happens in a pane whose own Claude no process shows, as a sandbox puts one around it that runs in a session of its own: herdr has the word of whoever told it last. */
const happens = fc.record({
  what: fc.constantFrom("says", "clears", "branches", "fills the screen", "runs `claude -p`", "runs one that writes nothing", "starts another in tmux", "reads an earlier one", "resumes another"),
  /** Its tool prints what the other one said: below its own words, or so that nothing else stands there. */
  prints: fc.constantFrom("nothing", "below", "alone"), /** The word of its hook is on its way for a while. */ late: fc.boolean(), /** Nobody looks at the pane then. */ unseen: fc.boolean(),
  /** So many seconds pass until the next thing happens, and whoever looks does so in each of them. */ lasts: fc.constantFrom(0, 1, 2, 5, 12), /** In each of them somebody writes a message as well. */ writes: fc.boolean(),
  /** Its turn is over by then. */ rests: fc.boolean(), /** It is one turn with what happened before, if that goes on. */ same: fc.boolean(), /** The clock of the PC is put back before that. */ back: fc.boolean(),
});

it.skipIf(!isLinux)("takes what herdr tells of a Claude that hides itself for the pane's own conversation as far as the screen bears it out, and never another one for certain (#3264, #2020)", async () => {
  const plain = { prints: "nothing", late: false, unseen: false, lasts: 0, writes: true, rests: false, same: false, back: false } as const;
  await fc.assert(fc.asyncProperty(fc.constantFrom("herdr" as const, "herdr-core" as const), fc.boolean(), fc.array(happens, { maxLength: 4 }), async (kind, hasTwin, more) => {
    const cwd = `/work/${count}`, claude = store(join(root, ".claude"), cwd), now: Now = { folder: cwd, processes: [{ pid: wrapper, argv: ["bash", "/opt/sandbox/claude-wrapped"] }], terminal: "", turn: 0 }, runtime = over(kind, now), chats = new Chats(runtime);
    let own = talk(), said: string[] = [], told = own, late: string | undefined, printed: string[] = [], /** Whose words those are. */ quoted = "", isLong = false, /** All that stands there. */ alone: string[] = [], /** Those that it branched from. */ from: string[] = [], page: string | null = null;
    /** The one that the screen bore out last for whoever looks on, when, and in which turn; and whether it was certain for them at the last look. */
    let borne = { id: "", at: -Infinity, turn: -1 }, wasSure = false, clock = Date.now();
    const events = [{ ...plain, what: "says" as const }, ...more], twin = talk(), reports = (id: string, isLate = false): void => { if (isLate) late = id; else told = id; };
    for (const [at, { what, unseen, lasts, writes, rests, same, back, ...event }] of events.entries()) {
      if (back) clock -= 3_600_000;
      setSystemTime(clock);
      if (late) [told, late] = [late, undefined];
      const other = talk(), their = words(`the other one ${at}`, 1);
      alone = [];
      switch (what) {
        case "says": [said, printed, isLong] = [[...said, ...words(`what ${own}`, said.length / 2 + 1).slice(-2)], [], false]; break;
        case "clears": [own, said, from, printed, isLong] = [talk(), [], [], [], false]; reports(own, event.late); break;
        // it goes on in a copy, of which its hook says nothing
        case "branches": if (said.length > 0) [from, own, said, isLong] = [[...from, own], talk(), [...said, `And in the branch ${at}?`, `The branch ${at} goes on from here.`], false]; break;
        case "fills the screen": isLong = said.length > 0; break;
        case "runs `claude -p`": claude.write(other, their, "sdk-cli"); reports(other, event.late); break;
        case "runs one that writes nothing": reports(other, event.late); break;
        case "starts another in tmux": claude.write(other, their); reports(other, event.late); break;
        case "reads an earlier one": claude.write(other, their); break;
        case "resumes another": [own, said, from, printed, isLong] = [other, their, [], [], false]; reports(own, event.late); break;
      }
      // of one that a person talked in the screen alone says that it is not this pane's, where herdr has no word of the pane's own Claude
      const isStranger = what === "starts another in tmux" || (what === "reads an earlier one" && !(kind === "herdr" && told === own));
      if (/^(?:runs `|starts|reads)/.test(what) && said.length > 0) {
        if (event.prints === "alone" && !isStranger) alone = their; else if (event.prints !== "nothing") [printed, quoted] = [their, other];
      }
      if (said.length > 0) for (const id of hasTwin ? [own, twin] : [own]) claude.write(id, said);
      const report = kind === "herdr" ? told : undefined, busy = !rests && said.length > 0, isSame = same && busy && now.busy === true && !/^(?:clears|branches|resumes)/.test(what);
      Object.assign(now, { turn: now.turn + Number(!isSame), busy, report, terminal: alone.length > 0 ? `${alone.join("\n")}\n${filled}` : isLong ? filled : screen(said, printed) });
      const name = claude.name(own), isOther = events.some(({ what }) => /^(?:starts another|reads an earlier one|resumes another)/.test(what)), isKin = !report || !isOther || report === own || from.includes(report);
      // for three seconds after its words stood there what a hook names counts as it did then, as hardly anybody goes to another one so soon
      const isHidden = isLong || alone.length > 0, isBorne = (): boolean => isHidden && borne.id === report && Math.abs(clock - borne.at) < 3_000;
      // herdr names the one that is quoted below, as it does one that begins there: nobody can tell the two apart
      const isAsNew = !isHidden && printed.length > 0 && quoted === report;
      if (!unseen && !isBorne() && !isAsNew) await refuses(chats, at, page, name);
      for (let second = 0; second <= lasts; second++) {
        if (second > 0) setSystemTime(clock += 1_000);
        for (const look of [...unseen ? [] : [chats], ...second === 0 ? [new Chats(runtime)] : []]) {
          const found = await shown(look, writes), isIts = look === chats && isHidden && wasSure, isInTurn = isIts && busy && borne.turn === now.turn, isHeld = isInTurn || (isIts && isBorne());
          if (look === chats) page = found.conversation;
          if (found.takes && !isHeld) expect([what, second, found.conversation]).toEqual([what, second, name]);
          if (said.length === 0) expect(found).toEqual({ from: "record", conversation: null, isEmpty: true, takes: false });
          // its words stand there and nobody else's, and what herdr tells is no word against them
          else if (alone.length > 0) { /* nobody can tell */ }
          else if (!isLong && printed.length === 0 && (hasTwin ? report === own : isKin)) expect([what, second, found]).toEqual([what, second, certain(name)]);
          // in a turn in which its words stood there it is that one, whatever a hook tells since. Else what herdr tells is there to be read, and takes a message where the screen bore it out just now
          else if (isLong && (report === own || isInTurn)) expect([what, second, found]).toEqual([what, second, { ...certain(name), takes: isHeld }]);
          if (look !== chats) continue;
          wasSure = found.takes;
          if (found.takes && !isHidden) borne = { id: own, at: clock, turn: now.turn };
        }
      }
      clock += 1;
    }
  }), { numRuns: 60, examples: [["herdr", false, [{ ...plain, what: "runs `claude -p`" }]], ["herdr", false, [{ ...plain, what: "branches" }]], ["herdr", true, [{ ...plain, what: "fills the screen" }]], ["herdr", false, [{ ...plain, what: "reads an earlier one", prints: "alone" }]], ["herdr-core", false, [{ ...plain, what: "runs `claude -p`", prints: "alone" }]], ["herdr", false, [{ ...plain, what: "branches", unseen: true, lasts: 5 }, { ...plain, what: "fills the screen" }]],
    // it goes on in a branch of which herdr knows nothing, and before anybody has seen a word of that a long output stands there
    ["herdr", false, [{ ...plain, what: "branches", unseen: true }, { ...plain, what: "fills the screen", rests: true, lasts: 5 }]], ["herdr", false, [{ ...plain, what: "fills the screen", lasts: 5 }]],
    // it stood still for a while before that, and the clock is put back
    ["herdr", false, [{ ...plain, what: "says", lasts: 12, writes: false }, { ...plain, what: "fills the screen", rests: true }]], ["herdr", false, [{ ...plain, what: "fills the screen", rests: true, lasts: 5, back: true }]],
    // it goes on in another one, and herdr knows of that before anybody has seen a word of it
    ["herdr", false, [{ ...plain, what: "resumes another", unseen: true }, { ...plain, what: "fills the screen", lasts: 5 }]],
    // only a hook named the other one, whose words then stand below its own
    ["herdr", false, [{ ...plain, what: "starts another in tmux", prints: "below" }, { ...plain, what: "runs `claude -p`", prints: "alone", late: true }, { ...plain, what: "runs one that writes nothing" }]],
    // all in one turn, in which its words stood there; and another one in it tells herdr of itself
    ["herdr", false, [{ ...plain, what: "says" }, { ...plain, what: "fills the screen", same: true, lasts: 5 }, { ...plain, what: "starts another in tmux", same: true }]],
  ] });
});

/**
 * What becomes of a conversation that `←` moved to a job in the background, as Claude Code 2.1.345 to 2.1.355 writes it down (claude-shown-job.ts):
 * the note of the pane's own Claude stays on the one before, and its terminal shows its list of agents, that job or another one.
 */
const goes = fc.record({
  what: fc.constantFrom("leaves it", "opens its own", "opens another", "opens another", "says", "says", "clears", "fills the screen", "goes back to the one before", "a second terminal opens the same", "a second terminal opens another", "the second one leaves"),
  /** A terminal came or left just now, and the jobs' workers still say of that what they said before. */
  late: fc.boolean(), /** For the runtime it is at work all the while, and nothing has changed. */ same: fc.boolean(),
});

it.skipIf(!isLinux)("shows of a Claude whose conversation went on in the background what its terminal shows, or nothing, and never the one it left (#7507, #1057)", async () => {
  const scene = fc.record({ /** herdr goes on naming the one before. */ told: fc.boolean(), /** An older Claude Code keeps no files of who looks at a job. */ keeps: fc.boolean(), /** The job begins with all that was said before. */ copies: fc.boolean(), begins: fc.constantFrom("in its own conversation", "at its list of agents", "with one in the background, by `/resume`") });
  const seen = { told: true, keeps: true, copies: false, begins: "at its list of agents" } as const, settled = (...all: ("opens its own" | "opens another" | "says" | "a second terminal opens another")[]) => all.map((what) => ({ what, late: false, same: false }));
  const clock = performance.now.bind(performance);
  let later = 0;
  spyOn(performance, "now").mockImplementation(() => clock() + later);
  await fc.assert(fc.asyncProperty(scene, fc.array(goes, { maxLength: 4 }), async ({ told, keeps, copies, begins }, events) => {
    const cwd = `/work/${count}`, home = join(root, ".claude"), claude = store(home, cwd), journals = join(home, "daemon", "attach-journal"), old = talk(), phantom = talk(), lines = words("the first talk", 1), resumes = begins.endsWith("`/resume`");
    rmSync(join(home, "daemon"), { recursive: true, force: true });
    const job = (of: string, said: string[], isWritten: boolean) => { const first = talk(); return { of, first, session: first, said, isWritten }; }, own = job("its own job", lines, false), other = job("another job", words("another job", 1), true);
    const link = (to: string): object => ({ type: "continued-in", sessionId: old, continuedInSessionId: to });
    /** What the terminal shows: the conversation of its own process, its list of agents, or a job. */
    let shows: "itself" | "agents" | typeof own = "itself", second: typeof own | undefined, parked: string | undefined, isLong = false, looked: (typeof own | undefined)[] = [];
    claude.write(other.first, other.said);
    if (resumes) {
      claude.write(old, ["<command-name>/resume</command-name>", `<local-command-stdout>Opening "What does it say", running in the background (${other.first.slice(0, 8)})</local-command-stdout>`], "cli", link(phantom));
      [shows, parked] = [other, phantom];
    } else claude.write(old, lines);
    const now: Now = { folder: cwd, processes: [{ pid: front, argv: ["claude"] }], terminal: "", turn: 0, report: told ? old : undefined }, runtime = over("herdr", now), chats = new Chats(runtime);
    let page: string | null = null;
    for (const [n, { what, late, same }] of [{ what: begins === "at its list of agents" ? "leaves it" as const : "", late: false, same: false }, ...events].entries()) {
      // what was certain a moment ago stays on the page for three seconds
      later += 4_000;
      setSystemTime(Date.now() + 4_000);
      const at = shows;
      switch (what) {
        case "leaves it":
          if (at === "itself") { claude.write(old, lines, "cli", link(own.first)); parked = own.first; }
          [shows, isLong] = ["agents", false];
          break;
        case "opens its own": if (at === "agents" && parked === own.first) shows = own; break;
        case "opens another": if (at === "agents") shows = other; break;
        case "says":
          if (typeof at !== "object") break;
          [at.said, isLong] = [[...at.said, ...words(at.of, at.said.length / 2 + 2).slice(-2)], false];
          claude.write(at.session, copies || at === other ? at.said : at.said.slice(at.session === own.first ? lines.length : 0));
          at.isWritten = true;
          break;
        case "clears": if (typeof at === "object") { Object.assign(at, { session: talk(), said: [], isWritten: false }); isLong = false; } break;
        case "fills the screen": isLong = typeof at === "object" && at.said.length > 0; break;
        case "goes back to the one before": if (at === "agents" && !resumes) [shows, parked] = ["itself", undefined]; break;
        case "a second terminal opens the same": if (parked === own.first) second = own; break;
        case "a second terminal opens another": second = other; break;
        case "the second one leaves": second = undefined; break;
      }
      const looks = [typeof shows === "object" ? shows : undefined, second], isLate = late && keeps, watched = isLate ? looked : looks;
      looked = looks;
      claude.note(front, start(front), { sessionId: old, ...parked && { parkedJobId: parked.slice(0, 8) } });
      for (const [n, one] of [own, other].entries()) {
        const id = one.first.slice(0, 8), pid = workers[n]!;
        if (one === own && parked !== own.first) { rmSync(join(home, "sessions", `${pid}.json`), { force: true }); continue; }
        claude.note(pid, start(pid), { kind: "bg", sessionId: one.session, jobId: id, startedAt: Date.now() - 60_000, status: "idle", ...keeps && !watched.includes(one) && { unwatched: true } });
        mkdirSync(join(home, "jobs", id), { recursive: true });
        writeFileSync(join(home, "jobs", id, "state.json"), JSON.stringify({ state: "working", sessionId: one.first, resumeSessionId: one.session }));
      }
      if (keeps) {
        rmSync(journals, { recursive: true, force: true });
        mkdirSync(journals, { recursive: true });
        for (const [n, pid] of [front, beside].entries()) if (looks[n]) writeFileSync(join(journals, `${pid}.json`), JSON.stringify({ surface: "fleet", pid, procStart: start(pid) }));
        utimesSync(journals, new Date(), new Date(Date.now() - (isLate ? 0 : 60_000)));
      }
      const agents = ["  Claude Code v2.1.357", "", "  Working", ...[own, other].map(({ of, said }) => `  ✻ ${keeps ? said.join("  ") : of}`), "", ...box].join("\n");
      Object.assign(now, { turn: now.turn + Number(!same), busy: isLong || same || (events[0]?.same ?? false), terminal: shows === "itself" ? screen(lines) : shows === "agents" ? agents : isLong ? filled : screen(shows.said) });
      // until a job has written something of its own, the one before holds all that was said
      const truth = shows === "itself" ? old : shows === "agents" ? null : shows.isWritten || shows.said.length === 0 ? shows.session : old;
      // its words stand there, and the files say between which jobs they choose. Of a job that one came to by `/resume` an older Claude Code tells only what it began with
      const isTold = shows === "itself" || (typeof shows === "object" && shows.said.length > 0 && !isLong && !isLate && (keeps || (shows === own ? parked === own.first : resumes && shows.session === shows.first)));
      await refuses(chats, n, page, truth && claude.name(truth));
      for (const look of [chats, new Chats(runtime)]) {
        const found = await shown(look), step = `${what}, ${isLate ? "just now" : "a while ago"}`;
        if (look === chats) page = found.conversation;
        if (truth === null) expect([step, found]).toEqual([step, TERMINAL]);
        else if (isTold) expect([step, found]).toEqual([step, certain(claude.name(truth))]);
        else if (found.conversation !== null) expect([step, found.conversation]).toEqual([step, claude.name(truth)]);
      }
    }
  }), { numRuns: 16, examples: [
    [seen, settled("opens its own", "says", "a second terminal opens another")], [seen, []], [seen, settled("opens another")], [{ ...seen, keeps: false, begins: "with one in the background, by `/resume`" }, []],
    [{ ...seen, keeps: false, begins: "in its own conversation" }, [{ what: "leaves it", late: false, same: true }]],
  ] });
});

it.skipIf(!isLinux)("goes on with no conversation outside of the sandbox that Claude runs in there, and says why (#4796)", async () => {
  const bin = join(root, "bin"), claude = agentOf("claude")!, was = { ...claude }, words = { bare: ["claude"], sandboxed: ["node", "/opt/srt/cli.js", "claude"] };
  mkdirSync(bin);
  copyFileSync(Bun.which("sleep")!, join(bin, "claude"));
  const itself = Bun.spawn([join(bin, "claude"), "600"], { env: { HOME: root, HERDR_AGENT: "claude" }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  running.push(itself.pid);
  mkdirSync(join(root, "stores", "of the sandbox"), { recursive: true });
  /** What the Claude of a pane runs in, and whether its conversations are where a new one looks for them. */
  const AROUND: Readonly<Record<string, { processes: Process[]; keeps: boolean }>> = {
    "nothing": { processes: [{ pid: front, argv: words.bare }], keeps: false }, "nothing, though herdr is told its name": { processes: [{ pid: itself.pid, argv: words.bare }], keeps: false },
    "a sandbox": { processes: [{ pid: wrapper, argv: words.sandboxed }], keeps: true }, "a sandbox that calls itself claude": { processes: [{ pid: wrapper, argv: words.bare }], keeps: true },
    "a sandbox with a store of its own": { processes: [{ pid: (await waits({ HERDR_AGENT: "claude", CLAUDE_CONFIG_DIR: join(root, "stores", "of the sandbox") }))[0], argv: words.sandboxed }], keeps: false },
  };
  // one that is on every PC, and is looked for only now
  Object.assign(claude, { start: () => ["expr"] });
  setSystemTime(Date.now() + 61_000);
  let panes: { id: string; folder: string; around: string }[] = [], opened = 0;
  const none = (): never => { throw new Error("Nothing else is asked for"); }, state = join(root, "state");
  mkdirSync(state);
  const next = createNext(proving({
    kind: "herdr", open: none, watched: none, seen: none, type: none, state: none, history: none, screen: async () => { throw new Error("it closed again"); }, change: async () => { opened++; return "new"; },
    read: async () => ({ version: "1", tabs: [], marks: new Map(), workspaces: [{ kind: "workspace", id: "w", name: "Shop", folder: root, tabs: [], panes: panes.map(({ id }) => id) }], panes: panes.map(({ id, folder }) => ({ kind: "pane", id, folder, agent: null, status: "idle", given: null, titled: null, terminal: id })) }),
    running: async (pane: string) => { const { folder, around } = panes.find(({ id }) => id === pane)!; return { folder, processes: AROUND[around]!.processes, session: null }; },
  } as unknown as Runtime), state);
  try {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ here: fc.boolean(), around: fc.constantFrom(...Object.keys(AROUND)) }), { maxLength: 3 }), fc.boolean(), fc.constantFrom("new_tab", "new_workspace"), async (all, resumes, how) => {
      panes = all.map(({ here, around }, at) => ({ id: `p${at}`, folder: here ? root : bin, around }));
      opened = 0;
      const answer = await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify({ do: how, ...how === "new_tab" && { workspace: "w" }, folder: root, start: { agent: "claude", ...resumes && { resume: talk() } } }) })), { error } = await answer!.json() as { error: { message: string } };
      const isKept = resumes && all.some(({ here, around }) => here && AROUND[around]!.keeps);
      expect([opened, /sandbox/.test(error.message)]).toEqual(isKept ? [0, true] : [1, false]);
    }), { numRuns: 60, examples: [[[{ here: true, around: "a sandbox" }], true, "new_tab"]] });
  } finally { Object.assign(claude, was); await next.stop(); }
});
