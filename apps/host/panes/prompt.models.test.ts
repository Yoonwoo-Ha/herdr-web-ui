import { describe, expect, test } from "bun:test";

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, InteractivePrompt } from "../../../packages/protocol/protocol.ts";

import { hermesInputDraft } from "../agents/hermes/hermes-input.ts";

import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";

import { piListsTemplate, piRunsCommand } from "./command-sends.ts";

import { answerKeys } from "./prompt-answer-keys.ts";
import { parseInteractivePrompt, shownPromptText } from "./prompt-read.ts";
import { handlePromptRequest } from "./prompt.ts";
import { rememberPaneCommands } from "./commands.ts";
import { registry } from "../dialogs/registry.ts";

import { parsedByPublicPrompt } from "../dialogs/shared.ts";

import { typingLeases } from "../terminal/typing-lease.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { CLAUDE_EFFORT_ARROW, CODEX_HEAD, claudeBackgroundApproval, CLAUDE_BACKGROUND_APPROVAL_FOOTER, EARLIER_BRIDGE_CARD_ID, labels, CLAUDE_EFFORT_HINT, CLAUDE_EFFORT_SET, CLAUDE_MODEL_CLOSED, CLAUDE_MODEL_HINT, CLAUDE_MODELS, CLAUDE_ULTRACODE_SET, claudeEffort, claudeFruitQuestion, claudeModelList, CODEX_LEVELS, CODEX_MODELS, CODEX_OPENS, CODEX_PICKS, codexLevels, codexList, codexModels, PI_THINKING_HINT, piThinking } from "./prompt.fixture.ts";

