import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, pauseRead, permissionHooks, screenPermission } from "./claude-permission.fake.ts";
import { claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import * as herdr from "../herdr/client.ts";
import { claudeQueue } from "../core/claude-queue.fake.ts";
import { parseInteractivePrompt, readPrompt, withHeldPermission } from "./prompt-read.ts";
import { answerPrompt } from "./prompt-answer.ts";
import { claudeTranscriptPath } from "../agents/claude/transcript-claude.ts";
import { claudeGeneration, claudeObservationEpoch, foregroundChoice, forgetAbsentClaudePanes, selectedClaudePane } from "../agents/claude/claude-selection.ts";

const pane = "claude-selection";
const original = crypto.randomUUID();
const next = crypto.randomUUID();

describe.skipIf(process.platform !== "linux")("foreground Claude selection", () => {
  let root: string;
  let front: ReturnType<typeof Bun.spawn>;
  let hub: ApprovalHub | undefined;
  const project = () => join(root, "projects", claudeProjectDir(root));
  const path = (id: string) => join(project(), `${id}.jsonl`);
  function write(id: string, sessionId = id, entrypoint = "cli") {
    writeFileSync(path(id), JSON.stringify({ type: "user", sessionId, entrypoint, message: { content: sessionId } }) + "\n");
  }
  function select(sessionId: string) {
    const pid = front.pid;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const procStart = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
    writeFileSync(join(root, "sessions", `${pid}.json`), JSON.stringify({ pid, procStart, kind: "interactive", sessionId }));
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "d1-"));
    mkdirSync(project(), { recursive: true });
    mkdirSync(join(root, "sessions"));
    const child = Bun.spawn(["bash", "-c", "echo; read -r line"], {
      env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root }, stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    front = child;
    await child.stdout.getReader().read();
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: pane, foreground_processes: [{ pid: front.pid, name: "claude", argv: ["claude"] }],
    });
    spyOn(herdr, "agentGet").mockResolvedValue({
      pane_id: pane, terminal_id: "term", workspace_id: "work", tab_id: "tab", focused: true, revision: 1,
      agent_status: "idle", agent: "claude", agent_session: { agent: "claude", kind: "id", source: "herdr:claude", value: original },
    });
    select(original);
    write(original);
  });

  afterEach(async () => {
    hub?.stop();
    hub = undefined;
    forgetAbsentClaudePanes([]);
    mock.restore();
    forgetClaudeSessions();
    front.kill();
    await front.exited;
    rmSync(root, { recursive: true, force: true });
  });

  it("follows /resume despite a late hook for the previous interactive conversation", async () => {
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
    write(next);
    select(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
  });

  it.each(["cli", "sdk-cli"])("shows an unwritten /clear instead of a prior %s hook transcript", async entrypoint => {
    write(original, original, entrypoint);
    select(next);
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationNotStarted", sessionId: next });
  });

  it("rejects another conversation's records under the selected filename", async () => {
    write(original, next);
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationUnavailable" });
  });

  it("does not follow an old continuation after resuming its origin", async () => {
    write(next);
    writeFileSync(path(original), JSON.stringify({ type: "continued-in", sessionId: original, continuedInSessionId: next }));
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
  });

  it("never falls back to a print child while the foreground record is missing", async () => {
    rmSync(join(root, "sessions", `${front.pid}.json`));
    write(original, original, "sdk-cli");
    await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationUnavailable" });
  });

  function launch() {
    const hooks = permissionHooks(root, pane, front.pid);
    hub = hooks.approvals;
    return hooks;
  }

  async function visitThroughChat() {
    write(next);
    select(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
    select(original);
  }

  it("queue arrives for A while pane lane is busy", async () => {
    expect((await foregroundChoice(pane))?.value).toBe(original);
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, lane.promise);
    const submitted = queue.submit();
    select(next);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    lane.resolve();
    await submitted;
    expect(queue.list()).toMatchObject([{ state: "queued" }]);
    expect(await queue.drain()).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
  });

  it.each(["cold", "warm", "stable"])("keeps the submit target across a busy lane without another poll (%s)", async mode => {
    if (mode === "cold") expect(claudeGeneration(pane)).toBeUndefined();
    else expect((await foregroundChoice(pane))?.value).toBe(original);
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, lane.promise);
    const submitted = queue.submit();
    if (mode !== "stable") select(next);
    lane.resolve();
    await submitted;
    expect(queue.list()).toMatchObject([{ state: "queued" }]);
    expect(await queue.drain()).toEqual(mode === "stable" ? ["paste", "Enter"] : []);
    expect(queue.list()).toMatchObject(mode === "stable" ? [] : [{ state: "held" }]);
  });

  it.each(["paste", "Enter"])("rereads the foreground at the queued %s write", async step => {
    await foregroundChoice(pane);
    const queue = claudeQueue(pane, Promise.resolve(), at => { if (at === step) select(next); });
    await queue.submit();
    expect(await queue.drain()).toEqual(step === "paste" ? [] : ["paste"]);
    expect(queue.list()).toMatchObject([{ state: step === "paste" ? "held" : "uncertain" }]);
  });

  it("never retargets a saved copy without its original selection to the current conversation", async () => {
    select(next);
    await foregroundChoice(pane);
    const queue = claudeQueue(pane, Promise.resolve());
    expect(await queue.resend()).toEqual([]);
  });

  it.each(["paste", "Enter"])("withholds a queued %s when a permission replaces the input box at the write", async step => {
    await foregroundChoice(pane);
    const dialog = `● Bash(touch other.txt)\n${"─".repeat(80)}\n Bash command\n   touch other.txt\n   Create the file\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n`;
    const queue = claudeQueue(pane, Promise.resolve(), at => at === step ? dialog : "");
    await queue.submit();
    expect(await queue.drain()).toEqual(step === "paste" ? [] : ["paste"]);
    expect(queue.list()).toMatchObject([{ state: step === "paste" ? "held" : "uncertain" }]);
  });

  it("does not join a draft that appeared after the write gate admitted the paste", async () => {
    await foregroundChoice(pane);
    const draft = ["─".repeat(60), "❯ my own draft", "─".repeat(60)].join("\n");
    const queue = claudeQueue(pane, Promise.resolve(), step => step === "paste" ? draft : "");
    await queue.submit();
    expect(await queue.drain()).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
  });

  it("binds the first message before waiting for the pane lane", async () => {
    await foregroundChoice(pane);
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, lane.promise);
    const first = queue.first();
    select(next);
    lane.resolve();
    await first;
    expect(await queue.drain()).toEqual([]);
  });

  it("transcript ABA queue", async () => {
    const queue = claudeQueue(pane, Promise.resolve());
    await queue.submit();
    expect(queue.list()).toMatchObject([{ state: "queued" }]);
    await visitThroughChat();
    expect(await queue.drain()).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
  });

  it.each(["cold", "before-key"])("screen permission %s", async timing => {
    const writes = await screenPermission(pane);
    if (timing === "before-key") await foregroundChoice(pane);
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    if (timing === "cold") select(next);
    const response = await answerPrompt({ signal: new AbortController().signal }, { pane_id: pane, prompt_id: prompt.id, option_index: 0 },
      { beforeKey: async () => { if (timing === "before-key") select(next); } });
    expect(writes).toEqual([]);
    expect(response.ok).toBe(false);
  });

  it("cannot bind a cold screen read from A to B's identical dialog", async () => {
    const writes = await screenPermission(pane, { duringRead: async () => {
      expect((await foregroundChoice(pane))?.value).toBe(original);
      select(next);
      expect((await foregroundChoice(pane))?.value).toBe(next);
    } });
    const read = await readPrompt(pane);
    if (read.prompt) {
      const response = await answerPrompt({ signal: new AbortController().signal },
        { pane_id: pane, prompt_id: read.prompt.id, option_index: 0 }, { beforeKey: async () => {} });
      expect(writes).toEqual([]);
      expect(response.status).toBe(409);
    } else expect(read.stale).toBe(true);
  });

  it("cannot answer an unverified card after a different PID record becomes readable", async () => {
    rmSync(join(root, "sessions", `${front.pid}.json`));
    const writes = await screenPermission(pane);
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {
        select(next);
        expect((await foregroundChoice(pane))?.value).toBe(next);
      } });
    expect(writes).toEqual([]);
    expect(response.status).toBe(409);
  });

  it("refuses Enter if the PID record changes during the last screen read without another poll", async () => {
    const writes = await screenPermission(pane, { duringLastScreen: () => select(next) });
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
    expect(writes).toEqual([]);
    expect(response.status).toBe(409);
  });

  it.each([false, true])("leaves a clipped command without a held request to the terminal (marker: %p)", async marker => {
    const initial = [" │ echo visible tail", "╌".repeat(80), ...(marker ? [" This command requires approval"] : []),
      " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel"].join("\n");
    const writes = await screenPermission(pane, { initial });
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected a clipped approval");
    expect(withHeldPermission(pane, prompt, undefined)).toBeNull();
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
    expect(response.status).toBe(409);
    expect(writes).toEqual([]);
  });

  it("distinguishes marked Bash commands with identical final lines", () => {
    const approval = (first: string) => parseInteractivePrompt("claude", [
      "─".repeat(80), " Bash command", "╌".repeat(80), " │ " + first, ...Array(10).fill(" │ echo waiting"), "╌".repeat(80),
      " This command requires approval", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel",
    ].join("\n"));
    const a = approval("touch made.txt"), b = approval("touch other.txt");
    expect(a?.kind).toBe("approval");
    expect(b?.kind).toBe("approval");
    expect(a?.id).not.toBe(b?.id);
  });

  it.each(["command", "cursor", "unchanged"])("checks the dialog after the final foreground read: %s", async change => {
    const writes = await screenPermission(pane, { duringConfirm: screen => {
      if (change === "command") return screen.replaceAll("touch made.txt", "touch other.txt");
      if (change === "cursor") return screen.replace("❯ 1. Yes\n   2. No", "  1. Yes\n ❯ 2. No");
      return screen;
    } });
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
    expect(writes).toEqual(change === "unchanged" ? ["enter"] : []);
    expect(response.status).toBe(change === "unchanged" ? 200 : 409);
  });

  it.each(["unchanged", "new draft", "last read"])("confirms the held Claude 2.1.340 write-in before answering (%s)", async change => {
    const panel = (name: string) => Bun.stripANSI(readFileSync(new URL(`../fixtures/claude-ask-2.1.340-one-${name}-120.ansi`, import.meta.url), "utf8"));
    const { approvals, held, send } = launch();
    const writes = await screenPermission(pane, { initial: panel("custom") });
    const prompt = (await readPrompt(pane)).prompt;
    if (prompt?.kind !== "question") throw new Error("Expected the Claude question");
    const reply = send({
      session_id: original, hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion",
      tool_input: { questions: [{ question: prompt.question, options: prompt.options.map(({ label }) => ({ label })) }] },
    });
    await held;
    const card = withHeldPermission(pane, prompt, approvals);
    if (!card?.id.includes(".")) throw new Error("Expected a hook-bound question");
    const frame = await herdr.paneRead({ paneId: pane, source: "detection" });
    const answer = approvals.answerQuestion.bind(approvals);
    spyOn(approvals, "answerQuestion").mockImplementation((...args) => {
      const read = spyOn(herdr, "paneRead");
      if (change !== "unchanged") read.mockResolvedValue({ ...frame, text: panel("typed") });
      if (change === "last read") read.mockResolvedValueOnce(frame);
      return answer(...args);
    });
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: card.id, option_index: 1 }, { approvals });
    expect(response.status).toBe(change === "unchanged" ? 200 : 409);
    expect(writes).toEqual([]);
    if (change === "unchanged") expect(await reply).toContain("Skip them");
    else expect(await reply).toBe("{}");
  });

  it.each([false, true])("rechecks the screen before replying to the held request (changed: %s)", async changed => {
    const { approvals, held, ask } = launch();
    const reply = ask(original);
    await held;
    const writes = await screenPermission(pane);
    const frame = await herdr.paneRead({ paneId: pane, source: "detection" });
    const shown = { ...frame, text: frame.text.replaceAll("touch made.txt", command) };
    const screens = spyOn(herdr, "paneRead").mockResolvedValue(shown);
    const card = withHeldPermission(pane, (await readPrompt(pane)).prompt, approvals);
    if (!card?.id.includes(".")) throw new Error("Expected a hook-bound card");
    if (changed) screens.mockResolvedValue({ ...frame, text: frame.text.replaceAll("touch made.txt", "touch other.txt") }).mockResolvedValueOnce(shown);
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: card.id, option_index: 0 }, { approvals });
    expect(response.status).toBe(changed ? 409 : 200);
    expect(writes).toEqual([]);
    expect(JSON.parse(await reply ?? "null")).toEqual(changed ? {} : {
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
  });

  it.each(["A", "B", "B without another A poll"])("rejects a delayed A1 hook in A2 after caching %s", async cached => {
    const { approvals, held, ask } = launch();
    if (cached !== "A") select(next);
    const initial = await foregroundChoice(pane);
    expect(initial?.value).toBe(cached === "A" ? original : next);
    select(original);
    const read = await pauseRead(pane);
    const reply = ask(original);
    await read.started;
    select(next);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    select(original);
    if (cached !== "B without another A poll") expect((await foregroundChoice(pane))?.selection).not.toBe(initial?.selection);
    read.release();
    expect(await Promise.race([held.then(() => "held"), reply])).toBe("{}");
    expect(approvals.shown(pane, { command })).toBeNull();
  });

  it("transcript ABA approval", async () => {
    const { approvals, held, ask } = launch();
    const reply = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing approval");
    await visitThroughChat();
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(false);
    expect(await reply).toBe("{}");
  });

  it.each(["empty", "ambiguous"])("retires an approval when Chat reads a legacy report with an %s foreground", async state => {
    const { approvals, held, ask } = launch();
    const reply = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing approval");
    write(next);
    select(next);
    const raw = await herdr.agentGet(pane);
    spyOn(herdr, "agentGet").mockResolvedValueOnce({ ...raw, agent_session: { ...raw.agent_session!, value: next } });
    const prior = process.env["CLAUDE_CONFIG_DIR"];
    process.env["CLAUDE_CONFIG_DIR"] = root;
    try {
      const foreground = state === "empty" ? [] : [front.pid, process.pid].map(pid => ({ pid, name: "claude", argv: ["claude"] }));
      const pathRead = claudeTranscriptPath(pane, [root], undefined, { pane_id: pane, foreground_processes: foreground });
      if (state === "empty") expect(await pathRead).toBe(path(next));
      else await expect(pathRead).rejects.toMatchObject({ name: "ConversationUnavailable" });
    } finally {
      if (prior === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
      else process.env["CLAUDE_CONFIG_DIR"] = prior;
    }
    select(original);
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(false);
    expect(await reply).toBe("{}");
  });

  it.each(["command", "question"])("refuses a held %s replaced during the foreground check", async kind => {
    const { approvals, held, ask, send } = launch();
    const question = "Which color?";
    const dialog = kind === "command" ? { command } : { command: question, kind: "question" };
    const reply = kind === "command" ? ask(original) : send({
      session_id: original, hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion",
      tool_input: { questions: [{ question, options: [{ label: "Blue" }, { label: "Red" }] }] },
    });
    await held;
    const card = approvals.shown(pane, dialog);
    if (!card) throw new Error("Missing approval");
    const read = await pauseRead(pane);
    let shown = dialog.command;
    const confirm = async () => shown === dialog.command;
    const answer = kind === "command" ? approvals.answer(pane, dialog, card.id, "allow", confirm)
      : approvals.answerQuestion(pane, dialog, card.id, "Blue", confirm);
    await read.started;
    shown = "another dialog";
    read.release();
    expect(await answer).toBe(false);
    expect(await reply).toBe("{}");
  });

  it.each(["open", "released"])("rejects an answer overtaken by another identical request, now %s", async state => {
    const { approvals, held, second, ask } = launch();
    const first = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing first approval");
    const read = await pauseRead(pane);
    const answer = approvals.answer(pane, { command }, card.id, "allow");
    await read.started;
    const reply = ask(original);
    await second;
    const current = approvals.shown(pane, { command });
    if (!current || current.id === card.id) throw new Error("Missing second approval");
    expect(approvals.holds(pane, { command }, card.id)).toBe(false);
    if (state === "released") {
      approvals.settle(pane, current.id, null);
      expect(await reply).toBe("{}");
    }
    read.release();
    expect(await answer).toBe(false);
    expect(await first).toBe("{}");
    if (state === "open") {
      expect(approvals.holds(pane, { command }, current.id)).toBe(true);
      approvals.settle(pane, current.id, null);
      expect(await reply).toBe("{}");
    }
  });

  it.each(["branch from a third session", "selected vs displayed branch"])("%s", async scenario => {
    writeFileSync(path(next), JSON.stringify({ type: "user", sessionId: next, forkedFrom: { sessionId: crypto.randomUUID() }, message: { content: "B" } }) + "\n");
    select(next);
    if (scenario === "selected vs displayed branch") expect((await selectedClaudePane(await herdr.agentGet(pane))).agent_session?.value).toBe(next);
    expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
  });

  it.each(["child", "late", "unnamed"])("ignores a permission hook from this source: %s", async source => {
    const { approvals, held, ask } = launch();
    const answer = ask(source === "unnamed" ? undefined : source === "late" ? next : original, source === "child" ? process.pid : front.pid);
    expect(await Promise.race([answer, held.then(() => "held")])).toBe("{}");
    expect(approvals.toldMode(pane)).toBeNull();
  });

  it.each(["resume", "clear"])("retires an identical held approval on /%s", async source => {
    const { approvals, held, ask, send } = launch();
    const answer = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("No approval for the selected session");
    select(next);
    await send({ hook_event_name: "SessionStart", source, session_id: next });
    expect(approvals.answer(pane, { command }, card.id, "allow")).toBe(false);
    expect(await answer).toBe("{}");
  });

  it("does not admit a hook after shutdown during its process read", async () => {
    const { approvals, held, ask } = launch();
    const read = await pauseRead(pane);
    const answer = ask(original);
    await read.started;
    approvals.stop();
    read.release();
    expect(await Promise.race([answer, held.then(() => "held")])).toBe("{}");
    expect(approvals.held(pane)).toEqual([]);
  });

  it.each(["selected", "cleared"])("rejects an overlapping stale read after the next choice is %s", async state => {
    const raw = await herdr.agentGet(pane);
    const read = await pauseRead(pane);
    const stale = selectedClaudePane(raw);
    await read.started;
    select(next);
    const newer = await foregroundChoice(pane);
    expect(newer?.value).toBe(next);
    if (state === "cleared") {
      spyOn(herdr, "paneProcessInfo").mockResolvedValueOnce({ pane_id: pane, foreground_processes: [] });
      expect(await selectedClaudePane(raw)).toBe(raw);
    }
    select(original);
    read.release();
    await expect(stale).rejects.toMatchObject({ code: "cancelled" });
    expect(claudeGeneration(pane)).toBe(state === "cleared" ? undefined : newer?.selection);
  });

  it.each(["switched", "returned", "unreadable", "unchanged"])("rechecks the record before returning a decision: %s", async state => {
    const switched = state !== "unchanged";
    const { approvals, held, ask } = launch();
    const answer = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("No approval for the selected session");
    if (state === "unreadable") spyOn(herdr, "paneProcessInfo").mockRejectedValueOnce(new Error("lost process read"));
    else if (switched) select(next);
    if (state === "returned") {
      expect((await foregroundChoice(pane))?.value).toBe(next);
      select(original);
      expect((await foregroundChoice(pane))?.value).toBe(original);
      expect(approvals.shown(pane, { command })).toBeNull();
      expect(approvals.holds(pane, { command }, card.id)).toBe(false);
    }
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(!switched);
    expect(JSON.parse(await answer ?? "null")).toEqual(switched ? {} : {
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
  });

  it("does not let a snapshot begun before a new Claude read cancel that read, while still rejecting reads begun before the snapshot", async () => {
    const raw = await herdr.agentGet(pane);
    const staleSweep = claudeObservationEpoch();
    const read = await pauseRead(pane);
    const inflight = selectedClaudePane(raw);
    await read.started;
    // A snapshot captured before this pane became Claude arrives mid-read: it must not evict the newer observation.
    forgetAbsentClaudePanes([], staleSweep);
    read.release();
    const selected = await inflight;
    expect(selected.agent_session?.value).toBe(original);
    const firstSelection = selected.agent_session?.selection;
    expect(firstSelection).toBeDefined();

    // A stale sweep from before the confirmed read also must not clear the confirmed generation.
    forgetAbsentClaudePanes([], staleSweep);
    expect(claudeGeneration(pane, original)).toBe(firstSelection);

    // A read started before a newer sweep IS rejected when the pane disappears, while a read started after the sweep succeeds with a fresh generation.
    const olderRead = await pauseRead(pane);
    const older = selectedClaudePane(raw);
    await olderRead.started;
    const afterAbsent = claudeObservationEpoch();
    const newerRead = await pauseRead(pane);
    const newer = selectedClaudePane(raw);
    await newerRead.started;
    forgetAbsentClaudePanes([], afterAbsent);
    expect(claudeGeneration(pane, original)).toBeUndefined();
    olderRead.release();
    await expect(older).rejects.toMatchObject({ code: "cancelled" });
    newerRead.release();
    const fresh = await newer;
    expect(fresh.agent_session?.value).toBe(original);
    expect(fresh.agent_session?.selection).toBeDefined();
    expect(fresh.agent_session?.selection).not.toBe(firstSelection);

    // Even if a pre-cutoff read completes before the sweep clears its choice, a read started after the cutoff still succeeds.
    forgetAbsentClaudePanes([]);
    const preRead = await pauseRead(pane);
    const pre = selectedClaudePane(raw);
    await preRead.started;
    const cutoff = claudeObservationEpoch();
    const postRead = await pauseRead(pane);
    const post = selectedClaudePane(raw);
    await postRead.started;
    preRead.release();
    expect((await pre).agent_session?.value).toBe(original);
    forgetAbsentClaudePanes([], cutoff);
    expect(claudeGeneration(pane, original)).toBeUndefined();
    postRead.release();
    const afterSweep = await post;
    expect(afterSweep.agent_session?.value).toBe(original);
    expect(afterSweep.agent_session?.selection).toBeDefined();
  });
});
