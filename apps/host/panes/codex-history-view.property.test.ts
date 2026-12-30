import { Database } from "bun:sqlite";
import { expect, it, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { codex } from "../../../packages/agents/codex/agent.ts";
import { banner, card, head, lowest, recorded, type Said, talk } from "../../../packages/agents/codex/drawn.fixture.ts";
import { Chats, nameOf } from "../../../packages/api/chats.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import * as locks from "../agents/codex/codex-held-threads.ts";
import * as homes from "../agents/codex/codex-home.ts";
import * as servers from "../agents/codex/tmux-terminal.ts";
import * as herdr from "../herdr/client.ts";
import * as starts from "../platform/process-start.ts";
import * as sockets from "../platform/unix-peer.ts";
import * as windows from "../platform/windows-processes.ts";
import * as restartManager from "../platform/windows-restart-manager.ts";
import { proving } from "./next-held.ts";

/** How a Codex may stand in its pane, and what may come to pass there. Between two events so much time goes by, as nobody ends a turn, goes to another conversation and has that at work within three seconds. */
const setting = fc.record({
  line: fc.constantFrom("none", "alone", "first", "last"), front: fc.constantFrom("native", "launcher", "shell"), windows: fc.boolean(), server: fc.constantFrom("own", "own", "here", "elsewhere"),
  inline: fc.boolean(), ruled: fc.boolean(), cols: fc.constantFrom(40, 52, 80, 120), rows: fc.constantFrom(20, 36), alike: fc.boolean(), hook: fc.boolean(),
});
const TAKES = { types: 300, deletes: 300, lists: 800, closes: 300, begins: 1_000, runs: 1_500, quotes: 1_500, ends: 1_500, stops: 500, dies: 4_000, asks: 1_000, allows: 800, unsure: 300, knows: 300, scrolls: 500, returns: 300, cards: 1_000, new: 1_500, resumes: 4_000, forks: 1_500, gap: 100, waits: 60_000, restarts: 5_000, again: 4_000 };
type Does = keyof typeof TAKES;
/** It comes between two looks, or amid one: before that asks for the line with the ID, once it has heard of that, or once it has read a page. */
const event = fc.record({ does: fc.constantFrom(...Object.keys(TAKES) as Does[]), n: fc.nat(3), looked: fc.boolean(), amid: fc.constantFrom(undefined, undefined, undefined, "asked", "told", "read") });
type Setting = typeof setting extends fc.Arbitrary<infer One> ? One : never;
type Event = typeof event extends fc.Arbitrary<infer One> ? One : never;

const LINES = { none: ["model-with-reasoning", "current-dir", "thread-name"], alone: ["thread-id"], first: ["model-with-reasoning", "thread-id", "current-dir"], last: ["model-with-reasoning", "current-dir", "thread-name", "thread-id"] };
const NAMES = ["harbor", "orchard", "quarry", "lantern", "meadow", "copper", "garden", "station", "violin", "window", "bakery", "castle"];
/** The end of each conversation there, where they are alike. */
const NOTICE = ["And the notice?", "You received this notice because you subscribed to the results of the nightly build."] as const;

interface Thread { id: string; name: string; said: Said[]; path: string; written: boolean; of?: Thread; /** So many of its words are of the one it was forked from, and so many lines. */ from: number; first: number }
/** As much of a line as tells it from others in a terminal. */
const bare = (line: string): string => line.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 40);
const quotes = ({ said }: Thread): string[] => said.flatMap((one) => "answer" in one ? one.answer.split("\n").filter((line) => line.startsWith("> ")).map(bare) : []);