describe("Claude's plan card on a prompt poll", () => {
  const SCREEN = `
Ready to code?

Here is Claude's plan:
4. The last step that fits the pane.

Claude has written up a plan and is ready to execute. Would you like to proceed?

❯ 1. Yes, auto-accept edits
  2. Yes, manually approve edits
  3. Tell Claude what to change
     shift+tab to approve with this feedback
`;

  /** the keys and text the plan fixture's herdr was asked to type, in order */
  const planTyped: unknown[] = [];
  async function planHerdr(run: (transcript: string, planFile: string) => Promise<void>): Promise<void> {
    planTyped.length = 0;
    const root = mkdtempSync(join(tmpdir(), "herdr-prompt-plan-"));
    const path = join(root, "herdr.sock");
    mkdirSync(join(root, "claude", "projects", "-work"), { recursive: true });
    mkdirSync(join(root, "claude", "plans"), { recursive: true });
    const transcript = join(root, "claude", "projects", "-work", "0b8e6f0e-8d3f-4c1a-9a53-6c2b7a1d9e42.jsonl");
    const planFile = join(root, "claude", "plans", "mellow-purring-pike.md");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", slug: "mellow-purring-pike" })}\n`);
    writeFileSync(planFile, "# Plan\n\n1. The first step, gone from the pane.\n4. The last step that fits the pane.\n");
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => undefined);
      let input = "";
      socket.on("data", (chunk) => {
        input += chunk.toString();
        if (!input.includes("\n")) return;
        const request = JSON.parse(input.split("\n")[0]!) as { id: string; method: string };
        const answer = (result: unknown) => socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
        if (request.method === "session.snapshot") {
          return answer({ snapshot: { panes: [{ pane_id: "p_1", agent: "claude", agent_status: "blocked" }], layouts: [] } });
        }
        if (request.method === "pane.send_keys" || request.method === "pane.send_text") {
          planTyped.push((request as unknown as { params: unknown }).params);
          return answer({});
        }
        if (request.method === "pane.process_info") return answer({ process_info: { pane_id: "p_1", foreground_processes: [] } });
        if (request.method !== "pane.read") throw new Error(`unexpected fixture RPC: ${request.method}`);
        answer({ read: { text: SCREEN } });
      });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    const previous = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = path;
    try { await run(transcript, planFile); } finally {
      if (previous === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = previous;
      for (const socket of sockets) socket.destroy();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  async function poll(claudeTranscript?: (paneId: string) => string | null, readOnly?: boolean): Promise<InteractivePrompt | null> {
    const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1");
    const response = await handlePromptRequest(new Request(url), url, { claudeTranscript, readOnly });
    return ((await response!.json()) as { prompt: InteractivePrompt | null }).prompt;
  }

  test("takes the whole plan from Claude's plan file, with the screen's id and the plan's revision", async () => {
    await planHerdr(async (transcript, planFile) => {
      const screen = await poll();
      const filed = await poll((paneId) => paneId === "p_1" ? transcript : null);
      expect(screen).toMatchObject({ kind: "plan" });
      expect(screen?.plan_file).toBeUndefined();
      expect(screen?.body).not.toContain("The first step");
      expect(filed).toMatchObject({ kind: "plan", plan_file: planFile });
      expect(filed?.id.startsWith(`${screen!.id}.`)).toBe(true);
      expect(filed?.body).toContain("1. The first step, gone from the pane.");
    });
  }, 4_000);

  test("gives a watch-only requester the screen's card, without the plan file's text or path", async () => {
    await planHerdr(async (transcript) => {
      const screen = await poll();
      const watched = await poll(() => transcript, true);
      expect(watched).toMatchObject({ kind: "plan", id: screen!.id });
      expect(watched?.plan_file).toBeUndefined();
      expect(watched?.body).not.toContain("The first step");
      expect(watched?.body).toContain("The last step that fits the pane.");
    });
  }, 4_000);

  test("gives a connection server's plan=0 ask the screen's card, as for a watching device", async () => {
    await planHerdr(async (transcript) => {
      const screen = await poll();
      const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1&plan=0");
      const response = await handlePromptRequest(new Request(url), url, { claudeTranscript: () => transcript });
      const asked = ((await response!.json()) as { prompt: InteractivePrompt | null }).prompt;
      expect(asked).toMatchObject({ kind: "plan", id: screen!.id });
      expect(asked?.plan_file).toBeUndefined();
      expect(asked?.body).not.toContain("The first step");
    });
  }, 4_000);

  test("a changed plan file is a new card, and an answer to the old one is refused", async () => {
    await planHerdr(async (transcript, planFile) => {
      const claudeTranscript = () => transcript;
      const before = await poll(claudeTranscript);
      writeFileSync(planFile, "# Plan\n\n1. A rewritten first step.\n4. The last step that fits the pane.\n");
      const after = await poll(claudeTranscript);
      expect(after?.id).not.toBe(before!.id);
      expect(after?.body).toContain("A rewritten first step.");
      const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
      const response = await handlePromptRequest(new Request(url, {
        method: "POST",
        body: JSON.stringify({ pane_id: "p_1", prompt_id: before!.id, option_index: 0 }),
      }), url, { claudeTranscript });
      expect(response!.status).toBe(409);
      expect(((await response!.json()) as { error: { code: string } }).error.code).toBe("prompt_changed");
    });
  }, 4_000);

  test("refuses an answer to a plan revision rewritten off-screen while another connection's typing lease held its key, typing and recording nothing (r4b)", async () => {
    await planHerdr(async (transcript, planFile) => {
      const claudeTranscript = () => transcript;
      typingLeases.fresh("p_1");
      const before = await poll(claudeTranscript);
      const revoked = Promise.withResolvers<number>();
      typingLeases.request("p_1", "holder", (frame) => { if (frame.type === "lease-revoke") revoked.resolve(frame.seq); });
      const mark = inputLedger.mark("p_1");
      const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
      const answering = handlePromptRequest(new Request(url, {
        method: "POST",
        body: JSON.stringify({ pane_id: "p_1", prompt_id: before!.id, option_index: 0 }),
      }), url, { claudeTranscript });
      const seq = await revoked.promise;
      // an off-screen step rewritten: the question and the selection the pane shows are the same
      writeFileSync(planFile, "# Plan\n\n1. A different first step, off the pane.\n4. The last step that fits the pane.\n");
      typingLeases.ack("p_1", "holder", seq);
      const response = (await answering)!;
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("prompt_changed");
      expect(planTyped).toEqual([]);
      expect(inputLedger.mark("p_1")).toBe(mark);
      // the refusal released its pass: another connection is granted at once
      const told: string[] = [];
      let granted = 0;
      typingLeases.request("p_1", "other", (frame) => { told.push(frame.type); if (frame.type === "lease-grant") granted = frame.seq; });
      expect(told).toEqual(["lease-grant"]);
      typingLeases.release("p_1", "other", granted);
    });
  }, 4_000);

  test("keeps the screen's text when the session has no plan file", async () => {
    await planHerdr(async (transcript, planFile) => {
      rmSync(planFile);
      const prompt = await poll(() => transcript);
      expect(prompt?.plan_file).toBeUndefined();
      expect(prompt?.body).toContain("The last step that fits the pane.");
    });
  }, 4_000);
});

// Captured from pi 0.87.1 driving its own dialogs: the pane's footer stays under the dialog,
// so the hint is near the end of the screen without being it.
describe("pi's dialogs", () => {
  const FOOTER = "\n────────────────────────────────────────\n/tmp/app\n0.0%/215k (auto)                                        some-model • medium\n";
  const piScreen = (body: string) => `────────────────────────────────────────\n\n${body}\n────────────────────────────────────────${FOOTER}`;
  const MENU_HINT = " ↑↓ navigate  enter select  escape/ctrl+c cancel";
  const select = piScreen(" Allow dangerous command?\n\n → Allow once\n   Always allow\n   Block\n" + MENU_HINT);

  test("reads an extension's select as its options, in pi's own order", () => {
    const prompt = parseInteractivePrompt("pi", select)!;
    expect(prompt.kind).toBe("question");
    expect(prompt.question).toBe("Allow dangerous command?");
    expect(prompt.options.map((option) => option.label)).toEqual(["Allow once", "Always allow", "Block"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
  });

  // As OmO 5.1.40 drew its init-deep advisor: pi's widget, Escape named `esc`, a timeout ticking in the title
  test("reads OmO's select, which names Escape esc and counts down in its title", () => {
    const omo = (seconds: number, title = "Init-deep") => piScreen(` ${title} (${seconds}s)\n\n → Run now\n   Skip this time\n   Never in this project\n   Never anywhere\n ↑↓ navigate  enter select  esc/ctrl+c cancel`);
    const prompt = parseInteractivePrompt("pi", omo(9))!;
    expect(prompt.fallback).toBeUndefined();
    expect(prompt.question).toBe("Init-deep (9s)");
    expect(prompt.options.map((option) => option.label)).toEqual(["Run now", "Skip this time", "Never in this project", "Never anywhere"]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
    expect(parseInteractivePrompt("pi", omo(8))!.id).toBe(prompt.id);
    expect(parseInteractivePrompt("pi", omo(9, "Reindex"))!.id).not.toBe(prompt.id);
    const input = parseInteractivePrompt("pi", piScreen(" Branch name?\n\n>\n enter submit  esc/ctrl+c cancel"))!;
    expect(input.custom_option_index).toBe(0);
  });

  test("reads a confirm as an approval, and declines it by pressing No", () => {
    const prompt = parseInteractivePrompt("pi", piScreen(" Clear session?\n All messages will be lost.\n\n → Yes\n   No\n" + MENU_HINT))!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Clear session?");
    expect(prompt.question).toBe("All messages will be lost.");
    expect(prompt.options.map((option) => option.label)).toEqual(["Yes", "No"]);
    // measured on pi: pressing "No" answers the confirmation false, where Escape would leave
    // it unanswered, so the card's decline presses the row it shows
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  // senpi asks a confirm as a select titled `${title}\n${message}`, so a timeout ticks at the end of the message
  test("keeps a timed confirm's card through its countdown, which ticks after its message", () => {
    const confirm = (seconds: number, message = "All messages will be lost.") => piScreen(` Clear session?\n ${message} (${seconds}s)\n\n → Yes\n   No\n ↑↓ navigate  enter select  esc/ctrl+c cancel`);
    const prompt = parseInteractivePrompt("pi", confirm(9))!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.question).toBe("All messages will be lost. (9s)");
    expect(parseInteractivePrompt("pi", confirm(8))!.id).toBe(prompt.id);
    expect(parseInteractivePrompt("pi", confirm(9, "Only this tab is cleared."))!.id).not.toBe(prompt.id);
    // a narrow pane can wrap `(10s)` onto a line of its own where `(9s)` still fits
    const wrappedCount = piScreen(" Clear session?\n All messages will be lost.\n (10s)\n\n \u2192 Yes\n   No\n \u2191\u2193 navigate  enter select  esc/ctrl+c cancel");
    expect(parseInteractivePrompt("pi", wrappedCount)!.id).toBe(prompt.id);
  });

  // senpi's text input counts down in its title
  test("keeps a timed input's card through its countdown, which ticks after its title", () => {
    const input = (seconds: number, title = "Branch name?") => piScreen(` ${title} (${seconds}s)\n\n>\n enter submit  esc/ctrl+c cancel`);
    const prompt = parseInteractivePrompt("pi", input(9))!;
    expect(prompt.custom_option_index).toBe(0);
    expect(prompt.question).toBe("Branch name? (9s)");
    expect(parseInteractivePrompt("pi", input(8))!.id).toBe(prompt.id);
    expect(parseInteractivePrompt("pi", input(9, "Tag name?"))!.id).not.toBe(prompt.id);
    // as senpi wraps a title at 46 columns: the count alone on the last line, as the count is
    const narrow = (seconds: number, grace = 30) => piScreen(` Restart with a grace period of (${grace}s)\n before deploying? (${seconds}s)\n\n>\n enter submit  esc/ctrl+c cancel`);
    const alone = (seconds: number) => piScreen(` What should the new release branch be named?\n (${seconds}s)\n\n>\n enter submit  esc/ctrl+c cancel`);
    expect(parseInteractivePrompt("pi", alone(8))!.id).toBe(parseInteractivePrompt("pi", alone(9))!.id);
    expect(parseInteractivePrompt("pi", narrow(8))!.id).toBe(parseInteractivePrompt("pi", narrow(9))!.id);
    expect(parseInteractivePrompt("pi", narrow(9, 60))!.id).not.toBe(parseInteractivePrompt("pi", narrow(9))!.id);
  });

  test("lets the chat type an answer to a dialog that wants text", () => {
    const prompt = parseInteractivePrompt("pi", piScreen(" Branch name?\n\n>\n enter submit  escape/ctrl+c cancel"))!;
    expect(prompt.question).toBe("Branch name?");
    expect(prompt.custom_option_index).toBe(0);
    // the `>` line already owns the input: an Enter typed before the answer submits the dialog
    // empty, and the answer is left behind to be typed into pi's own prompt
    // the line is emptied first: text typed into it in the terminal would stay around the answer
    expect(answerKeys(prompt, { custom_text: "feat/x" })).toEqual([{ keys: ["ctrl+k"] }, { keys: ["ctrl+u"] }, { text: "feat/x" }, { keys: ["enter"] }]);
  });

  // The wrap as pi 0.87.1 draws it in a pane 46 columns wide: a row three columns in, its rest one.
  test("reads an option a narrow pane wrapped as one option, so a tap lands on the row it names", () => {
    const narrow = piScreen(" Where should this change go next?\n\n → Keep it on the staging environment for now\n and wait for review\n   Deploy to production\n   Cancel\n\n ↑↓ navigate  enter select  escape/ctrl+c\n cancel\n");
    const prompt = parseInteractivePrompt("pi", narrow)!;
    expect(prompt.options.map((option) => option.label)).toEqual(['Keep it on the staging environment for now and wait for review', "Deploy to production", "Cancel"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    const second = piScreen(" Pick one\n\n → Cancel\n   Keep it on the staging environment for now\n and wait for review\n   Deploy to production\n\n ↑↓ navigate  enter select  escape/ctrl+c\n cancel\n");
    expect(parseInteractivePrompt("pi", second)!.options.map((option) => option.label)).toEqual(["Cancel", "Keep it on the staging environment for now and wait for review", "Deploy to production"]);
  });

  test("reads a confirm's wrapped message whole, under the dialog's own title", () => {
    const prompt = parseInteractivePrompt("pi", piScreen(" Delete the branch?\n This removes the local branch and its remote\n counterpart for good.\n\n → Yes\n   No\n\n ↑↓ navigate  enter select  escape/ctrl+c\n cancel\n"))!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Delete the branch?");
    expect(prompt.question).toBe("This removes the local branch and its remote counterpart for good.");
  });

  test("offers nothing once the dialog is answered, moved through, or never opened", () => {
    expect(parseInteractivePrompt("pi", select.replace("→ Allow once", "  Allow once").replace("   Always allow", " → Always allow"))).toBeNull();
    // an answered dialog leaves its hint on screen while pi carries on under it: the hint is
    // no longer near the end, so the card that was offered is withdrawn rather than reoffered
    expect(parseInteractivePrompt("pi", piScreen(" select -> Always allow\n" + MENU_HINT + "\n\n thinking\n more of the answer\n and yet more\n\n>" ))).toBeNull();
    // pi's own main prompt, and its slash palette: the palette ends in a row count rather than
    // this hint, and its rows are set out in two columns, which are commands, not answers
    expect(parseInteractivePrompt("pi", piScreen(""))).toBeNull();
    const palette = piScreen(" /model\n → settings                        Open settings menu\n   model                           Select model\n   tree                            Navigate session tree\n   (1/51)\n" + MENU_HINT);
    expect(parseInteractivePrompt("pi", palette)).toBeNull();
    // /tree navigates the session's branch, which the chat cannot undo: its hint says "↑/↓ move"
    expect(parseInteractivePrompt("pi", piScreen("   Session Tree\n  ↑/↓ move · ←/→ page · ctrl+←/→ branch · ctrl+x copy\n  Type to search:\n────────────────────────────────────────\n  an entry\n  (0/1)"))).toBeNull();
  });

  test("tells a dialog apart from another of the same shape", () => {
    const other = select.replace("Block", "Block and say why");
    expect(parseInteractivePrompt("pi", select)!.id).not.toBe(parseInteractivePrompt("pi", other)!.id);
    expect(parseInteractivePrompt("pi", select.replace("0.0%/215k (auto)", "12.3%/215k (auto)"))!.id).toBe(parseInteractivePrompt("pi", select)!.id);
  });

  test.skipIf(process.platform === "win32")("reads a pi select over OmO's usage and team status rows", () => {
    const dialog = piScreen(" Allow upload?\n\n → Yes\n   No\n ↑↓ navigate  enter select  esc/ctrl+c cancel");
    const team = "TPS 129.5 tok/s. Cache hit 96.8%, 615.2s\nteam:abc123:omo-\n";
    const compact = dialog.replace(FOOTER, "\n~/project • 7.8K/200K (3.9%) (auto) ...\n");
    for (const screen of [dialog, compact]) {
      const prompt = parseInteractivePrompt("pi", screen + team);
      expect(prompt?.kind).toBe("approval");
      expect(prompt?.fallback).toBeUndefined();
      expect(labels(prompt)).toEqual(["Yes", "No"]);
      for (const output of ["later output", "usage: git [--help]", "branch: command not found", "team: stopped", "team: build failed", "context: file missing", "worktree: unknown option"]) {
        expect(parseInteractivePrompt("pi", screen + team + output + "\n")).toBeNull();
      }
      expect(parseInteractivePrompt("pi", screen + team.replace("team:abc123:omo-", "❯ next"))).toBeNull();
      expect(parseInteractivePrompt("pi", screen + team.replace("96.8%", "988%"))).toBeNull();
    }
    expect(parseInteractivePrompt("pi", dialog.replace("/tmp/app\n", "") + team)).toBeNull();
    expect(parseInteractivePrompt("pi", dialog + "later output\nteam:abc123:omo-\n")).toBeNull();
  });

  test.skipIf(process.platform === "win32")("accepts up to four labeled pi status rows without reviving a buried dialog", () => {
    const dialog = piScreen(" Allow upload?\n\n → Yes\n   No\n ↑↓ navigate  enter select  esc/ctrl+c cancel");
    const status = ["worktree: main", "usage: 12%", "branch: dev", "context: 42%"];
    for (const count of [2, 3, 4]) {
      const screen = dialog + status.slice(0, count).join("\n");
      const prompt = parseInteractivePrompt("pi", screen);
      expect(prompt?.kind).toBe("approval");
      expect(prompt?.fallback).toBeUndefined();
      expect(labels(prompt)).toEqual(["Yes", "No"]);
      expect(parseInteractivePrompt("pi", screen + "\nMore output")).toBeNull();
    }
    expect(labels(parseInteractivePrompt("pi", dialog + "worktree: release/1.2\nusage: 12%\nbranch: fix/chat-2"))).toEqual(["Yes", "No"]);
    for (const name of ["[--help]", "[deleted]", "???", "--help", "release..test", "foo.lock", "a//b", "HEAD"]) {
      expect(parseInteractivePrompt("pi", dialog + `worktree: ${name}\nusage: 12%`)).toBeNull();
      expect(parseInteractivePrompt("pi", dialog + `worktree: main\nusage: 12%\nbranch: ${name}`)).toBeNull();
    }
    expect(parseInteractivePrompt("pi", dialog + "branch: dev\nusage: 12%")).toBeNull();
    expect(parseInteractivePrompt("pi", dialog + "worktree: main\nusage: 101%")).toBeNull();
    expect(parseInteractivePrompt("pi", dialog + status.join("\n") + "\nusage: 20%")).toBeNull();
    expect(parseInteractivePrompt("pi", dialog + "worktree: main\n> next\nusage: 12%")).toBeNull();
    expect(parseInteractivePrompt("pi", dialog + "worktree: main\nError: command failed")).toBeNull();
  });

  test("reads a select, confirm and input over an extension's status line in pi's footer", () => {
    for (const stats of ["0.0%/215k (auto)", "$0.000 (sub) 0.0%/215k (auto)", "$0.000 0.0%/215k (auto)"]) {
      const withStatus = (screen: string) => `${screen.replace("0.0%/215k (auto)", stats)}worktree: main · usage 12%\n`;
      expect(labels(parseInteractivePrompt("pi", withStatus(select)))).toEqual(["Allow once", "Always allow", "Block"]);
      const confirm = parseInteractivePrompt("pi", withStatus(piScreen(" Clear session?\n All messages will be lost.\n\n → Yes\n   No\n" + MENU_HINT)));
      expect(confirm?.kind).toBe("approval");
      expect(labels(confirm)).toEqual(["Yes", "No"]);
      const input = parseInteractivePrompt("pi", withStatus(piScreen(" Branch name?\n\n>\n enter submit  escape/ctrl+c cancel")));
      expect(input?.custom_option_index).toBe(0);
      expect(labels(input)).toEqual(["Type your answer"]);
      expect(parseInteractivePrompt("pi", `${withStatus(select)}Some later output\nand more\n`)).toBeNull();
    }
  });
});


describe("pi's thinking selector", () => {
  test("separates current/default/highlight across widths and keeps cursor movement out of identity", () => {
    const wide = parseInteractivePrompt("pi", piThinking(2))!;
    const narrow = parseInteractivePrompt("pi", piThinking(2, true))!;
    expect(wide.question).toBe("Select thinking level (currently medium)");
    expect(wide.own_text).toEqual({ question: { key: "Select thinking level (currently {level})", vars: { level: "medium" } } });
    expect(wide.id).toBe(EARLIER_BRIDGE_CARD_ID);
    expect(wide.options[2]).toEqual({ label: "max", description: "Maximum reasoning · default" });
    expect(narrow.options).toEqual(["off", "medium", "max"].map((label) => ({ label, description: null })));
    expect(narrow.question).toBe(wide.question);
    expect(parseInteractivePrompt("pi", piThinking(0))!.id).toBe(wide.id);
    expect(answerKeys(wide, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("offers only visible levels, even a single supported or filtered row", () => {
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    expect(labels(parseInteractivePrompt("pi", piThinking(4, true, levels)))).toEqual(levels);
    for (const query of ["", "max"]) {
      expect(labels(parseInteractivePrompt("pi", piThinking(0, true, ["max"], query)))).toEqual(["max"]);
    }
  });

  test("refuses empty, unknown, incomplete and stale drawings", () => {
    const screen = piThinking();
    for (const drawn of [
      piThinking(0, true, []), piThinking(0, true, ["unknown"]), screen.replace("Thinking Level", "Models"),
      screen.replace("> ", "search: "), screen.replace(PI_THINKING_HINT, "Enter to select"),
      screen.replace("→ ✓ medium", "  ✓ medium"), screen + "\nAnswer output\nMore output\n> next message",
      piThinking(1, true) + "\nAnswer output\nMore output\n> next message",
      screen.replace("    max", "    unknown"),
    ]) expect(parseInteractivePrompt("pi", drawn)).toBeNull();
  });

  test("reads the selector over an extension's status line in pi's footer", () => {
    for (const narrow of [false, true]) {
      for (const stats of ["0.0%/215k (auto)", "$0.000 (sub) 0.0%/215k (auto)", "$0.000 0.0%/215k (auto)"]) {
        const screen = `${piThinking(1, narrow).replace("0.0%/215k (auto)", stats)}\nworktree: main · usage 12%`;
        expect(labels(parseInteractivePrompt("pi", screen))).toEqual(["off", "medium", "max"]);
        expect(parseInteractivePrompt("pi", `${screen}\nAnswer output\nMore output`)).toBeNull();
      }
    }
  });
});

// Both screens captured from pi 0.87.1 running /model in a pane of its own, at 140 columns and
// at 46, with the catalogue already settled.
describe("pi's model list", () => {
  const FOOTER = "\n────────────────────────────────────────\n/tmp/app\n0.0%/215k (auto)                                        some-model • medium\n";
  const MODEL_HINT = " Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel";
  const wide = `────────────────────────────────────────

Only showing models from configured providers. Use /login to add providers.
>

→ ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default
    vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]
Could not refresh llama.cpp; showing cached models.
${MODEL_HINT}
────────────────────────────────────────${FOOTER}`;

  test("reads the catalogue, naming the model answering now", () => {
    const prompt = parseInteractivePrompt("pi", wide)!;
    expect(prompt.kind).toBe("question");
    expect(prompt.question).toBe("Select model (currently vllm/Qwen/Qwen3.8-27B [lwsa-platform])");
    expect(prompt.options.map((option) => option.label)).toEqual([
      "vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default",
      "vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]",
    ]);
    // pi's own notes sit among the rows — the refresh failure at column zero, `Model Name:`
    // indented — and none of them is a model pi can be switched to
    expect(prompt.options.length).toBe(2);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("navigates from where pi drew the cursor, which is the model in use", () => {
    const moved = wide.replace("→ ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default\n    vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]",
      "  ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default\n→ vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]");
    const prompt = parseInteractivePrompt("pi", moved)!;
    expect(prompt.question).toBe("Select model (currently vllm/Qwen/Qwen3.8-27B [lwsa-platform])");
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("voids a catalogue whose rows run out mid-name rather than offering the ones before it", () => {
    // a screen redrawn while pi is still writing it ends a row in the middle of its provider
    // bracket. Stopping there is right, but the rows before it were already collected, and
    // offering them is a catalogue pi never drew: the reader would count down into a list whose
    // rest does not exist, and the count the card shows would not be the list pi has.
    const cut = `────────────────────────────────────────

Only showing models from configured providers. Use /login to add providers.
>

→ ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default
    vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]
    another-model [provider-
${MODEL_HINT}
────────────────────────────────────────${FOOTER}`;
    expect(parseInteractivePrompt("pi", cut)).toBeNull();
  });

  // Captured from pi 0.87.1 running /model in a 46-column pane, the width a phone leaves it:
  // the hint splits across two lines, and so does a model's own name, which drops the provider's
  // bracket — the one mark that tells a row from pi's notes — onto a line of its own at column
  // zero, where it looks exactly like a note. Every check here is read off that capture.
  const narrow = `──────────────────────────────

Only showing models from configured providers.
Use /login to add providers.
>

→ ✓ vllm-flash/Qwen3.8-Flash-Next
[lwsa-platform] · default
    vllm/Qwen/Qwen3.8-27B [lwsa-platform]

  Model Name: qwen-3-8-flash

  Refreshing model catalogs…

  Enter to select · Ctrl+S to set as default ·
Escape/Ctrl+C to cancel
──────────────────────────────
/tmp/pn
0.0%/215k (auto)  vllm-flash/Qwen3.8-Flash-Nex
`;

  test("reads the catalogue off a phone's pane, joining the rows pi wrapped", () => {
    const prompt = parseInteractivePrompt("pi", narrow)!;
    expect(prompt).not.toBeNull();
    expect(prompt.options.map((option) => option.label)).toEqual([
      "vllm-flash/Qwen3.8-Flash-Next [lwsa-platform] · default",
      "vllm/Qwen/Qwen3.8-27B [lwsa-platform]",
    ]);
    expect(prompt.question).toBe("Select model (currently vllm-flash/Qwen3.8-Flash-Next [lwsa-platform])");
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("stops the catalogue at pi's notes, which the narrow pane indents like a row", () => {
    // `Model Name:` and `Refreshing model catalogs…` sit two spaces in, the same indentation a
    // wrapped row's tail carries, and neither is a model pi can be switched to
    const prompt = parseInteractivePrompt("pi", narrow)!;
    expect(prompt.options.some((option) => /Model Name|Refreshing/i.test(option.label))).toBe(false);
  });

  test("goes stale on a phone's pane once the wrapped hint is buried", () => {
    expect(parseInteractivePrompt("pi", narrow)).not.toBeNull();
    expect(parseInteractivePrompt("pi", `${narrow}Some later output\nand more\n`)).toBeNull();
  });

  test("says nothing rather than offer a model that is only half a name", () => {
    // a bracket cut mid-word is not a provider: joining it back would invent `lwsa- platform`
    const cut = `────────────────────────

>

→ ✓ vllm/Qwen/Qwen3.8-27B [lwsa-
    vllm-flash/Qwen3.8-Flash-Next
${MODEL_HINT}
────────────────────────${FOOTER}`;
    expect(parseInteractivePrompt("pi", cut)).toBeNull();
    const one = wide.replace("    vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]\n", "");
    expect(parseInteractivePrompt("pi", one)).toBeNull();
    expect(parseInteractivePrompt("pi", wide.replace("→ ✓ vllm/Qwen", "  ✓ vllm/Qwen"))).toBeNull();
  });

  // Captured from pi 0.87.1 running /login in a 46-column pane. `↑↓ navigate` carries no `·`, so
  // pi keeps its footer under this dialog as it does everywhere else, and the hint's own wrap puts
  // it four lines from the bottom — further than a three-line window reaches. A phone leaves pi
  // exactly this wide, so every dialog it can be asked had no card at that width.
  const login = `──────────────────────────────

 Login

 Choose how to sign in.

 → Sign in with an account
   Sign in with an API key

 ↑↓ navigate  enter select  escape/ctrl+c
 cancel
──────────────────────────────
/tmp/pr
0.0%/215k (auto)  vllm-flash/Qwen3.8-Flash-Nex
`;

  test("reads a dialog whose wrapped hint sits over pi's footer", () => {
    const prompt = parseInteractivePrompt("pi", login)!;
    expect(prompt).not.toBeNull();
    expect(prompt.options.map((option) => option.label)).toEqual([
      "Sign in with an account",
      "Sign in with an API key",
    ]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("goes stale on a phone's pane once a wrapped dialog hint is buried", () => {
    expect(parseInteractivePrompt("pi", login)).not.toBeNull();
    // pi keeps the answered dialog on screen; what comes after buries the hint, and a card still
    // open then would press keys into whatever the pane shows by then
    expect(parseInteractivePrompt("pi", `${login}Some later output\nand more\n`)).toBeNull();
  });

  test("goes stale once the list is answered and buried", () => {
    expect(parseInteractivePrompt("pi", wide)).not.toBeNull();
    // pi keeps the answered list on screen; the next request's output buries the hint under it,
    // and the card must not stay open offering a switch into whatever the pane shows by then
    expect(parseInteractivePrompt("pi", `${wide}\nSome later output\nand more`)).toBeNull();
  });

  // As pi 1.4.0 drew /model in a 68-column pane with a usage extension's `ctx.ui.setStatus`: pi
  // joins every status into a third footer line under the meter, truncated rather than wrapped.
  const status = `────────────────────────────────────────────────────────────────────

Only showing models from configured providers. Use /login to add
providers.

>

→ ✓ claude-opus-5-5 [pi-claude-cli] · default
    gpt-4.1 [openai]
    gpt-4o [openai]
  (1/58)

  Model Name: Claude Opus 5.5

  Model catalogs refreshed.

  Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to
cancel
────────────────────────────────────────────────────────────────────
~/app (main)
↑52 ↓5.3k R460k W33k CH98.9% $0.461 (sub) 3.7%/1.0M (auto)  claude-o
Claude: 5h 12% (4h 4m) · 7d 12% (6d 8h) | Codex: 5h 0% (4h 55m) ·...
`;

  test("reads the list over an extension's status line in pi's footer", () => {
    const prompt = parseInteractivePrompt("pi", status)!;
    expect(prompt).not.toBeNull();
    expect(prompt.question).toBe("Select model (currently claude-opus-5-5 [pi-claude-cli])");
    expect(labels(prompt)).toEqual(["claude-opus-5-5 [pi-claude-cli] · default", "gpt-4.1 [openai]", "gpt-4o [openai]"]);
    // the status line is allowed only under the stats line: output under the footer still buries the list
    expect(parseInteractivePrompt("pi", `${status}Some later output\nand more\n`)).toBeNull();
    expect(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, "\nprogress 50%/100 done\n"))).toBeNull();
    const under = (line: string) => status.replace(/Claude: 5h.*\n$/, `${line}\n`);
    for (const prompt of ["❯ a new message", "› next", "> next", "$ ", "# ", "user@host:~/app$", "user@host ~/app (main)>", "➜  app git:(main)"]) {
      expect(parseInteractivePrompt("pi", under(prompt))).toBeNull();
    }
    // output that only starts like the stats line, or a stats line without pi's folder line above it, is not pi's footer
    for (const stats of ["$1 total", "↑2 items", "R3 rows", "CH5 done", "10 %/100"]) {
      expect(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, `\n${stats}\n`))).toBeNull();
    }
    expect(parseInteractivePrompt("pi", status.replace("~/app (main)\n", "build finished\n"))).toBeNull();
    for (const shown of ["$0.42 today", "#1234 open", "usage 12%"]) expect(parseInteractivePrompt("pi", under(shown))).not.toBeNull();
    // a narrow pane cuts the stats line before its meter, as pi cuts that line at 48 columns
    const narrow = status.replace("$0.461 (sub) 3.7%/1.0M (auto)  claude-o", "$0.461 (sub) 3.7...");
    expect(labels(parseInteractivePrompt("pi", narrow))).toEqual(labels(parseInteractivePrompt("pi", status)));
    for (const stats of ["$0.000 (sub) 0.0%/1.0M (auto)", "$0.000 0.0%/200k", "$0.000 (sub) ?/200k"]) {
      expect(labels(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, `\n${stats}\n`)))).toEqual(labels(prompt));
    }
    for (const stats of ["$0.000 total", "$0.000 (sub) progress 50%/100 done"]) {
      expect(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, `\n${stats}\n`))).toBeNull();
    }
    expect(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, "\n0.0%/200k (auto)\n"))).not.toBeNull();
    expect(parseInteractivePrompt("pi", status.replace(/\n↑52 .*\n/, "\n?/200k\n"))).not.toBeNull();
  });
});

// Claude Code 2.1.290 running /model in a pane of its own, captured at 120 columns, at 46 by 40
// and at 46 by 24. The list held twelve models; the twelfth was never drawn in a capture, so
// the fixtures that draw a window stop at the eleventh and count it.

describe("Claude Code's model list", () => {
  test("reads the rows it draws, naming the model in use and counting the ones it holds back", () => {
    const captured = `❯ /model

${"─".repeat(120)}
  Select model
  Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names,
  specify with --model.

    1.  Default (recommended)  Fable 5.1
  ❯ 2.  Opus 5.5 ✔             For complex work and everyday tasks
    3.  Fable 5.1              For your toughest challenges
    4.  Sonnet 5.5             Most efficient for simpler tasks
    5.  Haiku 4.5              Fastest for quick answers
    6.  Sonnet 5               Efficient for routine tasks
    7.  Opus 5                 Best for everyday, complex tasks
    8.  Fable 5                Most capable for your hardest and longest-running tasks
    9.  Opus 4.8               Best for everyday, complex tasks
  ↓ 10. Opus 4.7               Best for everyday, complex tasks
     … +2 models

  ◐ Medium effort (default) ←/→ to adjust

  Enter to set as default · s to use this session only · Esc to cancel
`;
    expect(claudeModelList(1)).toBe(captured);
    const prompt = parseInteractivePrompt("claude", captured)!;
    expect(prompt).toMatchObject({ agent: "claude", kind: "question", title: "", body: null, multi_select: false, custom_option_index: null });
    expect(prompt.question).toBe("Select model for this session (currently Opus 5.5). 2 more models are listed in the terminal.");
    expect(prompt.options).toEqual(CLAUDE_MODELS.slice(0, 10).map(([label, description]) => ({ label, description })));
    // herdr reports the pane idle while the list waits: no other agent's reader takes it for its own
    for (const agent of ["codex", "omp", "pi", "omo", ""]) expect(parseInteractivePrompt(agent, captured)).toBeNull();
  });

  test("is one card wherever the cursor stands, whatever effort the row under it would run at", () => {
    const first = parseInteractivePrompt("claude", claudeModelList(1))!;
    for (const at of [0, 2, 4, 9]) expect(parseInteractivePrompt("claude", claudeModelList(at))!.id).toBe(first.id);
  });

  test("reads a window further down the list, and the last row with the cursor on it", () => {
    const scrolled = claudeModelList(10, 1);
    expect(scrolled).toContain("  ↑ 2.  Opus 5.5 ✔             For complex work and everyday tasks\n");
    expect(scrolled).toContain("  ❯ 11. Opus 4.6               Best for everyday, complex tasks\n     … +1 model\n");
    const prompt = parseInteractivePrompt("claude", scrolled)!;
    expect(labels(prompt)).toEqual(CLAUDE_MODELS.slice(1, 11).map(([name]) => name));
    expect(prompt.question).toBe("Select model for this session (currently Opus 5.5). 2 more models are listed in the terminal.");
    expect(parseInteractivePrompt("claude", claudeModelList(1, 1))!.id).toBe(prompt.id);
    expect(prompt.id).not.toBe(parseInteractivePrompt("claude", claudeModelList(1))!.id);
    expect(parseInteractivePrompt("claude", claudeModelList(4, 2))!.question).toBe("Select model for this session. 3 more models are listed in the terminal.");
  });

  test("reads the list by family that another session drew, with nothing held back", () => {
    // captured from the same Claude Code a few minutes apart: five rows, the name in what a row says
    const families = `   Select model
   Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names,
   specify with --model.

   ❯ 1. Default (recommended) ✔  Opus 5.5 · Best for everyday, complex tasks
     2. Opus                     Opus 5.5 · Best for everyday, complex tasks
     3. Fable                    Fable 5.1 · Most capable for your hardest and longest-running tasks
     4. Sonnet                   Sonnet 5.5 · Efficient for routine tasks
     5. Haiku                    Haiku 4.5 · Fastest for quick answers

   ◐ Medium effort (default) ←/→ to adjust

   Enter to set as default · s to use this session only · Esc to cancel
`;
    const prompt = parseInteractivePrompt("claude", families)!;
    expect(prompt.question).toBe("Select model for this session (currently Default)");
    expect(prompt.options).toEqual([
      { label: "Default (recommended)", description: "Opus 5.5 · Best for everyday, complex tasks" },
      { label: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks" },
      { label: "Fable", description: "Fable 5.1 · Most capable for your hardest and longest-running tasks" },
      { label: "Sonnet", description: "Sonnet 5.5 · Efficient for routine tasks" },
      { label: "Haiku", description: "Haiku 4.5 · Fastest for quick answers" },
    ]);
  });

  // 46 columns by 24 lines, the pane a phone leaves: the title has scrolled off the top, Claude
  // draws five rows of the twelve, and what a row says wraps under itself
  const PHONE = `  becomes the default for new sessions. For
  other/previous model names, specify with
  --model.

    1.  Default (recommended)  Fable 5.1
  ❯ 2.  Opus 5.5 ✔             For complex
                               work and
                               everyday
                               tasks
    3.  Fable 5.1              For your
                               toughest
                               challenges
    4.  Sonnet 5.5             Most
                               efficient for
                               simpler
                               tasks
  ↓ 5.  Haiku 4.5              Fastest for
                               quick answers
     … +7 models

  ◐ Medium effort (default) ←/→ to adjust

  Enter to set as default · s to use this
  session only · Esc to cancel
`;

  test("reads the list off a phone's pane, with its title scrolled off and its rows wrapped", () => {
    const prompt = parseInteractivePrompt("claude", PHONE)!;
    expect(prompt.question).toBe("Select model for this session (currently Opus 5.5). 7 more models are listed in the terminal.");
    expect(prompt.options).toEqual(CLAUDE_MODELS.slice(0, 5).map(([label, description]) => ({ label, description })));
    // the same pane 40 lines tall draws ten rows, and cuts the one word longer than its column:
    // it stays cut as the pane shows it, since a line that fills its column says nothing of a space
    const cut = `    7.  Opus 5                 Best for
                               everyday,
                               complex tasks
  ❯ 8.  Fable 5                Most capable
                               for your
                               hardest and
                               longest-runni
                               ng tasks
    9.  Opus 4.8               Best for
                               everyday,
                               complex tasks
  ↓ 10. Opus 4.7               Best for
                               everyday,
                               complex tasks
     … +2 models

  ● High effort (default) ←/→ to adjust

  Enter to set as default · s to use this
  session only · Esc to cancel
`;
    expect(parseInteractivePrompt("claude", cut)!.options).toEqual(CLAUDE_MODELS.slice(6, 10).map(([label, description]) => ({ label, description: description.replace("longest-running", "longest-runni ng") })));
  });

  test("picks with s, the key for this session only, and never with Enter", () => {
    const prompt = parseInteractivePrompt("claude", claudeModelList(1))!;
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ text: "s" }]);
    expect(answerKeys(prompt, { option_index: 4 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] }, { text: "s" }]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { text: "s" }]);
    expect(answerKeys(parseInteractivePrompt("claude", claudeModelList(10, 1))!, { option_index: 7 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { text: "s" }]);
    expect(() => answerKeys(prompt, { custom_text: "opus" })).toThrow();
    expect(() => answerKeys(prompt, { option_index: 10 })).toThrow();
  });

  test("offers no card for a list that is not waiting, or that names no key for this session", () => {
    expect(parseInteractivePrompt("claude", CLAUDE_MODEL_CLOSED)).toBeNull();
    expect(parseInteractivePrompt("claude", `${claudeModelList(1)}Some later output\nand more\n`)).toBeNull();
    expect(registry.waits("claude", `${claudeModelList(1)}Some later output\nand more\n`)).toBe(false);
    expect(registry.waits("claude", claudeModelList(1))).toBe(true);
    const wrapped = claudeModelList(1).replace(CLAUDE_MODEL_HINT, "  Enter to set as\n  default · s to use\n  this session\n  only · Esc to\n  cancel");
    expect(registry.waits("claude", wrapped)).toBe(true);
    // Claude's own footer under the open list, the session's rule and its task list, is no later output: also under a wrapped hint
    expect(registry.waits("claude", `${claudeModelList(1)}──────────── Session name ─\n`)).toBe(true);
    expect(registry.waits("claude", `${wrapped}──────────── Session name ─\n`)).toBe(true);
    expect(registry.waits("claude", `${wrapped}──────────── Session name ─\n  3 tasks (0 done, 1 in progress, 2 open)\n  ◼ 구현\n    Running tests…\n  ◻ 검증\n  ◻ 정리\n`)).toBe(true);
    expect(registry.waits("claude", `${wrapped}⏺ Kept the model.\n──────────── Session name ─\n`)).toBe(false);
    // a list that takes Enter alone would save the pick as the default: not this card's to press
    expect(parseInteractivePrompt("claude", claudeModelList(1, 0, 10, "  Enter to set as default · Esc to cancel"))).toBeNull();
    expect(parseInteractivePrompt("claude", claudeModelList(1, 0, 10, "  Enter to confirm · Esc to cancel"))).toBeNull();
  });

  test("offers no card for rows it cannot read as the list drew them", () => {
    const list = claudeModelList(1);
    expect(parseInteractivePrompt("claude", list.replace("  ❯ 2. ", "    2. "))).toBeNull();
    expect(parseInteractivePrompt("claude", list.replace("    4. ", "  ❯ 4. "))).toBeNull();
    // a name the pane cut in two stands under its row at the name's own column.
    const split = PHONE.replace("    1.  Default (recommended)  Fable 5.1", "    1.  Default\n        (recommended)          Fable 5.1");
    expect(parseInteractivePrompt("claude", split)).not.toBeNull();
    expect(labels(parseInteractivePrompt("claude", split))).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 4.5"]);
    expect(parseInteractivePrompt("claude", split)!.question).toBe("Select model for this session (currently Opus 5.5). 8 more models are listed in the terminal.");
    expect(parseInteractivePrompt("claude", PHONE.replace("  ↓ 5.  Haiku 4.5              Fastest for\n                               quick answers", "  ↓ 5.  Haiku\n        4.5                    Fastest"))).toBeNull();
    expect(parseInteractivePrompt("claude", claudeModelList(1, 1, 1))).toBeNull();
    expect(parseInteractivePrompt("claude", list.replace("\n\n  ◐ Medium", "\n\n  one\n  two\n  three\n  ◐ Medium"))).toBeNull();
  });

  test("reads a wrapped line by its column, whatever it begins with", () => {
    // what a row says can wrap onto a line that begins like a row of its own
    const numbered = PHONE.replace("                               work and\n                               everyday", "                               work and\n                               3. everyday");
    expect(numbered).not.toBe(PHONE);
    const prompt = parseInteractivePrompt("claude", numbered)!;
    expect(labels(prompt)).toEqual(CLAUDE_MODELS.slice(0, 5).map(([name]) => name));
    expect(prompt.options[1]!.description).toBe("For complex work and 3. everyday tasks");
  });

  test("takes no numbered line above the list for one of its rows", () => {
    const answered = `● Here are the steps:\n  1. Read the file\n  2. Run the tests\n\n${claudeModelList(1)}`;
    expect(labels(parseInteractivePrompt("claude", answered))).toEqual(CLAUDE_MODELS.slice(0, 10).map(([name]) => name));
    // even right above the window with its count running on into it: `↑` is the window's first row
    const window = claudeModelList(10, 1);
    const ranOn = `● Options:\n  1. Keep it\n${window.slice(window.indexOf("  ↑ 2. "))}`;
    expect(ranOn).toContain("  1. Keep it\n  ↑ 2.  Opus 5.5 ✔");
    expect(labels(parseInteractivePrompt("claude", ranOn))).toEqual(CLAUDE_MODELS.slice(1, 11).map(([name]) => name));
    // and `↓` is its last: a numbered line right under that row is none of the list's
    const under = claudeModelList(1).replace("     … +2 models\n", "    11. Read the file\n");
    expect(under).toContain("  ↓ 10. Opus 4.7               Best for everyday, complex tasks\n    11. Read the file\n");
    expect(parseInteractivePrompt("claude", under)).toBeNull();
  });
});

// Codex 0.160.1 running /model in a pane of its own, captured at 120 columns and at 46 by 24:
// the list of models, the reasoning levels behind a model's row, and the list behind "More
// reasoning…". The footer is the one Codex draws for the row under the cursor.
describe("Claude Code's effort slider", () => {
  test("reads the levels it draws, whatever level ▲ stands over", () => {
    const captured = `❯ /effort
${"─".repeat(120)}
  Effort

                             Faster                             Smarter
                             ──────────▲───────────────────────────────      Ultracode  off
                             low     medium     high     xhigh      max      Tab to toggle


  ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel
`;
    expect(claudeEffort(1)).toBe(captured);
    const prompt = parseInteractivePrompt("claude", captured)!;
    expect(prompt).toMatchObject({ agent: "claude", kind: "question", title: "", question: "Set effort for this session", body: null, multi_select: false, custom_option_index: null });
    expect(labels(prompt)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode on"]);
    expect(prompt.own_text).toEqual({
      question: { key: "Set effort for this session" },
      labels: { 5: { key: "Turn Ultracode on" } },
      descriptions: { 5: { key: "Keeps the effort level, for this session only" } },
    });
    for (const at of [0, 2, 3, 4]) expect(parseInteractivePrompt("claude", claudeEffort(at))!.id).toBe(prompt.id);
    // herdr reports the pane idle while the slider waits: no other agent's reader takes it for its own
    for (const agent of ["codex", "omp", "pi", "omo", ""]) expect(parseInteractivePrompt(agent, captured)).toBeNull();
  });

  test("reads 2.1.301's slider, which describes the level between the names and the hint", () => {
    // captures from Claude Code 2.1.301: one line under the names at low, two at max
    const rule = "▔".repeat(120);
    const low = `❯ /effort
${rule}
   Effort

                             Faster                             Smarter
                             ─▲────────────────────────────────────────      Ultracode  off
                             low     medium     high     xhigh      max      Tab to toggle

                                    ~0.7x the estimated cost of medium (the default)


   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel
`;
    const max = `❯ /effort
${rule}
   Effort

                             Faster                             Smarter
                             ────────────────────────────────────────▲─      Ultracode  off
                             low     medium     high     xhigh      max      Tab to toggle

    May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.
    (~5.2x)

   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel
`;
    const atLow = parseInteractivePrompt("claude", low)!;
    expect(labels(atLow)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode on"]);
    expect(answerKeys(atLow, { option_index: 2 })).toEqual([{ keys: ["right"] }, { keys: ["right"] }, { text: "s" }]);
    const atMax = parseInteractivePrompt("claude", max)!;
    expect(atMax.id).toBe(atLow.id);
    expect(answerKeys(atMax, { option_index: 3 })).toEqual([{ keys: ["left"] }, { text: "s" }]);
    const wrapped = max.replace("Use sparingly for the hardest tasks.", "\n    Use sparingly\n    for the hardest tasks.");
    expect(labels(parseInteractivePrompt("claude", wrapped)!)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode on"]);
  });

  test("moves with ←/→ from the level ▲ is over and picks with s, never with Enter", () => {
    const prompt = parseInteractivePrompt("claude", claudeEffort(2))!;
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ text: "s" }]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["left"] }, { keys: ["left"] }, { text: "s" }]);
    expect(answerKeys(prompt, { option_index: 4 })).toEqual([{ keys: ["right"] }, { keys: ["right"] }, { text: "s" }]);
    expect(answerKeys(parseInteractivePrompt("claude", claudeEffort(4))!, { option_index: 3 })).toEqual([{ keys: ["left"] }, { text: "s" }]);
    // Ultracode's switch: Tab flips it in the dialog, and only `s` applies it, at the level ▲ is over
    expect(answerKeys(prompt, { option_index: 5 })).toEqual([{ keys: ["tab"] }, { text: "s" }]);
    expect(() => answerKeys(prompt, { custom_text: "high" })).toThrow();
    expect(() => answerKeys(prompt, { option_index: 6 })).toThrow();
  });

  test("reads the slider while Ultracode is on, which draws Claude's own line under the names (#2232)", () => {
    const recorded = (state: string) => readFileSync(new URL(`../fixtures/claude-effort-2.1.311-${state}-120.txt`, import.meta.url), "utf8");
    expect(recorded("on").endsWith(claudeEffort(3, CLAUDE_EFFORT_HINT, "on").replace("❯ /effort\n", ""))).toBe(true);
    expect(recorded("off").endsWith(claudeEffort(3).replace("❯ /effort\n", ""))).toBe(true);
    expect(recorded("none").endsWith(claudeEffort(3, CLAUDE_EFFORT_HINT, null).replace("❯ /effort\n", ""))).toBe(true);
    const on = parseInteractivePrompt("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, "on"))!;
    expect(labels(on)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode off"]);
    expect(on.own_text?.labels).toEqual({ 5: { key: "Turn Ultracode off" } });
    expect(on.options[5]!.description).toBe("Keeps the effort level, for this session only");
    for (const at of [0, 1, 3, 4]) expect(parseInteractivePrompt("claude", claudeEffort(at, CLAUDE_EFFORT_HINT, "on"))!.id).toBe(on.id);
    expect(on.id).not.toBe(parseInteractivePrompt("claude", claudeEffort(2))!.id);
    expect(answerKeys(on, { option_index: 0 })).toEqual([{ keys: ["left"] }, { keys: ["left"] }, { text: "s" }]);
    expect(answerKeys(on, { option_index: 5 })).toEqual([{ keys: ["tab"] }, { text: "s" }]);
    expect(parseInteractivePrompt("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, "on").replace("dynamic workflows on every task", "dynamic workflows…"))!.id).toBe(on.id);
    expect(registry.waits("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, "on"))).toBe(true);
    expect(parseInteractivePrompt("claude", CLAUDE_ULTRACODE_SET)).toBeNull();
    expect(registry.waits("claude", CLAUDE_ULTRACODE_SET)).toBe(false);
  });

  test("offers no switch row where the slider draws no switch, or names a key the card does not send", () => {
    const none = parseInteractivePrompt("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, null))!;
    expect(labels(none)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(() => answerKeys(none, { option_index: 5 })).toThrow();
    for (const key of ["ctrl+u", "Shift+Tab", "ctrl+x ctrl+u"]) {
      for (const state of ["on", "off"] as const) {
        const rebound = parseInteractivePrompt("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, state, key));
        expect(labels(rebound), `${key} ${state}`).toEqual(["low", "medium", "high", "xhigh", "max"]);
      }
    }
    // or unbound it: Claude draws the switch's state alone, no key's line with it
    for (const state of ["on", "off"] as const) {
      const unbound = parseInteractivePrompt("claude", claudeEffort(2, CLAUDE_EFFORT_HINT, state).replace("      Tab to toggle", ""));
      expect(labels(unbound), state).toEqual(["low", "medium", "high", "xhigh", "max"]);
      expect(parsedByPublicPrompt.get(unbound!)?.claudeUltracode, state).toBe(state === "on");
    }
  });

  test("offers no card where the switch and Claude's line for it disagree, or the switch is half drawn", () => {
    const on = claudeEffort(2, CLAUDE_EFFORT_HINT, "on");
    const off = claudeEffort(2);
    const broken = [
      on.replace("Ultracode  on", "Ultracode  off"),
      off.replace("Ultracode  off", "Ultracode  on"),
      // a drawn switch keeps the line under the names for its own: no level's description there
      off.replace("Tab to toggle\n\n", "Tab to toggle\n     May use excessive tokens resulting in long response times or overthinking.\n"),
      off.replace("      Ultracode  off", ""),
      claudeEffort(2, CLAUDE_EFFORT_HINT, null).replace("max\n\n", "max\n                             Tab to toggle\n\n"),
      claudeEffort(2, CLAUDE_EFFORT_HINT, null).replace("max\n\n", "max\n                             Ultracode: dynamic workflows on every task\n"),
      off.replace("Tab to toggle\n\n\n", "Tab to toggle\n\n\n                       Ultracode  off\n                       Tab to toggle\n\n"),
      off.replace("      Tab to toggle\n\n\n", "\n\n\n                       Ultracode  off\n\n"),
    ];
    for (const screen of broken) {
      expect(parseInteractivePrompt("claude", screen), screen).toBeNull();
      expect(registry.waits("claude", screen)).toBe(true);
    }
  });

  test("reads the slider of a pane under 70 columns, its switch on two lines of its own under the names", () => {
    // as Claude Code 2.1.311 draws it at 60 columns, the hint wrapped too
    const narrow = (at: number, ultracode: "on" | "off") => `❯ /effort\n${"─".repeat(60)}\n  Effort\n\n         Faster                             Smarter\n`
      + `         ${"─".repeat(CLAUDE_EFFORT_ARROW[at]!)}▲${"─".repeat(41 - CLAUDE_EFFORT_ARROW[at]!)}\n         low     medium     high     xhigh      max\n`
      + `${ultracode === "on" ? "         Ultracode: dynamic workflows on every task" : ""}\n\n                       Ultracode  ${ultracode}\n                       Tab to toggle\n\n`
      + "  ←/→ to adjust · Enter to confirm · s for this session\n  only · Esc to cancel\n";
    const off = parseInteractivePrompt("claude", narrow(3, "off"))!;
    expect(labels(off)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode on"]);
    expect(answerKeys(off, { option_index: 2 })).toEqual([{ keys: ["left"] }, { text: "s" }]);
    const on = parseInteractivePrompt("claude", narrow(3, "on"))!;
    expect(labels(on)).toEqual(["low", "medium", "high", "xhigh", "max", "Turn Ultracode off"]);
    expect(parseInteractivePrompt("claude", narrow(0, "on"))!.id).toBe(on.id);
    const wrapped = narrow(3, "off").replace("high     xhigh      max", "high\n         xhigh      max");
    expect(parseInteractivePrompt("claude", wrapped)).toBeNull();
    expect(registry.waits("claude", wrapped)).toBe(true);
    // a switch drawn twice, its key drawn twice or right under the names, or a key line without its
    // state is no drawing of Claude's. A state line alone is: the key unbound
    const drawn = narrow(3, "off");
    for (const screen of [
      drawn.replace("Tab to toggle\n", "Tab to toggle\n                       Ultracode  off\n                       Tab to toggle\n"),
      drawn.replace("Tab to toggle\n", "Tab to toggle\n                       Tab to toggle\n"),
      drawn.replace("                       Tab to toggle\n", "").replace("Ultracode  off\n", "Ultracode  off\n                       Ultracode  off\n"),
      drawn.replace("                       Ultracode  off\n", ""),
      drawn.replace("max\n", "max\n                       Tab to toggle\n"),
    ]) expect(parseInteractivePrompt("claude", screen), screen).toBeNull();
    expect(labels(parseInteractivePrompt("claude", drawn.replace("                       Tab to toggle\n", ""))))
      .toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  test("offers no card for a slider that is not waiting, or that it cannot read", () => {
    expect(parseInteractivePrompt("claude", CLAUDE_EFFORT_SET)).toBeNull();
    expect(parseInteractivePrompt("claude", `${claudeEffort(2)}Some later output\nand more\n`)).toBeNull();
    expect(registry.waits("claude", `${claudeEffort(2)}Some later output\nand more\n`)).toBe(false);
    expect(registry.waits("claude", claudeEffort(2))).toBe(true);
    expect(registry.waits("claude", CLAUDE_EFFORT_SET)).toBe(false);
    // a slider that takes Enter alone would save the level as the default: not this card's to press
    expect(parseInteractivePrompt("claude", claudeEffort(2, "  ←/→ to adjust · Enter to confirm · Esc to cancel"))).toBeNull();
    const wrapped = claudeEffort(2).replace("low     medium     high     xhigh      max      Tab to toggle", "low     medium     high\n  xhigh      max");
    expect(parseInteractivePrompt("claude", wrapped)).toBeNull();
    expect(registry.waits("claude", wrapped)).toBe(true);
    const between = claudeEffort(2).replace(`${"─".repeat(20)}▲${"─".repeat(21)}`, `${"─".repeat(15)}▲${"─".repeat(26)}`);
    expect(between).not.toBe(claudeEffort(2));
    expect(parseInteractivePrompt("claude", between)).toBeNull();
  });
});

describe("Codex's model lists", () => {
  test("reads the list of models, whose rows open the next list", () => {
    const captured = `  Select Model and Effort


  1. GPT-6.1-Sol (default)  Latest workhorse model for coding and everyday work.
› 2. GPT-6-Astra (current)  Frontier intelligence for the most demanding work.
  3. GPT-6-Sol              Previous generation workhorse model.
  4. GPT-6-Luna             Fast and affordable model for easier tasks.
  5. GPT-5.6-Sol            Older generation workhorse model.
  6. GPT-5.6-Terra          Older balanced model for straightforward work.
  7. GPT-5.6-Luna           Older fast and efficient model.

  enter select · esc back
`;
    expect(codexModels(1)).toBe(`${CODEX_HEAD}${captured}`);
    const prompt = parseInteractivePrompt("codex", codexModels(1))!;
    expect(prompt).toMatchObject({ agent: "codex", kind: "question", title: "", body: null, multi_select: false, custom_option_index: null });
    expect(prompt.question).toBe("Select model for this session (currently GPT-6-Astra)");
    expect(prompt.options).toEqual(CODEX_MODELS.map(([label, description]) => ({ label, description })));
    expect(answerKeys(prompt, { option_index: 3 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { pick: true }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ pick: true }]);
    for (const agent of ["claude", "omp", "pi", "omo", ""]) expect(parseInteractivePrompt(agent, codexModels(1))).toBeNull();
  });

  test("reads a model's reasoning levels without the row that opens the advanced ones", () => {
    const captured = `  Select Reasoning Level for GPT-6-Astra


  1. Low                         Fast responses with lighter reasoning
› 2. Medium (default) (current)  Balances speed and reasoning depth for everyday tasks
  3. High                        Greater reasoning depth for complex problems
  4. Extra high                  Extra high reasoning depth for complex problems
  5. More reasoning…             Max and Ultra consume usage limits faster

  enter default · s session · esc back
`;
    expect(codexLevels(1)).toBe(`${CODEX_HEAD}${captured}`);
    const prompt = parseInteractivePrompt("codex", codexLevels(1))!;
    // "More reasoning…" takes Enter, beside levels whose Enter saves a default: left to the terminal
    expect(prompt.question).toBe("Select reasoning level for GPT-6-Astra for this session (currently Medium). More levels are listed in the terminal.");
    expect(prompt.options).toEqual(CODEX_LEVELS.slice(0, 4).map(([label, description]) => ({ label, description })));
    expect(() => answerKeys(prompt, { option_index: 4 })).toThrow();
    expect(codexLevels(4)).toContain("› 5. More reasoning…             Max and Ultra consume usage limits faster\n\n  enter select · esc back\n");
    const onMore = parseInteractivePrompt("codex", codexLevels(4))!;
    expect(onMore.id).toBe(prompt.id);
    expect(answerKeys(onMore, { option_index: 2 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { pick: true }]);
    const opener = codexList("Select Reasoning Level for GPT-6-Astra", CODEX_LEVELS.slice(0, 4), 2, () => CODEX_OPENS);
    expect(labels(parseInteractivePrompt("codex", opener))).toEqual(["Low", "Medium (default)", "Extra high"]);
    expect(parseInteractivePrompt("codex", codexLevels(1, "GPT-6-Sol"))!.id).not.toBe(prompt.id);
  });

  test("reads the advanced levels with what Codex says over them, wrapped by a phone's pane", () => {
    const wide = `${CODEX_HEAD}  Advanced Reasoning
  ⚠ Consumes usage limits faster


› 1. Max    For difficult problems when quality matters more than speed · higher usage
  2. Ultra  For demanding work using multiple agents · highest usage

  enter default · s session · esc back
`;
    const prompt = parseInteractivePrompt("codex", wide)!;
    expect(prompt.question).toBe("Select advanced reasoning for this session");
    expect(prompt.body).toBe("⚠ Consumes usage limits faster");
    expect(prompt.options).toEqual([
      { label: "Max", description: "For difficult problems when quality matters more than speed · higher usage" },
      { label: "Ultra", description: "For demanding work using multiple agents · highest usage" },
    ]);
    // the capture at 46 columns, with the cursor moved to Ultra, whose Enter applies it at once
    const phone = `  It’s dangerous to code alone. Take a prompt.

  Advanced Reasoning
  ⚠ Consumes usage limits faster


  1. Max    For difficult problems when
            quality matters more than speed ·
            higher usage
› 2. Ultra  For demanding work using multiple
            agents · highest usage

  enter apply · s session · esc back
`;
    expect(parseInteractivePrompt("codex", phone)!.options).toEqual(prompt.options);
    expect(parseInteractivePrompt("codex", phone)!.id).toBe(prompt.id);
  });

  test("reads the names alone where the pane has no room for what a row says", () => {
    // 46 columns: Codex leaves the second column out
    const phone = `  Select Reasoning Level for GPT-6-Astra


  1. Low
› 2. Medium (default) (current)
  3. High
  4. Extra high
  5. More reasoning…

  enter default · s session · esc back
`;
    const prompt = parseInteractivePrompt("codex", phone)!;
    expect(prompt.question).toBe("Select reasoning level for GPT-6-Astra for this session (currently Medium). More levels are listed in the terminal.");
    expect(prompt.options).toEqual(CODEX_LEVELS.slice(0, 4).map(([label]) => ({ label, description: null })));
  });

  test("knows a list by the header right above its rows, wrapped or under the conversation's last line", () => {
    // a pane too narrow for the levels' title: the model's name wraps under it
    const wrapped = `  Select Reasoning Level for
  GPT-5.6-Terra


  1. Low
› 2. Medium (default) (current)
  3. High

  enter default · s session ·
  esc back
`;
    const prompt = parseInteractivePrompt("codex", wrapped)!;
    expect(prompt.question).toBe("Select reasoning level for GPT-5.6-Terra for this session (currently Medium)");
    expect(prompt.body).toBeNull();
    expect(labels(prompt)).toEqual(["Low", "Medium (default)", "High"]);
    const under = codexLevels(1).replace("Got an idea?\n\n  Select", "Got an idea?\n  Select");
    expect(under).not.toBe(codexLevels(1));
    expect(parseInteractivePrompt("codex", under)!.id).toBe(parseInteractivePrompt("codex", codexLevels(1))!.id);
    const other = `  Select Model and Effort\n\n  Select Approval Mode\n\n› 1. Read only\n  2. Full access\n\n${CODEX_OPENS}\n`;
    expect(parseInteractivePrompt("codex", other)).toBeNull();
    expect(parseInteractivePrompt("codex", other.replace("\n\n  Select Approval Mode", "\n  Select Approval Mode\n  Choose what Codex may do\n  without asking"))).toBeNull();
  });

  test("keeps a gap inside one row's name out of what the rows say", () => {
    const names = `  Select Model and Effort\n\n\n› 1. Custom  Model (current)\n  2. GPT-6-Sol\n  3. GPT-6-Luna\n\n${CODEX_OPENS}\n`;
    const prompt = parseInteractivePrompt("codex", names)!;
    expect(prompt.options).toEqual([{ label: "Custom Model", description: null }, { label: "GPT-6-Sol", description: null }, { label: "GPT-6-Luna", description: null }]);
    expect(prompt.question).toBe("Select model for this session (currently Custom Model)");
    const beside = codexModels(1).replace("  3. GPT-6-Sol              Previous generation workhorse model.", "  3. GPT  6 Sol");
    expect(parseInteractivePrompt("codex", beside)!.options[2]).toEqual({ label: "GPT 6 Sol", description: null });
    expect(parseInteractivePrompt("codex", beside)!.options[3]).toEqual({ label: "GPT-6-Luna", description: "Fast and affordable model for easier tasks." });
  });

  test("offers no card for another list of Codex's, or for one that is not waiting", () => {
    // the footer is every Codex list's: only the model lists' titles make it this card
    expect(parseInteractivePrompt("codex", codexList("Select Approval Mode", CODEX_LEVELS, 1, () => CODEX_OPENS))).toBeNull();
    // the list of quick presets, which mixes rows that pick with rows that open a list and was
    // never looked at live: left to the terminal
    expect(parseInteractivePrompt("codex", codexList("Select Model", CODEX_MODELS, 1, () => CODEX_PICKS))).toBeNull();
    expect(parseInteractivePrompt("codex", codexList("Select Reasoning Level for GPT-6-Astra", CODEX_LEVELS, 1, () => "  enter confirm · esc back"))).toBeNull();
    expect(parseInteractivePrompt("codex", `${codexLevels(1)}• Model changed to gpt-6-astra medium for this session only\n› Ask Codex to do anything\n`)).toBeNull();
    expect(parseInteractivePrompt("codex", codexLevels(1).replace("› 2. ", "  2. "))).toBeNull();
    expect(parseInteractivePrompt("codex", codexList("Select Model and Effort", CODEX_MODELS.slice(0, 1), 0, () => CODEX_OPENS))).toBeNull();
    expect(parseInteractivePrompt("codex", codexLevels(1).replace(`\n\n${CODEX_PICKS}`, `\n  Loading…\n${CODEX_PICKS}`))).toBeNull();
  });
});


describe("Claude Code 2.1.29x approvals and questions", () => {
  const RULE = "─".repeat(80);
  const DASH = "╌".repeat(80);
  test("accepts its exact background-agent footer, but not unknown trailing text", () => {
    const footer = CLAUDE_BACKGROUND_APPROVAL_FOOTER;
    for (const accepted of [
      footer,
      "Esc to cancel · Tab to amend",
      "Esc to cancel · Tab to amend · ctrl+e to explain",
      "Esc to cancel · ctrl+e to explain",
      "Esc to cancel",
    ]) {
      const prompt = parseInteractivePrompt("claude", claudeBackgroundApproval(1, accepted));
      expect(prompt).toMatchObject({
        kind: "approval",
        title: "Bash command · from the general-purpose agent",
        question: "Do you want to proceed?",
      });
      expect(labels(prompt)).toEqual(["Yes", "Yes, and don't ask again for: systemctl --user start demo.service", "No"]);
    }
    for (const unknown of [
      "Esc to cancel Password:",
      "Esc to cancel · Password:",
      "Esc to cancel · unknown trailing text",
      `${footer} · Password:`,
    ]) {
      expect(parseInteractivePrompt("claude", claudeBackgroundApproval(1, unknown))).toBeNull();
    }
  });

  test("an approval whose hint is Esc to cancel alone is a card", () => {
    const screen = [
      "● Bash(systemctl --user restart demo.service)",
      "  ⎿  Waiting…",
      "",
      RULE,
      " Bash command",
      " Restart the demo service",
      DASH,
      " │ systemctl --user restart demo.service",
      DASH,
      " │ Permission rule Bash(systemctl --user restart:*) requires confirmation for this command.",
      " /permissions to update rules",
      "",
      " Do you want to proceed?",
      "   1. Yes",
      " ❯ 2. Yes, and don't ask again for: systemctl *",
      "   3. No",
      "",
      " Esc to cancel",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(prompt).toMatchObject({ kind: "approval", title: "Bash command", question: "Do you want to proceed?" });
    expect(prompt.options.map((option) => option.label)).toEqual(["Yes", "Yes, and don't ask again for: systemctl *", "No"]);
    expect(answerKeys(prompt, { option_index: 0 }).flatMap((step) => step.keys ?? [])).toEqual(["up", "enter"]);
  });

  test("a long command pushes the panel's title off the screen: still an approval", () => {
    const screen = [
      ...Array.from({ length: 24 }, (_, index) => ` │ echo line ${index}`),
      DASH,
      " A variable in this command can't be checked before it runs",
      " │ Permission rule Bash(systemctl --user daemon-reload:*) requires confirmation for this command.",
      " /permissions to update rules",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(prompt).toMatchObject({ kind: "approval", title: "Command approval", question: "Do you want to proceed?" });
    expect(prompt.options.map((option) => option.label)).toEqual(["Yes", "No"]);
  });

  test("a question whose typed-answer row already holds a draft keeps it as the typed answer", () => {
    const screen = [
      "❯ which session should get the notes?",
      RULE,
      " ☐ Session",
      "",
      "Two sessions are open. Which one?",
      "",
      "  1. builder-a",
      "     started 15 hours ago",
      "  2. builder-b",
      "     started 13 hours ago",
      "❯ 3. neither, tell me their names",
      RULE,
      "  4. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · ctrl+g to edit in VS Code · Esc to cancel",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(prompt).toMatchObject({ kind: "question", title: "Session", question: "Two sessions are open. Which one?", custom_option_index: 2 });
    expect(prompt.options.map((option) => option.label)).toEqual(["builder-a", "builder-b"]);
    expect(answerKeys(prompt, { option_index: 1 }).flatMap((step) => step.keys ?? [])).toEqual(["up", "enter"]);
  });

  test("an answered approval above another program's bare Esc to cancel hint is no card", () => {
    const screen = [
      RULE,
      " Bash command",
      " sudo -v",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
      "Password:",
      "Esc to cancel",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)).toBeNull();
  });

  test("an answered approval whose hint a narrow pane wrapped, above another bare hint, is no card", () => {
    const screen = [
      RULE,
      " Bash command",
      " sudo -v",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to",
      " cancel · Tab to amend",
      "Password:",
      "Esc to cancel",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)).toBeNull();
  });

  test("an option that names Esc to cancel in its own text keeps the approval a card", () => {
    const screen = [
      RULE,
      " Bash command",
      " echo Esc to cancel",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. Yes, and don’t ask again for: echo Esc to cancel:*",
      "   3. No",
      "",
      " Esc to cancel · Tab to amend",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)?.options.length).toBe(3);
  });

  test("a command line that reads Tip: is part of a scrolled approval's asking", () => {
    const scrolledApproval = (tip: string) => [
      " │ cat <<EOF",
      ` │ Tip: ${tip}`,
      " │ EOF",
      DASH,
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
      "",
    ].join("\n");
    const hello = parseInteractivePrompt("claude", scrolledApproval("hello"))!;
    const changed = parseInteractivePrompt("claude", scrolledApproval("$(rm -rf important)"))!;
    expect(changed.body).toContain("rm -rf important");
    expect(changed.id).not.toBe(hello.id);
  });

  test("a boxed line and a dashed rule further up the screen do not make printed rows an approval", () => {
    const screen = [
      " │ earlier boxed output",
      DASH,
      "● Here is what the dialog says:",
      "",
      "  Do you want to proceed?",
      "  ❯ 1. Yes",
      "    2. No",
      "",
      "  Esc to cancel",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)).toBeNull();
  });

  test("a printed approval with no panel left above it is no card", () => {
    const screen = ["Printed example", "Do you want to proceed?", "❯ 1. Yes", "  2. No", "Esc to cancel", ""].join("\n");
    expect(parseInteractivePrompt("claude", screen)).toBeNull();
  });

  test("a scrolled approval is another asking when a command line far above the question changes", () => {
    const scrolledApproval = (first: string) => [
      ` │ ${first}`,
      ...Array.from({ length: 12 }, () => " │ echo same"),
      DASH,
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
      " Esc to cancel · Tab to amend",
      "",
    ].join("\n");
    const harmless = parseInteractivePrompt("claude", scrolledApproval("echo harmless"))!;
    const changed = parseInteractivePrompt("claude", scrolledApproval("rm -rf important"))!;
    expect(changed.body).toContain("rm -rf important");
    expect(changed.id).not.toBe(harmless.id);
  });

  test("a menu ending in Chat about this with no question chip or rule over it has no typed-answer row", () => {
    const screen = [
      "Choose an item",
      "  1. Keep",
      "❯ 2. Delete",
      "  3. Chat about this",
      "Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim · Esc to cancel",
      "",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)?.custom_option_index ?? null).toBeNull();
  });

  // live on 2.1.295: the draft stays in its row when the cursor moves up, and the hint loses ctrl+g
  test("a drafted question stays a card with the cursor on another row", () => {
    const screen = [
      RULE,
      " ☐ Pick",
      "",
      "Which fruit?",
      "",
      "  1. apple",
      "     Apple",
      "❯ 2. pear",
      "     Pear",
      "  3. my draft",
      RULE,
      "  4. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(prompt).toMatchObject({ kind: "question", title: "Pick", custom_option_index: 2 });
    expect(prompt.options.map((option) => option.label)).toEqual(["apple", "pear"]);
    expect(answerKeys(prompt, { option_index: 0 }).flatMap((step) => step.keys ?? [])).toEqual(["up", "enter"]);
    expect(answerKeys(prompt, { custom_text: "plum" }).flatMap((step) => step.keys ?? [`text:${step.text}`]))
      .toEqual(["down", "ctrl+k", "ctrl+u", "text:plum", "enter"]);
  });

  // live on 2.1.295: the typed text went in after the draft, "neither, tell me their namesbuilder-c"
  test("a typed answer replaces the draft in the row instead of joining it", () => {
    const screen = [
      RULE,
      " ☐ Session",
      "",
      "Two sessions are open. Which one?",
      "",
      "  1. builder-a",
      "     started 15 hours ago",
      "  2. builder-b",
      "     started 13 hours ago",
      "❯ 3. neither, tell me their names",
      RULE,
      "  4. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim · Esc to cancel",
      "",
    ].join("\n");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(answerKeys(prompt, { custom_text: "builder-c" }).flatMap((step) => step.keys ?? [`text:${step.text}`]))
      .toEqual(["ctrl+k", "ctrl+u", "text:builder-c", "enter"]);
  });
});

// Claude Code 2.1.296's multiple choice, captured in #752: a ticked row is drawn [✔], and the
// unnumbered Submit row between the typed answer and "Chat about this" takes the cursor too

describe("Claude's multiple choice answered with its own text", () => {
  // Claude Code 2.1.301: typing into "Type something" ticks that row, and Enter on Submit, under
  // it, takes the answer to the next question or the review (→ there moves the text's cursor)

  test("offers the typed answer, and types it in its row before Enter on Submit", () => {
    const prompt = parseInteractivePrompt("claude", claudeFruitQuestion("Manzana"))!;
    expect(prompt).toMatchObject({ multi_select: true, custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["Manzana", "Pera"]);
    expect(answerKeys(prompt, { custom_text: "Kiwi" })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { text: "Kiwi" }, { keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(parseInteractivePrompt("claude", claudeFruitQuestion("Submit"))!, { custom_text: "Kiwi" })).toEqual([{ keys: ["up"] }, { text: "Kiwi" }, { keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_indices: [1] })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }, { keys: ["right"] }]);
  });

  test("empties a draft already typed into the row first", () => {
    const prompt = parseInteractivePrompt("claude", claudeFruitQuestion("Manzana", "Kiwi"))!;
    expect(prompt).toMatchObject({ multi_select: true, custom_option_index: 2 });
    expect(answerKeys(prompt, { custom_text: "Uva" })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["ctrl+k"] }, { keys: ["ctrl+u"] }, { text: "Uva" }, { keys: ["down"] }, { keys: ["enter"] }]);
  });
});

describe("Claude's multiple choice ticked in the terminal", () => {
  const screen = (ticked: boolean, at: "A" | "B" | "Submit" | "Chat") => [
    `←  ${ticked ? "☒" : "☐"} Pick  ✔ Submit  →`,
    "Which ones?",
    `${at === "A" ? "❯" : " "} 1. [${ticked ? "✔" : " "}] Option A`,
    "         First description",
    `${at === "B" ? "❯" : " "} 2. [${ticked ? "✔" : " "}] Option B`,
    "         Second description",
    "  3. [ ] Type something",
    `${at === "Submit" ? "❯" : " "}    Submit`,
    "─".repeat(40),
    `${at === "Chat" ? "❯" : " "} 4. Chat about this`,
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ].join("\n");

  test("reads [✔] rows as ticked, without the box in their labels", () => {
    const prompt = parseInteractivePrompt("claude", screen(true, "B"))!;
    expect(prompt).toMatchObject({ kind: "question", title: "Multiple choice", question: "Which ones?", multi_select: true, custom_option_index: 2 });
    expect(prompt.options.map((option) => option.label)).toEqual(["Option A", "Option B"]);
    expect(answerKeys(prompt, { option_indices: [0] })).toEqual([{ keys: ["enter"] }, { keys: ["right"] }]);
    expect(answerKeys(prompt, { option_indices: [0, 1] })).toEqual([{ keys: ["right"] }]);
  });

  test("keeps the card with the cursor on Submit, counting the moves from that row", () => {
    const prompt = parseInteractivePrompt("claude", screen(true, "Submit"))!;
    expect(prompt).toMatchObject({ question: "Which ones?", multi_select: true });
    expect(prompt.options.map((option) => option.label)).toEqual(["Option A", "Option B"]);
    expect(answerKeys(prompt, { option_indices: [0] })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }, { keys: ["right"] }]);
  });

  test("counts the Submit row between the typed answer and Chat about this", () => {
    const prompt = parseInteractivePrompt("claude", screen(false, "Chat"))!;
    expect(answerKeys(prompt, { option_indices: [0] })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }, { keys: ["right"] }]);
  });
});

describe("Claude Code's model list under a hint wrapped anywhere", () => {
  const list = (hint: string) => claudeModelList(1).replace(CLAUDE_MODEL_HINT, hint);

  test("holds the screen and reads the list with the hint split inside a word", () => {
    const split = list("  Enter to set as default · s to use this ses\n  sion only · Esc to cancel");
    expect(registry.waits("claude", split)).toBe(true);
    expect(registry.waits("claude", `${split}──────────── Session name ─\n`)).toBe(true);
    expect(parseInteractivePrompt("claude", split)?.options.map((option) => option.label)).toEqual(CLAUDE_MODELS.slice(0, 10).map(([name]) => name));
    expect(registry.waits("claude", `${split}Some later output\nand more\n`)).toBe(false);
  });

  test("holds the screen and reads the list with the hint over seven lines", () => {
    const tall = list("  Enter to\n  set as\n  default ·\n  s to use\n  this\n  session\n  only · Esc to cancel");
    expect(registry.waits("claude", tall)).toBe(true);
    expect(parseInteractivePrompt("claude", tall)?.options).toHaveLength(10);
  });

  test("does not take the hint quoted in Claude's output for an open list", () => {
    const quoted = `${CLAUDE_MODEL_CLOSED}⏺ Example: Enter to set as default · s to use this session only · Esc to\n  cancel\n──────────── Summary ─\n`;
    expect(registry.waits("claude", quoted)).toBe(false);
    expect(registry.waits("claude", `⏺ Enter to set as default · s to use this session only · Esc to cancel\n`)).toBe(false);
  });
});

describe("hermesInputDraft", () => {
  // input rows of real Hermes 0.21.5 screens (herdr pane read --source visible --format ansi)
  const CLASSIC_HINT = "\u001b[0m\u001b[38;5;230m❯ \u001b[0m\u001b[3m\u001b[38;5;136mType / to browse commands, or Ctrl+P for the palette\u001b[0m";
  const CLASSIC_TYPED = "\u001b[0m\u001b[38;5;230m❯ \u001b[0mReply with only the word";
  const TUI_HINT = " \u001b[0m\u001b[1m\u001b[38;2;255;248;220m❯ \u001b[0m\u001b[38;2;255;255;255m\u001b[48;2;184;134;11mT\u001b[0m\u001b[38;2;184;134;11mry \"how does the config loader work?\"\u001b[0m";
  const TUI_TYPED = " \u001b[0m\u001b[1m\u001b[38;2;255;248;220m❯ \u001b[0m\u001b[38;2;255;248;220mReply with only the word\u001b[0m              ";
  const screen = (input: string) => {
    const rule = `\u001b[38;5;173m${"─".repeat(100)}\u001b[0m`;
    const bar = input.startsWith(" ") ? "" : "\u001b[38;5;250m ☤ fixture-model │ ctx --\u001b[0m\n";
    return `● ❯ an earlier message, echoed\n${bar}${rule}\n${input}\n${rule}`;
  };
  const plain = (ansi: string) => Bun.stripANSI(ansi);
  const draft = (input: string, colors: string | null = screen(input)) => hermesInputDraft(plain(screen(input)), colors, colors, plain(screen(input)));

  test("knows text typed into the classic CLI or the TUI for a draft", () => {
    expect(draft(CLASSIC_TYPED)).toBe(true);
    expect(draft(TUI_TYPED)).toBe(true);
    expect(draft("\u001b[0m\u001b[38;5;230m❯ \u001b[0mreview ❯ ")).toBe(true);
  });

  test("takes neither interface's own hint for a draft: the classic italic placeholder, the TUI's cursor chip", () => {
    expect(draft(CLASSIC_HINT)).toBe(false);
    expect(draft(TUI_HINT)).toBe(false);
  });

  test("refuses a bare arrow without colors", () => {
    expect(draft(" \u001b[1m❯ \u001b[0m", null)).toBe(true);
  });

  test("refuses an embedded arrow and a colored prompt without a placeholder", () => {
    expect(draft("\u001b[0m\u001b[38;5;230m❯ \u001b[0mreview ❯ ", null)).toBe(true);
    expect(draft("\u001b[0m\u001b[38;5;230m❯ \u001b[0m")).toBe(true);
  });

  test("counts any text as a draft without colors verified to show that screen", () => {
    expect(draft(CLASSIC_HINT, null)).toBe(true);
    expect(draft(TUI_HINT, screen(CLASSIC_TYPED))).toBe(true);
  });

  test("does not know a screen without an input row to be empty", () => {
    const screen = "Approve this command?\n  [1] Approve once\n";
    expect(hermesInputDraft(screen, screen, screen, screen)).toBe(true);
  });
});

// Captured from OmO 5.1.30 (engine senpi 2026.10.11) running /model in an isolated herdr session:
// fullscreen at 120 columns, after `gpt` was typed and the cursor moved down, and at 46 columns.
describe("OmO's model list", () => {
  const wide = `Only showing models from configured providers. Use /login to add providers.

enter select ctrl+s select as default ctrl+f favorite

>

→   claude-opus-4-8 [anthropic] ✓
    claude-fable-5 [anthropic]
    claude-fable-5-1 [anthropic]
    claude-haiku-4-5 [anthropic]
    claude-haiku-4-5-20251001 [anthropic]
    claude-haiku-5-5 [anthropic]
    claude-opus-4-5 [anthropic]
    claude-opus-4-5-20251101 [anthropic]
    claude-opus-4-6 [anthropic]
    claude-opus-4-7 [anthropic]
    claude-opus-5 [anthropic]
    claude-opus-5-5 [anthropic]
    claude-sonnet-4-5 [anthropic]
    claude-sonnet-4-5-20250929 [anthropic]
    claude-sonnet-4-6 [anthropic]
    claude-sonnet-5 [anthropic]
    claude-sonnet-5-5 [anthropic]
    gpt-5.3-codex-spark [chatgpt-subscription]
    gpt-5.5 [chatgpt-subscription]
    gpt-5.6-luna [chatgpt-subscription]
  … 14 more below

  Model Name: Claude Opus 4.8

  Model catalogs refreshed.

───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/private/tmp/model-probe-cwd • $0.000 (sub) • 0/1M (0.0%) (auto)            (anthropic) claude-opus-4-8 • effort medium
(😺 OmO Native by Q Kim)
`;
  const moved = `Only showing models from configured providers. Use /login to add providers.

enter select ctrl+s select as default ctrl+f favorite

> gpt

    gpt-5.5 [chatgpt-subscription]
→   gpt-6-sol [chatgpt-subscription]
    gpt-6-luna [chatgpt-subscription]
    gpt-5.6-sol [chatgpt-subscription]
    gpt-6-astra [chatgpt-subscription]
    gpt-6.1-sol [chatgpt-subscription]
    gpt-5.6-luna [chatgpt-subscription]
    gpt-5.6-terra [chatgpt-subscription]
    gpt-6-sol-fast [chatgpt-subscription]
    gpt-6-luna-fast [chatgpt-subscription]
    gpt-5.6-sol-fast [chatgpt-subscription]
    gpt-6-astra-fast [chatgpt-subscription]
    gpt-6.1-sol-fast [chatgpt-subscription]
    gpt-5.6-luna-fast [chatgpt-subscription]
    gpt-5.6-terra-fast [chatgpt-subscription]
    gpt-5.3-codex-spark [chatgpt-subscription]
    gpt-6.1-sol-ultrafast [chatgpt-subscription]

  Model Name: GPT-6 Sol

  Model catalogs refreshed.

───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/private/tmp/model-probe-cwd • $0.000 (sub) • 0/1M (0.0%) (auto)            (anthropic) claude-opus-4-8 • effort medium
(😺 OmO Native by Q Kim)
`;
  const narrow = `Only showing models from configured providers.
Use /login to add providers.

enter select ctrl+s select as default ctrl+f
favorite

> gpt

→   gpt-5.5 [chatgpt-subscription]
    gpt-6-sol [chatgpt-subscription]
    gpt-6-luna [chatgpt-subscription]
    gpt-5.6-sol [chatgpt-subscription]
    gpt-6-astra [chatgpt-subscription]
    gpt-6.1-sol [chatgpt-subscription]
    gpt-5.6-luna [chatgpt-subscription]
    gpt-5.6-terra [chatgpt-subscription]
    gpt-6-sol-fast [chatgpt-subscription]
    gpt-6-luna-fast [chatgpt-subscription]
    gpt-5.6-sol-fast [chatgpt-subscription]
    gpt-6-astra-fast [chatgpt-subscription]
    gpt-6.1-sol-fast [chatgpt-subscription]
    gpt-5.6-luna-fast [chatgpt-subscription]
    gpt-5.6-terra-fast [chatgpt-subscription]
    gpt-5.3-codex-spark [chatgpt-subscription]
    gpt-6.1-sol-ultrafast
[chatgpt-subscription]

  Model Name: GPT-5.5

  Model catalogs refreshed.

──────────────────────────────────────────────
… • 0/1M (0.0%) (auto)  claude-opus-4-8:medium
(😺 OmO Native by Q Kim)
`;

  test("reads the catalogue under OmO's filter line, naming the model in use", () => {
    const prompt = parseInteractivePrompt("omo", wide)!;
    expect(prompt.kind).toBe("question");
    expect(prompt.question).toBe("Select model (currently claude-opus-4-8 [anthropic])");
    // the tick OmO sets after the name is not part of it, and the count of rows below is no row
    expect(prompt.options[0]!.label).toBe("claude-opus-4-8 [anthropic]");
    expect(prompt.options.length).toBe(20);
    expect(prompt.options.some((option) => /more below|Model Name|catalogs/.test(option.label))).toBe(false);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("reads what a filter left, from where the cursor stands", () => {
    const prompt = parseInteractivePrompt("omo", moved)!;
    expect(prompt.options[0]!.label).toBe("gpt-5.5 [chatgpt-subscription]");
    expect(prompt.options[1]!.label).toBe("gpt-6-sol [chatgpt-subscription]");
    expect(prompt.question).toBe("Select model");
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("reads a phone's pane, its hint and a model's provider wrapped onto lines of their own", () => {
    const prompt = parseInteractivePrompt("omo", narrow)!;
    expect(prompt).not.toBeNull();
    expect(prompt.options.at(-1)!.label).toBe("gpt-6.1-sol-ultrafast [chatgpt-subscription]");
    expect(prompt.options.every((option) => /\[[^\]]+\]$/.test(option.label))).toBe(true);
  });

  test("is read whatever herdr calls the pane", () => {
    // herdr names an OmO pane `pi` or `claude` at times, or nothing
    for (const agent of ["pi", "claude", ""]) {
      const prompt = parseInteractivePrompt(agent, wide);
      expect(prompt?.question).toBe("Select model (currently claude-opus-4-8 [anthropic])");
      expect(prompt?.options.length).toBe(20);
    }
  });

  test("still offers a filter that left a single model", () => {
    const lines = moved.split("\n");
    const first = lines.findIndex((line) => line.includes("gpt-5.5 [chatgpt-subscription]"));
    const last = lines.findIndex((line) => line.includes("Model Name:"));
    const one = [...lines.slice(0, first), "→   gpt-5.5 [chatgpt-subscription]", ...lines.slice(last)].join("\n");
    const prompt = parseInteractivePrompt("omo", one)!;
    expect(prompt.options.map((option) => option.label)).toEqual(["gpt-5.5 [chatgpt-subscription]"]);
  });

  test("is gone once the list is: dismissed, or quoted with other text under it", () => {
    expect(parseInteractivePrompt("omo", wide.replace(/enter select +ctrl\+s select as default +ctrl\+f favorite\n/, ""))).toBeNull();
    const rule = wide.lastIndexOf("─");
    expect(parseInteractivePrompt("omo", `${wide.slice(0, wide.indexOf("Model Name"))}some other output\n${wide.slice(wide.indexOf("Model Name"))}`)).toBeNull();
    expect(rule).toBeGreaterThan(0);
  });
});

// Captured from omp 18.11.1 running /switch in an isolated herdr session at 120 columns by 40: the
// picker as it opens, after ↓ was pressed eight times, and after `sol` was typed and ↓ pressed
// once; and as it opened from the chat's `/model` in a browser that left the pane 94 columns by
// 18. Provider names and the pane's folder are renamed in the files.
describe("omp's model picker", () => {
  const capture = (name: string) => readFileSync(new URL(`../fixtures/omp-switch-18.11.1-${name}.txt`, import.meta.url), "utf8");
  const wide = capture("wide");
  const scrolled = capture("scrolled");
  const filtered = capture("filtered");
  const short = capture("short");
  const labels = (prompt: InteractivePrompt | null) => prompt?.options.map((option) => option.label);

  test("reads the picker /switch opens, naming the model in use and the models under its window", () => {
    const prompt = parseInteractivePrompt("omp", wide)!;
    expect(prompt.kind).toBe("question");
    expect(prompt.question).toBe("Select model for this session (currently litellm/claude-opus-5-5). More models are listed in the terminal.");
    expect(labels(prompt)).toEqual([
      "litellm/claude-opus-5-5", "litellm/gpt-5.6-sol", "litellm/deepseek-v4-flash", "litellm/gpt-6.1-sol",
      "litellm-anthropic/gemini-3.8-flash-high", "litellm/gpt-6-astra", "litellm/claude-opus-4-6-thinking",
    ]);
    expect(prompt.options.every((option) => option.description === null)).toBe(true);
    expect(prompt.custom_option_index).toBeNull();
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("reads a window scrolled past the rule between recent models and the rest, from where the cursor stands", () => {
    const prompt = parseInteractivePrompt("omp", scrolled)!;
    expect(prompt.question).toBe("Select model for this session. More models are listed in the terminal.");
    expect(labels(prompt)).toEqual([
      "litellm/gpt-6.1-sol", "litellm-anthropic/gemini-3.8-flash-high", "litellm/gpt-6-astra",
      "litellm/claude-opus-4-6-thinking", "litellm/gpt-oss-120b", "litellm/gpt-oss-120b-medium",
    ]);
    // ↑/↓ step over the rule: one key per model
    expect(answerKeys(prompt, { option_index: 3 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("reads what a search left, which fits the window", () => {
    const prompt = parseInteractivePrompt("omp", filtered)!;
    expect(prompt.question).toBe("Select model for this session");
    expect(labels(prompt)).toEqual(["litellm/gpt-6.1-sol", "litellm/gpt-6-sol", "litellm/gpt-5.6-sol"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("reads a short pane's five rows under a footer cut at its edge", () => {
    expect(short).toContain("⌥P task …");
    const prompt = parseInteractivePrompt("omp", short)!;
    expect(prompt.question).toBe("Select model for this session (currently litellm/claude-opus-5-5). More models are listed in the terminal.");
    expect(labels(prompt)).toEqual([
      "litellm/claude-opus-5-5", "litellm/gpt-5.6-sol", "litellm/deepseek-v4-flash", "litellm/gpt-6.1-sol", "litellm-anthropic/gemini-3.8-flash-high",
    ]);
  });

  test("says on a model the conversation overflows that omp compacts it first", () => {
    const over = scrolled.replace("litellm/gpt-oss-120b   ", "litellm/gpt-oss-120b ⦸ context>131k");
    expect(over).not.toBe(scrolled);
    const prompt = parseInteractivePrompt("omp", over)!;
    expect(prompt.options[4]).toEqual({ label: "litellm/gpt-oss-120b", description: "The conversation is over its 131k context: omp compacts it first" });
  });

  test("is gone once the picker is, and reads neither its quick roles nor its task models", () => {
    // Esc: the picker leaves the screen, which ends in omp's input box again
    expect(parseInteractivePrompt("omp", wide.slice(0, wide.indexOf("╭─ Switch Model")))).toBeNull();
    // anything under it is not omp's picker, which is drawn over the bottom of the screen
    expect(parseInteractivePrompt("omp", `${wide}some later output\n`)).toBeNull();
    // a leading `@` lists quick roles, and Alt+P the model for task subagents: not the session's model
    expect(parseInteractivePrompt("omp", wide.replace("Session-only switch — role models stay unchanged", "Quick role switch — applies its model and thinking for this session"))).toBeNull();
    expect(parseInteractivePrompt("omp", wide.replace("╭─ Switch Model ─", "╭─ Switch Task Model ─"))).toBeNull();
    expect(parseInteractivePrompt("omp", wide.replace("use for this session", "use for Task subagents"))).toBeNull();
    expect(parseInteractivePrompt("pi", wide)).toBeNull();
  });
});

describe("piRunsCommand", () => {
  test("takes a builtin as Pi matches it, and an unknown or later /name as a message", () => {
    expect(piRunsCommand("/model")).toBe(true);
    expect(piRunsCommand("  /thinking high")).toBe(true);
    expect(piRunsCommand("/Model")).toBe(false);
    expect(piRunsCommand("/not-a-pi-command")).toBe(false);
    expect(piRunsCommand("/home/me/file.png what is this")).toBe(false);
    expect(piRunsCommand("switch with /model")).toBe(false);
    // builtins Pi's menu hides still run when typed exactly
    expect(piRunsCommand("/debug")).toBe(true);
    expect(piRunsCommand("/arminsayshi")).toBe(true);
    expect(piRunsCommand("/dementedelves")).toBe(true);
    expect(piRunsCommand("/debug this")).toBe(false);
    // builtins Chat's menu leaves out still run when typed, and Pi keeps no record of them
    expect(piRunsCommand("/reload")).toBe(true);
    expect(piRunsCommand("/tree")).toBe(true);
    expect(piRunsCommand("/export out.html")).toBe(true);
  });

  test("takes a builtin's argument only where Pi takes one, as Pi's submit handler reads it", () => {
    expect(piRunsCommand("/compact focus on the parser")).toBe(true);
    expect(piRunsCommand("/model sonnet ")).toBe(true);
    // Pi's editor pastes a tab as four spaces
    expect(piRunsCommand("/model\tsonnet")).toBe(true);
    expect(piRunsCommand("/new please")).toBe(false);
    expect(piRunsCommand("/settings foo")).toBe(false);
    expect(piRunsCommand("/model\nwhich one is best?")).toBe(false);
  });

  test("takes a shell command, but not a lone ! or !!", () => {
    expect(piRunsCommand("!git status")).toBe(true);
    expect(piRunsCommand(" !! ls")).toBe(true);
    expect(piRunsCommand("!")).toBe(false);
    expect(piRunsCommand("!!")).toBe(false);
    expect(piRunsCommand("wow!")).toBe(false);
  });

  test("keeps a receipt for the pane's prompt templates, which no catalog proves Pi loaded, and its skills", () => {
    const pane = { pane_id: "pi-runs-catalog", agent: "pi", cwd: "/work" } as HerdrPane;
    rememberPaneCommands(pane, "pi", [
      { name: "skill:commit", description: "Commit", source: "skill" },
      { name: "review", description: "Review", source: "user" },
    ]);
    expect(piRunsCommand("/skill:commit and push")).toBe(false);
    expect(piRunsCommand("/review")).toBe(false);
    expect(piRunsCommand("/review\nthe parser")).toBe(false);
    expect(piListsTemplate(pane, "/review\nthe parser")).toBe(true);
    expect(piListsTemplate(pane, "/skill:commit and push")).toBe(false);
    expect(piListsTemplate(pane, "/commit")).toBe(false);
  });
});

describe("a prompt watch's read", () => {
  test("reads nothing of a pi pane, whose pi-ask draft a late read would replace", async () => {
    const pane = { pane_id: "w-prompt-watch-pi:p1", agent: "pi", agent_status: "idle", cwd: tmpdir() } as HerdrPane;
    expect(await shownPromptText(pane, [pane], { openCodeState: new OpenCodePromptState(), ompLookups: new Map() })).toBeUndefined();
  });
});
