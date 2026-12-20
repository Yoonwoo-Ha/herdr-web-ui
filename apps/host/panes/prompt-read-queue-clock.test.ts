import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as codexMod from "../agents/codex/codex.ts";
import * as codexQuestionsMod from "../agents/codex/codex-questions.ts";
import * as herdr from "../herdr/client.ts";
import { parsedByPublicPrompt } from "../dialogs/shared.ts";
import { parsePrompt } from "../dialogs/live.ts";
import { queuedQuestionCurrent, readKnownPrompt } from "./prompt-read.ts";

// A Codex at work redraws its clocks as it goes; a check of its queued question must not fail on them
const THREAD = "01a283ee-8c71-7d82-b618-416e84f70bab";
const item = (payload: unknown) => `${JSON.stringify({ type: "response_item", payload })}\n`;
const collapsed = (seconds: number, editor = "Ask Codex to do anything", count = 1) =>
  `\n• Which run should go first?\n\n• Working (${seconds}s • esc to interrupt) · 1 background terminal running\n• Queued follow-up inputs\n  ? ${count} question${count === 1 ? "" : "s"} · ${seconds - 3}s\n    shift+← to answer\n\n› ${editor}\n\n  GPT-6.3-Astra medium · Context 6% left\n  ← for agents · ? for shortcuts\n`;
const open = (seconds: number, cursor = 0) =>
  `\n• Working (${Math.floor(seconds / 60)}m ${seconds % 60}s • esc to interrupt)\n• Queued follow-up inputs\n  Which run?\n  ${cursor === 0 ? "›" : " "} 1. val first\n  ${cursor === 1 ? "›" : " "} 2. train now\n    3. Other\n  enter submit   ^] skip   shift+→ main prompt\n`;

