import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as herdr from "../herdr/client.ts";
import { inputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { createSubmitText } from "./composer.ts";
import { queueBoxCut, queueBoxEnds, queueBoxKeeps } from "./native-queue.ts";
import { WindowsCodex } from "./windows-codex.fake.ts";

afterEach(() => mock.restore());

const recorded = (name: string): string => readFileSync(join(import.meta.dir, "../fixtures", name), "utf8");

/** One of the screens with a Side Chat, by its name there. */
const sideChat = (name: string): string => recorded("codex-side-chat-windows.txt").split(/^## /m).find((section) => section.startsWith(`${name}\n`))!.slice(name.length + 1).trimEnd();

const SHORT = "hello codex", LONG = "one line of some length ".repeat(16).trim();
const BOXES = recorded("codex-boxes-windows-80.txt"), TALL = BOXES.slice(BOXES.indexOf("## rows60\n"), BOXES.indexOf("\n## rows60, sent"));
const CARD = "  Would you like to run the following command?\n\n  $ dir\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n  Press enter to confirm or esc to cancel";

/** `speed`: how much faster the clock of the waits runs, for the ones that go to their end. */
function setup({ platform = "win32", agent = "codex", keyMs = 1, speed = 1, draft = "", farFolder }: { platform?: NodeJS.Platform; agent?: string | null; keyMs?: number; speed?: number; draft?: string; farFolder?: string } = {}) {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  const clock = performance.now.bind(performance), start = clock();
  spyOn(performance, "now").mockImplementation(() => start + (clock() - start) * speed);
  const codex = new WindowsCodex(keyMs, clock);
  codex.text = draft;
  const pane = { pane_id: "w:p1", terminal_id: "t", agent, agent_status: agent ? "idle" : "unknown", cwd: farFolder ?? "/tmp" };
  const reads = { count: 0, fail: false }, writes: string[] = [];
  const hooks: { read?: () => void; pasted?: () => void } = {};
  spyOn(herdr, "paneGet").mockImplementation(async () => pane as Awaited<ReturnType<typeof herdr.paneGet>>);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => (farFolder === undefined ? { pane_id: "w:p1", shell_pid: 41000, foreground_processes: agent ? [{ pid: 41001, name: agent, argv: [agent] }] : [{ pid: 41000, name: "pwsh", argv: ["pwsh"] }] }
    : { pane_id: "w:p1", other_machine: true, shell_pid: null, foreground_processes: [] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  const far = { front: { pid: 38700, name: "codex.exe" } };
  spyOn(herdr, "paneFarProcesses").mockImplementation(async () => ({ pane_id: "w:p1", shell_pid: 84780, foreground_processes: [far.front] }) as Awaited<ReturnType<typeof herdr.paneFarProcesses>>);
  // the server for another machine runs in a process of its own that these name it to
  const named = farFolder === undefined ? {} : { OVIS_HC_MACHINE: "lab", OVIS_HC_MACHINE_ID: "lab-id" };
  Object.assign(process.env, named);
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    reads.count++;
    if (reads.fail) throw new herdr.HerdrError("timeout", "herdr pane.read timed out");
    const text = codex.screen();
    hooks.read?.();
    return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
  });
  const mayWrite = async (guard?: () => boolean, confirm?: () => Promise<boolean>) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "the write was called off");
  };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
    await mayWrite(guard, confirm);
    writes.push("text");
    codex.paste(text);
    hooks.pasted?.();
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
    await mayWrite(guard, confirm);
    for (const key of keys) codex.key(key);
  });
  // the runtime's own way for a long line: its paste, a fixed pause and its Enter (300 ms on Herdr 1)
  spyOn(herdr, "agentPrompt").mockImplementation(async (_pane, text, _socket, guard) => {
    await mayWrite(guard);
    writes.push("prompt");
    codex.paste(text);
    codex.key("Enter", clock() + 300);
  });
  const submit = createSubmitText({
    options: { submitDelayMs: 120 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => true,
    SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 120,
  });
  const type = (text: string, authorize?: () => void) => submit("w:p1", text, text.replaceAll("\n", "\r"), Date.now(), true, authorize).then(() => "ok", (error: { code?: string }) => error.code);
  return { codex, far, reads, writes, hooks, type, [Symbol.dispose]: () => { Object.defineProperty(process, "platform", real); for (const name of Object.keys(named)) delete process.env[name]; } };
}

