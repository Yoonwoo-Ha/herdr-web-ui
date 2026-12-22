import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { foregroundChoice, forgetAbsentClaudePanes, selectedPane } from "../agents/claude/claude-selection.ts";
import type { HandOff } from "../herdr/channel.ts";
import { HerdrError } from "../herdr/client.ts";
import { serveWire } from "../herdr/wire.ts";
import * as served from "../runtime/capabilities.ts";
import { inputLedger, ovisWriter, typingOf, type Writer } from "../terminal/input-ledger.ts";
import { REDRAW_POLL_MS } from "./claude-redraw.ts";
import { createSubmitText } from "./composer.ts";
import { attachedQueue } from "./pending.fake.ts";
import recordedPastes from "../fixtures/claude-paste-rows.json";

/**
 * A Chat send whose screen reads fall into one of Claude Code's own redraws. The coloured read and the plain reads of one
 * look then disagree, or the paste is only partly drawn: in 7 of 146 real starts the send was refused, or left its text in the box
 * without Enter, over a screen that was right again 39 and 74 ms later.
 */
const PANE = "w:p1";
/** Claude writes on 58 of these columns: the message's last word does not fit behind its first row. */
const RULE = "─".repeat(62);
const TIP = 'Try "fix lint errors"';
const FOOTER = "  ⏵⏵ auto mode on (shift+tab to cycle)";
const COLOURED = `\u001b[33m${FOOTER}\u001b[0m`;
const TEXT = "Read the file brief.md in this folder and tell me what it says";
/** Claude wraps the message inside its box: the first row alone is a paste drawn halfway. */
const FIRST_ROW = "Read the file brief.md in this folder and tell me what it";
const LONG = "first line\nsecond line\nthird line";