describe("a queued Codex question checked while Codex is at work", () => {
  const reply = (call: string) => item({ type: "message", role: "user", content: [{ type: "input_text",
    text: `<send_user_message_question_reply>${JSON.stringify([{ questionItemId: JSON.stringify(["request_user_input_async", call, 0]) }])}</send_user_message_question_reply>` }] });

  let root = "";
  afterEach(() => { mock.restore(); if (root) rmSync(root, { recursive: true, force: true }); });

  async function card(screens: string[], titles = ["Which run?"]) {
    root = mkdtempSync(join(tmpdir(), "codex-queue-clock-"));
    const home = join(root, "codex");
    const rollout = join(home, "sessions", `rollout-2026-12-17T14-54-00-${THREAD}.jsonl`);
    mkdirSync(join(home, "sessions"), { recursive: true });
    writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: THREAD, source: "cli" } })}\n`
      + item({ type: "function_call", name: "request_user_input_async", call_id: "call_1", arguments: JSON.stringify({ questions: titles.map(title => ({ title, options: ["val first", "train now"] })) }) }));
    spyOn(codexMod, "paneCodexHomePlaced").mockResolvedValue({ placed: true, home });
    spyOn(codexMod, "codexTranscriptPath").mockResolvedValue({ path: rollout, how: "held" });
    const shown = { at: 0, list: screens, write: null as null | (() => void) };
    spyOn(herdr, "paneRead").mockImplementation(async () => {
      const text = shown.list[Math.min(shown.at, shown.list.length - 1)]!;
      shown.at += 1;
      shown.write?.();
      return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
    });
    const read = await readKnownPrompt("t9", { cwd: root, agent_status: "working", agent_session: null }, "codex", home);
    shown.at = 0;
    return { queued: parsedByPublicPrompt.get(read.prompt!)!, shown, rollout };
  }

  it("holds across a second of Codex's clocks, collapsed or open", async () => {
    const { queued, shown } = await card([collapsed(51), collapsed(52), collapsed(53), collapsed(54)]);
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(true);
    shown.at = 0;
    shown.list = [open(59), open(60), open(61), open(62)];
    expect(await queuedQuestionCurrent("t9", queued, { menu: parsePrompt("codex", open(59))!, cursor: 0 })).toBe(true);
  });

  it("holds while Codex writes something else into the rollout meanwhile", async () => {
    const { queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    shown.write = () => appendFileSync(rollout, item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "still working" }] }));
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(true);
  });

  it("holds for answered: true (closeQueue) across rollout bookkeeping appends, while still refusing overwrites", async () => {
    const { queued, shown, rollout } = await card([collapsed(51, undefined, 2)], ["Which run?", "Which seed?"]);
    const nextMenu = open(60).replace("Which run?", "Which seed?");
    const menu = { menu: parsePrompt("codex", nextMenu)!, cursor: 0, answered: true };
    shown.at = 0;
    shown.list = [nextMenu, open(61).replace("Which run?", "Which seed?"), open(62).replace("Which run?", "Which seed?")];
    shown.write = () => appendFileSync(rollout, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: 42 } } } }) + "\n");
    expect(await queuedQuestionCurrent("t9", queued, menu), "append-only bookkeeping").toBe(true);
    shown.at = 0;
    let once = true;
    shown.write = () => { if (!once) return; once = false; const text = readFileSync(rollout, "utf8"); writeFileSync(rollout, text.replace("val first", "VAL FIRST")); };
    expect(await queuedQuestionCurrent("t9", queued, menu), "same-length overwrite").toBe(false);
  });

  it("still fails once the question is answered, its rollout replaced, or the pane follows another conversation", async () => {
    let { queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    shown.write = () => appendFileSync(rollout, reply("call_1"));
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "answered").toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]));
    // written over in place by another conversation (a file system may hand the new file the old one's inode)
    shown.write = () => { const text = readFileSync(rollout, "utf8"); rmSync(rollout); writeFileSync(rollout, text.replace(THREAD, "01a28483-c6d8-7950-89d0-8f6a6b31fce2")); };
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "replaced").toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]));
    const other = join(root, "codex", "sessions", "rollout-other.jsonl");
    writeFileSync(other, readFileSync(rollout, "utf8"));
    spyOn(codexMod, "codexTranscriptPath").mockResolvedValue({ path: other, how: "held" });
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "another conversation").toBe(false);
  });

  it("fails once any of several questions is answered, the middle one too, after a check that held", async () => {
    const three = (seconds: number) => collapsed(seconds, undefined, 3);
    const { queued, shown, rollout } = await card([three(51), three(52), three(53)], ["Which run?", "Which seed?", "Which split?"]);
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(true);
    shown.at = 0;
    let once = true;
    shown.write = () => { if (once) { once = false; appendFileSync(rollout, reply("call_1").replace("0]", "1]")); } };
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
  });

  it("lets only an append through: a shorter rollout, or one written over at the same length, fails", async () => {
    let { queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    shown.write = () => { const text = readFileSync(rollout, "utf8"); writeFileSync(rollout, text.slice(0, text.indexOf("\n") + 1)); };
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "shorter").toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]));
    let once = true;
    shown.write = () => { if (!once) return; once = false; const text = readFileSync(rollout, "utf8"); writeFileSync(rollout, text.replace("val first", "VAL FIRST")); };
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "same length, other words").toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]));
    once = true;
    shown.write = () => { if (!once) return; once = false; const text = readFileSync(rollout, "utf8");
      writeFileSync(rollout, text.replace("val first", "VAL FIRST") + item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "more" }] })); };
    expect(await queuedQuestionCurrent("t9", queued, "collapsed"), "old end changed, then grew").toBe(false);
  });

  it("holds when Codex appends its own bookkeeping while the questions are read, first or last (a first click not refused)", async () => {
    for (const at of [1, 2]) {
      const { queued, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
      const real = codexQuestionsMod.unansweredCodexQuestions;
      let calls = 0;
      spyOn(codexQuestionsMod, "unansweredCodexQuestions").mockImplementation(async (path: string) => {
        calls += 1;
        if (calls === at) appendFileSync(rollout, `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total: calls } } })}\n`);
        return await real(path);
      });
      expect(await queuedQuestionCurrent("t9", queued, "collapsed"), `appended during read ${at}`).toBe(true);
      mock.restore(); rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails when the rollout's old end is written over as it grows during the first read", async () => {
    const { queued, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    const real = codexQuestionsMod.unansweredCodexQuestions;
    let calls = 0;
    spyOn(codexQuestionsMod, "unansweredCodexQuestions").mockImplementation(async (path: string) => {
      calls += 1;
      // the bytes that ended the file are changed, and the file grows past them: no plain append
      if (calls === 1) writeFileSync(rollout, readFileSync(rollout, "utf8").replace("train now", "TRAIN NOW") + item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "x" }] }));
      return await real(path);
    });
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
  });

  it("fails when the rollout's old end is written over as it grows during the last read", async () => {
    const { queued, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    const real = codexQuestionsMod.unansweredCodexQuestions;
    let calls = 0;
    spyOn(codexQuestionsMod, "unansweredCodexQuestions").mockImplementation(async (path: string) => {
      calls += 1;
      if (calls === 2) writeFileSync(rollout, readFileSync(rollout, "utf8").replace("train now", "TRAIN NOW") + item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "x" }] }));
      return await real(path);
    });
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
  });

  it("fails when the rollout never stands still while its questions are read the last time", async () => {
    const { queued, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    const real = codexQuestionsMod.unansweredCodexQuestions;
    let calls = 0;
    spyOn(codexQuestionsMod, "unansweredCodexQuestions").mockImplementation(async (path: string) => {
      const found = await real(path);
      calls += 1;
      if (calls >= 2) appendFileSync(rollout, item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "meanwhile" }] }));
      return found;
    });
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
    // the first read once, the last one three times before it gives up: no answer on a half-read file
    expect(calls).toBe(4);
  });

  it("fails when a reply to the question lands while its questions are read the last time", async () => {
    const { queued, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]);
    const real = codexQuestionsMod.unansweredCodexQuestions;
    let calls = 0;
    spyOn(codexQuestionsMod, "unansweredCodexQuestions").mockImplementation(async (path: string) => {
      calls += 1;
      if (calls === 2) appendFileSync(rollout, reply("call_1"));
      return await real(path);
    });
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
  });

  it("compares the row under the queue's header as it is when it is no clock, its spaces too", async () => {
    const spaced = open(60).replace("  Which run?\n", "  Which run?   \n");
    const { queued, shown } = await card([collapsed(51)]);
    const menu = { menu: parsePrompt("codex", open(60))!, cursor: 0 };
    shown.list = [open(60), open(60), open(61)];
    expect(await queuedQuestionCurrent("t9", queued, menu), "the clock alone").toBe(true);
    shown.at = 0;
    shown.list = [open(60), open(60), spaced];
    expect(await queuedQuestionCurrent("t9", queued, menu), "spaces added").toBe(false);
  });

  it("compares clocks typed in the editor, written in an answer or a question as they are", async () => {
    const cases: [string, string, string][] = [
      ["editor, a status-like clock", collapsed(51, "my notes (11s • esc to interrupt)"), collapsed(51, "my notes (12s • esc to interrupt)")],
      ["editor, a queue-like clock", collapsed(51, "my notes ? 1 question · 11s"), collapsed(51, "my notes ? 1 question · 12s")],
      ["answer body", collapsed(51).replace("• Which run should go first?", "• Took (11s • esc to interrupt) here"), collapsed(51).replace("• Which run should go first?", "• Took (12s • esc to interrupt) here")],
      ["answer body, queue-like", collapsed(51).replace("• Which run should go first?", "  ? 1 question · 11s"), collapsed(51).replace("• Which run should go first?", "  ? 1 question · 12s")],
    ];
    for (const [name, first, second] of cases) {
      const { queued } = await card([first, first, second]);
      expect(await queuedQuestionCurrent("t9", queued, "collapsed"), name).toBe(false);
      mock.restore(); rmSync(root, { recursive: true, force: true });
    }
  });

  it("still fails on anything else that moves: the editor, the cursor, the queue, a new question", async () => {
    let { queued, shown } = await card([collapsed(51), collapsed(51), collapsed(52, "a draft")]);
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown } = await card([open(60), open(60), open(61, 1)]));
    expect(await queuedQuestionCurrent("t9", queued, { menu: parsePrompt("codex", open(60))!, cursor: 0 })).toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    ({ queued, shown } = await card([collapsed(51), collapsed(51), collapsed(52, undefined, 2)]));
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
    mock.restore(); rmSync(root, { recursive: true, force: true });
    let rollout: string;
    ({ queued, shown, rollout } = await card([collapsed(51), collapsed(52), collapsed(53)]));
    shown.write = () => appendFileSync(rollout, item({ type: "function_call", name: "request_user_input_async", call_id: "call_2", arguments: JSON.stringify({ questions: [{ title: "Which seed?", options: ["1", "2"] }] }) }));
    expect(await queuedQuestionCurrent("t9", queued, "collapsed")).toBe(false);
  });
});
