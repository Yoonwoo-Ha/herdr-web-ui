import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENTS } from "../agents/index.ts";
import { opencode } from "../agents/opencode/agent.ts";
import { DRAWINGS, drawn } from "../agents/pastes.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { CHAT_KEYS, ChatKey } from "../wire/v1.ts";
import type { Status } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { inNoTime, pane } from "./talk.fixture.ts";

it("sends each touch key once, to the intended agent, and never past a question or lost access", async () => {
  const { talk, typed } = pane("claude", () => "");
  const body = { agent: "claude", request: crypto.randomUUID(), key: "esc" as const };
  for (const key of CHAT_KEYS) {
    const press = { ...body, key, request: crypto.randomUUID() };
    expect(ChatKey.safeParse(press).success).toBe(true);
    expect((await talk.key("p", press)).result).toBe("delivered");
    await talk.key("p", press);
  }
  expect(ChatKey.safeParse({ ...body, key: "ctrl+c" }).success).toBe(false);
  expect((await talk.key("p", { ...body, agent: "codex" })).result).toBe("refused");
  expect((await talk.key("p", { ...body, request: crypto.randomUUID() }, AbortSignal.abort())).result).toBe("refused");
  expect(typed).toEqual(CHAT_KEYS.map((key) => ({ key })));
  const asking = pane("opencode", () => TWICE["opencode"]!.asks, () => ({ status: "blocked" }));
  expect((await asking.talk.key("p", { ...body, agent: "opencode", key: "enter" })).result).toBe("refused");
  expect(asking.typed).toEqual([]);
});

it("a failed touch key has a receipt and retrying it never presses it twice (#9006)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom(...CHAT_KEYS), fc.boolean(), async (key, duringPress) => {
    let presses = 0;
    const { talk } = pane("claude", () => "", () => {
      if (!duringPress) throw new Error("no screen");
      return {};
    }, undefined, { key: 0, look: 0, waits: () => { presses++; throw new Error("lost acknowledgement"); } });
    const body = { key, agent: "claude", request: crypto.randomUUID() };
    const answer = await talk.key("p", body);
    expect(answer.result).toBe(duringPress ? "unclear" : "refused");
    expect(await talk.key("p", body)).toEqual(answer);
    expect(presses).toBe(duringPress ? 1 : 0);
  }));
});

const recording = (path: string): string => readFileSync(join(import.meta.dir, "../agents", path), "utf8");

/** What each stops at, as tried with the program: Escape once, but for these two, which look so at work and as they ask something. */
const TWICE: Readonly<Record<string, { works: string; asks: string }>> = {
  opencode: { works: recording("opencode/recordings/2.2.2-draft.ansi"), asks: recording("opencode/recordings/2.2.2-permission.ansi") },
  devin: { works: recording("devin/recordings/3000.18.13-working-draft.ansi"), asks: recording("devin/recordings/3000.18.13-approve.ansi") },
};
/** What becomes of it by itself. "drawn" and "blocked": it asks something, and as yet only its screen says so, or only the runtime. */
interface Ends { after: number; how: "idle" | "done" | "asks" | "drawn" | "blocked" }
const HOW = ["idle", "done", "asks", "drawn", "blocked"] as const;
it("stops each agent with as many Escapes as that takes, and presses none any more once its turn is over or it asks something (#8927)", async () => {
  const stopped = AGENTS.filter((agent) => agent.id in TWICE || !agent.stop).map(({ id }) => id), ends: fc.Arbitrary<Ends> = fc.record({ after: fc.integer({ min: 0, max: 400 }), how: fc.constantFrom(...HOW) });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...stopped), fc.option(ends, { nil: undefined }), async (id, ends) => {
    const its = TWICE[id], needs = its ? 2 : 1, presses: { at: number; then: string }[] = [];
    // so long after the first of them, unless it was stopped by then
    const now = (): "working" | Ends["how"] => presses.length >= needs ? "idle" : ends && presses.length > 0 && Date.now() >= presses[0]!.at + ends.after ? ends.how : "working";
    const { stop, typed } = pane(id, () => /asks|drawn/.test(now()) ? its!.asks : its?.works ?? "", () => { const is = now(); return { status: is === "asks" ? "blocked" : is === "drawn" ? "working" : is, mark: is === "working" || is === "drawn" ? "1" : "2" }; }, undefined, { key: 0, look: 0, waits: () => { presses.push({ at: Date.now(), then: now() }); } });
    const result = await inNoTime(stop, 1), last = now();
    expect([id, typed.every((input) => "key" in input && input.key === "esc"), presses.map(({ then }) => then).filter((then) => then !== "working")]).toEqual([id, true, []]);
    if (last === "idle" || last === "done") expect([id, result]).toEqual([id, "delivered"]);
    if (!ends) expect(presses.length).toBe(needs);
  }), { examples: [["opencode", undefined], ["devin", undefined], ...HOW.flatMap((how): [string, Ends][] => [["opencode", { after: 20, how }], ["devin", { after: 20, how }]])] });
}, 20_000);

