import { expect, spyOn } from "bun:test";
import * as agy from "./agy-selection.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import { forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { TestClock } from "../../../packages/protocol/time.test-helpers.ts";

import { formsAnswered, promptWaitEnded } from "./prompt-askings.ts";

import { listenAsHerdr } from "./prompt-socket.fixture.ts";
import { handlePromptRequest } from "./prompt.ts";


export interface Pane {
  agent: string; status: string; screen: string; sent: string[]; onSent?: ((sent: string) => void) | undefined;
  cwd?: string; rollout?: string;
  /** the terminal's own grid, as herdr-core reports it (pane.get) */
  grid?: { cols: number; rows: number };
  readDelay?: number;
  onRead?: (() => void) | undefined;
  nextReadFails?: boolean;
  agentUnanswered?: boolean;
  /** what an ANSI read shows instead of `screen`: the pane's viewport, scrolled off its live screen */
  viewport?: string;
  visibleScreen?: string;
  nextRead?: { text: string; delay: number } | undefined;
  replyLostOn?: string | undefined;
  holdSend?: Promise<unknown> | undefined;
  holdRead?: Promise<unknown> | undefined;
  onReadHeld?: (() => void) | undefined;
  more?: number;
  nextSnapshotDelay?: number | undefined;
  root: string;
  omo?: { pid: number; path: string; live: boolean };
  /** an omp pane's omp is stopped behind its shell: herdr still names the pane omp, its foreground is the shell */
  ompStopped?: boolean;
  /** a pi pane's pi has ended: herdr still names the pane pi, its foreground is the shell */
  piGone?: boolean;
  /** a Hermes pane's Hermes is suspended behind its shell (Ctrl+Z): herdr still names the pane hermes, its foreground is the shell */
  hermesStopped?: boolean;
  hermesArgv?: readonly string[];
  /** told of each look at the pane's foreground (pane.process_info), before it is answered */
  onProcessInfo?: (() => void) | undefined;
}