/** One Codex in a pane beside another one, both on the server that the terminals of a home share, with Codex's own list, records and locks. */
class Pane {
  #threads: Thread[] = [];
  #now: Thread;
  #above: string[] = [];
  #screen = "";
  #turn = false;
  #asks: string | undefined;
  #draft: string | undefined;
  #lists = false;
  #unsure = false;
  /** So often it is not told who holds which thread. */
  #gap = 0;
  #up = false;
  /** Behind so many of its words it was asked for /status. */
  #cards: number[] = [];
  /** What herdr says of it by Codex's own hook: after /new and /resume the one before until something is said, and that of which a fork was made for good. */
  #reported: string | undefined;
  #seq = 1;
  #written = 0;
  #nr = 1;
  #born = 1;
  /** The address of its server leads to another PC by now. */
  #led = false;
  #writes: string | undefined;
  /** What comes to pass once a look is so far. */
  amid: { at: Event["amid"]; comes: () => Promise<void> } | undefined;
  readonly other: Thread;
  chats: Chats;
  constructor(readonly root: string, readonly run: number, readonly how: Setting, readonly list: Database) {
    this.other = this.#thread();
    this.#exchange(this.other, how.alike);
    this.#now = this.#thread();
    this.#exchange(this.#now, how.alike);
    const old = this.#thread();
    this.#exchange(old, how.alike);
    this.chats = new Chats(this.runtime);
  }
  get now(): Thread { return this.#now; }
  get cwd(): string { return `/srv/shop${this.run}`; }
  get rests(): boolean { return !this.#turn && !this.#lists && !this.#up; }
  /** Its line for messages is there, with the status under it. */
  get open(): boolean { return this.#asks === undefined && !this.#lists; }
  /** No process of this PC. The shell outlives what is started in it. */
  get shell(): number { return 2 ** 30 + this.run * 1_000; }
  get pid(): number { return this.shell + this.#nr * 10; }
  /** When a process began; null for one that has ended. The one with number 9 has the threads of all terminals. */
  born(pid: number): number | null { return pid === 9 || pid === this.shell ? 1 : pid === this.pid || pid === this.pid + 1 ? 100 * this.#born + pid - this.pid : null; }
  get program(): string { return `${this.pid}.${this.#born}`; }
  /** On a server that somebody runs, where that is told from what an address names. */
  get remote(): boolean { return this.how.server !== "own" && !this.how.windows; }
  /** Its conversations are on another PC. */
  get away(): boolean { return this.remote && (this.how.server === "elsewhere" || this.#led); }
  get asks(): boolean { return this.#asks !== undefined; }
  /** Its status line has the whole ID, and it can be told that this one is open. */
  get named(): boolean { return this.#gap === 0 && this.names; }
  get names(): boolean { return !this.remote && this.how.line !== "none" && this.open && this.#rows().slice(-4).join("").replaceAll(" ", "").includes(this.#now.id); }
  /** The lines of its own that stand there, and those that all of them have where they are alike. */
  #sight(): { last: string; own: string[]; common: string[] } {
    const there = this.#rows(), screen = there.slice(Math.max(0, there.lastIndexOf(banner[1]!))).map((row) => row.replace(/[^\p{L}\p{N}]/gu, "")).join("");
    const lines = this.#now.said.slice(this.#now.from).flatMap((one) => "user" in one ? one.user.split("\n") : "answer" in one ? one.answer.split("\n") : "ran" in one ? one.ran : []), seen = lines.map(bare).filter((line) => line && screen.includes(line)), common = NOTICE.map(bare);
    return { last: bare(lines.at(-1) ?? ""), own: seen.filter((line) => !common.includes(line)), common: common.filter((line) => screen.includes(line)) };
  }
  /** So much of its own stands there as its words are known by: its last line with another one, or alone where that is a long one and the chat `had` it, and one that no other conversation has. What it quotes is not its own, nor, where all end alike, what others quote of it. */
  told(had: boolean): boolean {
    const { last, own, common } = this.#sight(), its = own.filter((line) => !quotes(this.#now).includes(line) && !(this.how.alike && this.#threads.some((one) => quotes(one).includes(line))));
    return its.length > 0 && [...own, ...common].includes(last) && ((had && last.length === 40) || own.length + common.length > 1);
  }
  /** Nothing stands there but what the others end with too. */
  get alike(): boolean { const { own, common } = this.#sight(); return own.length === 0 && common.length > 0; }
  /** Of its words nothing but the end of one stands over the card that came last. */
  get covered(): boolean { const there = this.#rows(), over = there.slice(0, there.findLastIndex((row) => row.startsWith("›"))); return this.rests && this.#cards.at(-1) === this.#now.said.length && over.includes(card[2]!) && !over.some((row) => /^[›•■]/.test(row)); }
  get works(): boolean { return this.#turn; }
  get up(): boolean { return this.#up; }
  get spoken(): boolean { return this.#now.said.length > this.#now.from; }

  #thread(of?: Thread): Thread {
    const n = this.#threads.length, id = `01a2${this.run.toString(16).padStart(4, "0")}-${(0xc000 + n).toString(16)}-7000-8000-${(this.run * 100 + n).toString(16).padStart(12, "0")}`;
    const path = join(this.root, "sessions", "2026", "12", "30", `rollout-2026-12-30T10-00-00-${id}.jsonl`), said = of ? [...of.said] : [];
    const thread: Thread = { id, name: `The ${NAMES[n % NAMES.length]} ${n}`, said, path, written: false, ...of && { of }, from: said.length, first: of ? of.first + readFileSync(of.path, "utf8").split("\n").length - 1 : 0 };
    this.#threads.push(thread);
    if (of) this.#write(thread, []);
    return thread;
  }
  #write(thread: Thread, said: readonly Said[]): void {
    const { of } = thread;
    if (!thread.written) {
      writeFileSync(thread.path, `${JSON.stringify(head(thread.id, this.cwd, of && { id: of.id, lines: thread.first, bytes: readFileSync(of.path).length }))}\n`);
      thread.written = true;
    }
    appendFileSync(thread.path, recorded(said, thread.said.length, new Date().toISOString()).map((line) => `${JSON.stringify(line)}\n`).join(""));
    thread.said.push(...said);
    this.list.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, ?, 'cli', ?, NULL) ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at").run(thread.id, thread.path, this.cwd, ++this.#written, thread.name);
  }
  #words(thread: Thread, about: string): string { return `${about} the ${thread.name.slice(4)} as it stands in part ${thread.said.length} of the book, and nothing else`; }
  #exchange(thread: Thread, notice: boolean): void {
    this.#write(thread, [{ user: this.#words(thread, "Look at") }, { answer: `${this.#words(thread, "I have looked at")}.\n${this.#words(thread, "All is well with")}.` }, { over: true }]);
    if (notice) this.#write(thread, [{ user: NOTICE[0] }, { answer: NOTICE[1] }, { over: true }]);
  }

  #status(): string[] {
    const { id, name } = this.#now, items = { "model-with-reasoning": "gpt-6 high", "current-dir": "/srv/shop", "thread-name": name, "thread-id": id };
    return LINES[this.how.line].map((item) => items[item as keyof typeof items]);
  }
  #talk(): string[] {
    const parts = [...this.#now.said, ...this.#writes === undefined ? [] : [{ answer: this.#writes }]], cardAt = (at: number): string[] => this.#cards.flatMap((one) => one === at ? card : []);
    return [...banner, ...cardAt(0), ...parts.flatMap((one, at) => [...talk([one], this.how.cols), ...cardAt(at + 1)])];
  }
  #rows(): string[] {
    const { cols, ruled, rows } = this.how, low = lowest({ cols, ruled, status: this.#status(), works: this.#turn, draft: this.#draft, asks: this.#asks, lists: this.#lists }), all = [...this.#above, ...this.#talk()];
    // it scrolls by itself where it has the screen, and leaves its line there
    if (this.#up) return [...all.slice(-90, -30), "        ↓ Back to bottom · esc", ...low.slice(low.indexOf(ruled ? "─".repeat(cols) : ""))].slice(-rows);
    return [...all, ...low].slice(this.how.inline ? -300 : -rows);
  }
  get state(): "working" | "blocked" | "unknown" | "idle" { return this.#asks !== undefined ? "blocked" : this.#unsure ? "unknown" : this.#turn ? "working" : "idle"; }
  #leave(...left: string[]): void { this.#above = this.how.inline ? [...this.#above, ...this.#talk(), ...left] : []; this.#cards = []; }

  /** False where this cannot come to pass now. What belongs to a turn begins one first. */
  does({ does, n, ...how }: Event): boolean {
    const rests = this.rests && !this.#unsure;
    // of one that a shell started, which goes on, only the line tells that it is not the one before
    if (does === "dies" && this.how.front === "shell") return false;
    if (rests && /^(?:runs|quotes|stops|dies|asks)$/.test(does)) this.does({ does: "begins", n, ...how });
    const quoted = this.#threads.filter((one) => one !== this.#now && one.written)[n % 2]!;
    const go = (thread: Thread): true => { this.#leave(); this.#reported ??= this.#now.id; this.#now = thread; this.#draft = undefined; return true; };
    const text = quoted.said.flatMap((one) => "answer" in one ? one.answer : [])[0]!;
    switch (does) {
      case "types": if (!this.open) return false; this.#draft = ["a", "Go on and fix it", text, `codex resume ${quoted.id}\n\n${quoted.id} · /srv/shop`][n]; return true;
      case "deletes": if (this.#draft === undefined) return false; this.#draft = undefined; return true;
      case "lists": if (!rests || this.#draft !== undefined) return false; return this.#lists = true;
      case "closes": if (!this.#lists) return false; this.#lists = false; return true;
      case "begins": if (!rests) return false; if (!this.#now.of) this.#reported = undefined; this.#draft = undefined; this.#turn = true; this.#seq++; this.#write(this.#now, [{ user: this.#words(this.#now, "Look at") }]); return true;
      case "runs": if (!this.#turn || !this.open || this.#writes !== undefined) return false; this.#write(this.#now, [{ ran: `cat ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length}.md`, printed: Array.from({ length: n < 2 ? 1 : 12 }, (_, at) => n % 2 ? text : `row ${at} of what it printed\nand another one`).join("\n") }]); return true;
      case "quotes": if (!this.#turn || !this.open) return false; this.#writes = `The other one says:\n${text.split("\n").map((line) => `> ${line}`).join("\n")}`; return true;
      case "scrolls": if (this.how.inline || !this.open || this.#up || this.#talk().length < 40) return false; return this.#up = true;
      case "returns": if (!this.#up) return false; this.#up = false; return true;
      case "cards": if (!rests) return false; this.#cards.push(this.#now.said.length); return true;
      case "asks": if (!this.#turn || !this.open || this.#up || this.#draft !== undefined) return false; if (this.#writes !== undefined) { this.#write(this.#now, [{ answer: this.#writes }]); this.#writes = undefined; } this.#write(this.#now, [{ ran: `touch ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length}` }]); this.#asks = `touch ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length - 1}`; this.#seq++; this.#unsure = false; return true;
      case "allows": if (this.#asks === undefined) return false; this.#asks = undefined; this.#seq++; return true;
      case "ends": if (!this.#turn || !this.open) return false; this.#write(this.#now, [{ answer: this.#writes ?? `${this.#words(this.#now, "I have looked at")}.\n${this.#words(this.#now, "All is well with")}.` }, { over: true }]); this.#writes = undefined; this.#turn = false; this.#unsure = false; this.#seq++; return true;
      case "stops": if (!this.#turn || !this.open) return false; this.#write(this.#now, [...this.#writes === undefined ? [] : [{ answer: this.#writes }], { stopped: n % 2 * 3 }]); this.#writes = undefined; this.#turn = false; this.#unsure = false; this.#seq++; return true;
      // nobody writes down that this turn is over, and somebody goes on with the conversation
      case "dies": if (!this.#turn) return false; this.#born++; this.#nr++; this.#leave(`$ codex resume ${this.#now.id}`); this.#reported = this.#asks = this.#writes = this.#draft = undefined; this.#turn = this.#unsure = this.#up = false; this.#seq++; return true;
      case "unsure": if (this.#unsure || this.asks) return false; this.#unsure = true; this.#seq++; return true;
      case "knows": if (!this.#unsure) return false; this.#unsure = false; this.#seq++; return true;
      case "new": return rests && go(this.#thread());
      case "resumes": return rests && go(this.#threads.filter((one) => one !== this.#now && one !== this.other && one.written)[n % 2] ?? this.#thread());
      case "forks": return rests && this.#now.written && go(this.#thread(this.#now));
      // on a server of its own it is asked for them once
      case "gap": if (this.remote) return false; this.#gap = n < 2 ? 1 : Infinity; return true;
      case "restarts": this.chats = new Chats(this.runtime); return true;
      // its number may be given again
      case "again": if (!rests) return false; this.#born++; if (n < 2) this.#nr++; this.#led = n === 3; this.#leave(`To continue this session, run codex resume ${this.#now.id}`, "$ codex"); this.#reported = undefined; this.#now = this.#thread(); this.#draft = undefined; return true;
      case "waits": return true;
    }
  }

  #on(): string[] { return this.remote ? ["--remote", this.how.server === "elsewhere" ? "wss://build.example/codex" : `unix://${this.root}/codex.sock`] : []; }
  /** What herdr names in front: of a launcher or a shell on Windows that alone, and elsewhere it and what it runs. */
  front(): { pid: number; name: string; argv: string[] }[] {
    const { windows, front } = this.how, native = { pid: this.pid, name: windows ? "codex.exe" : "codex", argv: [windows ? "C:\\npm\\codex.exe" : "/opt/codex/bin/codex", ...this.#on()] };
    if (front === "native") return [native];
    const before = front === "launcher" ? { pid: this.pid + 1, name: "node", argv: windows ? ["C:\\nodejs\\node.exe", "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"] : ["node", "/usr/local/bin/codex.js", ...this.#on()] } : { pid: this.shell, name: windows ? "pwsh.exe" : "bash", argv: windows ? ["pwsh.exe"] : ["bash", "./start.sh"] };
    return windows ? [before] : [before, native];
  }
  /** The processes of Windows: a shell, npm's launcher, Codex and the server that its terminals share. */
  table(): windows.ProcessRow[] {
    const shell = { pid: this.shell, parent: 500, path: "C:\\ps\\pwsh.exe", commandLine: "pwsh.exe", started: this.born(this.shell)! }, launcher = { pid: this.pid + 1, parent: shell.pid, path: "C:\\nodejs\\node.exe", commandLine: "C:\\nodejs\\node.exe C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", started: this.born(this.pid + 1)! };
    const native = { pid: this.pid, parent: this.how.front === "native" ? shell.pid : launcher.pid, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe", started: this.born(this.pid)! }, server = { pid: 9, parent: 1, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe app-server", started: this.born(9)! };
    return [shell, ...this.how.front === "native" ? [] : [launcher], native, server];
  }
  get report() { return this.how.hook ? { source: "herdr:codex", agent: "codex", kind: "id", value: this.#reported ?? this.#now.id } : undefined; }
  own(): HerdrPane { return { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "w:t", agent: "codex", agent_status: this.state, cwd: this.cwd, foreground_cwd: this.cwd, focused: true, revision: 0, grid: { cols: this.how.cols, rows: this.how.rows }, ...this.report && { agent_session: this.report } } as HerdrPane; }
  held(): Map<string, locks.HeldThread> | null {
    if (this.#gap > 0) { this.#gap--; return null; }
    return new Map(this.#threads.filter(({ written }) => written).map(({ id }) => [id, { pid: 9, loadedAt: 1, exec: false }]));
  }
  text(): string { return this.#screen = this.#rows().join("\n"); }
  async reached(at: Event["amid"]): Promise<void> {
    const { amid } = this;
    if (!amid || amid.at !== at) return;
    this.amid = undefined;
    await amid.comes();
  }
  readonly #own: Runtime = proving({
    kind: "herdr", state: async (pane: string) => pane === "p" ? { agent: "codex", status: this.state, mark: `t.${this.#seq}`, since: null } : null,
    history: async () => this.text(), screen: async () => this.text(),
    running: async () => ({ folder: this.cwd, processes: this.front().map(({ pid, argv }) => ({ pid, argv })), session: this.report?.value ?? null, ...this.report && { report: this.report } }),
  } as unknown as Runtime);
  readonly runtime: Runtime = { ...this.#own, displayed: async (...asked) => { await this.reached("asked"); const told = await this.#own.displayed!(...asked); await this.reached("told"); return told; } };
  toString(): string { return `${this.#screen}\n--- ${this.state}, in ${this.#now.id} "${this.#now.name}"`; }
}

const plain: Setting = { line: "none", front: "native", windows: false, server: "own", inline: false, ruled: true, cols: 80, rows: 36, alike: false, hook: false }, low: Setting = { ...plain, ruled: false, cols: 40, rows: 20 };
const seen = (...does: (Does | [Does, number])[]): Event[] => does.map((one) => ({ does: typeof one === "string" ? one : one[0], n: typeof one === "string" ? 0 : one[1], looked: true, amid: undefined }));
const unseen = (...does: Parameters<typeof seen>): Event[] => seen(...does).map((one) => ({ ...one, looked: false }));
const amid = (at: Event["amid"], [one]: Event[]): Event => ({ ...one!, amid: at });
const EXAMPLES: [Setting, Event[]][] = [
  // one letter in the line, and a question before a command, with the status line that Ovis writes
  [{ ...plain, line: "last" }, seen("types", "deletes", "begins", "ends")],
  // what somebody writes there may look like the status line of another one
  [{ ...low, line: "alone" }, seen(["types", 3])],
  [{ ...plain, line: "last" }, seen("begins", "asks", "allows")],
  [{ ...plain, line: "first" }, seen("begins", "unsure", "asks")],
  // npm's launcher or a shell in front, on Windows alone
  [{ ...plain, line: "last", front: "launcher" }, seen("begins")],
  [{ ...plain, line: "alone", front: "launcher", windows: true }, seen("begins")],
  [{ ...plain, line: "alone", front: "shell", windows: true }, seen("begins")],
  // a fork shows the words of the one before until something is said there: its ID alone tells, and not what herdr has heard
  [{ ...low, line: "first" }, seen("forks", "lists")],
  [{ ...low, line: "first", hook: true }, seen("forks", "lists")],
  [{ ...low, line: "first", front: "launcher" }, [...unseen("forks"), ...seen("types")]],
  [{ ...low, line: "alone" }, [...unseen("forks"), ...seen("types")]],
  // a tool prints what another conversation says, and the answer quotes it; or it fills a low window
  [plain, seen("begins", ["runs", 3], "quotes", "ends")],
  [low, [...unseen("begins"), ...seen(["runs", 2])]],
  // a second one in the same terminal
  [{ ...plain, inline: true }, seen("again", "begins", "ends")],
  // on a server that somebody runs on this PC, and on one elsewhere
  [{ ...plain, server: "here" }, seen("begins", "ends", "resumes")],
  [{ ...plain, server: "elsewhere" }, seen("begins")],
  // /status under what was said, and in a low window in its place
  [plain, seen("cards")],
  [low, seen("cards", "types", "deletes", "begins", "ends")],
  // while nothing proves the ID that stands under it, or nothing is written of the one that has it
  [{ ...low, line: "first" }, [...unseen("resumes"), ...seen("lists"), ...unseen("closes", "cards", "gap"), ...seen("types")]],
  [{ ...low, line: "first" }, [...unseen(["resumes", 3], "cards"), ...seen("types")]],
  // and with nothing but its first row in sight, over the sign that somebody looks further up
  [low, seen("cards", "cards", "begins", "scrolls", "returns")],
  // a turn that somebody broke off, whose commands told only then what they had printed, goes on no more
  [plain, [...seen("begins", ["stops", 1]), ...unseen("new"), ...seen("begins")]],
  // nor does one that ended with its program, of which nobody writes that down
  [plain, [...seen("dies"), ...unseen("new"), ...seen("begins")]],
  // while a page of it is read another Codex begins in the terminal, or it goes to another conversation where only the ID and its words spoke for it, or the ID under a card that hides those
  [{ ...plain, line: "first" }, [amid("read", seen("again"))]],
  [{ ...plain, line: "first" }, [...unseen(["gap", 2], "restarts"), amid("read", seen("resumes"))]],
  [{ ...low, line: "first" }, [...unseen(["gap", 2], "lists"), ...seen("restarts"), ...unseen("closes", "cards"), amid("read", seen("resumes"))]],
  // it ends while somebody looks, who asked for it by its number
  [plain, [amid("asked", seen("again"))]],
  // a look hears late of the line, after another one has seen what stands there since, also where such a card hides its words
  [{ ...plain, line: "first" }, [amid("told", seen("forks"))]],
  [{ ...low, line: "last", cols: 120 }, [...unseen("cards"), amid("told", seen(["resumes", 1]))]],
  // what was known before says nothing against the one that a turn goes on in
  [{ ...low, line: "alone" }, [...unseen("forks", "runs"), amid("asked", unseen("waits")), ...seen("asks")]],
  // the next one has the number of the one before, and the address of its server leads to another PC
  [{ ...plain, server: "here" }, seen(["again", 3], "begins", "ends")],
];

const LIST = "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, name TEXT, title TEXT)";

it.skipIf(process.platform === "win32")("a Codex pane's chat never shows another conversation as certain, and never loses its own while the same process shows the same thread (#6935, #5490, #2426, #2430, #3582, #6932, #6606, #7640, #8884)", () => withTempDir("next-codex-", async (root) => {
  const NAMED = ["HOME", "USERPROFILE", "CODEX_HOME"], before = NAMED.map((name) => process.env[name]), platform = process.platform;
  for (const name of NAMED) process.env[name] = root;
  const sessions = join(root, "sessions");
  writeFileSync(join(root, "codex.sock"), "");
  using list = new Database(join(root, "state_5.sqlite"));
  // nothing of it is to last
  list.exec(`PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; ${LIST}`);
  let pane!: Pane, runs = 0, time = Date.parse("2026-12-30T12:00:00.000Z");
  using _pane = spyOn(herdr, "paneGet").mockImplementation(async () => pane.own());
  using _info = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: pane.shell, foreground_processes: pane.front() }) as never);
  using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: pane.text(), truncated: false }) as never);
  using _held = spyOn(locks, "heldThreadIds").mockImplementation(async () => pane.held());
  using _home = spyOn(homes, "certainProcessCodexHome").mockImplementation(async () => root);
  using _windowsHome = spyOn(homes, "windowsCodexHome").mockImplementation(async () => root);
  using _born = spyOn(starts, "processStartIdentity").mockImplementation((pid) => pane.born(pid));
  using _alive = spyOn(starts, "processAlive").mockImplementation((pid) => pane.born(pid) !== null);
  using _table = spyOn(windows, "tryWindowsProcessTable").mockImplementation(async () => pane.table());
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation((pid) => pane.table().find((row) => row.pid === pid)?.started);
  using _server = spyOn(servers, "codexProcessArgv").mockImplementation((pid) => pid === 9 ? ["/opt/codex/bin/codex", "app-server", "--listen", `unix://${root}/codex.sock`] : null);
  using _socket = spyOn(sockets, "socketListener").mockImplementation(async (path, pid) => pid === 9 && !pane.away && path.endsWith("/codex.sock") ? "listens" : null);
  using _users = spyOn(restartManager, "windowsFileUsersAsync").mockResolvedValue([]);
  const { records } = codex, own = { ...records! };
  using _page = spyOn(records!, "read").mockImplementation(async (...asked) => { const page = await own.read(...asked); if (asked[1]?.files) await pane.reached("read"); return page; });
  const later = (ms: number): void => { setSystemTime(time += ms); };
  using _sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { later(Number(ms)); });
  try {
    await fc.assert(fc.asyncProperty(setting, fc.array(event, { minLength: 1, maxLength: 12 }), async (how, events) => {
      Object.defineProperty(process, "platform", { value: how.windows ? "win32" : "linux" });
      windows.forgetWindowsProcessTable();
      writeFileSync(join(root, "config.toml"), `[tui]\nstatus_line = ${JSON.stringify(LINES[how.line])}\n`);
      list.exec("DELETE FROM threads");
      rmSync(sessions, { recursive: true, force: true });
      mkdirSync(join(sessions, "2026", "12", "30"), { recursive: true });
      later(60_000);
      pane = new Pane(root, ++runs, how, list);
      // since this conversation came: whether its chat was certain of it, and had read its ID, and whether anything there told it from the one it was forked from. At the last look: whether it had it, and for certain
      let certain = false, byId = false, told = false, had = false, sure = false, seenAt = 0, lookedAt = 0, trail = "";
      const say = (what: string): string => `${what}\n${trail}\n${pane.toString()}`;
      const look = async (): Promise<void> => {
        windows.forgetWindowsProcessTable();
        const { now, chats, named } = pane, found = await chats.find("p"), read = await chats.read("p", { once: true });
        const record = found.chat && !found.disputed ? basename(found.chat.record) : undefined, own = basename(now.path);
        // nothing that this PC has is of a server elsewhere, whatever words it shows
        if (pane.away) return expect([found.disputed ? null : found.chat, read.from === "record" ? read.entries : []], say("shows one of this PC")).toEqual([null, []]);
        // a fork in which nobody has said anything is told by its ID alone, also where its first words are hidden so soon after a look, and so are two of which only the same words are in sight
        told ||= named || (pane.spoken && !pane.alike && !(now.from > 0 && (pane.up || pane.covered) && time - lookedAt < 3_000));
        if (found.chat?.sure && told) expect(found.chat.record, say("certain of another one")).toBe(now.path);
        if (named && pane.spoken && now.written) expect([record, found.chat?.sure], say("does not follow its ID")).toEqual([own, true]);
        // the words of its last exchange stand there, under whatever another one has left in the terminal
        if (pane.rests && pane.told(false) && now.from === 0) expect([record, found.chat?.sure], say("not found by its last words")).toEqual([own, true]);
        // without an ID nobody can tell where it rests and nothing of it stands there, or somebody looks further up in it
        if (certain && (byId || (pane.told(had) && !pane.up) || (pane.works && sure))) expect([read.from, record], say("lost its own")).toEqual(["record", own]);
        // a card that hides them all says nothing of whose it is, so it is the one that it was just now
        if (pane.covered && sure && time - seenAt < 3_000) expect([record, found.chat?.sure], say("lost behind a card")).toEqual([own, true]);
        // what is meant for it goes there, as the answer to a card, and nothing that is meant for the other pane's
        if (record === own && found.chat?.sure && (pane.works || (pane.told(false) && !pane.up && now.from === 0 && !how.alike))) expect(await chats.hasLeft("p", nameOf(now.path)), say("takes nothing that is meant for it")).toBe(false);
        expect(await chats.hasLeft("p", nameOf(pane.other.path)), say("takes what is meant for another one")).toBe(true);
        had = found.chat?.record === now.path;
        sure = had && found.chat!.sure;
        certain ||= sure;
        seenAt = lookedAt = time;
        byId ||= named && sure;
      };
      await look();
      for (const one of events) {
        const was = pane.now, name = nameOf(was.path), { chats, names, program } = pane, [front] = pane.front(), from = time;
        let failed: unknown;
        const comes = async (): Promise<void> => {
          if (!pane.does(one)) return;
          if (pane.now !== was || pane.chats !== chats || pane.program !== program) certain = byId = told = had = sure = false;
          trail += ` ${one.does}${one.n}${one.amid ? ` (${one.amid})` : ""}${one.looked ? "" : "(unseen)"}`;
          later(TAKES[one.does]);
          if (one.looked) await look();
        };
        // an Ovis that begins anew goes on with no look of the one before
        if (!one.amid || one.does === "restarts" || one.does === "dies") { await comes(); continue; }
        // whoever looks takes what fails there for a line that cannot be read
        pane.amid = { at: one.amid, comes: () => comes().catch((error: unknown) => { failed = error; }) };
        windows.forgetWindowsProcessTable();
        const page = one.amid === "read" ? await chats.read("p", { once: true }) : undefined, left = !page && await chats.hasLeft("p", name);
        if (failed) throw failed;
        // where it was the last one, this look may have let go of it as any other may
        if (seenAt <= from) { lookedAt = from; if (page ? page.conversation !== name : left) had = sure = false; }
        // it did not come so far
        if (pane.amid) { pane.amid = undefined; await comes(); continue; }
        const isOther = pane.now !== was;
        // a page counts only as long as the line that spoke for it and its Codex, and a line that hides since says nothing against it
        if (page && names && (!isOther || pane.names || pane.program !== program)) expect(page.conversation === name, say(isOther ? "gives away a page of the one before" : "throws a page of its own away")).toBe(!isOther);
        // what is meant for the one before stays out where this look heard of another one, or that its Codex has ended, and where a later look saw it
        const heard = one.amid === "asked" && (pane.names || (pane.front()[0]!.pid !== front!.pid && !pane.remote));
        if (!page && isOther && (heard || (one.looked && (sure || pane.named)))) expect(left, say("takes what is meant for the one before")).toBe(true);
      }
    }), { numRuns: 75, examples: EXAMPLES });
  } finally {
    setSystemTime();
    Object.defineProperty(process, "platform", { value: platform });
    NAMED.forEach((name, at) => { if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at]; });
  }
}), 60_000);
