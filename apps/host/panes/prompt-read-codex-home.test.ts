import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as codexMod from "../agents/codex/codex.ts";
import * as herdr from "../herdr/client.ts";
import * as resumeReport from "../agents/resume-report.ts";
import { armQueueOpening, queuedQuestionCurrent, readKnownPrompt } from "./prompt-read.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { parsedByPublicPrompt } from "../dialogs/shared.ts";

// local patch 27: a Codex with a CODEX_HOME of its own that joined a daemon another TUI started (codex --team): its
// process proves no store by its environment or a database lock, only by the folder it locks in that home
const THREAD = "01a283ee-8c71-7d82-b618-416e84f70bab";
const OTHER = "01a28483-c6d8-7950-89d0-8f6a6b31fce2";
const said = "Which run should go first?";
const item = (payload: unknown) => `${JSON.stringify({ type: "response_item", payload })}\n`;
const OPEN_MENU = `\n• ${said}\n• Queued follow-up inputs\n  Which run?\n  › 1. val first\n    2. train now\n    3. plan only\n    4. Other\n  enter submit   ^] skip   shift+→ main prompt\n`;
const STATUS_CONFIG = `[tui]\nstatus_line = ["model-with-reasoning", "thread-id", "context-remaining", "current-dir"]\n`;

/** Codex 0.178's lower screen: the queue, the empty editor, a blank row, its status line and its shortcuts. */
function screen({ status = "GPT-6.3-Astra medium · ~/lab · Context 6% left", editor = "Ask Codex to do anything", above = "" } = {}) {
  return `\n• ${said}\n${above}\n• Queued follow-up inputs\n  ? 1 question · 11s\n    shift+← to answer\n\n› ${editor}\n\n${status.split("\n").map((row) => `  ${row}`).join("\n")}\n  ← for agents · ? for shortcuts\n`;
}