export async function withPane(agent: string, status: string, screen: string, run: (pane: Pane) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "herdr-prompt-answer-"));
  const path = join(root, "herdr.sock");
  const pane: Pane = { agent, status, screen, sent: [], root };
  const owner = agent === "agy" ? spyOn(agy, "agySelection").mockResolvedValue("first") : undefined;
  const stopHerdr = await listenAsHerdr(path, (request, answer, socket) => {
    if (request.method === "session.snapshot") {
      const reply = () => answer({ snapshot: { panes: Array.from({ length: 1 + (pane.more ?? 0) }, (_, index) => ({ pane_id: `p_${index + 1}`, agent: pane.agent, agent_status: pane.status, cwd: pane.cwd, ...(index === 0 && pane.grid ? { grid: pane.grid } : {}), ...(pane.omo ? { agent_session: { agent: "omo", kind: "path", value: pane.omo.path } } : {}) })), layouts: [] } });
      const delay = pane.nextSnapshotDelay;
      pane.nextSnapshotDelay = undefined;
      if (delay === undefined) return reply();
      return void setTimeout(reply, delay);
    }
    if (request.method === "pane.read") {
      pane.onRead?.();
      if (pane.nextReadFails) {
        pane.nextReadFails = false;
        return void socket.destroy();
      }
      const screen = () => request.params.source === "visible" && pane.visibleScreen !== undefined ? pane.visibleScreen : request.params.format === "ansi" ? pane.viewport ?? pane.screen : pane.screen;
      const gate = pane.holdRead;
      if (gate) {
        pane.holdRead = undefined;
        const text = screen();
        pane.onReadHeld?.();
        return void gate.then(() => answer({ read: { text } }));
      }
      const once = pane.nextRead;
      pane.nextRead = undefined;
      if (once) return void setTimeout(() => answer({ read: { text: once.text } }), once.delay);
      const reply = () => answer({ read: { text: screen() } });
      if (pane.readDelay === undefined) return reply();
      return void setTimeout(reply, pane.readDelay);
    }
    if (request.method === "pane.process_info") {
      pane.onProcessInfo?.();
      return answer({ process_info: { foreground_processes: pane.omo?.live ? [{ pid: pane.omo.pid, argv: ["omo"] }]
        : pane.agent === "claude" ? [{ pid: 4321, argv: ["claude"] }]
        : pane.agent === "omp" ? [pane.ompStopped ? { pid: 4100, argv: ["/bin/bash"] } : { pid: 4242, argv: ["omp"] }]
        : pane.agent === "pi" ? [pane.piGone ? { pid: 4100, argv: ["/bin/bash"] } : { pid: 4343, argv: ["node", "/usr/local/bin/pi"] }]
        : pane.agent === "hermes" ? [pane.hermesStopped ? { pid: 4100, argv: ["/bin/zsh"] } : { pid: 4444, argv: pane.hermesArgv ?? ["/usr/local/bin/hermes"] }]
        : pane.agent === "kiro" ? [{ pid: 4545, argv: ["kiro-cli", "chat"] }]
        // a Codex pane runs Codex: its rollout is read only while one does
        : pane.agent === "codex" ? [{ pid: 2147483647, argv: ["/usr/bin/codex"] }] : [] } });
    }
    if (request.method === "pane.get") return answer({ pane: { pane_id: "p_1", agent: pane.agent, agent_status: pane.status, ...(pane.grid ? { grid: pane.grid } : {}) } });
    if (request.method === "agent.get" && pane.agentUnanswered) return;
    if (request.method === "agent.get") return answer({ agent: pane.rollout ? { agent_session: { kind: "path", value: pane.rollout } } : {} });
    if (request.method !== "pane.send_keys" && request.method !== "pane.send_text") throw new Error(`unexpected fixture RPC: ${request.method}`);
    let lost = false;
    for (const sent of request.params.keys ?? [`text:${request.params.text}`]) {
      pane.sent.push(sent);
      pane.onSent?.(sent);
      lost ||= sent === pane.replyLostOn;
    }
    if (lost) return void socket.destroy();
    const held = pane.holdSend;
    pane.holdSend = undefined;
    if (held) return void held.then(() => answer({}));
    answer({});
  });
  formsAnswered.delete("p_1");
  const selection = agent === "claude" ? spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue(crypto.randomUUID()) : null;
  try { await run(pane); } finally {
    owner?.mockRestore();
    selection?.mockRestore();
    if (selection) forgetAbsentClaudePanes([]);
    stopHerdr();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function card(codexHome?: string, paneId = "p_1"): Promise<InteractivePrompt | null> {
  const url = new URL(`http://127.0.0.1/api/pane/prompt?pane_id=${paneId}`);
  return ((await (await handlePromptRequest(new Request(url), url, { codexHome }))!.json()) as { prompt: InteractivePrompt | null }).prompt;
}

/**
 * Sends an answer whose deadlines never pass on their own. The server refuses an answer it could not check in 1.5 s,
 * which a busy machine's few reads can take (CI job 157258379239): what the screen shows decides here, not how fast it
 * was read. So its clock stands still; a move between questions polls on that clock, and gets a minute of the real one
 * instead, or `answerDeadlineMs` where the test is about a move that never comes.
 */
export async function answer(promptId: string, choice: { option_index?: number; option_indices?: number[]; custom_text?: string; step_back?: boolean; step_index?: number }, more: { signal?: AbortSignal; codexHome?: string; beforeKey?: () => Promise<void>; answerDeadlineMs?: number } = {}): Promise<{ status: number; code?: string | undefined; answerTyped?: boolean | undefined }> {
  const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
  const time = choice.step_back !== undefined || choice.step_index !== undefined ? { answerDeadlineMs: more.answerDeadlineMs ?? 60_000 } : { clock: new TestClock() };
  const response = (await handlePromptRequest(new Request(url, { method: "POST", signal: more.signal ?? null, body: JSON.stringify({ pane_id: "p_1", prompt_id: promptId, ...choice }) }), url, { codexHome: more.codexHome, ...time, ...(more.beforeKey ? { beforeKey: more.beforeKey } : {}) }))!;
  const body = await response.json() as { error?: { code: string; answer_typed?: boolean } };
  return { status: response.status, code: body.error?.code, answerTyped: body.error?.answer_typed };
}

export function withCard(agent: string, status: string, screen: string, run: (pane: Pane, prompt: InteractivePrompt) => Promise<void>) {
  return withPane(agent, status, screen, async (pane) => {
    const prompt = await card();
    if (!prompt) throw new Error(`Expected a ${agent} prompt before answering`);
    await run(pane, prompt);
  });
}

export async function expectAnswer(pane: Pane, id: string, choice: Parameters<typeof answer>[1], status: 200 | 409, sent: string[]) {
  // a refusal after the answer's own words were typed says that they may be left in the agent's input
  const typed = choice.custom_text !== undefined && sent.some((key) => key.startsWith("text:") && key.includes(choice.custom_text!));
  expect(await answer(id, choice)).toEqual(status === 200 ? { status, code: undefined } : { status, code: "prompt_changed", ...(typed && { answerTyped: true }) });
  expect(pane.sent).toEqual(sent);
}

/** A successful choice dismisses the panel. Delayed redraws and a panel that never closes have their own tests. */
export function dismiss(pane: Pane) {
  pane.screen = "";
  pane.status = "working";
}

export const omoRule = "─".repeat(100);

export const omoWidget = (box = "❯") => `? Question pending (1 unanswered) · 30m
 QA — Which one?
 [ First ] [ Second ] [ own answer… ]
 enter to answer · /answer · or just type your reply
${omoRule}
${box}
${omoRule}
/tmp/work • main
(😺 OmO Native)
`;

export const omoFormScreen = (at = 0, question = "Which one?", options = ["First", "Second"]) => `${omoRule}
 Ask user · 30m
 → QA    Submit
 ${question}
${options.map((label, i) => ` ${at === i ? "→" : " "} ${i + 1}. ${label}`).join("\n")}
 ${at === options.length ? "→" : " "} Type your own answer...
 Submit (0/1 answered) — Enter advances
 ↑↓ move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
${omoRule}
/tmp/work • main
(😺 OmO Native)
`;

export const omoTypingScreen = (screen: string, text = "") => screen
    .replace(/^.*Type your own answer\.\.\.$/m, () => `   Type your own answer...\n Your answer (enter to save, ↑↓ back to options, esc to discard)\n> ${text}`)
    .replace(/^ ↑↓ move .* esc cancel$/m, " enter save and next  ↑↓ back to options  tab next question  esc discard");

export const omoCall = (id: string, options: { label: string }[] | undefined = [{ label: "First" }, { label: "Second" }]) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { waitForAnswer: false, questions: [{ header: "QA", question: "Which one?", ...(options ? { options } : {}) }] } }] } }) + "\n";