describe("a line of the terminal's own input line, to Codex on Windows", () => {
  it.each([["a short line", SHORT, ""], ["a long line", LONG, ""], ["a short line behind a draft", SHORT, "a draft, "], ["a long line behind a draft", LONG, "a draft, "], ["a line the draft already ends with", "again", "again"], ["a shell command", "!dir", ""], ["a line with words of a Side Chat", "Explain │ Ask a follow-up question", ""],
    // in the box each looks like a row of a list
    ["a line with a number", "1. do this", ""], ["a long line with one", `1. ${LONG}`, ""], ["a line with another mark", "2) do this", ""], ["a line with a number behind a draft", "1. do this", "a draft, "]])(
    "gets its one Enter once the box ends with it (%s)", async (_, line, draft) => {
      using rig = setup({ keyMs: 4, draft });
      expect(await rig.type(line)).toBe("ok");
      expect(rig.codex.sent).toEqual([draft + line]);
      expect(rig.codex.keys).toEqual(["Enter"]);
      // no way of the runtime's own, which presses its Enter after a fixed pause
      expect(rig.writes).toEqual(["text"]);
    });

  // it goes where the keyboard goes: both boxes may hold a draft, and one of them takes the keys
  it.each((["main", "side"] as const).flatMap((front) => [["herdr-core", false], ["Herdr 1", true]].flatMap(([runtime, framed]) => [SHORT, LONG, "1. do this"].map((line) => [front, runtime as string, line, framed as boolean] as const))))(
    "gets its one Enter with a Side Chat open, in the box that takes the keys (%s, %s, %j)", async (front, _, line, framed) => {
      for (const [mine, other] of [["", ""], ["a draft, ", "another one"]] as const) {
        using rig = setup({ keyMs: 2, draft: front === "main" ? mine : other });
        rig.codex.framed = framed;
        const side = rig.codex.openSide(front === "side", front === "main" ? other : mine), [takes, stays] = front === "main" ? [rig.codex, side] : [side, rig.codex];
        expect(await rig.type(line)).toBe("ok");
        expect([takes.sent, takes.keys, stays.text, stays.keys]).toEqual([[mine + line], ["Enter"], other, []]);
        mock.restore();
      }
    });

  it("gets no Enter once the keys go to the other of two boxes", async () => {
    for (const front of ["main", "side"] as const) {
      using rig = setup({ speed: 8 });
      const side = rig.codex.openSide(front === "side", "a side draft");
      rig.hooks.pasted = () => { rig.codex.sideInFront = front === "main"; };
      expect(await rig.type(SHORT)).toBe("pasted_not_sent");
      expect([rig.codex.keys, side.keys]).toEqual([[], []]);
      mock.restore();
    }
  });

  it("is not called sent while the Side Chat's box still holds it, and is once the Enter closed that", async () => {
    using rig = setup({ speed: 8 });
    const side = rig.codex.openSide();
    side.swallows = true;
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(side.keys).toEqual(["Enter"]);
    mock.restore();
    using closed = setup({ speed: 8 });
    const press = closed.codex.key.bind(closed.codex);
    closed.codex.openSide();
    closed.codex.key = (name) => { press(name); closed.codex.side = null; };
    expect(await closed.type("/quit")).toBe("ok");
  });

  const steps = (from: number, to: number, mark: string) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}${mark} step`).join("\n");
  it.each([
    ["with which the box has a quoted list", "› 1. Yes", "look at this\n"], ["behind a quoted list", " what is this", "look at this\n› 1. Yes"], ["behind a numbered draft", " and that", "1) do this"],
    ["with which a full box starts with a number", "\n14) step", `Please do:\n${steps(1, 13, ")")}`], ["with which it starts like a list", "\n14. step", `Please do:\n${steps(1, 13, ".")}`],
    ["with a number behind a draft that fills the box", "\n31. step", `Please do:\n${steps(1, 30, ".").replaceAll(/^17\. /gmu, "")}`],
  ])("gets its one Enter also %s", async (_, line, draft) => {
    using rig = setup({ speed: 8, draft });
    Object.assign(rig.codex, { room: 14, title: "a form that a second\n  enter submits twice" });
    expect(await rig.type(line)).toBe("ok");
    expect(rig.codex.sent).toEqual([draft + line]);
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("gets no Enter while the box ends with something else, and stays there with what stood before it", async () => {
    using rig = setup({ speed: 60, draft: "a draft, " });
    rig.codex.typed = " and a word somebody typed in Codex itself";
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
    expect(rig.codex.text).toBe(`a draft, ${SHORT}`);
  });

  it.each([["alone", "", SHORT], ["with more typed after it", " and more", SHORT], ["alone, with a number", "", "1. do this"], ["with a number and more typed after it", " and more", "1. do this"]])("is not called sent while the box still holds it after the one Enter (%s)", async (_, more, line) => {
    using rig = setup({ speed: 8, draft: line === SHORT ? "a draft, " : "" });
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.typed = more; };
    expect(await rig.type(line)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is not called sent while the box still holds it with more behind it, also where the hint of the empty box was a new one", async () => {
    using rig = setup({ speed: 8 });
    rig.codex.hint = HINT;
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.typed = " and more"; };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  const HINT = "Explain this codebase";
  it.each([["fix ", "e", HINT], ["fix ", "code", HINT], ["", "E", HINT], ["", "a", "Find and fix a bug"]])("is sent though the hint of the empty box has its letters (%s%s)", async (draft, line, next) => {
    using rig = setup({ speed: 8, draft });
    rig.codex.hint = HINT;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.hint = next; };
    expect(await rig.type(line)).toBe("ok");
    expect(rig.codex.sent).toEqual([draft + line]);
  });

  // where Codex's box is full, each row more puts one out of sight over it
  it.each([["a number", "1. step"], ["nothing", ""]])("is not called sent while a full box still holds it, though the first row to be seen has %s", async (_, first) => {
    using rig = setup({ speed: 8 });
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.over = TALL.replace("› row 47", `› ${first.padEnd(6)}`); };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is sent when a question of Codex that has its word comes up in the place of the box after the Enter", async () => {
    using rig = setup({ speed: 8 });
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.over = CARD; };
    expect(await rig.type("proceed")).toBe("ok");
    expect(rig.codex.sent).toEqual(["proceed"]);
  });

  it("gets no Enter when somebody writes into the pane right behind it, before the first look", async () => {
    using rig = setup();
    rig.hooks.pasted = () => { setTimeout(() => inputLedger.record("w:p1", ovisWriter("http")), 20); };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
  });

  it("ends its wait at once for a sender that lost its access, and answers why", async () => {
    using rig = setup();
    rig.codex.typed = " and a word somebody typed in Codex itself";
    const authorize = () => { if (rig.codex.text !== "") throw new herdr.HerdrError("device_revoked", "this device's access was revoked"); };
    const at = Date.now();
    expect(await rig.type(SHORT, authorize)).toBe("device_revoked");
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(rig.codex.keys).toEqual([]);
  });

  it.each((["linux", "win32"] as const).flatMap((platform) => [[platform, SHORT], [platform, LONG]] as const))("gets its Enter the same way on another Windows PC (from %s, %s)", async (platform, line) => {
    using rig = setup({ platform, farFolder: "C:\\work", keyMs: 4 });
    expect(await rig.type(line)).toBe("ok");
    expect(rig.codex.sent).toEqual([line]);
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it.each(["linux", "win32"] as const)("goes as before to a PC that is no Windows, and to the shell a Codex left behind (from %s)", async (platform) => {
    for (const [farFolder, front] of [["/home/p/work", { pid: 38700, name: "codex" }], ["C:\\work", { pid: 84780, name: "powershell.exe" }]] as const) {
      using rig = setup({ platform, farFolder });
      rig.far.front = front;
      expect(await rig.type(SHORT)).toBe("ok");
      expect(rig.codex.keys).toEqual(["Enter"]);
      expect(rig.reads.count).toBe(0);
      mock.restore();
    }
  });

  it.each([SHORT, "1. Yes, proceed", "2. No"])("gets no Enter when a card comes up over the box after it (%s)", async (line) => {
    using rig = setup();
    let shown = 0;
    // the first look that has the line ends the wait; the one right before the key has to see the card
    rig.hooks.read = () => { if (rig.codex.screen().includes(line) && ++shown === 1) rig.codex.over = CARD.replace("Press enter to confirm or esc to cancel", "y/n"); };
    expect(await rig.type(line)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
  });

  it("is unconfirmed when the box cannot be read after the Enter", async () => {
    using rig = setup({ speed: 8 });
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.reads.fail = true; };
    expect(await rig.type(SHORT)).toBe("timeout");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("gets no Enter from a sender that lost its access during the wait, and answers why", async () => {
    using rig = setup();
    const authorize = () => { if (rig.codex.text !== "") throw new herdr.HerdrError("device_revoked", "this device's access was revoked"); };
    expect(await rig.type(SHORT, authorize)).toBe("device_revoked");
    expect(rig.codex.keys).toEqual([]);
  });

  // the box is what it waits for: none of these has one, and their Enter comes after the fixed pause as it always did
  it.each([
    ["an answer to a question on Codex's screen", "1", CARD, "codex", 1],
    // Codex draws these under the last message, which starts with the mark of its box
    ["an answer to Codex's own question", "1", recorded("question-steps-codex-0.166.0-q1.txt"), "codex", 1],
    ["an answer to the next one", "2", recorded("question-steps-codex-0.166.0-q2.txt"), "codex", 1],
    ["an answer to one with no text of the agent over it", "1", recorded("codex-question-0.171.0.txt").replace(/^•.*\n/gmu, ""), "codex", 1],
    ["an answer to an approval beside a Side Chat", "1", sideChat("herdr-core, side with an approval"), "codex", 1],
    ["an answer to one in the main conversation, with a Side Chat open", "1", sideChat("Herdr 1, main with an approval"), "codex", 1],
    ["a line to the main conversation beside a Side Chat, while Codex shows its shortcuts", SHORT, sideChat("herdr-core, main").replace(/^ {2}← for agents[^│]*(?=│[^\n]*$)/mu, (foot) => "  ? / esc close".padEnd(foot.length)), "codex", 1],
    ["a line to a shell", SHORT, "PS C:\\work> ", null, 0],
    ["an Enter alone", "", null, "codex", 0],
  ] as const)("goes as before when it is %s", async (_, line, over, agent, reads) => {
    using rig = setup({ agent });
    rig.codex.over = over;
    const at = Date.now();
    expect(await rig.type(line)).toBe("ok");
    expect(Date.now() - at).toBeLessThan(1_000);
    expect(rig.codex.keys).toEqual(["Enter"]);
    expect(rig.reads.count).toBe(reads);
  });

  it.each(["linux", "darwin"] as const)("costs nothing on %s: no look at the pane, and a long line goes to the agent as its prompt", async (platform) => {
    using rig = setup({ platform });
    expect([await rig.type(SHORT), await rig.type(LONG)]).toEqual(["ok", "ok"]);
    expect(rig.writes).toEqual(["text", "prompt"]);
    expect(rig.reads.count).toBe(0);
    expect(herdr.paneGet).not.toHaveBeenCalled();
  });
});

describe("the box around the Enter of a line, on what Codex 0.179.0 drew on Windows", () => {
  const rule = "─".repeat(119), sign = "[Pasted Content 1200 chars]", line = "x".repeat(1200);
  const herdrCore = (box: string) => `• ok\n\n\n› ${box}\n\n  stub default · C:\\work · hello there\n${" ".repeat(74)}⚠ 2 warnings · f2 to view`;
  const herdr = (box: string) => `• ok\n\n${rule}\n› ${box}\n${rule}\n  stub default · C:\\work · hello there\n${" ".repeat(93)}⚠ 2 warnings · f2 to view`;
  it.each([["herdr-core", herdrCore], ["Herdr 1", herdr]] as const)("ends with a line behind a draft and with one of the same length twice, not with one in front of a text (%s)", (_, drawn) => {
    const ends = (before: string, after: string, sent = line) => queueBoxEnds("codex", drawn(before), drawn(after), sent);
    expect(ends("a draft,", `a draft, ${sign}`)).toBe(true);
    expect(ends(`a draft, ${sign}`, `a draft, ${sign}${sign} #2`)).toBe(true);
    // not drawn yet
    expect(ends(`a draft, ${sign}`, `a draft, ${sign}`)).toBe(false);
    expect(ends("a draft,", "a draft, [Pasted Content 1300 chars]")).toBe(false);
    // Codex puts an unknown command back into the box with the cursor in front of it
    expect(ends("/foo", "two rows/foo", "two rows")).toBe(false);
    // once it went, the status line under the box may still end with it
    expect(ends("Ask Codex to do anything", "Ask Codex to do anything", "hello there")).toBe(false);
  });

  it.each([["herdr-core", herdrCore], ["Herdr 1", herdr]] as const)("keeps a line while it starts with all it held at the Enter (%s)", (_, drawn) => {
    const keeps = (before: string, held: string, after: string) => queueBoxKeeps("codex", drawn(before), drawn(held), drawn(after));
    const hint = "Ask Codex to do anything", fresh = "Explain this codebase";
    for (const held of ["a draft, hello", `a draft, ${sign}`, "[Image #1]", "say hello, hello"]) {
      for (const before of [hint, fresh, "a draft,"]) {
        expect([held, `${held}\n  `, `${held} and more`].map((after) => keeps(before, held, after))).toEqual([true, true, true]);
        // sent: an empty box, or the next words somebody types into it
        expect([hint, fresh, "and more"].map((after) => keeps(before, held, after))).toEqual([false, false, false]);
      }
    }
    expect([keeps(fresh, "E", fresh), keeps("fix", "fix e", fresh)]).toEqual([false, false]);
  });

  describe("of a box taller than its room", () => {
    const end = TALL.lastIndexOf("row 60") + "row 60".length;
    const typed = (more: string) => TALL.slice(0, end) + more + TALL.slice(end);
    const rows = Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join("\n");

    it("sees no line in a draft that did not change, though it ends with the same words", () => {
      expect(queueBoxEnds("codex", TALL, TALL, "row 60")).toBe(false);
      expect(queueBoxEnds("codex", TALL, typed("row 60"), "row 60")).toBe(true);
      expect(queueBoxEnds("codex", typed("\n  [Pasted Content 1200 chars]"), typed("\n  [Pasted Content 1200 chars]"), line)).toBe(false);
    });

    it("holds a text for as long as it hides rows", () => {
      expect(queueBoxEnds("codex", herdrCore("Ask Codex to do anything"), TALL, rows)).toBe(true);
      expect([TALL, typed(" and more"), herdrCore("a draft"), herdr("Ask Codex to do anything"), BOXES.slice(BOXES.indexOf("## rows60, sent"), BOXES.indexOf("\n## image\n"))]
        .map((screen) => queueBoxCut("codex", screen))).toEqual([true, true, false, false, false]);
    });
  });
});