interface Screen { plain: string; ansi: string }
const drawn = (box: string, coloured = box, footer = FOOTER): Screen => ({
  plain: ["● Ready", "", RULE, box, RULE, footer].join("\n"),
  ansi: ["● Ready", "", RULE, coloured, RULE, footer].join("\n"),
});
const EMPTY = drawn(`❯ ${TIP}`, `❯ \u001b[2m${TIP}\u001b[0m`);
/** The coloured read still shows the frame before: nothing proves the tip in the box is Claude's own. */
const REDRAW: Screen = { plain: EMPTY.plain, ansi: drawn("❯ ").ansi };
/** Claude's own suggestion once a person took it over with Tab: its words are the same, and only their colour is not. */
const TAKEN: Screen = { plain: EMPTY.plain, ansi: drawn("", `❯ ${TIP}`, COLOURED).ansi };
const PASTED: Screen = { plain: drawn(`❯ ${FIRST_ROW}\n  says`).plain, ansi: drawn("", `❯ ${FIRST_ROW}\n  says`, COLOURED).ansi };
const HALF = drawn(`❯ ${FIRST_ROW}`);
const BARE = drawn("❯ ");
const FOLDED = drawn("❯ [Pasted text #1 +2 lines]");
const dialog = "Add /work/other to this session's folders?\n\n   1. Yes, for this session\n   2. No";
const DIALOG: Screen = { plain: dialog, ansi: dialog };
/** Somebody reads the terminal's history: the runtime then gives its last rows' colours, not the live screen's. */
const SCROLLED = { offset_from_bottom: 5, max_offset_from_bottom: 90, viewport_rows: 30 };
const screenOf = (...rows: string[]): Screen => ({ plain: rows.join("\n"), ansi: rows.join("\n") });
/** Claude between two frames: its box is not drawn at all. */
const NO_BOX = screenOf("● Ready", "");
const REWIND = readFileSync(join(import.meta.dir, "../fixtures/claude-rewind-2.1.304-confirm-apple-restore-120.txt"), "utf8");
const CARD = screenOf(RULE, " Bash command", "   touch later", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel");
/** Words that need no colours to be known for somebody's. */
const COMMAND = drawn("! make install");
const TALL = screenOf("  more of the draft", "  its last line", RULE, FOOTER);
const OTHER_PASTE = drawn("❯ [Pasted text #2 +2 lines]", "❯ [Pasted text #2 +2 lines]", COLOURED);
/** What can stand in the place of Claude's input box and waits for a person. */
const IN_PLACE: readonly (readonly [string, Screen, waitingFor?: string])[] = [
  ["a dialog", DIALOG, "dialog open"],
  ["a card", CARD],
  ["the rewind list", { plain: REWIND, ansi: REWIND }],
  ["a masked prompt", screenOf("● Running make install", "", "[sudo] password for dev:")],
  ["somebody's command", COMMAND],
  ["somebody's draft taller than the pane", TALL],
];
/**
 * A Claude at work over its background tasks (2.1.354, #7442): what it draws under its box counts on, here at every single
 * read. `under`: rows it draws there on that read too.
 */
const busy = (box: string, coloured = box, { above = [["● Ready"], ["● Ready"]], under = () => [] }: { above?: readonly [string[], string[]]; under?: (read: number) => string[] } = {}): Screen => {
  let read = 0;
  const rows = (): string[] => {
    const at = read++;
    return [`  ⏵⏵ auto mode on · ${98 + at} background tasks · esc to interrupt · ← ${2 + at} agents · ↓ to manage`, "",
      "  ● main", `  ◯ general-purpose  waiting on ${9 + at} shells · some-task · since 1:${10 + at % 50} AM`, `  ↓ ${88 + at} more`, ...under(at)];
  };
  return {
    get plain() { return [...above[0], "", RULE, box, RULE, ...rows()].join("\n"); },
    get ansi() { return [...above[1], "", RULE, coloured, RULE, ...rows().map((row) => `\u001b[38;5;244m${row}\u001b[39m`)].join("\n"); },
  };
};
const PASTED_ROWS = `❯ ${FIRST_ROW}\n  says`;
/** `screens` in turn, one for each plain read; the last stays. */
const inTurn = (...screens: readonly Screen[]): Screen => {
  let reads = 0;
  return { get plain() { return screens[Math.min(reads++, screens.length - 1)]!.plain; }, ansi: screens[0]!.ansi };
};

let root: string;
let claude: ReturnType<typeof Bun.spawn>;
let socketBefore: string | undefined;
/** What the pane shows now; asked anew on each read. */
let shown: () => Screen;
/** Runs as each call comes, before it is answered. */
let onCall: (method: string, params: Record<string, unknown>) => void;
let writes: string[];
/** What the runtime says Claude does, and where its viewport is. */
let status: string;
let scroll: { offset_from_bottom: number; max_offset_from_bottom: number; viewport_rows: number } | undefined;
let stop: () => void;

function record(status: string, more: Record<string, string> = {}): void {
  const stat = readFileSync(`/proc/${claude.pid}/stat`, "utf8");
  const procStart = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
  writeFileSync(join(root, "claude", "sessions", `${claude.pid}.json`), JSON.stringify({
    pid: claude.pid, sessionId: "00000000-0000-4000-8000-000000000003", cwd: root, procStart, version: "2.1.354", kind: "interactive", status, ...more,
  }));
}

function answer(method: string, params: Record<string, unknown>): unknown {
  onCall(method, params);
  if (method === "pane.get") {
    return { pane: { pane_id: PANE, workspace_id: "w", tab_id: "w:t1", terminal_id: PANE, cwd: root, focused: false, revision: 0, agent: "claude", agent_status: status, ...(scroll && { scroll }) } };
  }
  if (method === "pane.process_info") {
    return { process_info: { pane_id: PANE, shell_pid: 1, foreground_processes: [{ pid: claude.pid, argv: ["/usr/bin/claude"], cwd: root }] } };
  }
  if (method === "pane.read") return { read: { text: params["format"] === "ansi" ? shown().ansi : shown().plain } };
  if (method === "pane.send_text") writes.push("paste");
  if (method === "pane.send_keys") writes.push(String(params["keys"]));
  return {};
}

/** Herdr 1's server at the other end of its socket. */
function herdr(address: string): () => void {
  const listener = Bun.listen<{ buffer: string }>({
    unix: address,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        if (!socket.data.buffer.includes("\n")) return;
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: Record<string, unknown> };
        socket.end(`${JSON.stringify({ id: request.id, result: answer(request.method, request.params ?? {}) })}\n`);
      },
    },
  });
  return () => listener.stop(true);
}

/** herdr-core inside this process, whose adapter asks the sender again once the write is admitted and its attach is open. */
function herdrCore(address: string): () => void {
  const typed = async (method: string, params: Record<string, unknown>, hand: HandOff, beforeWrite?: () => void) => {
    const admission = await hand.admit();
    try {
      await hand.confirmWrite?.();
      beforeWrite?.();
      const result = answer(method, params);
      admission.now();
      return { result };
    } finally { admission.leave(); }
  };
  const capabilities = spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
  const end = serveWire(address, {
    call: async (method, params, hand, beforeWrite) => {
      try { return hand ? await typed(method, params, hand, beforeWrite) : { result: answer(method, params) }; }
      catch (error) {
        if (error instanceof HerdrError) return { error: { code: error.code, message: error.message } };
        throw error;
      }
    },
    subscribe: () => { throw new Error("no subscriptions"); },
  });
  return () => { end(); capabilities.mockRestore(); };
}

const linux = process.platform === "linux";
const runtimes = linux ? [["Herdr 1", herdr], ["herdr-core", herdrCore]] as const : [];