export async function withOmo(run: (pane: Pane) => Promise<void>, options?: { label: string }[]): Promise<void> {
    await withPane("claude", "working", omoWidget(), async (pane) => {
      const agentDir = join(pane.root, "agent");
      const dir = join(agentDir, "sessions");
      mkdirSync(dir, { recursive: true });
      pane.cwd = pane.root;
      const path = join(dir, "2026-10-06T00-00-00_qa-session-488.jsonl");
      writeFileSync(path, JSON.stringify({ type: "session", id: "qa-session-488", cwd: pane.cwd, timestamp: new Date().toISOString() }) + "\n" + omoCall("q1", options));
      // An inert child supplies a real process environment; all RPCs and session files are fixtures.
      // it says so once it runs: until its exec, /proc shows the parent's environment, without OMO_CODING_AGENT_DIR,
      // and the route would take the pane for pi
      const child = Bun.spawn([process.execPath, "-e", "process.stdout.write('ready\\n'); process.stdin.resume()"], { cwd: pane.cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, OMO_CODING_AGENT_DIR: agentDir } });
      await child.stdout.getReader().read();
      pane.omo = { pid: child.pid, path, live: true };
      promptWaitEnded("p_1");
      try { await run(pane); }
      finally { child.kill(); await child.exited; }
    });
  }

export const heldRule = "─".repeat(80);

export const heldScreen = (box: string, over = `${" ".repeat(40)}Removed 1 invisible character · review and press Enter to send`) => `
 ▐▛███▜▌   Claude Code v2.1.294
${over}
${heldRule}
${box}
${heldRule}
  [Haiku 4.5] │ project
`;

export const sharedCall = (id: string, questions: { header: string; question: string }[]) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { waitForAnswer: false,
      questions: questions.map((question) => ({ ...question, options: [{ label: "Continue" }, { label: "Cancel" }] })) } }] } }) + "\n";

export const twoShared = sharedCall("actual", [{ header: "QA", question: "Proceed with the build?" }, { header: "QB", question: "Proceed with the deploy?" }]);

export const decoyShared = sharedCall("decoy", [{ header: "Deploy", question: "Deploy now?" }]);

export const clippedSharedForm = `${omoRule}
 \u2192 1. Continue
   2. Cancel
   Type your own answer...
 Submit (0/2 answered) \u2014 Enter advances
 \u2191\u2193 move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
${omoRule}
/tmp/work \u2022 main
(\ud83d\ude3a OmO Native)
`;

