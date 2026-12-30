import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import * as herdr from "../herdr/client.ts";
import { boxOnScreen } from "../dialogs/own-box.ts";
import { noteCodexChat } from "../panes/codex-chat-shown.ts";
import * as codexServer from "../approvals/codex.ts";
import * as commandSends from "../panes/command-sends.ts";
import * as processStart from "../platform/process-start.ts";
import { createSubmitText } from "./composer.ts";
import type { Client } from "./connections.ts";
import { holdingCore } from "./holding-core.fake.ts";
import { type BoxLook, KEYED_POLL_MS, KeyedPaste, LEAVE_MS, SHOW_MAX_MS } from "./keyed-paste.ts";
import { boxShowsHint, queueBoxHolds, queueBoxShows } from "./native-queue.ts";
import { attachedFacts, attachedQueue } from "./pending.fake.ts";
import { HINT, WindowsCodex } from "./windows-codex.fake.ts";

afterEach(() => mock.restore());

// Codex 0.179.0 on Windows 11, 80 x 24 on herdr-core 0.1.23 (recorded 2026-12-22): each text below in its box, seconds
// after the paste, and the same pane after the Enter.
const TEXTS: Record<string, string> = {
  short: "hello from the queue",
  ml: "first line\nsecond line\n\n  indented fourth line\n- item\ttab",
  rows60: Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join("\n"),
  image: "C:\\ovqe\\work\\p.png",
  imagecap: "look at this\nC:\\ovqe\\work\\p.png",
  quote: "> quoted line\ncomment under it\n\n> another\nmore",
  slash: "/status",
  slasharg: "/review the last commit",
  bang: "!dir",
  mention: "see @p.png ",
  ko: `안녕하세요 큐에서 보낸 메시지입니다 ${"한글 단어 ".repeat(30)}끝`,
  long2: `a short first line\n${"alpha bravo charlie ".repeat(60)}end\nlast line`,
  wide: `${"alpha bravo charlie delta echo foxtrot golf ".repeat(30).slice(0, 900)}x`,
};
const recorded = Object.fromEntries(readFileSync(join(import.meta.dir, "../fixtures/codex-boxes-windows-80.txt"), "utf8").split(/^## /m).slice(1)
  .map((section) => [section.slice(0, section.indexOf("\n")), section.slice(section.indexOf("\n") + 1).trimEnd()]));
const RULE = "─".repeat(80);
/** Herdr 1 keeps Codex's own rule under the box, where herdr-core has a blank row. */
const ruled = (screen: string): string => {
  const rows = screen.split("\n"), under = rows.findLastIndex((row) => row === "");
  return rows.with(under, RULE).join("\n");
};

describe("Codex's box on Windows", () => {
  it.each(Object.keys(TEXTS))("holds our text, and no longer once a letter is typed after it or its Enter went (%s)", (name) => {
    const screen = recorded[name]!, sent = TEXTS[name]!;
    expect(queueBoxHolds("codex", screen, sent)).toBe(true);
    const rows = screen.split("\n"), top = rows.findLastIndex((row) => /^[›!] /.test(row));
    const under = rows.findLastIndex((row, i) => i > top && row === "");
    const last = (under < 0 ? rows.length : under) - 1;
    const typed = rows.with(last, `${rows[last]!}x`).join("\n");
    expect(queueBoxHolds("codex", typed, sent)).toBe(false);
    // still ours to wait for: with that letter it is no other message
    expect([queueBoxShows("codex", screen, sent), queueBoxShows("codex", typed, sent)]).toEqual(["ours", "more"]);
    for (const [label, after] of Object.entries(recorded)) if (label.endsWith(", sent")) expect([label, queueBoxShows("codex", after, sent)]).toEqual([label, "other"]);
  });

  it("is empty in a pane of any size, with colours or none, and is not with a draft (recorded)", () => {
    const panes = readFileSync(join(import.meta.dir, "../fixtures/codex-small-panes-windows.txt"), "utf8").split(/^## /m).slice(1);
    expect(panes).toHaveLength(21);
    for (const pane of panes) {
      const name = pane.slice(0, pane.indexOf("\n")), screen = pane.slice(pane.indexOf("\n") + 1).trimEnd();
      expect([name, boxOnScreen("codex")!.shown(screen), boxShowsHint("codex", screen)]).toEqual([name, true, name.startsWith("empty")]);
    }
  });

  it("is read over the rule Herdr 1 has under it", () => {
    for (const name of ["short", "ml", "image", "ko", "long2"]) expect([name, queueBoxHolds("codex", ruled(recorded[name]!), TEXTS[name]!)]).toEqual([name, true]);
    expect(queueBoxHolds("codex", ruled(recorded["short, sent"]!), TEXTS["short"]!)).toBe(false);
    // recorded there
    const long = "hello from the queue, long enough to be broken into more than one row of the box that Codex draws in this pane on Herdr 1 for Windows, end";
    const box = ["› hello from the queue, long enough to be broken into more than one row of the box that Codex draws in this pane on", "  Herdr 1 for Windows, end"];
    const rule = "─".repeat(119), status = ["  stub default · C:\\ovqe\\work · q1awtx", "                              ⚠ 2 warnings · f2 to view"];
    expect(queueBoxShows("codex", ["", rule, ...box, rule, ...status].join("\n"), long)).toBe("ours");
    expect(queueBoxShows("codex", ["", rule, "! dir", rule, ...status].join("\n"), "!dir")).toBe("ours");
  });

  it("holds nothing while only a part of our text has come, or another paste has its place", () => {
    const short = (box: string) => recorded["short"]!.replace(/› hello from the queue(?=\n\n {2}stub)/, box);
    expect(queueBoxHolds("codex", short("› hello from the queue"), TEXTS["short"]!)).toBe(true);
    for (const box of ["› hello from the", "› the queue", "› Ask Codex to do anything", "› hello from the queue\n  hello from the queue", "›"])
      expect([box, queueBoxHolds("codex", short(box), TEXTS["short"]!)]).toEqual([box, false]);
    // the hint of an empty box is no text of ours, though ours began like it
    expect(queueBoxShows("codex", short("› Ask"), "Ask")).toBe("ours");
    for (const sent of ["Ask", "A"]) expect(queueBoxShows("codex", short("› Ask Codex to do anything"), sent)).toBe("other");
    const long = TEXTS["long2"]!;
    expect(long).toHaveLength(1232);
    for (const count of [1231, 1233, 123]) expect(queueBoxHolds("codex", recorded["long2"]!.replace("Content 1232 chars", `Content ${count} chars`), long)).toBe(false);
    // the sign of a picture stands for a message that is its path alone
    expect(queueBoxHolds("codex", recorded["image"]!, TEXTS["imagecap"]!)).toBe(false);
    expect(queueBoxHolds("codex", recorded["image"]!, "C:\\ovqe\\work\\notes.md")).toBe(false);
  });

  // recorded 2026-12-22, after a paste and before its Enter
  it("is known by our text where that starts with a number, and by nothing else", () => {
    const steps = (count: number, gap = "\n") => Array.from({ length: count }, (_, i) => `${i + 1}. step`).join(gap);
    const texts: Record<string, string> = { one: "1. nshot do this", list: steps(3), blank: steps(2, "\n\n"), tall: `Please do:\n${steps(40)}` };
    const boxes = readFileSync(join(import.meta.dir, "../fixtures/codex-numbered-boxes-windows.txt"), "utf8").split(/^## /m).slice(1);
    expect(boxes).toHaveLength(6);
    for (const box of boxes) {
      const [label, screen] = [box.slice(0, box.indexOf("\n")), box.slice(box.indexOf("\n") + 1)], sent = texts[label.split(",")[0]!]!;
      const shown = (text?: string) => boxOnScreen("codex")!.shown(screen, text === undefined ? undefined : () => queueBoxHolds("codex", screen, text));
      expect([label, shown(sent), shown(), shown(`${sent} more`), shown("1. Yes, proceed")]).toEqual([label, true, false, false, false]);
    }
  });

  it("is not there under a card of Codex's own", () => {
    const card = "  Would you like to run the following command?\n\n  $ dir\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n  Press enter to confirm or esc to cancel";
    for (const name of ["short", "ml", "ko"]) expect(queueBoxHolds("codex", `${recorded[name]!}\n\n${card}`, TEXTS[name]!)).toBe(false);
  });
});

describe("the waits around its Enter", () => {
  /** `looks`: what the box shows, look by look; the last one stays. */
  const waits = (looks: BoxLook[], still: () => boolean = () => true) => {
    const seen = { looks: 0, ms: 0 };
    const paste = new KeyedPaste(async () => looks[Math.min(seen.looks++, looks.length - 1)]!, still, () => seen.ms, async (ms) => { seen.ms += ms; });
    return { paste, seen };
  };

  it("waits longer for a longer text, and not past the page's own limit", async () => {
    for (const [characters, limit] of [[6, 5_060], [400, 9_000], [100_000, SHOW_MAX_MS]] as const) {
      const { paste, seen } = waits(["other"]);
      expect(await paste.shown(characters)).toBe(false);
      expect(seen.ms).toBe(limit);
    }
  });

  it("goes on at the first look that has the whole text", async () => {
    const { paste, seen } = waits(["other", "unread", "other", "ours"]);
    expect(await paste.shown(6)).toBe(true);
    expect(seen).toEqual({ looks: 4, ms: 3 * KEYED_POLL_MS });
  });

  it("ends when the send may not go on, also during the look that has the text", async () => {
    let may = true;
    const during = new KeyedPaste(async () => { may = false; return "ours"; }, () => may, () => 0, async () => {});
    expect(await during.shown(6)).toBe(false);
    const { paste, seen } = waits(["ours"], () => false);
    expect(await paste.shown(6)).toBe(false);
    expect(seen.looks).toBe(0);
  });

  it("says that the text went only on two looks in a row", async () => {
    expect(await waits(["ours", "other", "ours", "other", "other"]).paste.left()).toBe("other");
    expect(await waits(["other", "unread", "other", "ours"]).paste.left()).toBe("ours");
    expect(await waits(["other", "more"]).paste.left()).toBe("more");
    const { paste, seen } = waits(["ours"]);
    expect(await paste.left()).toBe("ours");
    expect(seen.ms).toBe(LEAVE_MS);
    expect(await waits(["other", "unread"]).paste.left()).toBe("unread");
  });
});

/** What herdr-core 0.1.23 names in front of a terminal on another Windows PC (recorded 2026-12-22): Codex, and its shell once Codex is gone. */
const FAR_CODEX = { pid: 38700, name: "codex.exe", argv: ["C:\\Users\\p\\cx\\bin\\codex.exe"] };
const FAR_SHELL = { pid: 84780, name: "powershell.exe", argv: ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoExit", "-Command", "$global:__hc_prompt = $function:prompt"] };

describe("a message to Codex on Windows", () => {
  const LONG = "one message of some length ".repeat(8).trim();
  /** `speed`: how much faster the clock of the waits runs, for the ones that go to their end. */
  function setup({ platform = "win32", status = "idle", keyMs = 1, speed = 1, submitDelayMs = 120, farFolder, submitText }: { platform?: NodeJS.Platform; status?: "idle" | "working"; keyMs?: number; speed?: number; submitDelayMs?: number; farFolder?: string; submitText?: ReturnType<typeof createSubmitText> } = {}) {
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { configurable: true, value: platform });
    const clock = performance.now.bind(performance), start = clock();
    spyOn(performance, "now").mockImplementation(() => start + (clock() - start) * speed);
    const codex = new WindowsCodex(keyMs, () => clock());
    const reads = { limited: 0, fail: false }, typed = Promise.withResolvers<void>();
    const hooks: { read?: () => void } = {};
    spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => (farFolder === undefined ? { pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }] }
      : { pane_id: "p", other_machine: true, shell_pid: null, foreground_processes: [] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
    const far = { front: FAR_CODEX as { pid: number; name: string; argv: string[] } | undefined, asked: 0 };
    spyOn(herdr, "paneFarProcesses").mockImplementation(async () => {
      far.asked++;
      return { pane_id: "p", shell_pid: 84780, foreground_processes: far.front ? [far.front] : [] } as Awaited<ReturnType<typeof herdr.paneFarProcesses>>;
    });
    spyOn(herdr, "paneRead").mockImplementation(async (options) => {
      if (options.timeoutMs !== undefined) {
        reads.limited++;
        if (reads.fail) throw new herdr.HerdrError("timeout", "herdr pane.read timed out");
      }
      const text = options.format === "ansi" ? codex.view() : codex.screen();
      hooks.read?.();
      return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
    });
    // the client asks both right before the bytes
    const mayWrite = async (guard?: () => boolean, confirm?: () => Promise<boolean>) => {
      if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "the write was called off");
    };
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
      await mayWrite(guard, confirm);
      codex.paste(text.slice("\u001b[200~".length, -"\u001b[201~".length));
      typed.resolve();
    });
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
      await mayWrite(guard, confirm);
      for (const key of keys) codex.key(key);
    });
    const pane: { pane_id: string; terminal_id: string; agent: string; agent_status: "idle" | "working"; cwd?: string } = { pane_id: "p", terminal_id: "p", agent: "codex", agent_status: status, ...(farFolder === undefined ? {} : { cwd: farFolder }) };
    const frames: { type: string; id?: number }[] = [];
    const facts = attachedFacts();
    /** what went the way every other agent's immediate message goes */
    const prompted: string[] = [];
    const queue = attachedQueue(() => pane, (frame) => frames.push(frame as typeof frames[number]), { deadline: 20_000, options: { submitDelayMs }, facts,
      submitText: submitText ?? (async (_pane, text) => { prompted.push(text); return undefined; }) });
    const send = async (text = LONG, delivery: "queue" | "immediate" | "hold" = "queue", { page = queue.owner, id = 1, ...extra }: { page?: Client; id?: number; [field: string]: unknown } = {}) => {
      const at = clock();
      await queue.delivery.pendingFrames.submit(page, { type: "submit", id, pane_id: "p", text, payload: text.replaceAll("\n", "\r"), delivery, ...(status === "working" ? { agent_only: true, ...(delivery === "queue" ? { queue_agent: "codex" } : {}) } : {}), ...extra } as Parameters<typeof queue.delivery.pendingFrames.submit>[1]);
      return { ...frames.find((frame) => frame.type === "submit-result" && frame.id === id), ms: clock() - at };
    };
    /** the page shows another pane from here on */
    const leavePane = () => { facts.attached = false; queue.delivery.holdPending(queue.owner, "p"); };
    /** Codex comes to rest, and the queue goes on */
    const rest = () => { pane.agent_status = "idle"; queue.delivery.pending.status("p", "idle"); queue.delivery.drainPending("p"); };
    return { codex, pane, rest, settled: queue.settled, far, reads, hooks, prompted, leavePane, send, pasted: typed.promise, connect: queue.connect, disconnect: queue.disconnect, [Symbol.dispose]: () => Object.defineProperty(process, "platform", real) };
  }

  it.each(["queue", "immediate"] as const)("gets its Enter once the box shows all of it, however long that takes (%s)", async (delivery) => {
    using rig = setup({ keyMs: 2 });
    expect(await rig.send(LONG, delivery)).toMatchObject({ ok: true });
    expect(rig.codex.sent).toEqual([LONG]);
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  // in the box each of these begins like a row of one of Codex's lists
  const steps = (count: number, mark = ".") => Array.from({ length: count }, (_, i) => `${i + 1}${mark} step`).join("\n");
  const runtimes = [["herdr-core", false], ["Herdr 1", true]] as const, ways = ["queue", "immediate"] as const;
  it.each([["one line", "1. do this"], ["a list", steps(3)], ["a list with a blank row", `${steps(2)}\n\n3. step`], ["another mark", steps(2, ")")], ["a list too long for the box", steps(40)], ["a text whose list alone is seen", `Please do:\n${steps(40)}`]]
    .flatMap(([name, text]) => runtimes.flatMap(([runtime, framed]) => ways.map((delivery) => [name!, runtime, delivery, text!, framed] as const))))(
    "gets its Enter when it starts with a number (%s, %s, %s)", async (_name, _runtime, delivery, text, framed) => {
      using rig = setup({ speed: 8 });
      Object.assign(rig.codex, { framed, room: 14 });
      expect(await rig.send(text, delivery)).toMatchObject({ ok: true });
      expect(rig.codex.sent).toEqual([text]);
      expect(rig.codex.keys).toEqual(["Enter"]);
    });

  // words of Codex's own two columns, in a pane of one
  const quoted = ["Explain │ Ask a follow-up question", "why this:\n     │ Side chat  ×     +\n›    │› Ask a follow-up question\n? for shortcuts · ^/ for side │"];
  it.each(quoted.flatMap((text) => runtimes.flatMap(([runtime, framed]) => ways.map((delivery) => [text, runtime, delivery, framed] as const))))(
    "gets its Enter when it shows a Side Chat (%j, %s, %s)", async (text, _runtime, delivery, framed) => {
      using rig = setup({ speed: 8 });
      rig.codex.framed = framed;
      expect(await rig.send(text, delivery)).toMatchObject({ ok: true });
      expect([rig.codex.sent, rig.codex.keys]).toEqual([[text], ["Enter"]]);
    });

  // recorded so: a long title goes on in a second row, and may have a footer's words there
  it.each(["1. do this", "1) check build\n2) run tests", "Look at this:\n› 1. Yes"].flatMap((text) => runtimes.flatMap(([runtime, framed]) => ways.map((delivery) => [text, runtime, delivery, framed] as const))))(
    "gets its Enter over a title that says what Enter does (%j, %s, %s)", async (text, _runtime, delivery, framed) => {
      for (const title of ["fix the parser so that it can\n  return null on empty input", "a form that a second\n  enter submits twice"]) {
        using rig = setup({ speed: 8 });
        Object.assign(rig.codex, { framed, title });
        expect(await rig.send(text, delivery)).toMatchObject({ ok: true });
        expect(rig.codex.sent).toEqual([text]);
        mock.restore();
      }
    });

  it.each(ways)("gets no Enter when a list of Codex's comes up in the place of the box that has it (%s)", async (delivery) => {
    for (const footer of ["  Press enter to confirm or esc to cancel", "  Enter to approve · N to deny", "  y/n"]) {
      using rig = setup({ speed: 8 });
      let shown = 0;
      rig.hooks.read = () => { if (rig.codex.screen().includes("1. Yes") && ++shown === 1) rig.codex.over = `  Run dir?\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n${footer}`; };
      expect(await rig.send("1. Yes, proceed", delivery)).toMatchObject({ ok: false });
      expect(rig.codex.keys).toEqual([]);
      mock.restore();
    }
  });

  it("gets Codex's queue key the same way while Codex works", async () => {
    using rig = setup({ status: "working" });
    expect(await rig.send()).toMatchObject({ ok: true });
    expect(rig.codex.sent).toEqual([LONG]);
    expect(rig.codex.keys).toEqual(["Tab"]);
  });

  it("is not sent, and says so, when the box never shows it alone", async () => {
    using rig = setup({ speed: 60 });
    rig.codex.typed = " and a word somebody typed in Codex itself";
    expect(await rig.send()).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.keys).toEqual([]);
  });

  it("is not sent when something else has the box's place at the last look", async () => {
    using rig = setup({ speed: 8 });
    let shown = 0;
    // the first look that has the text ends the wait; what comes up after it has to be seen by the one before the key
    rig.hooks.read = () => { if (rig.codex.screen().includes(LONG) && ++shown === 1) rig.codex.typed = "x"; };
    expect(await rig.send()).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.keys).toEqual([]);
  });

  it.each(["queue", "immediate"] as const)("is not called sent while the box still holds it after the one Enter (%s)", async (delivery) => {
    using rig = setup({ speed: 8 });
    rig.codex.swallows = true;
    expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is not called sent because somebody typed after it once its Enter was lost", async () => {
    using rig = setup({ speed: 8 });
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.typed = " and more"; };
    expect(await rig.send()).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is unconfirmed when the box cannot be read after the Enter", async () => {
    using rig = setup({ speed: 8 });
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.reads.fail = true; };
    expect(await rig.send()).toMatchObject({ ok: false, code: "submit_changed" });
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it.each(["linux", "darwin"] as const)("costs one look for an open editor before each write on %s, and no wait for the box", async (platform) => {
    using rig = setup({ platform, submitDelayMs: 0 });
    // no box at all
    rig.codex.over = `› ${HINT}\n\n  gpt-6.1 default · /work`;
    const sent = await rig.send();
    expect(sent).toMatchObject({ ok: true });
    expect(rig.codex.keys).toEqual(["Enter"]);
    // before the text and before Enter (target-guard.ts)
    expect(rig.reads.limited).toBe(2);
  });

  describe("on another PC, reached through this one's herdr-core", () => {
    const hosts = (["linux", "win32"] as const).flatMap((platform) => ways.map((delivery) => [platform, delivery] as const));

    it.each(hosts)("gets its Enter once the box shows all of it, where that PC is Windows (from %s, %s)", async (platform, delivery) => {
      using rig = setup({ platform, farFolder: "C:\\work", keyMs: 2 });
      expect(await rig.send(LONG, delivery)).toMatchObject({ ok: true });
      expect(rig.codex.sent).toEqual([LONG]);
      expect(rig.codex.keys).toEqual(["Enter"]);
      expect(rig.prompted).toEqual([]);
    });

    it.each(hosts)("is refused behind a draft, and where the box is covered (from %s, %s)", async (platform, delivery) => {
      for (const [state, code] of [[{ text: "a draft" }, "input_draft"], [{ over: "  Select a model\n\n› 1. one\n  2. two\n\n  press enter to select" }, "agent_blocked"]] as const) {
        using rig = setup({ platform, farFolder: "C:\\work", speed: 8 });
        Object.assign(rig.codex, state);
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code });
        expect([rig.codex.keys, rig.codex.sent, rig.prompted]).toEqual([[], [], []]);
        mock.restore();
      }
    });

    // recorded: Codex was killed there. hc still calls it idle, and its box stands around the shell's prompt
    const LEFT = "› Ask Codex to do anything\nPS C:\\work>\n  stub default · C:\\work\n  ← for agents · ? for shortcuts";
    it.each(hosts)("is not typed into the shell a Codex left behind (from %s, %s)", async (platform, delivery) => {
      for (const over of [LEFT, LEFT.replace("PS C:\\work>\n", "\n"), null]) for (const front of [FAR_SHELL, undefined]) {
        using rig = setup({ platform, farFolder: "C:\\work", speed: 8 });
        rig.codex.over = over;
        rig.far.front = front;
        expect(await rig.send("del a.txt\ndel b.txt", delivery)).toMatchObject({ ok: false, code: "agent_not_ready" });
        expect([rig.codex.text, rig.codex.keys, rig.prompted]).toEqual(["", [], []]);
        mock.restore();
      }
    });

    // started at the shell's prompt, so that line stands in the old box, which is then no empty box of Codex's
    it.each(hosts)("is not typed into a program started where a Codex was (from %s, %s)", async (platform, delivery) => {
      using rig = setup({ platform, farFolder: "C:\\work", speed: 8 });
      rig.codex.over = LEFT.replace("PS C:\\work>", "PS C:\\work> more");
      rig.far.front = { pid: 40100, name: "more.com", argv: ["C:\\Windows\\system32\\more.com"] };
      expect(await rig.send("del a.txt\ndel b.txt", delivery)).toMatchObject({ ok: false, code: "agent_blocked" });
      expect([rig.codex.text, rig.codex.keys, rig.prompted]).toEqual(["", [], []]);
    });

    it.each(hosts)("goes to a Codex that another program runs there (from %s, %s)", async (platform, delivery) => {
      for (const argv of [["C:\\Windows\\system32\\wsl.exe"], ["C:\\Windows\\system32\\cmd.exe", "/c", "C:\\npm\\codex.cmd"], ["C:\\Program Files\\nodejs\\node.exe", "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"]]) {
        using rig = setup({ platform, farFolder: "C:\\work", speed: 8 });
        rig.far.front = { pid: 40100, name: argv[0]!.split("\\").at(-1)!, argv };
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: true });
        expect([rig.codex.sent, rig.codex.keys]).toEqual([[LONG], ["Enter"]]);
        mock.restore();
      }
    });

    it.each(hosts)("gets no Enter once another program is in front there, a second Codex too (from %s, %s)", async (platform, delivery) => {
      for (const front of [FAR_SHELL, { ...FAR_CODEX, pid: 40100 }]) {
        using rig = setup({ platform, farFolder: "C:\\work", speed: 8 });
        rig.hooks.read = () => { if (rig.codex.text === LONG) rig.far.front = front; };
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false });
        expect([rig.codex.keys, rig.codex.sent]).toEqual([[], []]);
        mock.restore();
      }
    });

    const refusedBare = (rig: ReturnType<typeof setup>) => expect([rig.codex.text, rig.codex.sent, rig.codex.keys, rig.prompted]).toEqual(["", [], [], []]);

    it.each(["linux", "darwin", "win32"] as const)("takes a follow-up while it works, a reply to a quoted line and an agent-only message without a target (from %s)", async (platform) => {
      for (const [status, delivery, key] of [["working", "queue", "Tab"], ["working", "immediate", "Enter"], ["idle", "queue", "Enter"], ["idle", "immediate", "Enter"]] as const) {
        using rig = setup({ platform, farFolder: "C:\\work", status, speed: 8 });
        expect([status, delivery, await rig.send("> a line\nmy reply", delivery, { agent_only: true })]).toMatchObject([status, delivery, { ok: true }]);
        expect([rig.codex.sent, rig.codex.keys, rig.prompted]).toEqual([["> a line\nmy reply"], [key], []]);
        mock.restore();
      }
    });

    // sessions.list has no target for such a Codex, as hc names none of its sessions, and one made by hand is refused:
    // only a Codex server of Ovis's own can hold a message to its conversation
    it.each(["linux", "win32"] as const)("for one conversation is refused, and nothing is typed (from %s)", async (platform) => {
      for (const [status, code] of [["working", "agent_not_ready"], ["idle", "session_target_unsupported"]] as const) {
        using rig = setup({ platform, farFolder: "C:\\work", status, speed: 8, submitText: createSubmitText({
          currentLifetime: () => "life", options: {}, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
          SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 120,
        }) });
        expect(sessionBinding(rig.pane, "life")).toBeNull();
        const named = { ...rig.pane, agent_session: { agent: "codex", source: "herdr:codex", kind: "id" as const, value: "thread" } };
        const binding = sessionBinding(named, "life");
        expect(binding).not.toBeNull();
        for (const [shown, expected_target, refusal] of [[rig.pane, binding, "pending_target_changed"], [named, binding, code]] as const) {
          spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...shown }) as Awaited<ReturnType<typeof herdr.paneGet>>);
          const id = shown === named ? 2 : 1;
          expect([status, refusal, await rig.send("my reply", "immediate", { id, agent_only: true, expected_target })]).toMatchObject([status, refusal, { ok: false, code: refusal }]);
          refusedBare(rig);
        }
        mock.restore();
      }
    });

    it.each(["linux", "darwin", "win32"] as const)("is not taken into the queue once only the shell is left, or nothing says who is in front (from %s)", async (platform) => {
      for (const status of ["working", "idle"] as const) for (const front of [FAR_SHELL, undefined]) for (const delivery of ["hold", "queue"] as const) {
        using rig = setup({ platform, farFolder: "C:\\work", status, speed: 8 });
        rig.far.front = front;
        expect([status, delivery, await rig.send("del a.txt", delivery, { queue_agent: undefined, agent_only: undefined })]).toMatchObject([status, delivery, { ok: false, code: "agent_not_ready" }]);
        refusedBare(rig);
        mock.restore();
      }
    });

    it.each(["linux", "win32"] as const)("for an agent alone goes to no shell and no other program there (from %s)", async (platform) => {
      for (const status of ["working", "idle"] as const) for (const delivery of ways) for (const front of [FAR_SHELL, undefined, { pid: 40100, name: "more.com", argv: ["C:\\Windows\\system32\\more.com"] }]) {
        using rig = setup({ platform, farFolder: "C:\\work", status, speed: 8 });
        rig.far.front = front;
        expect([status, delivery, await rig.send("> del a.txt", delivery, { agent_only: true })]).toMatchObject([status, delivery, { ok: false, code: "agent_not_ready" }]);
        refusedBare(rig);
        mock.restore();
      }
    });

    // as for a pane of this PC: npm's Codex is known by its own script, a Codex behind wsl.exe by nothing
    it.each(["linux", "win32"] as const)("for an agent alone goes to a Codex that npm installed there, and not to one that nothing names (from %s)", async (platform) => {
      for (const [argv, ok] of [[["C:\\Program Files\\nodejs\\node.exe", "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"], true], [["C:\\Windows\\system32\\wsl.exe"], false]] as const) {
        using rig = setup({ platform, farFolder: "C:\\work", status: "working", speed: 8 });
        rig.far.front = { pid: 40100, name: argv[0].split("\\").at(-1)!, argv: [...argv] };
        expect(await rig.send()).toMatchObject(ok ? { ok } : { ok, code: "agent_not_ready" });
        expect([rig.codex.sent, rig.codex.text]).toEqual([ok ? [LONG] : [], ""]);
        mock.restore();
      }
    });

    it.each(["linux", "win32"] as const)("for an agent alone gets no Enter once another program is in front there, a second Codex too (from %s)", async (platform) => {
      for (const delivery of ways) for (const front of [FAR_SHELL, { ...FAR_CODEX, pid: 40100 }]) {
        using rig = setup({ platform, farFolder: "C:\\work", status: "working", speed: 8 });
        rig.hooks.read = () => { if (rig.codex.text === LONG) rig.far.front = front; };
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "pasted_not_sent" });
        expect([rig.codex.keys, rig.codex.sent]).toEqual([[], []]);
        mock.restore();
      }
    });

    it.each(["linux", "win32"] as const)("queued before its folder was known, is still not typed into the shell it left behind (from %s)", async (platform) => {
      using rig = setup({ platform, farFolder: "C:\\work", status: "working", speed: 8 });
      delete rig.pane.cwd;
      expect(await rig.send("del a.txt", "queue", { queue_agent: undefined, agent_only: undefined })).toMatchObject({ ok: true, pending: { state: "queued" } });
      rig.pane.cwd = "C:\\work";
      rig.far.front = FAR_SHELL;
      rig.rest();
      await rig.settled();
      refusedBare(rig);
    });

    it.each(hosts)("goes the way it always did where that PC is no Windows, or its folder does not say (from %s, %s)", async (platform, delivery) => {
      for (const farFolder of ["/home/p/work", ""]) {
        using rig = setup({ platform, farFolder, submitDelayMs: 0 });
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: true });
        expect(rig.prompted).toEqual(delivery === "immediate" ? [LONG] : []);
        expect(rig.codex.keys).toEqual(delivery === "immediate" ? [] : ["Enter"]);
        expect([rig.reads.limited, rig.far.asked]).toEqual([delivery === "immediate" ? 0 : 2, 0]);
        mock.restore();
      }
    });
  });

  it("sent at once, still goes when its page shows another pane meanwhile; a queued one gets no Enter then", async () => {
    using rig = setup();
    rig.hooks.read = () => { if (rig.codex.text === LONG) rig.leavePane(); };
    expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: true });
    expect(rig.codex.sent).toEqual([LONG]);
    mock.restore();
    using queued = setup();
    queued.hooks.read = () => { if (queued.codex.text === LONG) queued.leavePane(); };
    expect(await queued.send()).toMatchObject({ ok: false, code: "submit_changed" });
    expect(queued.codex.keys).toEqual([]);
  });

  // on the server Ovis starts for it (OVIS_CODEX_SHELL=1)
  describe("on Ovis's own server", () => {
    function served(platform: NodeJS.Platform = "win32") {
      const rig = setup({ platform, keyMs: 2, submitText: createSubmitText({
        options: {}, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
        SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 120,
      }) });
      const chosen = { threadId: "thread", selection: "first" }, asked: string[] = [];
      const server = { takes: true };
      spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...rig.pane }) as Awaited<ReturnType<typeof herdr.paneGet>>);
      spyOn(herdr, "agentPrompt").mockImplementation(async (_pane, text, _socket, guard, _hand, confirm) => {
        if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "the write was called off");
        rig.prompted.push(text);
        rig.codex.paste(text);
        rig.codex.key("Enter");
      });
      spyOn(codexServer, "servedSelection").mockReturnValue(chosen);
      spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
      spyOn(codexServer, "servedTurn").mockImplementation(async (_pane, _thread, text, _id, mayWrite) => {
        if (!server.takes || !mayWrite()) return "unsent";
        asked.push(text);
        return { turn: "started", over: Promise.resolve(true) };
      });
      spyOn(codexServer, "servedConnection").mockReturnValue({
        selection: () => chosen, confirmsSelection: async () => true,
        command: async (route: { kind: string }, mayWrite: () => boolean) => {
          if (!server.takes || !mayWrite()) return "unsent";
          asked.push(route.kind);
          return { text: "done" };
        },
      } as unknown as codexServer.Connection);
      return { ...rig, asked, server };
    }
    const PICTURE = `${LONG} C:\\work\\shot.png`;

    it.each([PICTURE, `${LONG} see @app.ts`, "/compact", "!dir"].flatMap((text) => ways.map((delivery) => [text, delivery] as const)))(
      "gets its Enter once the box shows what the server cannot take (%j, %s)", async (text, delivery) => {
        using rig = served();
        expect(await rig.send(text, delivery)).toMatchObject({ ok: true });
        // one that begins with "!" goes as words, behind a space
        expect([rig.codex.sent.map((sent) => sent.trimEnd()), rig.codex.text, rig.codex.keys]).toEqual([[text === "!dir" ? " !dir" : text], "", ["Enter"]]);
        expect([rig.prompted, rig.asked]).toEqual([[], []]);
      });

    it("gets it the same way when the server does not take what it could", async () => {
      for (const text of [LONG, "/review the last commit"]) {
        using rig = served();
        rig.server.takes = false;
        expect(await rig.send(text, "immediate")).toMatchObject({ ok: true });
        expect([rig.codex.sent, rig.codex.text, rig.prompted, rig.asked]).toEqual([[text], "", [], []]);
        mock.restore();
      }
    });

    it("is refused behind a draft in the box, sent at once too", async () => {
      using rig = served();
      rig.codex.text = "a draft";
      expect(await rig.send(PICTURE, "immediate")).toMatchObject({ ok: false, code: "input_draft" });
      expect([rig.codex.text, rig.codex.keys, rig.prompted]).toEqual(["a draft", [], []]);
    });

    it("still goes to the server where it takes it, once, with nothing typed", async () => {
      for (const [text, asked] of [[LONG, LONG], ["/review the last commit", "review"]] as const) {
        using rig = served();
        expect(await rig.send(text, "immediate")).toMatchObject({ ok: true });
        expect([rig.asked, rig.codex.text, rig.codex.keys, rig.prompted]).toEqual([[asked], "", [], []]);
        mock.restore();
      }
    });

    it("goes the way it always did on Linux", async () => {
      using rig = served("linux");
      expect(await rig.send("/compact", "immediate")).toMatchObject({ ok: true });
      expect(rig.prompted).toEqual(["/compact"]);
    });
  });

  it.each(["linux", "darwin"] as const)("sent at once on %s, goes the way it always did", async (platform) => {
    using rig = setup({ platform });
    expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: true });
    expect(rig.prompted).toEqual([LONG]);
    expect(rig.codex.keys).toEqual([]);
  });

  it("whose connection closes during the wait goes once, however often the page that comes back sends it again", async () => {
    using rig = setup({ keyMs: 2 });
    const browser = ["device", crypto.randomUUID()] as const, command_key = crypto.randomUUID();
    const first = rig.connect(...browser);
    const running = rig.send(LONG, "immediate", { page: first, id: 1, command_key });
    await rig.pasted;
    rig.disconnect(first);
    const page = rig.connect(...browser);
    // Codex still takes the first one's keys
    expect(await rig.send(LONG, "immediate", { page, id: 2, command_key })).toMatchObject({ ok: false, code: "pending_busy" });
    expect(rig.codex.keys).toEqual([]);
    expect(await running).toMatchObject({ ok: true });
    expect(await rig.send(LONG, "immediate", { page, id: 3, command_key })).toMatchObject({ ok: true, replayed: true });
    expect(rig.codex.sent).toEqual([LONG]);
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  // what is left in the box can still go: by somebody's Enter, or by ours when Codex takes it late
  it.each([
    ["the person presses Enter while we wait", "immediate", "during the wait"],
    ["Codex takes our Enter only after the answer", "immediate", "after the answer"],
    ["the page never got the answer, and the person pressed Enter as it says", "immediate", "without the page"],
    ["it was queued", "queue", "after the answer"],
  ] as const)("goes once, however often it is sent again with the same key, when %s", async (_, delivery, when) => {
    using rig = setup({ speed: 8 });
    const browser = ["device", crypto.randomUUID()] as const, command_key = crypto.randomUUID();
    let page = rig.connect(...browser), pressed = false;
    const enter = () => { pressed = true; rig.codex.swallows = false; rig.codex.key("Enter", Infinity); };
    rig.codex.swallows = when !== "during the wait";
    if (when === "during the wait") rig.hooks.read = () => { if (!pressed && rig.codex.screen().includes(LONG)) enter(); };
    const running = rig.send(LONG, delivery, { page, id: 1, command_key });
    if (when === "without the page") {
      await rig.pasted;
      rig.disconnect(page);
      page = rig.connect(...browser);
    }
    expect(await running).toMatchObject({ ok: false, code: "pasted_not_sent" });
    if (!pressed) enter();
    for (const id of [2, 3]) expect(await rig.send(LONG, delivery, { page, id, command_key })).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.sent).toEqual([LONG]);
    expect(rig.codex.text).toBe("");
  });

  it("that Codex still took in when the wait ended is not typed a second time, though its box looks empty until then", async () => {
    using rig = setup({ speed: 60, keyMs: 4 });
    const page = rig.connect("device", crypto.randomUUID()), command_key = crypto.randomUUID();
    for (const id of [1, 2]) expect(await rig.send(LONG, "immediate", { page, id, command_key })).toMatchObject({ ok: false, code: "pasted_not_sent" });
    expect(rig.codex.screen()).toContain(HINT);
    expect(rig.codex.text).toBe(LONG);
    expect(rig.codex.keys).toEqual([]);
  });

  describe("sent again as a new request after it was left in the box", () => {
    const leftThere = async (rig: ReturnType<typeof setup>, text: string) => {
      const page = rig.connect("device", crypto.randomUUID()), again = (id: number) => rig.send(text, "immediate", { page, id, command_key: crypto.randomUUID() });
      rig.codex.swallows = true;
      expect(await again(1)).toMatchObject({ ok: false, code: "pasted_not_sent" });
      rig.codex.swallows = false;
      return again;
    };

    it.each([
      ["as it was", LONG, () => {}],
      ["with the view scrolled up", LONG, (codex: WindowsCodex) => { codex.scrolled = "an earlier answer\nof some rows"; }],
      ["without colours", LONG, (codex: WindowsCodex) => { codex.plain = true; }],
      ["with the mark of a shell command", "!dir", () => {}],
      ["with a number", "1. do this", () => {}],
    ] as const)("is refused while it is still there (%s), and goes once after the box was cleared", async (_, text, look) => {
      using rig = setup({ speed: 8 });
      const again = await leftThere(rig, text), typed = text === "!dir" ? " !dir" : text;
      look(rig.codex);
      for (const id of [2, 3]) expect(await again(id)).toMatchObject({ ok: false, code: "input_draft" });
      expect(rig.codex.text).toBe(typed);
      expect(rig.codex.keys).toEqual(["Enter"]);
      rig.codex.text = "";
      expect(await again(4)).toMatchObject({ ok: true });
      expect(rig.codex.sent).toEqual([typed]);
    });
  });

  describe("before it is typed", () => {
    it.each([["a line", "a draft of the person's"], ["a shell command", "!dir"], ["a shell mark alone", "!"], ["a list with another mark", "1) a draft"], ["a list of Codex's, quoted", "look at this\n› 1. Yes"]])("is refused as over a draft when the box holds %s", async (_, draft) => {
      for (const delivery of ["immediate", "queue"] as const) {
        using rig = setup({ speed: 8 });
        rig.codex.text = draft;
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "input_draft" });
        expect(rig.codex.text).toBe(draft);
        expect(rig.codex.keys).toEqual([]);
        mock.restore();
      }
    });

    // in rows the status line has too: the box's own are what counts
    it.each([["a blank first row", "\nwhat is ? for in regex", ""], ["blanks alone", "   ", "what is ? for in regex"]])("is refused as over a draft of %s, whatever words it or the title has", async (_, draft, title) => {
      for (const [, framed] of runtimes) {
        using rig = setup({ speed: 8 });
        Object.assign(rig.codex, { text: draft, title, framed });
        expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: false, code: "input_draft" });
        expect(rig.codex.text).toBe(draft);
        mock.restore();
      }
    });

    // under the box, a shell command's label may stand in a row that has the words of an empty box too; in a low pane there
    // is only the box, and its own row is no footer
    it.each([
      ...["! dir", "!"].map((box) => [box, `• ok\n\n\n${box}\n\n  stub default · C:\\work\n  ← for agents · ? for shortcuts   Shell mode · ⚠ 1 warning · f2 to view`] as const),
      ...["›  ? for shortcuts", "›  ← for agents"].map((box) => [box, `\n${box}\n`] as const),
    ])("is refused as over a draft of %j, whatever words are in the last row", async (_, screen) => {
      for (const delivery of ways) {
        using rig = setup({ speed: 8 });
        rig.codex.over = screen;
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "input_draft" });
        expect([rig.codex.text, rig.codex.keys]).toEqual(["", []]);
        mock.restore();
      }
    });

    it("is refused while something else has the box's place, as on any write to Codex here", async () => {
      using rig = setup({ speed: 8 });
      rig.codex.over = "\n~\n~\n\"/c/work/.tmpLlsj99.md\" 0 lines, 0 bytes";
      expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: false, code: "agent_blocked" });
      expect(rig.codex.text).toBe("");
    });

    it.each([
      ["the view is scrolled up", (codex: WindowsCodex) => { codex.scrolled = "an earlier answer\nof some rows"; }],
      ["Codex draws no colours", (codex: WindowsCodex) => { codex.plain = true; }],
      ["Codex words its hint otherwise, dim as always", (codex: WindowsCodex) => { codex.hint = "Explain this codebase"; }],
      ["Codex asks for a side question", (codex: WindowsCodex) => { codex.hint = "Ask a follow-up question"; }],
      ["Codex words its hint otherwise and draws no colours", (codex: WindowsCodex) => { codex.hint = "Explain this codebase"; codex.plain = true; }],
      ["the view is scrolled up over a hint in other words", (codex: WindowsCodex) => { codex.hint = "Explain this codebase"; codex.scrolled = "an earlier answer\nof some rows"; }],
      // recorded at 24 columns
      ["a narrow pane cuts its hint off", (codex: WindowsCodex) => { codex.hint = "Ask Codex to do anyth"; codex.foot = "← for agents "; }],
    ])("goes into an empty box also when %s", async (_, look) => {
      for (const [, framed] of runtimes) {
        using rig = setup();
        look(rig.codex);
        rig.codex.framed = framed;
        expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: true });
        expect(rig.codex.sent).toEqual([LONG]);
        mock.restore();
      }
    });

    it("waits for the box of a Codex that has just started", async () => {
      using rig = setup();
      rig.codex.over = "  >_ OpenAI Codex (v0.179.0)";
      let looks = 0;
      rig.hooks.read = () => { if (++looks === 4) rig.codex.over = null; };
      expect(await rig.send(LONG, "immediate")).toMatchObject({ ok: true });
      expect(rig.codex.sent).toEqual([LONG]);
    });
  });

  describe("with a Side Chat open", () => {
    /** `front`: the box that takes the keys; `drafts`: what a person left in the two. */
    const split = (front: "main" | "side", framed: boolean, drafts: { main?: string; side?: string } = {}) => {
      const rig = setup({ speed: 8 });
      Object.assign(rig.codex, { framed, text: drafts.main ?? "" });
      return { rig, side: rig.codex.openSide(front === "side", drafts.side) };
    };
    const each = runtimes.flatMap(([runtime, framed]) => ways.map((delivery) => [runtime, delivery, framed] as const));

    it.each(each)("goes into the main box while that one takes the keys, whatever the other one holds (%s, %s)", async (_, delivery, framed) => {
      for (const [text, draft] of [[LONG, ""], ["1. do this\n2. and that │ here", "a side draft"]] as const) {
        const { rig, side } = split("main", framed, { side: draft });
        using _rig = rig;
        expect(await rig.send(text, delivery)).toMatchObject({ ok: true });
        expect([rig.codex.sent, rig.codex.keys, side.text, side.keys]).toEqual([[text], ["Enter"], draft, []]);
        mock.restore();
      }
    });

    it.each(each)("is refused while the Side Chat takes the keys, and neither box gets it (%s, %s)", async (_, delivery, framed) => {
      for (const drafts of [{}, { side: "a side draft" }, { main: "a draft", side: "a side draft" }]) {
        const { rig, side } = split("side", framed, drafts);
        using _rig = rig;
        expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "agent_blocked" });
        expect([rig.codex.text, side.text, rig.codex.keys, side.keys]).toEqual([drafts.main ?? "", drafts.side ?? "", [], []]);
        mock.restore();
      }
    });

    it.each(each)("gets no Enter when the person goes over to the Side Chat before it (%s, %s)", async (_, delivery, framed) => {
      const { rig, side } = split("main", framed, { side: "a side draft" });
      using _rig = rig;
      rig.hooks.read = () => { if (rig.codex.screen().includes("some length one message")) rig.codex.sideInFront = true; };
      expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false });
      expect([rig.codex.text, side.text, rig.codex.keys, side.keys]).toEqual([LONG, "a side draft", [], []]);
    });

    // Chat showed `shown`; `narrow`: the one in front has the whole screen
    it.each(each.flatMap(([runtime, delivery, framed]) => ([["main", "side", true], ["side", "main", true], ["side", "main", false], ["main", "side", false]] as const)
      .map(([shown, front, narrow]) => [runtime, delivery, shown, front, narrow ? "narrow" : "wide", framed] as const)))(
      "is refused when Chat showed the other one (%s, %s, Chat %s, terminal %s, %s)", async (_, delivery, shown, front, width, framed) => {
        const { rig, side } = split(front, framed);
        using _rig = rig;
        rig.codex.narrow = width === "narrow";
        noteCodexChat("p", "p", shown);
        try {
          expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false, code: "pending_target_changed" });
          expect([rig.codex.text, side.text, rig.codex.keys, side.keys]).toEqual(["", "", [], []]);
        } finally { noteCodexChat("p", "p", null); }
      });

    it.each(each)("goes into the one Chat showed where that one has the whole screen (%s, %s)", async (_, delivery, framed) => {
      for (const shown of ["main", "side"] as const) {
        const { rig, side } = split(shown, framed);
        using _rig = rig;
        rig.codex.narrow = true;
        noteCodexChat("p", "p", shown);
        try { expect(await rig.send(LONG, delivery)).toMatchObject({ ok: true }); } finally { noteCodexChat("p", "p", null); }
        expect([rig.codex.sent, side.sent]).toEqual(shown === "main" ? [[LONG], []] : [[], [LONG]]);
        mock.restore();
      }
    });

    it.each(each)("gets no Enter when the person goes over to the other one before it, which has the whole screen (%s, %s)", async (_, delivery, framed) => {
      for (const shown of ["main", "side"] as const) {
        const { rig, side } = split(shown, framed);
        using _rig = rig;
        rig.codex.narrow = true;
        noteCodexChat("p", "p", shown);
        rig.hooks.read = () => { if (rig.codex.screen().includes("some length one message")) rig.codex.sideInFront = shown === "main"; };
        try { expect(await rig.send(LONG, delivery)).toMatchObject({ ok: false }); } finally { noteCodexChat("p", "p", null); }
        expect([rig.codex.keys, side.keys]).toEqual([[], []]);
        mock.restore();
      }
    });

    it.each(each)("is sent when its Enter is what opens it (%s, %s)", async (_, delivery, framed) => {
      using rig = setup({ speed: 8 });
      rig.codex.framed = framed;
      const press = rig.codex.key.bind(rig.codex);
      rig.codex.key = (name) => { press(name); rig.codex.openSide(); };
      expect(await rig.send("/side", delivery)).toMatchObject({ ok: true });
      expect([rig.codex.sent, rig.codex.keys]).toEqual([["/side"], ["Enter"]]);
    });
  });

  // what submitText does with a command before it types (composer.ts), sent at once here
  it("that is a bare /resume is not typed: Chat lists the sessions, as on any other platform", async () => {
    using rig = setup();
    const noted = spyOn(commandSends, "noteSubmitted");
    expect(await rig.send("/resume", "immediate")).toMatchObject({ ok: true });
    expect(rig.prompted).toEqual([]);
    expect(rig.codex.text).toBe("");
    expect(rig.codex.keys).toEqual([]);
    expect(noted.mock.calls.map(([pane, text, command]) => [pane, text, command?.withheld])).toEqual([["p", "/resume", true]]);
  });

  it("that is a command leaves the note the old way left: no screen, so Chat shows no terminal preview of it", async () => {
    using rig = setup({ speed: 8 });
    const noted = spyOn(commandSends, "noteSubmitted");
    expect(await rig.send("/status", "immediate")).toMatchObject({ ok: true });
    expect(rig.codex.sent).toEqual(["/status"]);
    expect(noted.mock.calls.map(([pane, text, command]) => [pane, text, command?.screen])).toEqual([["p", "/status", ""]]);
  });

  // agent-input-send.test.ts: that way asks for the conversation and types nothing into a Codex that cannot prove it
  it("that names its conversation is not typed here, where only the pane is asked for", async () => {
    using rig = setup();
    await rig.send(LONG, "immediate", { agent_only: true, expected_target: "selected" });
    expect(rig.prompted).toEqual([LONG]);
    expect(rig.codex.text).toBe("");
    expect(rig.codex.keys).toEqual([]);
  });

  it("goes the same way on herdr-core", async () => {
    using rig = setup({ speed: 8 });
    const writes: string[] = [];
    using core = holdingCore("codex-keys", { pasted: () => { rig.codex.paste(LONG); writes.push("paste"); } });
    const reply = await rig.send();
    // the stand-in takes the bytes and never clears our box: one Enter, as bytes, and no ok
    expect(writes).toEqual(["paste"]);
    expect(core.input).toEqual(['"\\r" on the paste']);
    expect(reply).toMatchObject({ ok: false, code: "pasted_not_sent" });
  });
});