describe.each(runtimes)("on %s", (name, serve) => {
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "ovis-redraw-"));
    mkdirSync(join(root, "claude", "sessions"), { recursive: true });
    claude = Bun.spawn(["cat"], { env: { ...process.env, CLAUDE_CONFIG_DIR: join(root, "claude") }, stdin: "pipe", stdout: "pipe" });
    // until its exec the child's /proc environment is the test's own: `cat` echoes a line only once it runs
    const stdin = claude.stdin as import("bun").FileSink;
    await stdin.write("\n");
    await stdin.flush();
    await (claude.stdout as ReadableStream<Uint8Array>).getReader().read();
    record("idle");
    shown = () => EMPTY;
    onCall = () => {};
    writes = [];
    status = "idle";
    scroll = undefined;
    socketBefore = process.env["HERDR_SOCKET"];
    const address = join(root, "herdr.sock");
    process.env["HERDR_SOCKET"] = address;
    stop = serve(address);
    await foregroundChoice(PANE);
  });

  afterEach(async () => {
    stop();
    forgetAbsentClaudePanes([]);
    claude.kill();
    await claude.exited;
    if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = socketBefore;
    rmSync(root, { recursive: true, force: true });
  });

  const send = async (text = TEXT, { writer, authorize, runtime }: { writer?: Writer; authorize?: () => void; runtime?: () => string } = {}): Promise<string> => {
    const submit = createSubmitText({
      ...(runtime && { currentLifetime: runtime }),
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
    });
    const target = runtime && sessionBinding(await selectedPane(PANE), runtime());
    return submit(PANE, text, text.replaceAll("\n", "\r"), Date.now(), false, authorize, {
      agentOnly: true, ...(writer && { writer }), ...(target && { expectedTarget: target }),
    }).then(() => "sent", (error: unknown) => error instanceof HerdrError ? error.code : String(error));
  };

  /**
   * `looks` in turn, one for each look of the write's check, before the paste or (`at` Enter) after it. The last stays.
   * Every look asks who runs in front and then reads the screen: the first such question since a read starts the next.
   */
  const during = (at: "paste" | "Enter", looks: readonly (Screen | (() => Screen))[]): { taken: () => number } => {
    let read = false;
    let taken = 0;
    let now: Screen = EMPTY;
    shown = () => taken === 0 && writes.length === 0 ? EMPTY : writes.length > (at === "paste" ? 0 : 1) ? PASTED : now;
    onCall = (method) => {
      if (method === "pane.read") read = true;
      if (method !== "pane.process_info" || !read || writes.length !== (at === "paste" ? 0 : 1)) return;
      read = false;
      const look = looks[Math.min(taken++, looks.length - 1)]!;
      now = typeof look === "function" ? look() : look;
    };
    return { taken: () => taken };
  };
  /**
   * The same for a queued message's paste, one for each coloured read of its check. The first coloured read is an earlier
   * one, for a draft in the box, and shows the tip.
   */
  const duringQueued = (looks: readonly (Screen | (() => Screen))[]): void => {
    let coloured = 0;
    let now: Screen = EMPTY;
    shown = () => writes.length > 0 ? PASTED : now;
    onCall = (method, params) => {
      if (method !== "pane.read" || params["format"] !== "ansi" || writes.length > 0 || coloured++ === 0) return;
      const look = looks[Math.min(coloured - 2, looks.length - 1)]!;
      now = typeof look === "function" ? look() : look;
    };
  };
  /** The redraw's screen for `ms` from the first look that meets it, then the settled one. */
  const lasting = (ms: number, redraw: Screen, settled: Screen): (() => Screen) => {
    let since: number | undefined;
    return () => performance.now() - (since ??= performance.now()) < ms ? redraw : settled;
  };

  it.each([40, 75])("pastes once a redraw that lasts %d ms is over", async (ms) => {
    during("paste", [lasting(ms, REDRAW, EMPTY)]);
    expect(await send()).toBe("sent");
    expect(writes).toEqual(["paste", "Enter"]);
  });

  it.each([40, 75])("presses Enter once the paste is drawn, %d ms after it", async (ms) => {
    during("Enter", [lasting(ms, HALF, PASTED)]);
    expect(await send()).toBe("sent");
    expect(writes).toEqual(["paste", "Enter"]);
  });

  it("presses Enter on a paste Claude folds, once its box shows more than Claude's own tip", async () => {
    during("Enter", [EMPTY, REDRAW, FOLDED]);
    expect(await send(LONG)).toBe("sent");
    expect(writes).toEqual(["paste", "Enter"]);
  });

  it.each([
    ["another suggestion of Claude's own", [drawn("❯ run the tests", "❯ \u001b[2mrun the tests\u001b[0m")]],
    ["Claude's own tip, after a read that showed the paste", [FOLDED, FOLDED, EMPTY]],
  ])("presses Enter on a paste Claude folds after a look at %s", async (_what, screens) => {
    during("Enter", [inTurn(...screens), FOLDED]);
    expect(await send(LONG)).toBe("sent");
    expect(writes).toEqual(["paste", "Enter"]);
  });

  // herdr-core can leave a Claude at rest without a status
  describe.each(name === "herdr-core" ? ["idle", "unknown"] : ["idle"])("with the status %s", (now) => {
    beforeEach(() => { status = now; });

    it.each<[string, () => Screen]>([
      ["empty", () => BARE],
      ["missing", () => NO_BOX],
      ["our folded paste, and empty again in the same look", () => inTurn(FOLDED, BARE)],
      ["our folded paste, and gone in the same look", () => inTurn(FOLDED, NO_BOX)],
    ])("leaves the paste without Enter when its box stays %s", async (_what, box) => {
      const looks = during("Enter", [box]);
      const since = performance.now();
      expect(await send(LONG)).toBe("submit_partial");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(looks.taken()).toBeGreaterThan(2);
      expect(writes).toEqual(["paste"]);
    });

    it.each([["an empty box", BARE], ["no box", NO_BOX], ["an empty frame", drawn("")], ["half of the paste", HALF]])("presses Enter once %s became the message, and not before", async (_what, redraw) => {
      during("Enter", [lasting(75, redraw, PASTED)]);
      const since = performance.now();
      expect(await send()).toBe("sent");
      expect(performance.now() - since).toBeGreaterThan(75);
      expect(writes).toEqual(["paste", "Enter"]);
    });
  });

  // `claude --ax-screen-reader` draws no box: these are its screens in 2.1.354, on both runtimes
  describe("with a Claude that draws for a screen reader", () => {
    const reader = (...prompt: string[]): Screen => screenOf("[Screen Reader Mode: on via flag]", "Claude Code v2.1.354", "auto mode on (shift+tab to cycle)", ...prompt);
    const REST = reader("$");
    beforeEach(() => { shown = () => REST; });
    /** The screens after the paste, from the first look on; the last stays. */
    const after = (...looks: Screen[]): void => {
      during("Enter", looks);
      const enter = shown;
      shown = () => writes.length === 0 ? REST : enter();
    };

    it.each([
      ["in one row", TEXT, [`$  ${TEXT}`]],
      ["wrapped", TEXT, [`$  ${FIRST_ROW}`, "says"]],
      ["with a row that starts as its prompt does", "run this:\n$ make install", ["$  run this:", "$ make install"]],
      ["folded", LONG, ["$  [Pasted text #1 +2 lines]"]],
    ])("presses Enter once its prompt shows the message %s", async (_how, text, prompt) => {
      after(REST, reader(...prompt));
      expect(await send(text)).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it.each([
      ["nothing", [REST]],
      ["more than the message", [reader(`$  ${TEXT}, not yet`)]],
      ["the message above a prompt with nothing in it", [reader(`$  ${TEXT}`, "$")]],
      ["another folded paste that took the place of ours", [reader("$  [Pasted text #1 +2 lines]"), reader("$  [Pasted text #2 +2 lines]")]],
    ])("leaves the paste without Enter while its prompt shows %s", async (what, looks) => {
      after(...looks);
      expect(await send(what.startsWith("another") ? LONG : TEXT)).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });

    it("leaves its paste without Enter behind words that stood there, which nothing tells from Claude's own", async () => {
      shown = () => reader(writes.length === 0 ? "$  my own" : `$  my own${TEXT}`);
      expect(await send()).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });
  });

  /** The queue holds the pane for a turn Claude began by itself, and what the page was told. */
  let held: boolean;
  let told: ServerMessage[];
  const queue = async (): Promise<string> => {
    held = false;
    const frames: ServerMessage[] = told = [];
    const pane = () => ({ pane_id: PANE, terminal_id: PANE, workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: status, cwd: root, focused: false, revision: 0 }) as HerdrPane;
    const { owner, delivery, settled } = attachedQueue(pane, (frame) => frames.push(frame), { paneId: PANE, deadline: 20_000, queueHeld: () => held });
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: PANE, text: TEXT, payload: TEXT, delivery: "queue" });
    await settled();
    const result = frames.find((frame) => frame.type === "submit-result");
    return result?.ok ? "sent" : String(result?.code);
  };

  describe("a queued message", () => {
    it.each([["an empty box", BARE], ["no box", NO_BOX], ["half of the paste", HALF]])("gets its Enter once %s became the message, and not before", async (_what, redraw) => {
      during("Enter", [lasting(75, redraw, PASTED)]);
      const since = performance.now();
      expect(await queue()).toBe("sent");
      expect(performance.now() - since).toBeGreaterThan(75);
      expect(writes).toEqual(["paste", "Enter"]);
    });

    const movesOn = () => record("idle", { sessionId: crypto.randomUUID() });

    it.each<[string, () => Screen]>([
      ["a redraw", lasting(75, REDRAW, EMPTY)],
      // one background task more, and the word is another too
      ["a second background task", () => drawn(`❯ ${TIP}`, `❯ \u001b[2m${TIP}\u001b[0m`, "  ⏵⏵ auto mode on · 2 background tasks")],
    ])("is typed once its check met %s", async (_what, look) => {
      duringQueued([look]);
      expect(await queue()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("is not typed into a redraw that never ends, about a second later", async () => {
      duringQueued([REDRAW]);
      const since = performance.now();
      expect(await queue()).toBe("cancelled");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(writes).toEqual([]);
    });

    it.each<[string, string, () => void]>([
      ["a person types in the browser's terminal", "cancelled", () => inputLedger.record(PANE, typingOf("browser"))],
      ["Claude moves to another conversation", "pending_target_changed", movesOn],
      ["Claude begins a turn by itself", "cancelled", () => { held = true; }],
    ])("is not typed once %s during the wait before it", async (_what, code, happens) => {
      let looks = 0;
      duringQueued([() => { if (looks++ === 0) happens(); return looks === 1 ? REDRAW : EMPTY; }]);
      expect(await queue()).toBe(code);
      expect(writes).toEqual([]);
    });

    it.each<["paste" | "Enter", string, () => void]>([
      ["paste", "claude-paste-redrawing", () => duringQueued([REDRAW])],
      ["paste", "claude-paste-refused", () => duringQueued([drawn("❯ my own", "❯ my own", COLOURED)])],
      ["Enter", "claude-enter-redrawing", () => { during("Enter", [HALF]); }],
      ["Enter", "claude-enter-refused", () => { during("Enter", [COMMAND]); }],
      ["Enter", "claude-enter-target", () => {
        during("Enter", [PASTED]);
        const looked = onCall;
        onCall = (method, params) => { looked(method, params); if (writes.length === 1 && params["format"] === "ansi") movesOn(); };
      }],
    ])("names its refused %s %s in the log, and not to the page", async (at, check, set) => {
      set();
      using info = spyOn(console, "info").mockImplementation(() => {});
      expect(await queue()).toBe(at === "paste" ? "cancelled" : "submit_changed");
      const refused = info.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((line) => line["event"] === "submit.refused");
      expect(refused.map((line) => line["check"])).toEqual([check]);
      expect(JSON.stringify(told)).not.toContain(check);
    });

    it("stays without Enter when its box stays empty for a second", async () => {
      during("Enter", [BARE]);
      const since = performance.now();
      expect(await queue()).toBe("submit_changed");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(writes).toEqual(["paste"]);
    });

    it.each([
      ["a person types in the browser's terminal", () => inputLedger.record(PANE, typingOf("browser"))],
      ["Claude moves to another conversation", () => record("idle", { sessionId: crypto.randomUUID() })],
    ])("stays without Enter once %s during the wait", async (_what, happens) => {
      let box = BARE;
      during("Enter", [() => box]);
      // the first pause between two looks: this message waits for nothing else so long
      using _pause = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
        if (box === BARE && ms === REDRAW_POLL_MS) { happens(); box = PASTED; }
      });
      expect(await queue()).toBe("submit_changed");
      expect(box).toBe(PASTED);
      expect(writes).toEqual(["paste"]);
    });
  });

  describe("while the counts under its box change at every read", () => {
    const GREY = `❯ \u001b[2m${TIP}\u001b[0m`;
    const before = (box: Screen, after = busy(PASTED_ROWS)): void => { shown = () => writes.length === 0 ? box : after; };

    describe.each([["a queued message", () => queue()], ["a message sent at once", () => send()]])("%s", (_way, go) => {
      it.each<[string, () => Screen]>([
        ["an empty box", () => busy("❯ ")],
        ["Claude's own tip, told by its colours", () => busy(`❯ ${TIP}`, GREY)],
        ["an empty box whose footer only counts from the paste on", () => BARE],
      ])("goes in over %s, and is sent", async (_what, box) => {
        before(box());
        expect(await go()).toBe("sent");
        expect(writes).toEqual(["paste", "Enter"]);
      });

      it.runIf(name === "herdr-core")("goes in also below a row that only herdr-core's coloured read shows wrapped", async () => {
        const long = "x".repeat(RULE.length + 10);
        const above = [[long], [long.slice(0, RULE.length), long.slice(RULE.length)]] as const;
        const wrapped = (box: string, coloured = box): Screen => busy(box, coloured, { above: [[...above[0]], [...above[1]]] });
        before(wrapped(`❯ ${TIP}`, GREY), wrapped(PASTED_ROWS));
        expect(await go()).toBe("sent");
        expect(writes).toEqual(["paste", "Enter"]);
      });

      it.each<[string, () => Screen]>([
        ["a person's words", () => busy("❯ my own")],
        ["a person's words that change by a number alone", () => { let at = 0; return { get plain() { return busy(`❯ take ${at++}`).plain; }, get ansi() { return busy(`❯ take ${at++}`).ansi; } }; }],
        ["Claude's own tip once a person took it over with Tab", () => busy(`❯ ${TIP}`)],
        ["Claude's own tip while a person takes it over with Tab", () => { let at = 0; return { get plain() { return busy(`❯ ${TIP}`).plain; }, get ansi() { return busy("", at++ < 3 ? GREY : `❯ ${TIP}`).ansi; } }; }],
        ["somebody's command", () => busy("! make install 2")],
        ["somebody's folded paste", () => busy("❯ [Pasted text #2 +2 lines]")],
        ["a masked prompt below the box, on one read alone", () => busy("❯ ", "❯ ", { under: (read) => read % 2 ? ["[sudo] password for dev:"] : [] })],
        ["a list below the box that comes and goes", () => busy("❯ ", "❯ ", { under: (read) => read % 2 ? ["  /review  Review a pull request"] : [] })],
        ["a list below the box whose mark moves", () => busy("❯ ", "❯ ", { under: (read) => read % 2 ? ["  > 1", "    2"] : ["    1", "  > 2"] })],
      ])("types nothing at %s", async (_what, box) => {
        before(box());
        expect(await go()).not.toBe("sent");
        expect(writes).toEqual([]);
      });

      it.each<[string, () => Screen]>([
        ["words were added to it", () => busy(`${PASTED_ROWS}, not yet`)],
        ["a number was added to it", () => busy(`${PASTED_ROWS} 2`)],
        ["somebody's folded paste is there", () => busy("❯ [Pasted text #2 +2 lines]")],
        ["its box is empty", () => busy("❯ ")],
        ["a masked prompt came up", () => busy(PASTED_ROWS, PASTED_ROWS, { under: () => ["[sudo] password for dev:"] })],
        ["a card came up", () => ({ get plain() { return `${CARD.plain}\n  ${performance.now()} tokens`; }, ansi: CARD.ansi })],
      ])("leaves its paste without Enter when %s", async (_what, box) => {
        before(busy("❯ "), box());
        expect(await go()).not.toBe("sent");
        expect(writes).toEqual(["paste"]);
      });

      it.each([["paste", 0], ["Enter", 1]] as const)("writes nothing more once Claude moved to another conversation before the %s", async (_at, written) => {
        before(busy("❯ "));
        let reads = 0;
        onCall = (method) => { if (method === "pane.read" && writes.length === written && ++reads === 5) record("idle", { sessionId: crypto.randomUUID() }); };
        expect(await go()).not.toBe("sent");
        expect(writes).toEqual(written === 0 ? [] : ["paste"]);
      });
    });
  });

  // Claude scrolls a box taller than about half the pane: its last rows stay on screen, without the `❯`
  it.each([["", false, "sent"], [", also once its colours can be checked again", true, "sent"], [" only when it is that message", false, "submit_partial"]] as const)("presses Enter on a message Claude shows the end of%s", async (_what, redraw, result) => {
    const { width, sent, rows } = recordedPastes.find((paste) => paste.scrolled)!;
    const rule = "─".repeat(width);
    const box = (last = "") => screenOf("● Ready", rule, ...rows.slice(0, -1), rows.at(-1)! + last, rule, FOOTER);
    during("Enter", [redraw ? { plain: box().plain, ansi: `● a row that wraps\n${box(" ").ansi}` } : box(result === "sent" ? "" : "x"), box(result === "sent" ? "" : "x")]);
    expect(await send(sent)).toBe(result);
    expect(writes).toEqual(result === "sent" ? ["paste", "Enter"] : ["paste"]);
  });

  it("refuses a redraw that never ends as before, about a second later, with nothing typed", async () => {
    const looks = during("paste", [REDRAW]);
    const since = performance.now();
    expect(await send()).toBe("agent_blocked");
    expect(performance.now() - since).toBeGreaterThan(900);
    expect(looks.taken()).toBeGreaterThan(2);
    expect(writes).toEqual([]);
  });

  it("leaves a paste that is never drawn whole without Enter, and pastes no second time", async () => {
    during("Enter", [HALF]);
    const since = performance.now();
    expect(await send()).toBe("submit_partial");
    expect(performance.now() - since).toBeGreaterThan(900);
    expect(writes).toEqual(["paste"]);
  });

  // each of these ends the wait at once: the screen after it would take the write
  it.each(["paste", "Enter"] as const)("writes nothing more when a dialog opens during the wait before the %s", async (at) => {
    const opened = () => { record("waiting", { waitingFor: "dialog open" }); return DIALOG; };
    during(at, [at === "paste" ? REDRAW : HALF, opened, at === "paste" ? EMPTY : PASTED]);
    expect(await send()).not.toBe("sent");
    expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
  });

  it("takes a screen with no box for no answer while it waits", async () => {
    // a dialog Claude's own record does not name yet
    during("paste", [REDRAW, DIALOG]);
    expect(await send()).toBe("agent_blocked");
    expect(writes).toEqual([]);
  });

  it.each(["paste", "Enter"] as const)("writes nothing more when a person types in the browser's terminal during the wait before the %s", async (at) => {
    during(at, [() => { inputLedger.record(PANE, typingOf("browser")); return at === "paste" ? REDRAW : HALF; }, at === "paste" ? EMPTY : PASTED]);
    expect(await send()).not.toBe("sent");
    expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
  });

  it("pastes nothing over words a person typed during the wait, also once they are gone again", async () => {
    during("paste", [REDRAW, drawn("❯ wait, first"), EMPTY]);
    expect(await send()).toBe("agent_blocked");
    expect(writes).toEqual([]);
  });

  it("pastes nothing after Claude's own suggestion once a person took it over with Tab, though its words are the same", async () => {
    // the first look falls between the two colours
    during("paste", [REDRAW, TAKEN, EMPTY]);
    expect(await send()).toBe("agent_blocked");
    expect(writes).toEqual([]);
  });

  it("never presses Enter on words a person added to the paste during the wait", async () => {
    during("Enter", [HALF, drawn(`❯ ${FIRST_ROW}\n  says, not yet`)]);
    expect(await send()).toBe("submit_partial");
    expect(writes).toEqual(["paste"]);
  });

  // the box changes between the plain reads of one look
  it.each([
    ["the paste", [FOLDED, FOLDED, drawn("❯ ")]],
    ["other words", [drawn("❯ my own")]],
    ["other words, seen by the look's first read alone", [drawn("❯ my own"), OTHER_PASTE]],
    ["Claude's own suggestion, taken over with Tab", [TAKEN]],
    ["Claude's own suggestion, taken over with Tab and gone before the look's last read", [TAKEN, TAKEN, OTHER_PASTE]],
  ] as const)("never presses Enter on a folded paste that took the place of %s, though its line count is the same", async (_what, screens) => {
    during("Enter", [inTurn(...screens), OTHER_PASTE]);
    expect(await send(LONG)).toBe("submit_partial");
    expect(writes).toEqual(["paste"]);
  });

  it("never presses Enter on a folded paste that took the place of other words while the view was scrolled up", async () => {
    scroll = SCROLLED;
    during("Enter", [inTurn(EMPTY, drawn("❯ my own"), OTHER_PASTE), OTHER_PASTE]);
    expect(await send(LONG)).toBe("submit_partial");
    expect(writes).toEqual(["paste"]);
  });

  it.each(["paste", "Enter"] as const)("ends the wait before the %s when the sender may no longer send", async (at) => {
    let gone = false;
    const looks = during(at, [() => { gone = true; return at === "paste" ? REDRAW : HALF; }, at === "paste" ? EMPTY : PASTED]);
    const sent = await send(TEXT, { authorize: () => { if (gone) throw new HerdrError("cancelled", "The device lost its access."); } });
    expect(sent).toBe(at === "paste" ? "cancelled" : "submit_partial");
    expect(looks.taken()).toBe(1);
    expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
  });

  it.each(["paste", "Enter"] as const)("ends the wait before the %s when the runtime behind the pane is another", async (at) => {
    let runtime = "one";
    // after the look asked for its target, and before it ends
    const { plain, ansi } = at === "paste" ? REDRAW : HALF;
    const looks = during(at, [{ get plain() { runtime = "two"; return plain; }, ansi }, at === "paste" ? EMPTY : PASTED]);
    expect(await send(TEXT, { runtime: () => runtime })).toBe(at === "paste" ? "pending_target_changed" : "submit_partial");
    expect(looks.taken()).toBe(1);
    expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
  });

  it.each(["paste", "Enter"] as const)("writes nothing more when Claude moves to another conversation during the wait before the %s", async (at) => {
    during(at, [() => { record("idle", { sessionId: crypto.randomUUID() }); return at === "paste" ? REDRAW : HALF; }, at === "paste" ? EMPTY : PASTED]);
    expect(await send()).toBe(at === "paste" ? "pending_target_changed" : "submit_partial");
    expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
  });

  it("asks the writer's own target check again after the redraw, not only the screen", async () => {
    const asked: number[] = [];
    const targetGuard = { confirm: async () => { if (writes.length === 0) asked.push(looks.taken()); return true; } };
    // the check looks twice, then asks the writer's own, then looks again: there it meets the redraw
    const looks = during("paste", [EMPTY, EMPTY, REDRAW, EMPTY]);
    expect(await send(TEXT, { writer: { ...ovisWriter("composer"), targetGuard } as Writer })).toBe("sent");
    // both of the check's looks and the writer's own once more, before the look that decides
    expect(asked.slice(0, 2)).toEqual([2, 5]);
    expect(writes).toEqual(["paste", "Enter"]);
  });

  /**
   * `opened` from the write's first look until the send waits for another, and then the screen that would take the write:
   * a send that polls what stands there goes through.
   */
  const sendUnder = (at: "paste" | "Enter", opened: Screen, waitingFor?: string): Promise<string> => {
    let waited = false;
    let named = false;
    const looks = during(at, [() => {
      if (waitingFor && named === waited) {
        named = !waited;
        record(named ? "waiting" : "idle", named ? { waitingFor } : {});
      }
      return waited ? at === "paste" ? EMPTY : PASTED : opened;
    }]);
    return send(TEXT, { authorize: () => { waited ||= looks.taken() > 0; } });
  };

  // neither needs its colours to be known for somebody's, and here they never match
  describe.each([["in a view scrolled up", SCROLLED], ["", undefined]])("with colours that cannot be checked %s", (_where, at) => {
    beforeEach(() => { scroll = at; });
    const unmatched = ({ plain }: Screen): Screen => ({ plain, ansi: `● a row that wraps\n${plain}` });

    it.each([
      ["a card", CARD], ["somebody's command", COMMAND], ["somebody's draft taller than the pane", TALL],
      ["somebody's folded paste", OTHER_PASTE], ["somebody's picture", drawn("❯ [Image #1]")],
    ])("pastes nothing at %s, and does not wait for it to go", async (_what, opened) => {
      expect(await sendUnder("paste", unmatched(opened))).toBe("agent_blocked");
      expect(writes).toEqual([]);
    });

    it.each([["a card", CARD], ["somebody's command", COMMAND], ["somebody's draft taller than the pane", TALL]])("leaves the paste without Enter at %s, and does not wait for it to go", async (_what, opened) => {
      expect(await sendUnder("Enter", unmatched(opened))).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });
  });

  // one look reads the screen three times or more: what a single read shows is seen
  describe.each(IN_PLACE)("with %s in one read of a look", (_what, opened, waitingFor) => {
    it.each([["first", [opened, EMPTY]], ["last", [EMPTY, EMPTY, opened]]] as const)("pastes nothing when it is the %s read", async (_read, screens) => {
      expect(await sendUnder("paste", inTurn(...screens), waitingFor)).not.toBe("sent");
      expect(writes).toEqual([]);
    });

    it.each([["first", [opened, PASTED]], ["last", [PASTED, PASTED, opened]]] as const)("leaves the paste without Enter when it is the %s read", async (_read, screens) => {
      expect(await sendUnder("Enter", inTurn(...screens), waitingFor)).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });
  });

  // herdr-core can leave a Claude at rest without a status: the box on the screen is then all a send goes by
  describe.skipIf(name !== "herdr-core")("with no status", () => {
    beforeEach(() => { status = "unknown"; });

    describe.each(IN_PLACE)("and %s in the place of the box", (_what, opened, waitingFor) => {
      it("pastes nothing, and does not wait for it to close", async () => {
        expect(await sendUnder("paste", opened, waitingFor)).toBe("agent_not_ready");
        expect(writes).toEqual([]);
      });

      it("leaves the paste without Enter, and does not wait for it to close", async () => {
        expect(await sendUnder("Enter", opened, waitingFor)).toBe("submit_partial");
        expect(writes).toEqual(["paste"]);
      });
    });

    it("names Claude's input, not its start, when a person's words are behind its prompt", async () => {
      during("paste", [REDRAW, drawn("❯ wait, first")]);
      expect(await send()).toBe("agent_blocked");
      expect(writes).toEqual([]);
    });

    it.each([["no box", NO_BOX], ["an empty frame", drawn("")], ["the colours of the frame before", REDRAW]])("sends once a redraw that shows %s is over", async (_what, redraw) => {
      during("paste", [lasting(75, redraw, EMPTY)]);
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("says Claude is not ready when no box comes back for a second before the paste", async () => {
      const looks = during("paste", [NO_BOX]);
      const since = performance.now();
      expect(await send()).toBe("agent_not_ready");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(looks.taken()).toBeGreaterThan(2);
      expect(writes).toEqual([]);
    });
  });
});