export const menu = (rows: string[], at = 0, above = "Conversation interrupted") =>
    `${above}\n\n${rows.map((row, index) => `${index === at ? "›" : " "} ${index + 1}. ${row}`).join("\n")}\n\nPress enter to continue\n`;

export const RESUME = ["Resume the task", "Start over", "Quit"];

export const DELETE = ["Keep the branch", "Delete the branch", "Quit"];

export const gjcSelector = (at = 0, rows = ["OpenAI-compatible", "Anthropic-compatible"]) =>
    `Step 1: Compatibility\n\n${rows.map((row, index) => `${index === at ? "❯" : " "} ${row}`).join("\n")}\n[↑↓ to navigate, Enter to select, Esc to cancel]\n`;

export function moving(pane: Pane, rows: string[], draw: (at: number) => string = (at) => menu(rows, at), start = 0): void {
    let at = start;
    pane.onSent = (sent) => {
      if (sent === "down") at = Math.min(rows.length - 1, at + 1);
      if (sent === "up") at = Math.max(0, at - 1);
      pane.screen = draw(at) + (sent.startsWith("text:") ? `\n${sent.slice(5)}\n` : "");
    };
  }

export const gjcCustomScreen = (at = 0, draft: string | null = null, question = "Which scope?") =>
    `──────────────\n\n${question}\n\n──────────────\n${["Read only", "Other (type your own)", "Ask about these choices"].map((label, index) => `│${at === index ? "" : " "} ${label} │`).join("\n")}\n──────────────\n\n${draft === null ? "↑/↓ select enter esc PgUp/PgDn/Ctrl+u/d: question · Wheel: transcript" : `> ${draft}\n\nenter submit esc back to options ctrl+g external editor PgUp/PgDn: question · Wheel: transcript`}\n\n──────────────\n`;

export async function pastSettle(run: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
    let now = Date.now() + 60_000;
    using _clock = spyOn(Date, "now").mockImplementation(() => now);
    await run((ms) => { now += ms; });
  }

export const previewQuestion = (at: number): string => {
    const rows = ["Grid", "List"];
    const box = ["┌──────────────────┐", `│ ${rows[at]!.padEnd(16)} │`, "└──────────────────┘"];
    const option = (row: string, index: number) => `${index === at ? "❯" : " "} ${index + 1}. ${row.padEnd(20)}${box[index] ?? ""}`;
    return `${"─".repeat(80)}\n←  ☐ Layout  ✔ Submit  →\n\nWhich layout?\n\n${rows.map(option).join("\n")}\n${" ".repeat(25)}${box[2]}\n\n${" ".repeat(25)}Notes: press n to add notes\n\n${"─".repeat(80)}\n  Chat about this\n\nEnter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel\n`;
  };

export const QUESTION = (rows: string[], at: number) => `
☐ Dataset

Which evaluation dataset should we use?

${rows.map((row, index) => `${index === at ? "❯" : " "} ${index + 1}. ${row}`).join("\n")}
────────────────────────────
  ${rows.length + 1}. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

export const DATASETS = ["LM-O", "YCB-V", "Type something."];

export const editorCases = [
    ["the typed answer is unchanged", (screen: string) => screen, 200],
    ["words were added to the editor", (screen: string) => screen.replace("card words", "card words AND MINE"), 409],
    ["the question closed", () => "❯ an unsent composer draft", 409],
  ] as const;

export const openCodeWrapped = "a".repeat(108);

export const openCodeEditorCases = [
    ...editorCases.map(([name, change, status]) => [name, change, status, "card words"] as const),
    ["the editor wraps at a dropped space", (screen: string) => screen.replace(`${openCodeWrapped} words`, `${openCodeWrapped} \n  ┃     words`), 200, `${openCodeWrapped} words`],
    ["a wrap splits a word", (screen: string) => screen.replace(`${openCodeWrapped}words`, `${openCodeWrapped}\n  ┃     words`), 200, `${openCodeWrapped}words`],
    ["the textarea shows only its placeholder", (screen: string) => screen, 409, "Type your own answer"],
    ["a different question shows the same typed answer", (screen: string) => screen.replace("Which color do you prefer?", "Which color should I avoid?"), 409, "card words"],
  ] as const;

export const FOOTER = "\n────────────────────────────────────────\n/tmp/app\n0.0%/215k (auto)                                        some-model • medium\n";

export const dialog = (title: string, rows: string[], at: number) =>
    `────────────────────────────────────────\n\n ${title}\n\n${rows.map((row, index) => `${index === at ? " → " : "   "}${row}`).join("\n")}\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`;

export const ALLOW = ["Allow once", "Always allow", "Block"];

export const OMP = (rows: string[], at: number, question = "Which target?") => `
╭─ Ask ───────────────────╮
│ ${question}
├─────────────────────────┤
${rows.map((row, index) => `│${index === at ? "❯" : " "} ○ ${row}`).join("\n")}
├─────────────────────────┤
│ Enter select · n note · ↑/↓ move · Esc cancel
╰─────────────────────────╯
`;

export const TARGETS = ["Jetson Orin", "RK3588", "Other (type your own)"];

export const input = (question: string, typed = "") => `────────────────────────────────────────\n\n ${question}\n\n> ${typed}\n enter submit  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`;

export const CHECKS = (rows: string[], at: number, ticked: number[] = [], question = "Which checks should run?") => `
☐ Checks