const root = mkdtempSync(join(tmpdir(), "keys-")), ENV = ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "WSL_DISTRO_NAME", "WSL_INTEROP", "WSLENV"];
afterAll(() => rmSync(root, { recursive: true, force: true }));
/** As Pi and OmO look: their line empty, with these words in it, and with one more message in their queue. */
const LINES = Object.fromEntries((["pi", "omo"] as const).map((id) => {
  const idle = recording(id === "pi" ? "pi/recordings/1.4.0-idle.ansi" : "omo/recordings/5.1.203-idle.ansi"), rule = /\n(?=[^\n]*─{8,})/;
  const line = recording(id === "pi" ? "pi/recordings/1.4.0-pasted-lines.ansi" : "omo/recordings/5.1.203-pasted-lines.ansi").replace(/\[paste #\d+ \+\d+ lines\]/, "And this too");
  return [id, { idle, line, queued: idle.replace(rule, "\n Follow-up: And this too\n ↳ Alt+Up to edit all queued messages\n") }];
}));

interface Set { file: string | null; /** Its own keys by that, undefined where it goes by its usual one. */ keys: readonly string[] | undefined }
const OWN = ["ctrl+j", " ctrl+j ", "ctrl+q", "alt+enter", "Alt+Enter", "tab", "shift+tab", "ctrl+return", "f5", "super+k", "bogus", "x"];
const set: fc.Arbitrary<Set> = fc.oneof(
  { weight: 2, arbitrary: fc.constant<Set>({ file: null, keys: undefined }) },
  { weight: 1, arbitrary: fc.constantFrom("", "not json", "[]", "null", '{"app.message.followUp":7}', '{"app.message.dequeue":"ctrl+j"}').map((file): Set => ({ file, keys: undefined })) },
  { weight: 5, arbitrary: fc.record({ keys: fc.array(fc.constantFrom(...OWN), { maxLength: 3 }), isList: fc.boolean(), name: fc.constantFrom("app.message.followUp", "followUp"), mark: fc.constantFrom("", "\ufeff") }).map(({ keys, isList, name, mark }): Set => {
    const one = isList || keys.length !== 1;
    return { file: `${mark}${JSON.stringify({ [name]: one ? keys : keys[0], "app.message.dequeue": "alt+up" })}`, keys };
  }) },
);
/** As the runtimes call them. Two of these no runtime has, one only where the program has asked for it, and a letter by itself is not pressed: it is a word that is begun. */
const PRESSED: Readonly<Record<string, string>> = { " ctrl+j ": "ctrl+j", "Alt+Enter": "alt+enter", "ctrl+return": "ctrl+enter" }, UNKNOWN = new Set(["super+k", "bogus"]), ASKED = "ctrl+enter";
it("keeps a message for after the turn of a Pi or an OmO by the key that it goes by there, and types nothing where that has none (#7089, #8927)", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!, before = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  let nth = 0;
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom("pi", "omo"), fc.constantFrom("linux", "wsl", "win32", "a PC with Linux", "a PC with Windows"), set, fc.constantFrom("usual", "given", "tilde", "address"), fc.boolean(), async (id, system, { file, keys }, place, hasAsked) => {
      const home = join(root, String(nth++)), folder = place === "usual" ? join(home, `.${id}`, "agent") : join(home, "of its own");
      mkdirSync(folder, { recursive: true });
      if (file !== null) writeFileSync(join(folder, "keybindings.json"), file);
      for (const name of ENV) delete process.env[name];
      process.env["HOME"] = process.env["USERPROFILE"] = home;
      // OmO takes no address
      if (place !== "usual") process.env[id === "pi" ? "PI_CODING_AGENT_DIR" : "OMO_CODING_AGENT_DIR"] = place === "tilde" ? `~/${relative(home, folder)}` : place === "address" && id === "pi" ? pathToFileURL(folder).href : folder;
      if (system === "wsl") process.env["WSL_DISTRO_NAME"] = "Ubuntu";
      Object.defineProperty(process, "platform", { ...platform, value: system === "win32" ? "win32" : "linux" });
      // what lies here is nothing to one that works on another PC
      const there = system === "a PC with Linux" ? "/srv/shop" : system === "a PC with Windows" ? "C:\\work\\shop" : undefined;
      const its = ((there === undefined ? keys : undefined) ?? [system.endsWith("inux") ? "alt+enter" : "ctrl+q"]).map((key) => PRESSED[key] ?? key), knows = (key: string): boolean => !UNKNOWN.has(key) && (hasAsked || key !== ASKED), can = its.filter((key) => key !== "x" && knows(key)), { idle, line, queued } = LINES[id]!;
      // any of its keys takes the words into its queue, and any other leaves them where they are
      const isTaken = (): boolean => typed.some((input) => "key" in input && its.includes(input.key));
      const { talk, typed } = pane(id, (after) => after === 0 ? idle : isTaken() ? queued : line, () => ({ status: "working" }), undefined, { key: 0, look: 0, knows, there });
      const { request: _, ...receipt } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: "And this too", files: [], conversation: null }));
      expect({ ...receipt, typed: typed.map((input) => "key" in input ? input.key : "words") }).toEqual(can.length > 0 ? { result: "delivered", typed: ["words", can[0]!] } : { result: "refused", why: "working", typed: [] });
    }), { numRuns: 120, examples: [["pi", "wsl", { file: null, keys: undefined }, "usual", true], ["omo", "win32", { file: null, keys: undefined }, "usual", true], ["pi", "linux", { file: '{"app.message.followUp":"ctrl+j"}', keys: ["ctrl+j"] }, "usual", true], ["pi", "linux", { file: '{"app.message.followUp":[]}', keys: [] }, "address", true],
      ["pi", "linux", { file: '{"app.message.followUp":["ctrl+enter","alt+enter"]}', keys: ["ctrl+return", "alt+enter"] }, "usual", false]] });
  } finally {
    Object.defineProperty(process, "platform", platform);
    for (const name of ENV) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
  }
}, 30_000);

