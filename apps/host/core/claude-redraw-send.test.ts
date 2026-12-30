import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { claudePasteMatches, claudeTallScreen } from "../agents/claude/claude-input.ts";
import { foregroundChoice, forgetAbsentClaudePanes, selectedPane } from "../agents/claude/claude-selection.ts";
import type { HandOff } from "../herdr/channel.ts";
import { HerdrError } from "../herdr/client.ts";
import { serveWire } from "../herdr/wire.ts";
import * as served from "../runtime/capabilities.ts";
import { inputLedger, ovisWriter, typingOf, type Writer } from "../terminal/input-ledger.ts";
import { ClaudeRedraw, PASTE_DRAW_MS, REDRAW_POLL_MS } from "./claude-redraw.ts";
import { PASTE_VOUCHED_MS, PasteWatch } from "./paste-watch.ts";
import { claudeBox, claudeBoxHolds, claudeBoxWords } from "./claude-box.ts";
import { createSubmitText } from "./composer.ts";
import { attachedQueue } from "./pending.fake.ts";
import { chatSent, noteSubmitted } from "../panes/command-sends.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import recordedPastes from "../fixtures/claude-paste-rows.json";
import lowPanes from "../fixtures/claude-low-pane.json";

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

/** `stored`: the rows the terminal keeps, ending in the screen; as `ansi` where a test says nothing of them. */
interface Screen { plain: string; ansi: string; stored?: string }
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
/** `claude --ax-screen-reader`, which draws no box, in 2.1.354. */
const STATUS = "auto mode on (shift+tab to cycle)";
const reader = (...prompt: string[]): Screen => screenOf("[Screen Reader Mode: on via flag]", "Claude Code v2.1.354", STATUS, ...prompt);
/** Claude between two frames: its box is not drawn at all. */
const NO_BOX = screenOf("● Ready", "");
const REWIND = readFileSync(join(import.meta.dir, "../fixtures/claude-rewind-2.1.304-confirm-apple-restore-120.txt"), "utf8");
const CARD = screenOf(RULE, " Bash command", "   touch later", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel");
/** Words that need no colours to be known for somebody's. */
const COMMAND = drawn("! make install");
const TALL = screenOf("  more of the draft", "  its last line", RULE, FOOTER);
const OTHER_PASTE = drawn("❯ [Pasted text #2 +2 lines]", "❯ [Pasted text #2 +2 lines]", COLOURED);
/** What can stand in the place of Claude's input box and waits for a person: it ends a send at once, also after the paste. */
const WAITING: readonly (readonly [string, Screen, waitingFor: string | undefined])[] = [
  ["a dialog", DIALOG, "dialog open"],
  // named even when there is nothing: Bun hands a row shorter than its test's parameters a `done` to wait for
  ["a card", CARD, undefined],
  ["the rewind list", { plain: REWIND, ansi: REWIND }, undefined],
  ["a masked prompt", screenOf("● Running make install", "", "[sudo] password for dev:"), undefined],
];
/** A person's own words there: they end a send before its paste, and after it for as long as they stay. */
const WORDS: typeof WAITING = [
  ["somebody's command", COMMAND, undefined],
  ["somebody's draft taller than the pane", TALL, undefined],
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

/** A pause takes no time here, but the clock counts it: a Claude that never draws the paste is waited for PASTE_DRAW_MS. */
function hurried(): Disposable {
  const now = performance.now.bind(performance);
  let ahead = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => now() + ahead);
  const pauses = spyOn(Bun, "sleep").mockImplementation(async (ms) => { ahead += Number(ms); });
  return { [Symbol.dispose]() { pauses.mockRestore(); clock.mockRestore(); } };
}

let root: string;
let claude: ReturnType<typeof Bun.spawn>;
let socketBefore: string | undefined;
/** What the pane shows now; asked anew on each read. */
let shown: () => Screen;
/** Runs as each call comes, before it is answered. */
let onCall: (method: string, params: Record<string, unknown>) => void;
let writes: string[];
/** How often the rows above the screen were read between the paste and the Enter, and its colours, which each look reads once. */
let reads: { stored: number; coloured: number };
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
  if (method === "pane.read") {
    const now = shown();
    if (writes.length === 1 && params["source"] === "recent") reads.stored++;
    if (writes.length === 1 && params["source"] === "visible") reads.coloured++;
    return { read: { text: params["source"] === "recent" && now.stored !== undefined ? now.stored : params["format"] === "ansi" ? now.ansi : now.plain } };
  }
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
    reads = { stored: 0, coloured: 0 };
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

  const send = async (text = TEXT, { writer, authorize, runtime, verified, attachments = new Map() }: { writer?: Writer; authorize?: () => void; runtime?: () => string; verified?: PendingIdentity; attachments?: Map<string, { cols: number; rows: number }> } = {}): Promise<string> => {
    const submit = createSubmitText({
      ...(runtime && { currentLifetime: runtime }),
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments, terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
    });
    const target = runtime && sessionBinding(await selectedPane(PANE), runtime());
    return submit(PANE, text, text.replaceAll("\n", "\r"), Date.now(), false, authorize, {
      agentOnly: true, ...(verified && { verified }), ...(writer && { writer }), ...(target && { expectedTarget: target }),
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

  describe("to a working Claude right after another message", () => {
    const FIRST = "Run the tests again";
    const LEFT = drawn(`❯ ${FIRST}`, `❯ ${FIRST}`, COLOURED);
    beforeEach(() => { status = "working"; });
    afterEach(() => { chatSent.delete(PANE); });

    it.each([["as it was typed", FIRST, LEFT], ["folded", LONG, FOLDED]])("waits until Claude took the first out of its box, %s", async (_how, first, left) => {
      noteSubmitted(PANE, first);
      const box = lasting(200, left, BARE);
      shown = () => writes.length > 0 ? PASTED : box();
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    // Claude's own grey words under a message it holds for its next turn
    it("looks again when the first left between the two reads", async () => {
      noteSubmitted(PANE, FIRST);
      const queued = drawn("❯ Press up to edit queued messages", "❯ \u001b[2mPress up to edit queued messages\u001b[0m");
      const box = lasting(75, { plain: queued.plain, ansi: LEFT.ansi }, queued);
      shown = () => writes.length > 0 ? PASTED : box();
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("refuses when the first stays in the box", async () => {
      using _clock = hurried();
      noteSubmitted(PANE, FIRST);
      shown = () => LEFT;
      const since = performance.now();
      expect(await send()).toBe("input_draft");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(writes).toEqual([]);
    });

    it.each([
      ["somebody's draft", drawn("❯ my own words", "❯ my own words", COLOURED)],
      ["the first with more typed behind it", drawn(`❯ ${FIRST}, please`, `❯ ${FIRST}, please`, COLOURED)],
      ["somebody's folded paste", FOLDED],
    ])("refuses %s at once", async (_what, box) => {
      using _clock = hurried();
      noteSubmitted(PANE, FIRST);
      shown = () => box;
      const since = performance.now();
      expect(await send()).toBe("input_draft");
      expect(performance.now() - since).toBeLessThan(900);
      expect(writes).toEqual([]);
    });

    it("refuses at once what somebody types while it waits", async () => {
      noteSubmitted(PANE, FIRST);
      const box = lasting(100, LEFT, drawn("❯ my own words", "❯ my own words", COLOURED));
      shown = box;
      expect(await send()).toBe("input_draft");
      expect(writes).toEqual([]);
    });

    it("stops waiting once the sender may no longer send", async () => {
      noteSubmitted(PANE, FIRST);
      shown = () => LEFT;
      let coloured = 0;
      onCall = (method, params) => { if (method === "pane.read" && params["format"] === "ansi") coloured++; };
      const authorize = () => { if (coloured > 1) throw new HerdrError("unauthorized", "signed out"); };
      expect(await send(TEXT, { authorize })).toBe("unauthorized");
      expect(coloured).toBeLessThan(5);
      expect(writes).toEqual([]);
    });
  });

  // v0.5.19 pressed Enter over the empty box at once, and Claude took both in order
  it.each<[string, Screen, () => Promise<string>]>([
    ["at once, over an empty box", BARE, () => send()], ["at once, over Claude's own tip", EMPTY, () => send()], ["queued, over an empty box", BARE, () => queue()],
  ])("sends a message that a slow Claude draws only after 1.4 seconds: %s", async (_how, undrawn, go) => {
    during("Enter", [lasting(1_400, undrawn, PASTED)]);
    expect(await go()).toBe("sent");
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
      using _clock = hurried();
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

  /** The queue holds the pane for a turn Claude began by itself, and what the page was told. */
  let held: boolean;
  let told: ServerMessage[];
  const queue = async (text = TEXT, hooks: Parameters<typeof attachedQueue>[2] = {}): Promise<string> => {
    held = false;
    const frames: ServerMessage[] = told = [];
    const pane = () => ({ pane_id: PANE, terminal_id: PANE, workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: status, cwd: root, focused: false, revision: 0 }) as HerdrPane;
    const { owner, delivery, settled } = attachedQueue(pane, (frame) => frames.push(frame), { paneId: PANE, deadline: 20_000, queueHeld: () => held, ...hooks });
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: PANE, text, payload: text, delivery: "queue" });
    await settled();
    const result = frames.find((frame) => frame.type === "submit-result");
    return result?.ok ? "sent" : String(result?.code);
  };

  it.each<[string, (text: string) => Promise<string>]>([["at once", (text) => send(text)], ["queued", (text) => queue(text)]])("types a message that starts with ! as words, not as Claude's shell mode: %s", async (_how, go) => {
    let typed: unknown;
    onCall = (method, params) => { if (method === "pane.send_text") typed = params["text"]; };
    // Claude's box after the paste: shell mode where the paste starts with `!`
    shown = () => writes.length === 0 ? EMPTY : String(typed).includes("~!") ? drawn("! important") : drawn("❯  !important", "❯  !important", COLOURED);
    expect(await go("!important")).toBe("sent");
    expect(typed).toBe("\u001b[200~ !important\u001b[201~");
    expect(writes).toEqual(["paste", "Enter"]);
  });

  // `claude --ax-screen-reader` draws no box: these are its screens in 2.1.354, on both runtimes
  describe("with a Claude that draws for a screen reader", () => {
    const REST = reader("$");
    beforeEach(() => { shown = () => REST; });
    /** The screens after the paste, from the first look on; the last stays. */
    const after = (...looks: (Screen | (() => Screen))[]): void => {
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
      using _clock = hurried();
      after(...looks);
      expect(await send(what.startsWith("another") ? LONG : TEXT)).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });

    it.each([
      ["above the message, with a `$` before it", ["$  their own words", `$ ${TEXT}`]],
      ["above it, set as the prompt sets them", ["$  their own words", `$  ${TEXT}`]],
      ["below it", [`$  ${TEXT}`, "$ make install"]],
    ])("leaves the paste without Enter when another terminal put words %s", async (_where, prompt) => {
      after(reader(...prompt));
      expect(await send()).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });

    // an Enter leaves its prompt on the screen, and Claude prints on behind it
    const OLD = ["$  the first oneClaude Code v2.1.354", "you: the first one", "claude: ok", "auto mode on (shift+tab to cycle)"];
    it.each([
      ["below an old one", OLD, [...OLD, `$  ${TEXT}`], "sent"],
      ["below an old one that left at the top", OLD, [...OLD.slice(1), `$  ${TEXT}`], "sent"],
      ["below one with the same message", [`$  ${TEXT}`, "claude: ok"], [`$  ${TEXT}`, "claude: ok", `$  ${TEXT}`], "sent"],
      ["below an old one and somebody's words", OLD, [...OLD, "$  their own words", `$  ${TEXT}`], "submit_partial"],
      ["behind somebody's words, below an old one", OLD, [...OLD, `$  their own words${TEXT}`], "submit_partial"],
    ])("reads the message in the live prompt, %s", async (_where, above, rows, result) => {
      shown = () => writes.length === 0 ? screenOf(...above, "$") : screenOf(...rows);
      expect(await send()).toBe(result);
      expect(writes).toEqual(result === "sent" ? ["paste", "Enter"] : ["paste"]);
    });

    // a screen just cleared: the runtime fills its read up with rows that had left at the top, and an old prompt can end it
    const ONE = ["$  one", "claude: ok"];
    const SAME = [`$  ${TEXT}`, "claude: ok", STATUS];
    it.each([
      ["the only one left", [...SAME, "$"], [`$  ${TEXT}`]],
      ["the only one left, under rows from further up", [...SAME, "$"], ["claude: before", STATUS, "claude: more", `$  ${TEXT}`]],
      ["the last of two with the same message", [...SAME, ...SAME, "$"], [...SAME, `$  ${TEXT}`]],
      ["between two others", [...ONE, ...SAME, ...ONE, "$"], [`$  ${TEXT}`]],
    ])("takes no old prompt with the same message for the live one: %s", async (_which, above, left) => {
      using _clock = hurried();
      after(screenOf(...left));
      const enter = shown;
      shown = () => writes.length === 0 ? screenOf(...above) : enter();
      expect(await send()).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
      writes = [];
      expect(await queue()).toBe("submit_changed");
      expect(writes).toEqual(["paste"]);
    });

    it("presses Enter once the live prompt is back below it", async () => {
      during("Enter", [lasting(200, screenOf(`$  ${TEXT}`), screenOf(...SAME, `$  ${TEXT}`))]);
      const enter = shown;
      shown = () => writes.length === 0 ? screenOf(...SAME, "$") : enter();
      const since = performance.now();
      expect(await send()).toBe("sent");
      expect(performance.now() - since).toBeGreaterThan(200);
      expect(writes).toEqual(["paste", "Enter"]);
    });

    // after /clear herdr-core still shows the old one, above a new conversation
    const WRAPPED = [`$  ${FIRST_ROW}`, "says"];
    it.each([
      ["and it goes", ["says", "claude: ok", STATUS], "sent"],
      ["but not under other rows", ["claude: before", "claude: ok", STATUS], "submit_partial"],
      ["but not with fewer rows than before", ["claude: ok", STATUS], "submit_partial"],
    ])("takes the same message for a new one when its rows pushed the old one out at the top, %s", async (_what, kept, result) => {
      using _clock = hurried();
      shown = () => writes.length === 0 ? screenOf(...WRAPPED, "claude: ok", STATUS, "$") : screenOf(...kept, ...WRAPPED);
      expect(await send()).toBe(result);
      expect(writes).toEqual(result === "sent" ? ["paste", "Enter"] : ["paste"]);
    });

    // no rule marks where that prompt is, so what the screen alone does not say comes from Claude's own record
    it.each([["paste", []], ["Enter", ["paste"]]] as const)("writes nothing more while Claude's record names a dialog, before the %s", async (at, written) => {
      after(() => { record("waiting", { waitingFor: "dialog open" }); return reader(`$  ${TEXT}`); });
      if (at === "paste") record("waiting", { waitingFor: "dialog open" });
      expect(await send()).not.toBe("sent");
      expect(writes).toEqual([...written]);
    });

    it("goes by the live screen in a view scrolled up", async () => {
      scroll = SCROLLED;
      after(REST, reader(`$  ${TEXT}`));
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("takes a folded message only from the live prompt", async () => {
      shown = () => writes.length === 0 ? screenOf(...OLD, "$") : screenOf(...OLD, "$  their own words", "$  [Pasted text #1 +2 lines]");
      expect(await send(LONG)).toBe("submit_partial");
      shown = () => writes.length === 0 ? screenOf(...OLD, "$") : screenOf(...OLD, "$  [Pasted text #1 +2 lines]");
      writes.length = 0;
      expect(await send(LONG)).toBe("sent");
    });

    it("takes no row that Claude printed above its prompt for the prompt", async () => {
      shown = () => reader("claude: run this:", "$ make install", "manual mode on", writes.length === 0 ? "$" : `$  ${TEXT}`);
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("leaves its paste without Enter behind words that stood there, which nothing tells from Claude's own", async () => {
      shown = () => reader(writes.length === 0 ? "$  my own" : `$  my own${TEXT}`);
      expect(await send()).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });
  });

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
      ["Enter", "claude-enter-refused", () => {
        during("Enter", [PASTED]);
        const looked = onCall, then = shown;
        let card = false;
        // comes up during the look itself: earlier, the queue's own checks see it
        onCall = (method, params) => { looked(method, params); card ||= writes.length === 1 && params["format"] === "ansi"; };
        shown = () => card ? CARD : then();
      }],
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

    it("stays without Enter when its box stays empty for five seconds", async () => {
      using _clock = hurried();
      during("Enter", [BARE]);
      const since = performance.now();
      expect(await queue()).toBe("submit_changed");
      expect(performance.now() - since).toBeGreaterThan(PASTE_DRAW_MS);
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
        using _clock = hurried();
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

  // Claude's classic display draws every row of its box, and in a low pane the first of them leave the screen: on a phone
  // with its keyboard open. What each read gave of a real one, on both runtimes
  describe("with a message whose first rows left a low pane at the top", () => {
    const recorded = (kind: string) => lowPanes.find((pane) => pane.runtime === name && pane.kind === kind)!;
    const { sent, before, after } = recorded("whole");
    beforeEach(() => { scroll = recorded("whole").scroll ?? undefined; });
    /** The pane before the paste, then `looks` in turn as `during` counts them, and the message drawn once the Enter went. */
    const low = (looks: readonly (Screen | (() => Screen))[], first: Screen = before) => {
      const taken = during("Enter", looks);
      const then = shown;
      shown = () => writes.length === 0 ? first : then();
      return taken;
    };
    /** `after` with its stored rows changed. */
    const stored = (change: (rows: string[]) => string[]): Screen => ({ ...after, stored: change(after.stored.split("\n")).join("\n") });
    const promptOf = (rows: string[]) => rows.findIndex((row) => row.startsWith("❯"));
    const withheld = async (result: string | Promise<string>) => {
      expect(await result).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    };

    describe.each(name === "herdr-core" ? ["idle", "unknown"] : ["idle"])("and the status %s", (now) => {
      beforeEach(() => { status = now; });

      it.each(["whole", "shrunk"])("presses Enter once the rows above the screen show the rest of it: %s", async (kind) => {
        const pane = recorded(kind);
        low([pane.after], pane.before);
        expect(await send(pane.sent)).toBe("sent");
        expect(writes).toEqual(["paste", "Enter"]);
      });
    });

    it("presses the Enter of a queued message too", async () => {
      low([after]);
      expect(await queue(sent)).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("reads the stored rows once a look, and only while the first rows are out of sight", async () => {
      low([after]);
      expect(await send(sent)).toBe("sent");
      expect(reads.stored).toBeGreaterThan(0);
      expect(reads.stored).toBe(reads.coloured);
      for (const [box, result] of [[PASTED, "sent"], [TALL, "submit_partial"]] as const) {
        reads = { stored: 0, coloured: 0 };
        writes.length = 0;
        during("Enter", [box]);
        expect(await send()).toBe(result);
        expect(reads.stored).toBe(0);
        expect(reads.coloured).toBeGreaterThan(0);
      }
    });

    it("presses Enter too when only the box's top line left the screen", async () => {
      const rows = after.stored.split("\n").map((row) => row.trimEnd());
      const plain = rows.slice(promptOf(rows)).join("\n");
      low([{ ...after, plain, ansi: plain }]);
      expect(await send(sent)).toBe("sent");
      expect(reads.stored).toBeGreaterThan(0);
    });

    // only the Enter right after our own paste
    it.each([["the Enter after our paste", {}, true], ["Send it or Take it back", { withheld: true }, false], ["Send anyway", { over: "❯ a draft" }, false]] as const)("says whether the message is there for %s", (_what, more, holds) => {
      const redraw = new ClaudeRedraw();
      let handOffs = 0;
      const watch = new PasteWatch(() => handOffs);
      watch.start();
      redraw.untyped("❯");
      handOffs++;
      const tall = claudeTallScreen(after.plain, after.stored);
      redraw.shows(claudeBoxWords(tall!), true);
      expect(claudeBoxHolds(after.plain, after.ansi, { pasted: sent, watch, ...more }, redraw, tall)).toBe(holds);
    });

    // 1. the box was read as empty right before the paste
    it("leaves it without Enter when no box was on the screen before the paste", async () => {
      low([after], NO_BOX);
      await withheld(send(sent));
    });

    // 2. the screen shows the message's last rows down to the box's bottom line, and nothing that waits for a person
    it.each<[string, (rows: string[]) => string[]]>([
      ["a row that is not the box's", (rows) => ["● Ready", ...rows.slice(1)]],
      ["another word", (rows) => [rows[0]!.replace(/\w/, "X"), ...rows.slice(1)]],
      ["one more word at the end", (rows) => rows.map((row, at) => rows[at + 1]?.startsWith("──") ? `${row.trimEnd()} now` : row)],
      ["no bottom line", (rows) => rows.map((row) => row.startsWith("──") ? "" : row)],
    ])("leaves it without Enter while the screen shows %s", async (_what, change) => {
      using _clock = hurried();
      const plain = change(after.plain.split("\n")).join("\n");
      low([{ plain, ansi: plain, stored: after.stored.replace(after.plain.trimEnd(), plain.trimEnd()) }]);
      await withheld(send(sent));
    });

    it.each(WAITING)("leaves it without Enter at %s, though the rows above still show the box", async (_what, opened, waitingFor) => {
      low([() => { if (waitingFor) record("waiting", { waitingFor }); return { ...opened, stored: `${after.stored.trimEnd()}\n${opened.plain}` }; }, after]);
      await withheld(send(sent));
    });

    // Claude's record does not say yet that it waits, and the rows left of the card on the screen do not either
    it.each([
      ["a review of answers", "claude-ask-2.1.340-tabs-review-120.ansi", 11],
      ["a question", "claude-question-words-2.1.311-40.txt", 8],
    ] as const)("leaves it without Enter at %s whose first rows left the pane, though the message is the rows left", async (_what, name, height) => {
      const rows = Bun.stripANSI(readFileSync(join(import.meta.dir, "../fixtures", name), "utf8")).replace(/\r/g, "").trimEnd().split("\n");
      const left = rows.slice(-height), plain = left.join("\n");
      const message = left.slice(0, left.findLastIndex((row) => /^─{8,}/.test(row))).map((row) => row.replace(/^(❯ | {2})/, "")).join("\n").trimEnd();
      expect(claudeBox(plain, null, message)).not.toBe("waits");
      low([{ plain, ansi: plain, stored: rows.join("\n") }]);
      await withheld(send(message));
      expect(reads.stored).toBeGreaterThan(0);
    });

    it("leaves it without Enter while the colours are not the screen's", async () => {
      scroll = undefined;
      low([{ ...after, ansi: `● a row that wraps\n${after.plain}` }]);
      await withheld(send(sent));
    });

    // 3. with the rows above it, the whole box holds exactly the message
    it.each<[string, () => Screen, string]>([
      ["words in front of it", () => recorded("words before").after, recorded("words before").sent],
      ["another first letter", () => stored((rows) => rows.map((row, at) => at === promptOf(rows) ? row.replace(/^❯\s./, "❯ X") : row)), sent],
      ["a space less", () => stored((rows) => rows.map((row, at) => at === promptOf(rows) + 1 ? row.replace(/(\S) (?=\S)/, "$1") : row)), sent],
      ["a row missing", () => stored((rows) => rows.toSpliced(promptOf(rows) + 1, 1)), sent],
      ["a row more", () => stored((rows) => rows.toSpliced(promptOf(rows) + 1, 0, rows[promptOf(rows) + 1]!)), sent],
      ["no `❯`", () => stored((rows) => rows.map((row, at) => at === promptOf(rows) ? row.replace("❯", " ") : row)), sent],
      ["no top line", () => stored((rows) => rows.toSpliced(promptOf(rows) - 1, 1)), sent],
      ["nothing: the terminal keeps no rows", () => ({ ...after, stored: after.plain }), sent],
    ])("leaves it without Enter while the rows above show %s", async (_what, look, text) => {
      low([look()]);
      await withheld(send(text));
    });

    // 4. the stored rows end in the very screen
    it("looks again while Claude draws between the two reads, and leaves it without Enter when they never fit", async () => {
      const gap = stored((rows) => rows.slice(0, -4));
      const looks = low([gap, gap, after]);
      expect(await send(sent)).toBe("sent");
      expect(looks.taken()).toBeGreaterThan(3);
      writes.length = 0;
      low([gap]);
      await withheld(send(sent));
    });

    it("leaves it without Enter while the stored rows end in another screen, whatever stands above that", async () => {
      low([stored((rows) => rows.map((row, at) => rows[at + 1]?.startsWith("──") && at > promptOf(rows) ? `${row.trimEnd()} now` : row))]);
      await withheld(send(sent));
    });

    // 5. nothing else was typed through Ovis since the look at the empty box, which is at most two seconds old
    it("leaves it without Enter once somebody typed through Ovis, though every read shows the message", async () => {
      low([() => { inputLedger.record(PANE, typingOf("browser")); return after; }]);
      await withheld(send(sent));
    });

    it("leaves it without Enter two seconds after the look at the empty box", async () => {
      const now = Date.now.bind(Date);
      let late = 0;
      using _clock = spyOn(Date, "now").mockImplementation(() => now() + late);
      low([() => { late = PASTE_VOUCHED_MS; return after; }]);
      await withheld(send(sent));
    });

    it("leaves it without Enter after other words were seen in its place", async () => {
      low([drawn("❯ my own"), after]);
      await withheld(send(sent));
    });

    // typed outside Ovis, only the two seconds stand against it: no read tells of it
    it("does not see a letter changed above the screen after it was drawn", () => {
      const { sent: whole, after: edited } = recorded("hidden edit");
      expect(claudePasteMatches(claudeTallScreen(edited.plain, edited.stored)!, whole)).toBe(true);
    });

    describe.each(["at once", "queued"])("%s, in a pane that gets another size", (how) => {
      it.each([["before the stored rows are read", true], ["after they were read, until they are read anew", true], ["after the last look", false]])("%s", async (when, sends) => {
        const attachments = new Map([[PANE, { cols: 45, rows: 34 }]]);
        const shrink = () => { attachments.set(PANE, { cols: 45, rows: attachments.get(PANE)!.rows - 1 }); };
        let due = true;
        const once = () => { if (due) { due = false; shrink(); } };
        const looks = low([when.startsWith("before") ? () => { once(); return after; } : when.startsWith("after they")
          ? { get plain() { if (reads.stored > 0) once(); return after.plain; }, ansi: after.ansi, stored: after.stored } : after]);
        // the write's own guard asks this right before the key, after the last look
        const authorize = () => { if (when.endsWith("last look") && reads.stored > 0) shrink(); };
        if (how === "queued") expect(await queue(sent, { attachments, authorizeSocket: authorize })).toBe(sends ? "sent" : "submit_changed");
        else expect(await send(sent, { attachments, authorize })).toBe(sends ? "sent" : "submit_partial");
        expect(writes).toEqual(sends ? ["paste", "Enter"] : ["paste"]);
        expect(looks.taken()).toBeGreaterThan(when.startsWith("after they") ? 2 : 1);
      });
    });
  });

  it.each([
    ["a zero-width space, which Claude does not draw", "first\u200bmessage", "firstmessage", "sent"],
    ["a joined emoji, drawn as one", "a \u{1f468}\u200d\u{1f467} family", "a \u{1f468}\u200d\u{1f467} family", "sent"],
    ["a joined emoji, while the box shows its parts", "a \u{1f468}\u200d\u{1f467} family", "a \u{1f468}\u{1f467} family", "submit_partial"],
  ])("handles a message with %s", async (_what, text, box, result) => {
    during("Enter", [{ plain: drawn(`❯ ${box}`).plain, ansi: drawn("", `❯ ${box}`, COLOURED).ansi }]);
    expect(await send(text)).toBe(result);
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

  /**
   * Claude writes its record several times a turn: when the person sends, at the turn's edges, and the name it gives a
   * conversation about half a second after the first reply. `happens` as the nth look after it read the record reads the screen.
   */
  const whileLooking = (at: "paste" | "Enter", nth: number, happens: () => void) => {
    const settled = at === "paste" ? EMPTY : PASTED;
    let taken = 0;
    return during(at, [() => {
      let due = taken++ === nth;
      return { get plain() { if (due) { due = false; happens(); } return settled.plain; }, ansi: settled.ansi };
    }]);
  };
  const named = () => record("idle", { name: `named-${crypto.randomUUID()}`, nameSource: "auto" });

  describe.each(["paste", "Enter"] as const)("while Claude's record changes under the check before the %s", (at) => {
    it.each([["sent at once", () => send()], ["queued", () => queue()]])("sends a message %s when Claude only names the conversation, in whichever look", async (_how, submit) => {
      let looks = 0;
      for (let met = true; met; looks++) {
        met = false;
        writes.length = 0;
        whileLooking(at, looks, () => { met = true; named(); });
        expect([looks, await submit(), ...writes]).toEqual([looks, "sent", "paste", "Enter"]);
      }
      expect(looks).toBeGreaterThan(2);
    });

    it("gives up after a second in which the record never rests", async () => {
      const settled = at === "paste" ? EMPTY : PASTED;
      const looks = during(at, [() => { let due = true; return { get plain() { if (due) { due = false; named(); } return settled.plain; }, ansi: settled.ansi }; }]);
      const since = performance.now();
      expect(await send()).toBe(at === "paste" ? "pending_target_changed" : "submit_partial");
      expect(performance.now() - since).toBeGreaterThan(900);
      expect(performance.now() - since).toBeLessThan(5_000);
      expect(looks.taken()).toBeGreaterThan(2);
      expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
    });

    it.each([
      ["names another conversation", () => record("idle", { sessionId: crypto.randomUUID() })],
      ["is gone", () => rmSync(join(root, "claude", "sessions", `${claude.pid}.json`))],
      ["cannot be read", () => writeFileSync(join(root, "claude", "sessions", `${claude.pid}.json`), "{")],
      ["belongs to another process", () => record("idle", { procStart: "1" })],
    ])("writes nothing more once it %s", async (_what, happens) => {
      const looks = whileLooking(at, 0, happens);
      expect(await send()).toBe(at === "paste" ? "pending_target_changed" : "submit_partial");
      expect(looks.taken()).toBeLessThan(4);
      expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
    });

    it("writes nothing more once a dialog opens with it", async () => {
      let open = false;
      whileLooking(at, 0, () => { open = true; record("waiting", { waitingFor: "dialog open" }); });
      const settled = shown;
      shown = () => open ? DIALOG : settled();
      expect(await send()).not.toBe("sent");
      expect(writes).toEqual(at === "paste" ? [] : ["paste"]);
    });
  });

  it("says Claude is still starting when the pane had none as the message was checked", async () => {
    forgetAbsentClaudePanes([]);
    expect(await send(TEXT, { verified: { agent: null, terminalId: PANE, session: null } })).toBe("agent_not_ready");
    expect(writes).toEqual([]);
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

    it("leaves the paste without Enter at a card, and does not wait for it to go", async () => {
      expect(await sendUnder("Enter", unmatched(CARD))).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });

    it.each(WORDS)("presses Enter once %s is gone and the box shows the message", async (_what, opened) => {
      expect(await sendUnder("Enter", unmatched(opened))).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });
  });

  it.each(WORDS)("leaves the paste without Enter after a second when %s stays in its place", async (_what, opened) => {
    during("Enter", [opened]);
    const since = performance.now();
    expect(await send()).toBe("submit_partial");
    expect(performance.now() - since).toBeGreaterThan(900);
    expect(writes).toEqual(["paste"]);
  });

  it("never presses Enter on a folded paste after somebody's command stood there, though its line count is the same", async () => {
    during("Enter", [COMMAND, FOLDED]);
    expect(await send(LONG)).toBe("submit_partial");
    expect(writes).toEqual(["paste"]);
  });

  // one look reads the screen three times or more: what a single read shows is seen
  describe.each([...WAITING, ...WORDS])("with %s in one read of a look", (what, opened, waitingFor) => {
    it.each([["first", [opened, EMPTY]], ["last", [EMPTY, EMPTY, opened]]] as const)("pastes nothing when it is the %s read", async (_read, screens) => {
      expect(await sendUnder("paste", inTurn(...screens), waitingFor)).not.toBe("sent");
      expect(writes).toEqual([]);
    });

    it.each([["first", [opened, PASTED]], ["last", [PASTED, PASTED, opened]]] as const)("presses no Enter on a look whose %s read shows it", async (_read, screens) => {
      const passes = WORDS.some(([words]) => words === what);
      expect(await sendUnder("Enter", inTurn(...screens), waitingFor)).toBe(passes ? "sent" : "submit_partial");
      expect(writes).toEqual(passes ? ["paste", "Enter"] : ["paste"]);
    });
  });

  // herdr-core can leave a Claude at rest without a status: the box on the screen is then all a send goes by
  describe.skipIf(name !== "herdr-core")("with no status", () => {
    beforeEach(() => { status = "unknown"; });

    describe.each([...WAITING, ...WORDS])("and %s in the place of the box", (_what, opened, waitingFor) => {
      it("pastes nothing, and does not wait for it to close", async () => {
        expect(await sendUnder("paste", opened, waitingFor)).toBe("agent_not_ready");
        expect(writes).toEqual([]);
      });

    });

    it.each(WAITING)("leaves the paste without Enter at %s, and does not wait for it to close", async (_what, opened, waitingFor) => {
      expect(await sendUnder("Enter", opened, waitingFor)).toBe("submit_partial");
      expect(writes).toEqual(["paste"]);
    });

    it.each(WORDS)("presses Enter once %s is gone and the box shows the message", async (_what, opened) => {
      expect(await sendUnder("Enter", opened)).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    it("goes by the prompt of a Claude that draws for a screen reader, as it does by a box", async () => {
      during("Enter", [reader(`$  ${TEXT}`)]);
      const enter = shown;
      shown = () => writes.length === 0 ? reader("$") : enter();
      expect(await send()).toBe("sent");
      expect(writes).toEqual(["paste", "Enter"]);
    });

    // the queue goes by the runtime's status, whatever the screen shows
    it.each([["a box", EMPTY], ["the prompt of a Claude that draws for a screen reader", reader("$")]])("types no queued message into %s", async (_what, rest) => {
      shown = () => rest;
      expect(await queue()).toBe("agent_not_ready");
      expect(writes).toEqual([]);
    });

    it.each([
      ["somebody's words are behind that prompt", ["$  my own"]],
      ["only an old one is on the screen", ["$  the first one", "claude: still writing"]],
    ])("types nothing while %s", async (_what, rows) => {
      shown = () => reader(...rows);
      expect(await send()).toBe("agent_not_ready");
      expect(writes).toEqual([]);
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