${question}

${rows.map((row, index) => `${index === at ? "❯" : " "} ${index + 1}. ${index < rows.length - 1 ? `[${ticked.includes(index) ? "✓" : " "}] ` : ""}${row}`).join("\n")}
────────────────────────────
  ${rows.length + 1}. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

export const KINDS = ["Lint", "Tests", "Type something."];

export const ompPicker = (at: number) => {
    const box = (text: string) => `│ ${text.padEnd(86)} │`;
    const row = (index: number, name: string) => box(`${at === index ? "❯" : " "} ${name}`);
    return [
      `\n╭─ Switch Model ${"─".repeat(73)}╮`, box(" Session-only switch — role models stay unchanged"), box(" 🔍 >"), box(""),
      row(0, "litellm/claude-opus-5-5 ●          1m ◫  $4/20"), box(`  ${"─".repeat(80)}`),
      row(1, "litellm/gpt-6-sol                1.1m ◫  $2/10"), row(2, "litellm/gpt-5.6-sol              1.1m ◫  $4/20"), box(""),
      box("  GPT 6 Sol (LiteLLM) · 1.1m ctx · 128k out"), box(""),
      box("↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close"), `╰${"─".repeat(88)}╯\n`,
    ].join("\n");
  };

export const rows = (labels: string[], at: number, numbered: boolean, indent = " ") => labels.map((label, index) => `${indent}${index === at ? "❯" : " "} ${numbered ? `${index + 1}. ` : ""}${label}`).join("\n");

/**
 * The Claude processes in front of a pane, none of which has named a session (its folder-trust check comes before that):
 * `runs` says which, each by its pid and its start. The Windows table holds them too, below the pane's shell; `cim`: one
 * PowerShell read, as Windows gives no handle. `leaves`: each has ended or lost the terminal, and its start can still be
 * read (a Linux zombie or suspended job, a Windows process something holds a handle to).
 */
export function claudesWithNoSession(paneId = "p_1", cim = false) {
  let births = new Map<number, number>(), left = false;
  const session = spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue(null);
  const spies = [
    session,
    spyOn(processStart, "processStartIdentity").mockImplementation((pid) => births.get(pid) ?? null),
    spyOn(processStart, "foregroundStamp").mockImplementation((pid) => left ? null : births.get(pid)?.toString() ?? null),
    spyOn(processStart, "processAlive").mockImplementation((pid) => !left && births.has(pid)),
    spyOn(windowsProcesses, "windowsProcessStarted").mockImplementation((pid) => cim ? undefined : births.get(pid)),
    spyOn(windowsProcesses, "tryWindowsProcessTable").mockImplementation(async () => [...births].map(([pid, started]) => (
      { pid, parent: 1, path: "C:\\claude.exe", commandLine: "claude.exe", started, ...(cim && { startedFromCim: true as const }) }))),
  ];
  const front = spyOn(herdr, "paneProcessInfo");
  return {
    session,
    runs(...claudes: [pid: number, started: number][]) {
      births = new Map(claudes);
      left = false;
      // as Windows names it: the shell alone, with Claude below it
      front.mockResolvedValue({ pane_id: paneId, shell_pid: 1, foreground_processes: process.platform === "win32" ? [] : claudes.map(([pid]) => ({ pid, name: "claude", argv: ["claude"] })) });
    },
    leaves() { left = true; },
    [Symbol.dispose]() { for (const spy of [...spies, front]) spy.mockRestore(); windowsProcesses.forgetWindowsProcessTable(); },
  };
}