it("takes what stands in a line out of it only for a message that can go, whatever holds that back (#8927)", async () => {
  const names = DRAWINGS.map(({ agent, of }) => `${agent} ${of}`), view = { columns: 100, rows: 40, over: ["Fix the login"] };
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), fc.constantFrom("leftover draft", "first\nsecond", "초안"), fc.constantFrom("And this too", "!ls", "/compact", "look at @src/a"), fc.constantFrom<Status>("idle", "done", "working", "blocked", "unknown"), fc.boolean(), fc.boolean(), async (name, draft, text, status, knows, goesOn) => {
    const drawing = DRAWINGS.find(({ agent, of }) => `${agent} ${of}` === name)!, agent = AGENTS.find(({ id }) => id === drawing.agent)!;
    /** What stands there now. Whatever else is pressed sends it. */
    let more = "";
    const line = (): string => typed.reduce<string>((line, input) => "text" in input ? line + input.text : "key" in input && input.key === "backspace" ? line.slice(0, -1) : "", draft + more), went = (): number => typed.filter((input) => "key" in input && !/^(?:ctrl\+[uk]|backspace)$/.test(input.key)).length;
    let now: Status = "idle";
    const { talk, typed } = pane(drawing.agent, () => { const words = line(); return drawn(drawing, went() ? { ...view, over: [...view.over, text] } : view, words ? { paste: words } : undefined); }, () => ({ status: now, mark: String(1 + went()) }), undefined, { key: 0, look: 0, knows: () => { if (goesOn) more = " and more"; return knows; } });
    const says = async (over?: string) => await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null, over })), first = await says();
    expect([name, first.result, typed]).toEqual([name, "refused", []]);
    // whoever sent it has seen what stands there, and wants it out. By then the agent may be at something else
    now = status;
    const { result } = "draft" in first && first.draft !== undefined ? await says(first.draft) : first;
    if (result === "refused") expect([name, typed]).toEqual([name, []]);
    // nor does what somebody has added meanwhile, as Ovis asks which keys there are
    if (more) expect([name, result]).toEqual([name, "refused"]);
    // one at rest has it in the place of that, where Ovis can take that out
    if ((status === "idle" || status === "done") && !text.startsWith("!") && agent.written?.(drawn(drawing, view, { paste: draft }))) expect([name, result]).toEqual([name, "delivered"]);
  }), { numRuns: 200, examples: [["pi 1.4.0", "leftover draft", "And this too", "working", false, false], ["pi 1.4.0", "leftover draft", "And this too", "working", true, true], ["grok 1.0.116", "leftover draft", "!ls", "idle", true, false], ["claude 2.1.358", "leftover draft", "And this too", "blocked", true, false]] });
}, 30_000);