describe("a queued Codex question in a home only its own lock tells (local patch 27)", () => {
  let root = "";
  afterEach(() => { mock.restore(); if (root) rmSync(root, { recursive: true, force: true }); });

  function setup(locked: boolean, shown: string, { told = "thread" as "thread" | "other" | null, config = STATUS_CONFIG, placed = false, how = "held" as "held" | "inferred", same = false } = {}) {
    root = mkdtempSync(join(tmpdir(), "codex-team-queue-"));
    const team = join(root, ".codex-team");
    mkdirSync(join(team, "sessions"), { recursive: true });
    writeFileSync(join(team, "config.toml"), config);
    const rollout = (id: string, title: string, options: string[]) => {
      const path = join(team, "sessions", `rollout-2026-12-17T14-54-00-${id}.jsonl`);
      writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id, source: "cli" } })}\n`
        + item({ type: "message", role: "assistant", content: [{ type: "output_text", text: said }] })
        + item({ type: "function_call", name: "request_user_input_async", call_id: `call_${id.slice(0, 4)}`, arguments: JSON.stringify({ questions: [{ title, options }] }) }));
      return path;
    };
    const mine = rollout(THREAD, "Which run?", ["val first", "train now", "plan only"]);
    const other = same ? rollout(OTHER, "Which run?", ["val first", "train now", "plan only"]) : rollout(OTHER, "Which color?", ["red", "green", "blue"]);
    spyOn(codexMod, "paneCodexHomePlaced").mockResolvedValue(placed ? { placed: true, home: team } : { placed: false, home: join(root, ".codex") });
    const front = { pid: process.pid, home: team, args: ["--yolo"] };
    spyOn(resumeReport, "paneLocalCodex").mockImplementation(async () => locked ? front : null);
    const homes: string[] = [];
    spyOn(codexMod, "codexTranscriptPath").mockImplementation(async (_pane, _cwd, home) => {
      homes.push(home!);
      return home !== team || told === null ? null : { path: told === "thread" ? mine : other, how };
    });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown }) as Awaited<ReturnType<typeof herdr.paneRead>>);
    return { homes, team, front };
  }
  const read = () => readKnownPrompt("t29", { cwd: root, agent_status: "working", agent_session: null }, "codex");
  const labels = async () => (await read()).prompt?.options.map((option) => option.label) ?? null;

  it("shows the question from the rollout of the home the Codex locks", async () => {
    setup(true, screen());
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("reads the rollout of the thread its status line shows in that home, Chat's reading not needed", async () => {
    const { homes } = setup(true, screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left · ~/lab` }), { told: null });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
    expect(homes).toEqual([root + "/.codex-team"]);
  });

  it("takes no id from the editor's draft, a reply, a tool's output or a quote for the status line's", async () => {
    for (const [name, shown] of [
      ["draft", screen({ editor: `compare · ${OTHER}` })],
      ["display-only draft", screen({ editor: "typing", status: `gpt-5.4 default · ${OTHER} · Context 90% left` }).replace("  ← for agents · ? for shortcuts\n", "")],
      ["reply", screen({ above: `• Compared · ${OTHER} · done` })],
      ["tool output", screen({ above: `  └ ls · rollout-${OTHER}.jsonl · 2 KB` })],
      ["quote", screen({ above: `  > see thread · ${OTHER}` })],
    ] as const) {
      setup(true, shown, { told: null });
      expect(await labels(), name).toBeNull();
      mock.restore(); rmSync(root, { recursive: true, force: true });
    }
  });

  it("joins the status line and an id Codex wrapped over rows on a narrow screen", async () => {
    setup(true, screen({ status: `GPT-6.3-Astra medium · 01a283ee-8c71-7d82-b618-\n416e84f70bab · Context 6% left` }), { told: null });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("connects to nothing when the status line and a proven reading name two threads; an inferred one gives way", async () => {
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }), { told: "other" });
    expect(await read().then((answer) => answer.prompt)).toBeNull();
    mock.restore(); rmSync(root, { recursive: true, force: true });
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }), { told: "other", how: "inferred" });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("takes an id the user did not configure as the status line's thread-id for none", async () => {
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }), { told: "thread", config: "[tui]\nstatus_line = [\"model-with-reasoning\"]\n" });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("shows nothing for a thread its status line shows that the proven home does not hold", async () => {
    setup(true, screen({ status: "GPT-6.3-Astra medium · 01a283ee-0000-7d82-b618-416e84f70bab · Context 6% left" }), { told: "thread" });
    expect(await read().then((answer) => answer.prompt)).toBeNull();
  });

  it("shows the question while Codex compacts its context, as the screen of the real case drew it", async () => {
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left · ~/Downloads/RACE6D`, above: "\n• Compacting context (0s • esc to interrupt)\n  └ Making room to continue.\n" }), { told: null });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("lets no key reach a card's question once the status line names another thread (/new, /resume, a new process)", async () => {
    const shown = { text: screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }) };
    setup(true, shown.text, { told: null });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
    const card = (await read()).prompt!;
    const queued = parsedByPublicPrompt.get(card)!;
    expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
    shown.text = screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` });
    expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(false);
    shown.text = screen({ status: "GPT-6.3-Astra medium · Context 100% left" });
    expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(false);
  });

  it("with a home its process proves, reads the status line's thread where Chat's reading finds none", async () => {
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }), { told: null, placed: true });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
  });

  it("with a home its process proves, keeps Chat's reading under a draft and refuses a status line naming another thread", async () => {
    setup(true, screen({ editor: `compare · ${OTHER}`, status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }), { told: "thread", placed: true });
    expect(await labels()).toEqual(["val first", "train now", "plan only"]);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    setup(true, screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }), { told: "thread", placed: true });
    expect(await read().then((answer) => answer.prompt)).toBeNull();
  });

  it("keeps the thread the status line showed as Ovis opened the queue that hides it, for that process alone", async () => {
    const shown = { text: screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }) };
    const { front } = setup(true, shown.text, { told: null });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
    const queued = parsedByPublicPrompt.get((await read()).prompt!)!;
    const menu = parsePrompt("codex", OPEN_MENU)!;
    armQueueOpening("t29", queued);
    expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
    shown.text = OPEN_MENU;
    expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(true);
    front.pid = 1;
    expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(false);
    front.pid = 2 ** 22 + 7;
    expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(false);
  });

  describe("an earlier thread is never taken back from what the status line shows now", () => {
    const A = screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` });
    async function shownA(next: string, options: Parameters<typeof setup>[2] = {}) {
      const shown = { text: A };
      setup(true, A, { told: null, ...options });
      spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
      const card = (await read()).prompt!;
      expect(card.options.map((option) => option.label)).toEqual(["val first", "train now", "plan only"]);
      shown.text = next;
      return parsedByPublicPrompt.get(card)!;
    }

    it("B in the status line under a draft", async () => {
      const queued = await shownA(screen({ editor: "compare these", status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }));
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(false);
      expect((await read()).prompt).toBeNull();
    });

    it("two threads in the status line", async () => {
      const queued = await shownA(screen({ status: `GPT-6.3-Astra medium · ${OTHER} · ${THREAD} · Context 6% left` }));
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(false);
      expect((await read()).prompt).toBeNull();
    });

    it("B with the same question and options as A", async () => {
      const queued = await shownA(screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }), { same: true });
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(false);
      const again = (await read()).prompt!;
      expect(again.options.map((option) => option.label)).toEqual(["val first", "train now", "plan only"]);
      expect(await queuedQuestionCurrent("t29", parsedByPublicPrompt.get(again)!, "collapsed")).toBe(true);
    });

    it("an opening that failed leaves nothing a queue a person opens later could use, after a plain read meanwhile", async () => {
      const queued = await shownA(A);
      const opening = armQueueOpening("t29", queued);
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
      opening.release();
      expect((await read()).prompt).not.toBeNull();
      const shown = { text: OPEN_MENU };
      spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
      expect(await queuedQuestionCurrent("t29", queued, { menu: parsePrompt("codex", OPEN_MENU)!, cursor: 0 })).toBe(false);
    });

    it("an opening belongs to the card it opens: another card of the same question cannot use it", async () => {
      const queued = await shownA(A);
      armQueueOpening("t29", queued);
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
      const twin = parsedByPublicPrompt.get((await read()).prompt!)!;
      expect(twin).not.toBe(queued);
      const shown = { text: OPEN_MENU };
      spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
      const menu = parsePrompt("codex", OPEN_MENU)!;
      expect(await queuedQuestionCurrent("t29", twin, { menu, cursor: 0 })).toBe(false);
      expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(true);
    });

    it("an opening ends once its menu closes again: a later opening by a person cannot use it", async () => {
      const queued = await shownA(A);
      armQueueOpening("t29", queued);
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
      const shown = { text: OPEN_MENU };
      spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text }) as Awaited<ReturnType<typeof herdr.paneRead>>);
      const menu = parsePrompt("codex", OPEN_MENU)!;
      expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(true);
      shown.text = A;
      expect(await queuedQuestionCurrent("t29", queued, "collapsed")).toBe(true);
      shown.text = OPEN_MENU;
      expect(await queuedQuestionCurrent("t29", queued, { menu, cursor: 0 })).toBe(false);
    });

    it("a queue a person opened, which Ovis did not open, keeps the earlier thread from nothing", async () => {
      const queued = await shownA(OPEN_MENU);
      expect(await queuedQuestionCurrent("t29", queued, { menu: parsePrompt("codex", OPEN_MENU)!, cursor: 0 })).toBe(false);
    });
  });

  it("shows nothing where no home is proven, as before", async () => {
    const { homes } = setup(false, screen());
    expect(await read().then((answer) => answer.prompt)).toBeNull();
    expect(homes).toEqual([]);
  });
});

describe("the thread patch 26 keeps and reports for a Codex, from the same status line reading", () => {
  let root = "";
  afterEach(() => { mock.restore(); if (root) rmSync(root, { recursive: true, force: true }); });

  function setup(shown: string, told: string | null, how: "held" | "inferred" = "held") {
    root = mkdtempSync(join(tmpdir(), "codex-team-local-"));
    const team = join(root, ".codex-team");
    mkdirSync(join(team, "sessions"), { recursive: true });
    writeFileSync(join(team, "config.toml"), STATUS_CONFIG);
    for (const id of [THREAD, OTHER]) writeFileSync(join(team, "sessions", `rollout-2026-12-17T14-54-00-${id}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id, source: "cli" } })}\n`);
    spyOn(codexMod, "codexTranscriptPath").mockResolvedValue(told === null ? null : { path: join(team, "sessions", `rollout-2026-12-17T14-54-00-${told}.jsonl`), how });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown }) as Awaited<ReturnType<typeof herdr.paneRead>>);
    const terminal = { address: "t29", foreground: { pid: 7, cwd: root, name: "codex", argv: ["/opt/codex", "--yolo"] } } as unknown as resumeReport.FrontedTerminal;
    return () => resumeReport.conversationReaders.codexLocal!(terminal, team);
  }

  it("follows the status line's thread after a /new, Chat's reading not yet there", async () => {
    expect(await setup(screen({ status: `GPT-6.3-Astra medium · ${THREAD} · Context 6% left` }), null)()).toBe(THREAD);
  });

  it("takes a thread named in the editor's draft for none, keeping Chat's reading", async () => {
    expect(await setup(screen({ editor: `compare · ${OTHER}` }), THREAD)()).toBe(THREAD);
    expect(await setup(screen({ above: `• Compared · ${OTHER} · done` }), THREAD)()).toBe(THREAD);
  });

  it("names no thread when the status line and a proven reading name two; follows the status line over an inferred one", async () => {
    expect(await setup(screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }), THREAD)()).toBeNull();
    mock.restore(); rmSync(root, { recursive: true, force: true });
    expect(await setup(screen({ status: `GPT-6.3-Astra medium · ${OTHER} · Context 6% left` }), THREAD, "inferred")()).toBe(OTHER);
  });
});