/** What the list of OpenCode does at once in these versions, by each of its names, and `takes`, what it only writes down as that takes words: by its own source. */
const FIRST = ["agents", "clear", "compact", "connect", "continue", "copy", "editor", "exit", "export", "fork", "help", "mcps", "models", "new", "q", "quit", "redo", "resume", "sessions", "skills", "status", "themes", "thinking", "timeline", "undo"];
const SECOND = [...FIRST, "debug", "diff", "open", "pair", "plugins", "project", "projects", "restart", "settings", "stats", "terminal", "update", "variants", "web", "worktrees"], LATER = [...SECOND, "auth", "effort", "find", "highlights", "login", "reload", "usage"];
const VERSIONS: Readonly<Record<string, { atOnce: readonly string[]; takes: readonly string[] }>> = {
  "1.2.27": { atOnce: [...FIRST, "rename", "share", "summarize", "timestamps", "toggle-thinking", "toggle-timestamps", "unshare", "workspaces"], takes: [] },
  "2.0.0": { atOnce: [...SECOND, "share", "unshare", "upgrade"], takes: ["cd", "rename"] },
  "2.4.5": { atOnce: [...LATER, "fast", "speed"], takes: ["btw", "cd", "rename"] },
  "2.7.0": { atOnce: LATER, takes: ["btw", "cd", "rename", "side"] },
};
/** What its server names: its own two, those that this project and this person have added, and one of a plugin. A skill is one of them in its first version alone, and has no row in the list. */
const SERVED = ["init", "review", "hello", "git/commit", "나의-명령", "news", "shout", "shop:deploy"], SKILL = "tidy";
/** Before the first Enter or after it somebody goes on to another conversation, or after it puts a sign into the name that stands there, or at some moment it asks something, or somebody closes its list: an Enter has the words sent as they are then. */
interface Happens { what: "asks" | "leaves" | "closes" | "edits"; after: number }
/** This project has these too, and OpenCode has one of its own by each name, of the second one since its second version. Of the last one it does not take the file. */
const BOTH = ["status", "debug"], UNREAD = "help";
/** How its screen follows what it does: `late`, so many looks after the words its list is drawn, `all`, for so many it is still that of all commands, `lag`, how many looks old each picture is, and `blinks`, one without its line comes after an Enter. */
interface Drawing { late: number; all: number; lag: number; blinks: boolean }
/** Files have two of these as well, and OpenCode has none: the head of one it takes for none, and the other, of this person, is newer than what it read at its start, or is not on its PC. Nobody has the third. */
const LACKS = ["lint", "ship", "clean"];
/** Its first version has one row for all the names of a command. */
const ROWS: Readonly<Record<string, string>> = { continue: "sessions", resume: "sessions", clear: "new", q: "exit", quit: "exit", summarize: "compact", "toggle-thinking": "thinking", "toggle-timestamps": "timestamps" };
it("has OpenCode carry out what is sent as a command wherever it has that, also what its list only writes down, and neither another command nor words to the model of any (#3836, #8927, #8947)", async () => {
  const names = ["HOME", "USERPROFILE", "PATH", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR"], before = Object.fromEntries(names.map((name) => [name, process.env[name]])), home = join(root, "opencode"), shop = join(home, "shop");
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text, { mode: 0o755 }); };
  for (const version of Object.keys(VERSIONS)) put(`${version}/opencode`, `#!/bin/sh\necho ${version}\n`);
  put("shop/.git/HEAD", ""); put("shop/opencode.json", JSON.stringify({ command: { shout: { template: "Say it" } } })); put(`shop/.opencode/skill/${SKILL}/SKILL.md`, `---\nname: ${SKILL}\ndescription: Tidies up\n---\n`);
  for (const name of ["hello", "git/commit", "나의-명령", ...BOTH, UNREAD, LACKS[0]]) put(`shop/.opencode/command/${name}.md`, "Do it");
  for (const name of ["news", LACKS[1]]) put(`.config/opencode/command/${name}.md`, "Tell it");
  // the rows around its line, or its question
  const [idle, pasted, listed, asked] = ["2.2.2-start", "2.2.2-pasted-hi", "2.4.3-start-slash", "2.2.2-permission"].map((name) => { const rows = recording(`opencode/recordings/${name}.ansi`).split("\n"), end = rows.findLastIndex((row) => /[┃╹]/.test(row)); return rows.slice(Math.max(0, end - 16), end + 2).join("\n"); }) as [string, string, string, string];
  const none = listed.split("\n").flatMap((row) => row.includes("/effort") ? [row.replace(" /effort      ", " No matching c").replace(" Switch model variant", "ommands".padEnd(21))] : / \/[a-z]{3,} +/.test(row) ? [] : [row]).join("\n");
  /** `row`: what is chosen in its list, null where that has nothing, undefined where none is open; `isTwo`: the next one is called so too. */
  const shows = (line: string, row?: string | null, isTwo = false): string => !line ? idle : (row === undefined ? pasted.replace(/(?<=m {0,2})hi(?![a-z])/, () => line) : (row === null ? none : (isTwo ? listed.replace(" /effort      ", () => ` /${row}`.padEnd(14)) : listed).replace(" /models       Switch model", (all) => ` /${row}${" ".repeat(Math.max(0, all.length - 2 - Bun.stringWidth(row)))}`)).replace(/\/mo(?![a-z])/g, () => line));
  expect([shows("/hello", "hello"), shows("/hello", "clear"), shows("/hello", null), shows("/hello")].map((screen) => [screen.includes("/hello"), opencode.input!(screen), opencode.takes!(screen, "hello", false)])).toEqual([[true, "draft", 1], [true, "draft", 0], [true, "draft", 0], [true, "draft", null]]);
  expect(opencode.takes!(shows("/status", "status", true), "status", true)).toBe(2);
  // a program that is a script says no version on Windows
  const saysVersion = process.platform !== "win32", every = [...new Set([...Object.values(VERSIONS).flatMap(({ atOnce, takes }) => [...atOnce, ...takes]), ...SERVED, SKILL, ...LACKS])], TOLD = ["init", "hello", "shop:deploy", "rename", "btw", "side", "cd", "models", SKILL, ...BOTH, UNREAD, ...LACKS];
  try {
    for (const name of names) delete process.env[name];
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    const drawing: fc.Arbitrary<Drawing> = fc.record({ late: fc.constantFrom(0, 1, 2, Infinity), all: fc.nat(2), lag: fc.nat(3), blinks: fc.boolean() }), happens = fc.oneof({ weight: 2, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: fc.record<Happens>({ what: fc.constantFrom("asks", "leaves", "closes", "edits"), after: fc.nat(14) }) });
    await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(VERSIONS)), fc.constantFrom(...every), fc.constantFrom("", " ", "  ", "\n"), fc.constantFrom("", "it all"), fc.constantFrom("idle", "working"), fc.boolean(), drawing, happens, fc.constantFrom(null, "clear", "review", "longer"), fc.constantFrom(null, undefined), async (version, name, behind, more, status, isElsewhere, { late, all, lag, blinks }, happens, near, conversation) => {
      const { atOnce, takes } = VERSIONS[version]!, isFirst = version.startsWith("1."), isAtOnce = atOnce.includes(name), isIts = takes.includes(name), isAdded = SERVED.includes(name) || BOTH.includes(name), isServed = isAdded || (isFirst && name === SKILL), hasRow = isAtOnce || isIts || isAdded;
      // the project's is meant where Ovis knows of it, else whichever of the two is first
      const isTwo = isAtOnce && isAdded, doesAtOnce = isAtOnce && !(isTwo && near !== null), isOwnMeant = isTwo && doesAtOnce && isElsewhere;
      // with more words behind one that is none it is for the person to say what it is, and a list that never shows says nothing of its rows
      fc.pre((!more || isServed) && ((hasRow && !isTwo) || late < Infinity));
      // where it has none the search of its list may have another one first. One whose name only goes on is taken as in the terminal, unless Ovis knows of the shorter one
      const isLonger = !hasRow && near === "longer" && LACKS.includes(name), goesOn = isLonger && (isElsewhere || name === LACKS[2]), row = hasRow ? isFirst && ROWS[name] || name : isLonger ? `${name}er` : near === "longer" ? "clear" : near;
      process.env["PATH"] = `${join(home, version)}${delimiter}${before["PATH"]}`;
      let line = "", did: "done" | "said" | "another" | "goes on" | "into it" | undefined, isOpen = false, leads = false, seen = 0, looks = 0, since = 0, presses = 0, isBlank = false, wasShown = false, isAnother = false, shown: string | null | undefined;
      const pictures: string[] = [], ends = (as: typeof did): void => { [line, isOpen, did] = ["", false, did ? "into it" : as]; }, isAsking = (): boolean => happens?.what === "asks" && line !== "" && since > happens.after, isLeft = (): boolean => happens?.what === "leaves" && line !== "" && presses >= happens.after % 2;
      /** `queues`: by the key that keeps it for later, which goes for what its server names alone. */
      const enters = (queues: boolean): void => {
        // into whatever is there by now: what it did, a question, another conversation, or another name
        if (!line || isAsking() || isLeft() || isAnother) ends(did = "into it");
        // behind this one it lists folders
        else if (isOpen && line.endsWith(" ")) line = "/cd src/";
        // before its second version the first of those two keys has the second one do nothing
        else if (queues && isFirst) return;
        else if (isOpen) { if (row === null || (queues && (doesAtOnce || !(isServed || row === "review")))) return; if (!hasRow) ends(goesOn ? "goes on" : "another"); else if (doesAtOnce) ends(isTwo && !isOwnMeant ? "another" : "done"); else if (queues) ends("done"); else [line, isOpen] = [`${line} `, name === "cd"]; }
        else if (!queues || !isIts) ends(isOwnMeant && !more ? "another" : isIts || isServed ? "done" : "said");
        [isBlank, presses] = [blinks, presses + 1];
      };
      /** It closes the list. In a question it would be an answer. */
      const blank = (): void => { if (!line || isAsking() || isLeft() || isAnother) ends(did = "into it"); else [line, isOpen] = [`${line} `, false]; [isBlank, presses] = [blinks, presses + 1]; };
      using _ = spyOn(Chats.prototype, "hasLeft").mockImplementation(async () => { since++; return isLeft(); });
      const { talk, typed } = pane("opencode", () => {
        for (const input of typed.slice(seen)) if ("text" in input) [line, isOpen, looks, since] = [input.text, (isFirst ? /^\/\S*$/ : /^\/[^\s/]*$/).test(input.text), 0, 0]; else if ("key" in input) { if (input.key === "enter") enters(leads); else if (input.key === "space") blank(); leads = input.key === "ctrl+x"; }
        [seen, since] = [typed.length, since + 1];
        if (happens?.what === "closes" && wasShown && presses === 0 && since > happens.after) isOpen = false;
        if (happens?.what === "edits" && !isAnother && line && presses > 0 && since > happens.after) [line, isAnother] = [line.replace(/^\/../u, "$&-"), true];
        if (isAsking()) return asked;
        wasShown ||= isOpen && looks >= late + all;
        shown = isOpen && looks++ >= late ? line.endsWith(" ") ? "src/" : looks <= late + all ? "agents" : row : undefined;
        pictures.push(isBlank ? "" : shows(line.trimEnd(), shown, isTwo && shown === row));
        isBlank = false;
        // a picture may be some looks old, but not where something comes up: nobody can see that before
        return pictures.at(-1 - (happens ? 0 : lag)) ?? pictures[0]!;
      }, () => isAsking() ? { status: "blocked", mark: "3" } : { status: did ? "working" : status as "idle", mark: did ? "2" : "1" }, undefined, { key: 0, look: 0, folder: shop, ...isElsewhere && { there: "/srv/shop" } });
      const { result } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: `/${name}${more && ` ${more}`}${behind}`, files: [], conversation }));
      // what was pressed last is taken in as well
      for (const input of typed.slice(seen)) if ("key" in input && input.key === "enter") enters(leads);
      // whoever names no conversation has nobody look whether that was left, nor right before the key
      if (happens && conversation === undefined) return;
      if (happens) return expect([version, name, did === undefined || did === "done" || did === "goes on", did !== undefined || result !== "delivered"]).toEqual([version, name, true, true]);
      // at work its second version takes only those of its server, all at once, and its first one all by Enter, where Ovis knows that it is that. What it does not have or cannot do stays in the line as it was sent, for whoever did that to see
      const isQueued = status === "working" && !(isFirst && saysVersion && !isElsewhere), isShut = !isFirst && name.includes("/"), isWritten = hasRow && !doesAtOnce && name !== "cd" && (isShut || late < Infinity);
      const can = isQueued ? isServed && !isFirst && (more !== "" || !isOwnMeant) : more !== "" || (name === SKILL && isFirst ? saysVersion && !isElsewhere : doesAtOnce || isWritten || goesOn);
      expect([version, name, result, did, line.trim()]).toEqual([version, name, ...can ? ["delivered", goesOn ? "goes on" : "done", ""] : ["unclear", undefined, `/${name}${more && ` ${more}`}`]]);
    }), { numRuns: 120, examples: [...["1.2.27", "2.4.5"].flatMap((version) => TOLD.map((name, at): [string, string, string, string, string, boolean, Drawing, Happens | null, string | null, null | undefined] => [version, name, " ", "", "idle", false, { late: at % 3, all: at % 2, lag: at % 4, blinks: at % 2 === 1 }, null, "clear", at % 2 ? null : undefined])), ["2.4.5", "models", "", "", "idle", false, { late: Infinity, all: 0, lag: 2, blinks: false }, null, null, null], ["2.4.5", "init", "", "", "working", true, { late: 0, all: 0, lag: 1, blinks: true }, null, null, null],
      ["1.2.27", "quit", "", "", "idle", false, { late: 0, all: 1, lag: 0, blinks: false }, null, null, null], ["2.4.5", "clean", "", "", "working", false, { late: 0, all: 0, lag: 0, blinks: false }, null, "review", undefined], ["2.4.5", "ship", "", "", "idle", true, { late: 0, all: 0, lag: 0, blinks: false }, null, "longer", null],
      ...["ship", "clean"].map((name): [string, string, string, string, string, boolean, Drawing, null, string, null] => ["2.4.5", name, "", "", "idle", false, { late: 0, all: 1, lag: 0, blinks: false }, null, "longer", null]),
      ...(["1.2.27", "2.4.5"] as const).flatMap((version) => BOTH.flatMap((name) => ([["idle", false], ["working", false], ["idle", true]] as const).map(([status, isElsewhere]): [string, string, string, string, string, boolean, Drawing, null, null, null] => [version, name, "", "", status, isElsewhere, { late: 0, all: 0, lag: 0, blinks: false }, null, null, null]))),
      ...([["init", "leaves", 0], ["status", "leaves", 1], ["status", "asks", 6], ["status", "edits", 2], ["init", "leaves", 1], ["models", "asks", 3], ["models", "asks", 5], ["init", "asks", 9], ["init", "asks", 11], ["models", "closes", 0], ["models", "closes", 3], ["models", "closes", 5], ["agents", "closes", 6, "working"], ["review", "edits", 0], ["shop:deploy", "edits", 4]] as const).map(([name, what, after, status = "idle"]): [string, string, string, string, string, boolean, Drawing, Happens, null, null] => ["2.4.5", name, "", "", status, false, { late: 0, all: 0, lag: 0, blinks: false }, { what, after }, null, null])] });
  } finally { for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
}, 60_000);

it.skipIf(process.platform === "win32")("keeps a message for later in an OpenCode at work by the key that its version has: Enter in the first one, which has no other for that (#8962)", async () => {
  const bin = join(root, "versions"), path = process.env["PATH"], [ENTER, SECOND] = [["enter"], ["ctrl+x", "enter"]], KEYS: Readonly<Record<string, string[]>> = { "0.15.31": ENTER, "1.2.27": ENTER, "1.19.6": ENTER, "2.0.0": SECOND, "2.7.0": SECOND, unknown: SECOND };
  for (const version of Object.keys(KEYS)) { mkdirSync(join(bin, version), { recursive: true }); writeFileSync(join(bin, version, "opencode"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 }); }
  const drawing = DRAWINGS.find(({ agent }) => agent === "opencode")!, view = { columns: 100, rows: 40, over: ["Fix the login"] };
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(KEYS)), fc.constantFrom("And this too", "Look at src/a.ts\nand at src/b.ts", "나중에 이것도"), fc.constantFrom("idle", "working"), fc.boolean(), async (version, text, status, isElsewhere) => {
      process.env["PATH"] = `${join(bin, version)}${delimiter}${path}`;
      const went = (): boolean => typed.some((input) => "key" in input && input.key === "enter");
      const { talk, typed } = pane("opencode", () => { const [words] = typed; return went() ? drawn(drawing, { ...view, over: [...view.over, ...text.split("\n")] }) : drawn(drawing, view, words && "text" in words ? { paste: words.text } : undefined); }, () => ({ status: went() ? "working" : status as "idle", mark: went() && status === "idle" ? "2" : "1" }), undefined, { key: 0, look: 0, /* a runtime knows each key by itself */ knows: (key) => /^(?:ctrl\+x|enter)$/.test(key), ...isElsewhere && { there: "/srv/shop" } });
      const { result } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null }));
      expect([version, result, typed.map((input) => "key" in input ? input.key : "words")]).toEqual([version, "delivered", ["words", ...status === "idle" ? ENTER : isElsewhere ? SECOND : KEYS[version]!]]);
    }), { numRuns: 60, examples: [["1.2.27", "And this too", "working", false], ["1.2.27", "And this too", "working", true], ["2.7.0", "And this too", "working", false], ["unknown", "And this too", "working", false]] });
  } finally { process.env["PATH"] = path; }
}, 30_000);

it("types nothing into a line in which somebody begins to write while Ovis finds out which key keeps a message for later, and presses Enter where the agent rests by then (#8962)", async () => {
  const names = DRAWINGS.filter(({ agent }) => typeof AGENTS.find(({ id }) => id === agent)!.queueKey === "function").map(({ agent, of }) => `${agent} ${of}`), view = { columns: 100, rows: 40, over: ["Fix the login"] };
  expect(names.length).toBeGreaterThan(2);
  // a message that names a skill goes in by parts, the first of them after that look too
  const SKILLED = "And use @effect for it";
  using _ = spyOn(opencode, "commands").mockImplementation(async () => [{ name: "effect", about: "", sign: "@", inside: true }]);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), fc.constantFrom("half a thought", "first\nsecond", ""), fc.constantFrom("And this too", "/compact", SKILLED), fc.boolean(), async (name, meanwhile, text, rests) => {
    fc.pre(meanwhile !== "" || text !== SKILLED);
    const drawing = DRAWINGS.find(({ agent, of }) => `${agent} ${of}` === name)!;
    let theirs = "", isAsked = false;
    const { talk, typed } = pane(drawing.agent, () => { const line = theirs + typed.flatMap((input) => "text" in input ? input.text : []).join(""), went = typed.some((input) => "key" in input); return drawn(drawing, went ? { ...view, over: [...view.over, text] } : view, line && !went ? { paste: line } : undefined); },
      () => ({ status: isAsked && rests && !typed.some((input) => "key" in input) ? "idle" : "working", mark: typed.some((input) => "key" in input) ? "2" : "1" }), undefined, { key: 0, look: 0, knows: () => { [theirs, isAsked] = [meanwhile, true]; return true; } });
    const receipt = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null }));
    if (meanwhile) expect([name, receipt, typed]).toMatchObject([name, { result: "refused", why: "draft" }, []]); else expect([name, receipt.result, typed.some((input) => "key" in input && !/^(?:enter|space)$/.test(input.key))]).toEqual([name, "delivered", !rests]);
  }), { numRuns: 60, examples: names.flatMap((name): [string, string, string, boolean][] => [[name, "half a thought", "And this too", false], [name, "half a thought", SKILLED, false], [name, "", "And this too", true], [name, "", "And this too", false]]) });
}, 30_000);

it("sends a message to each agent also where that draws itself anew just before, for however many looks (#8962)", async () => {
  const names = DRAWINGS.map(({ agent, of }) => `${agent} ${of}`), view = { columns: 100, rows: 40, over: ["Fix the login"] };
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 6 }), fc.constantFrom("And this too", "/compact"), fc.constantFrom(null, undefined), async (name, at, lasts, text, conversation) => {
    const drawing = DRAWINGS.find(({ agent, of }) => `${agent} ${of}` === name)!, went = (): boolean => typed.some((input) => "key" in input);
    let looks = 0;
    const { talk, typed } = pane(drawing.agent, () => typed.length === 0 && ++looks >= at && looks < at + lasts ? "" : drawn(drawing, went() ? { ...view, over: [...view.over, text] } : view, typed.length > 0 && !went() ? { paste: text } : undefined), () => went() ? { status: "working", mark: "2" } : {});
    expect([name, (await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation }))).result]).toEqual([name, "delivered"]);
  }), { numRuns: 200, examples: names.flatMap((name) => ([[1, 6], [2, 4], [3, 1]] as const).map(([at, lasts]): [string, number, number, "And this too", null] => [name, at, lasts, "And this too", null])) });
}, 30_000);

it("types nothing where a question stood, though somebody has answered that once Ovis knows how the message goes (#8962)", async () => {
  const asked = recording("opencode/recordings/2.2.2-question-long.ansi"), drawing = DRAWINGS.find(({ agent }) => agent === "opencode")!, view = { columns: 100, rows: 40, over: ["Fix the login"] };
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.constantFrom("And this too", "/compact"), fc.constantFrom(null, undefined), async (stands, text, conversation) => {
    let looks = 0;
    const { talk, typed } = pane("opencode", () => looks++ < stands ? asked : drawn(drawing, view, typed.length > 0 ? { paste: text } : undefined), () => ({ status: looks < stands ? "blocked" : "working" }));
    const receipt = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation }));
    expect({ ...receipt, typed }).toMatchObject({ result: "refused", why: "question", typed: [] });
  }), { numRuns: 16 });
});
