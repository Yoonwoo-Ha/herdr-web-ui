import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itself } from "../../../packages/agents/homes.fixture.ts";
import { command, pauseRead, permissionHooks, screenPermission } from "./claude-permission.fake.ts";
import { claudeForegroundWaiting, claudeProjectDir, forgetClaudeSessions } from "../agents/claude/claude-store.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import * as pi from "../agents/pi/pi.ts";
import * as herdr from "../herdr/client.ts";
import { claudeQueue } from "../core/claude-queue.fake.ts";
import { inputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { approvalDialog, parseInteractivePrompt, readPrompt, withHeldPermission } from "./prompt-read.ts";
import { answerPrompt } from "./prompt-answer.ts";
import { claudesWithNoSession } from "./prompt.answers.fixture.ts";
import { recentProcessTable } from "../agents/common/agent-processes.ts";
import * as processStart from "../platform/process-start.ts";
import * as windowsProcesses from "../platform/windows-processes.ts";
import { claudeTranscriptPath } from "../agents/claude/transcript-claude.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import { claudeGeneration, claudeGenerationAt, claudeObservationEpoch, claudePendingTarget, claudeWriteTarget, currentClaudePane, foregroundChoice, forgetAbsentClaudePanes, selectedClaudePane, selectedPane } from "../agents/claude/claude-selection.ts";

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
  function select(sessionId: string, pid = front.pid) {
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

  /**
   * As Claude Code 2.1.345 and 2.1.354 leave it after `←`: the conversation goes on in a background job, the pane's own
   * Claude keeps its PID record on the old session and names the job, and Enter opens the job in the same process (#6943).
   */
  describe("whose conversation moved to a background job", () => {
    const moved = crypto.randomUUID();
    const job = moved.slice(0, 8);
    let children: ReturnType<typeof Bun.spawn>[] = [];
    const started = (pid: number) => {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19]!;
    };
    const record = (pid: number, fields: Record<string, unknown>) =>
      writeFileSync(join(root, "sessions", `${pid}.json`), JSON.stringify({ pid, procStart: started(pid), ...fields }));
    const live = () => {
      const child = Bun.spawn(["sleep", "60"], { env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      children.push(child);
      return itself(child).pid;
    };
    /** The background worker of a job, which Claude flags `unwatched` while no terminal shows it. */
    const worker = (sessionId: string, watched: boolean, pid = live(), fields: Record<string, unknown> = {}) => {
      record(pid, { kind: "bg", sessionId, jobId: sessionId.slice(0, 8), startedAt: Date.now() - 60_000, status: "idle", ...watched ? {} : { unwatched: true }, ...fields });
      return pid;
    };
    const journals = () => join(root, "daemon", "attach-journal");
    /** A minute passes with no terminal coming or leaving. */
    const settle = () => utimesSync(journals(), new Date(), new Date(Date.now() - 60_000));
    /** What an attached terminal keeps for as long as it shows a job, whichever one that is. */
    const attach = (pid: number, fields: Record<string, unknown> = {}) => {
      const file = join(journals(), `${crypto.randomUUID()}.json`);
      mkdirSync(journals(), { recursive: true });
      writeFileSync(file, JSON.stringify({ surface: "fleet", startedAtEpochMs: Date.now(), pid, procStart: started(pid), ...fields }));
      settle();
      return () => rmSync(file);
    };
    const leave = (from: string, to: string, pid = front.pid) => {
      writeFileSync(path(from), [
        { type: "user", sessionId: from, entrypoint: "cli", message: { content: "before the move" } },
        { type: "continued-in", sessionId: from, continuedInSessionId: to },
        { type: "last-prompt", sessionId: from },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      record(pid, { kind: "interactive", sessionId: from, parkedJobId: to.slice(0, 8) });
      mkdirSync(join(root, "jobs", to.slice(0, 8)), { recursive: true });
      writeFileSync(join(root, "jobs", to.slice(0, 8), "state.json"), JSON.stringify({ state: "working", sessionId: to, resumeSessionId: to }));
    };
    let pid: number;
    let detach: () => void;

    beforeEach(() => {
      write(moved);
      leave(original, moved);
      pid = worker(moved, true);
      detach = attach(front.pid);
    });
    afterEach(async () => {
      for (const child of children) { child.kill(); await child.exited; }
      children = [];
    });
    /** The pane's Claude goes back to its list of agents. */
    const list = () => { detach(); worker(moved, false, pid); };

    it("shows the transcript the conversation goes on in, and sends to it", async () => {
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
      const queue = claudeQueue(pane, Promise.resolve());
      await queue.submit();
      expect(await queue.drain()).toEqual(["paste", "Enter"]);
      expect(queue.list()).toEqual([]);
    });

    it("keeps the old transcript until the job writes its own, which it does with its first message", async () => {
      rmSync(path(moved));
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("still says which config directory the pane's Claude runs in, which names its account", async () => {
      const store = async () => {
        let dir: string | undefined;
        await claudeTranscriptPath(pane, [root], undefined, undefined, undefined, undefined, found => { dir = found; });
        return dir;
      };
      expect(await store()).toBe(root);
      list();
      expect(await store()).toBe(root);
      rmSync(path(moved));
      rmSync(path(original));
      await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationNotStarted", configDir: root });
    });

    it("holds a message queued before the move, neither lost, doubled nor sent to where the pane went", async () => {
      select(original);
      write(original);
      expect((await foregroundChoice(pane))?.value).toBe(original);
      const queue = claudeQueue(pane, Promise.resolve());
      await queue.submit();
      leave(original, moved);
      expect(await queue.drain()).toEqual([]);
      expect(queue.list()).toMatchObject([{ state: "held" }]);
      expect(await queue.steer()).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(await queue.drain()).toEqual([]);
      expect(queue.list()).toMatchObject([{ state: "held" }]);
    });

    it.each(["paste", "Enter"])("stops at the queued %s when the pane goes back to the list of agents", async step => {
      await foregroundChoice(pane);
      const queue = claudeQueue(pane, Promise.resolve(), at => { if (at === step) list(); });
      await queue.submit();
      expect(await queue.drain()).toEqual(step === "paste" ? [] : ["paste"]);
      expect(queue.list()).toMatchObject([{ state: step === "paste" ? "held" : "uncertain" }]);
    });

    it("sends nothing while the pane shows its list of agents, and keeps the conversation readable", async () => {
      await foregroundChoice(pane);
      list();
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      expect(await foregroundChoice(pane)).toBeNull();
      const queue = claudeQueue(pane, Promise.resolve());
      await queue.submit();
      expect(await queue.drain()).toEqual([]);
      expect(queue.list()).toMatchObject([{ state: "held" }]);
    });

    it("offers the terminal while the pane shows another job", async () => {
      worker(moved, false, pid);
      write(next);
      worker(next, true);
      expect(await foregroundChoice(pane)).toBeNull();
      await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationUnavailable" });
    });

    it.each(["the pane opened a job", "another terminal left"])("sends nothing the moment after %s, when a worker may still say what it said before", async what => {
      if (what === "another terminal left") attach(live())();
      else { detach(); attach(front.pid); utimesSync(journals(), new Date(), new Date()); }
      expect(await foregroundChoice(pane)).toBeNull();
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      settle();
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("sends nothing while the job's worker is new, which leaves out at first that no terminal shows it", async () => {
      for (const startedAt of [Date.now() - 600, undefined]) {
        worker(moved, true, pid, { startedAt });
        expect(await foregroundChoice(pane)).toBeNull();
        expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      }
    });

    it("keeps two Claudes of one folder apart, and sends to neither while both show a job", async () => {
      const second = live(), first = crypto.randomUUID(), other = `${pane}-2`;
      write(next);
      leave(first, next, second);
      const free = worker(next, true);
      const leaves = attach(second);
      const info = await herdr.paneProcessInfo(pane);
      spyOn(herdr, "paneProcessInfo").mockImplementation(async id => id === other
        ? { pane_id: other, foreground_processes: [{ pid: second, name: "claude", argv: ["claude"] }] } : info);
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      expect(await foregroundChoice(pane)).toBeNull();
      expect(await claudeTranscriptPath(other, [root])).toBe(path(next));
      expect(await foregroundChoice(other)).toBeNull();
      leaves();
      settle();
      worker(next, false, free);
      expect((await foregroundChoice(pane))?.value).toBe(moved);
      expect(await foregroundChoice(other)).toBeNull();
    });

    it.each(["the old transcript names no job", "another conversation follows in it"])("stays on the old session when %s", async why => {
      write(next);
      if (why === "the old transcript names no job") write(original);
      else writeFileSync(path(original), JSON.stringify({ type: "continued-in", sessionId: original, continuedInSessionId: next }) + "\n");
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
      expect(await foregroundChoice(pane)).toBeNull();
    });

    it("follows a conversation that was still empty when it moved, which left no transcript to say so", async () => {
      rmSync(path(original));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      rmSync(path(moved));
      await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationNotStarted", sessionId: moved });
      list();
      expect(await foregroundChoice(pane)).toBeNull();
    });

    it("asks more than the newest file: a terminal attached to nothing Claude can name proves no job", async () => {
      detach();
      for (const fields of [{ procStart: "1" }, { pid: 5_999_999 }]) {
        const gone = attach(front.pid, fields);
        expect(await foregroundChoice(pane)).toBeNull();
        gone();
      }
      attach(front.pid);
      // what a terminal that is gone left behind is no other terminal
      attach(front.pid, { pid: 5_999_999 });
      expect((await foregroundChoice(pane))?.value).toBe(moved);
      writeFileSync(join(journals(), `${crypto.randomUUID()}.json`), "{");
      settle();
      expect(await foregroundChoice(pane)).toBeNull();
    });

    it("goes along when /clear moves the job on to another session", async () => {
      worker(next, true, pid, { jobId: job });
      writeFileSync(join(root, "jobs", job, "state.json"), JSON.stringify({ state: "working", sessionId: moved, resumeSessionId: next }));
      expect((await foregroundChoice(pane))?.value).toBe(next);
      await expect(claudeTranscriptPath(pane, [root])).rejects.toMatchObject({ name: "ConversationNotStarted", sessionId: next });
      write(next);
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(next));
    });

    /** What the old transcript holds, by who wrote it: a link to the job of `to`, or a turn said in it. */
    const old = (...entries: ({ to: string } | { said: string })[]) => writeFileSync(path(original), entries.map(entry => JSON.stringify("to" in entry
      ? { type: "continued-in", timestamp: new Date().toISOString(), sessionId: original, continuedInSessionId: entry.to }
      : { type: "user", sessionId: original, entrypoint: "cli", message: { role: "user", content: entry.said } })).join("\n") + "\n");

    it.each([[2, false], [2, true], [3, false], [3, true]])("goes along when the conversation is left and opened %i times, with /clear in between: %p", async (times, cleared) => {
      let at = moved;
      for (let time = 1; time < times; time++) {
        if (cleared) {
          worker(at = crypto.randomUUID(), true, pid, { jobId: job });
          writeFileSync(join(root, "jobs", job, "state.json"), JSON.stringify({ state: "working", sessionId: moved, resumeSessionId: at }));
          write(at);
        }
        detach();
        worker(at, false, pid, { jobId: job });
        expect(await foregroundChoice(pane)).toBeNull();
        expect(await claudeTranscriptPath(pane, [root])).toBe(path(at));
        detach = attach(front.pid);
        worker(at, true, pid, { jobId: job });
        expect((await foregroundChoice(pane))?.value).toBe(at);
        expect(await claudeTranscriptPath(pane, [root])).toBe(path(at));
      }
    });

    it("stays with its job when another terminal resumes the old conversation and moves it to a job of its own", async () => {
      write(next);
      old({ said: "before the move" }, { to: moved }, { said: "elsewhere" }, { to: next });
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("finds the move far back in an old conversation that went on elsewhere", async () => {
      old({ said: "before the move" }, { to: moved }, ...Array.from({ length: 30 }, () => ({ said: "x".repeat(100_000) })));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("looks again only at what was written since, a link cut in two included", async () => {
      const file = path(original), link = JSON.stringify({ type: "continued-in", sessionId: original, continuedInSessionId: moved });
      old({ said: "x".repeat(200_000) });
      expect(await foregroundChoice(pane)).toBeNull();
      // Claude writes nothing there: only a second look at the whole file finds it
      writeFileSync(file, readFileSync(file, "utf8").replace(/^.*$/m, line => `${link}\n${line.slice(link.length + 1)}`));
      appendFileSync(file, link.slice(0, -20));
      expect(await foregroundChoice(pane)).toBeNull();
      appendFileSync(file, `${link.slice(-20)}\n`);
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("takes no link that is only quoted in a message, or another conversation's", async () => {
      const link = { type: "continued-in", sessionId: original, continuedInSessionId: moved };
      old({ said: JSON.stringify(link) });
      expect(await foregroundChoice(pane)).toBeNull();
      writeFileSync(path(original), [{ ...link, sessionId: next }, { ...link, type: "user" }, { ...link, continuedInSessionId: `${job}-1` }].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      expect(await foregroundChoice(pane)).toBeNull();
      old({ to: moved });
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it("goes back to the old conversation when it is resumed in the job", async () => {
      old({ said: "before the move" }, { to: moved }, { said: "resumed in the job" });
      worker(original, true, pid, { jobId: job });
      expect((await foregroundChoice(pane))?.value).toBe(original);
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(original));
    });

    it("stays on the job's transcript when that one names the old one again", async () => {
      writeFileSync(path(moved), JSON.stringify({ type: "continued-in", sessionId: moved, continuedInSessionId: original }) + "\n");
      expect(await claudeTranscriptPath(pane, [root])).toBe(path(moved));
      expect((await foregroundChoice(pane))?.value).toBe(moved);
    });

    it.each(["the job's worker died and left its record", "a terminal's journal was written again in place"])("stops a write once %s", async what => {
      let unchanged = () => false;
      expect((await foregroundChoice(pane, undefined, check => { unchanged = check; }))?.value).toBe(moved);
      expect(unchanged()).toBe(true);
      if (what.startsWith("the job")) {
        const child = children.find(one => one.pid === pid)!;
        child.kill("SIGKILL");
        await child.exited;
      } else {
        const file = join(journals(), readdirSync(journals())[0]!);
        writeFileSync(file, readFileSync(file, "utf8").replace("fleet", "other"));
      }
      expect(unchanged()).toBe(false);
    });

    it("reads the job anew when its worker wrote its record during the check", async () => {
      await foregroundChoice(pane);
      const target = claudeWriteTarget(pane, claudeGeneration(pane, moved));
      expect(await target.confirm(async () => { worker(moved, true, pid, { status: "busy" }); return true; })).toBe(false);
      expect(target.rewritten()).toBe(true);
      expect(await target.confirm()).toBe(true);
    });

    describe("beside a record that Claude is just writing, in place", () => {
      /** Another Claude, in a pane of its own. */
      const other = () => {
        const it = live();
        record(it, { kind: "interactive", sessionId: next });
        return it;
      };
      /** Empties the record of `who`; `write` makes it whole again. */
      const emptied = (who: number) => {
        const file = join(root, "sessions", `${who}.json`), whole = readFileSync(file, "utf8");
        writeFileSync(file, "");
        return { write: () => writeFileSync(file, whole) };
      };

      it.each([["the job's worker", () => pid], ["another pane's Claude", other]] as const)("lets the write go, and keeps the conversation, when it is that of %s", async (_whose, who) => {
        const target = claudeWriteTarget(pane, (await foregroundChoice(pane))?.selection);
        const { write } = emptied(who());
        const pause = spyOn(Bun, "sleep").mockImplementationOnce(async () => write());
        expect(await target.confirm(async () => true)).toBe(true);
        expect(pause).toHaveBeenCalledTimes(1);
        expect([target.current(), target.selected(), target.rewritten()]).toEqual([true, true, false]);
      });

      it("proves nothing with records that stay empty, and waits twice in all for however many", async () => {
        const all = [other(), other(), other()].map(emptied);
        const waiting: (() => void)[] = [];
        let pauses = 0;
        spyOn(Bun, "sleep").mockImplementation(() => new Promise<void>(go => {
          // each pause ends once every record waits in it
          if (waiting.push(go) < all.length) return;
          pauses++;
          for (const one of waiting.splice(0)) one();
        }));
        expect(await foregroundChoice(pane)).toBeNull();
        expect([pauses, waiting.length]).toEqual([2, 0]);
        for (const { write } of all) write();
        expect((await foregroundChoice(pane))?.value).toBe(moved);
      });

      it("does not wait for one that a Claude which is gone left behind", async () => {
        writeFileSync(join(root, "sessions", "5999999.json"), "");
        const pause = spyOn(Bun, "sleep");
        expect((await foregroundChoice(pane))?.value).toBe(moved);
        expect(pause).not.toHaveBeenCalled();
      });
    });

    it("proves no conversation for a message that came before anyone looked", async () => {
      expect((await foregroundChoice(pane))?.value).toBe(moved);
      expect(await claudeGenerationAt(pane, Date.now() + 60_000)).toBeUndefined();
    });

    it("gives a key meant for Claude's folder check no way in", async () => {
      list();
      expect(await claudePendingTarget(pane).confirm()).toBe(false);
    });

    it("reads what the job waits on from its worker, and nothing at the list of agents", async () => {
      const processes = [{ pid: front.pid, name: "claude", argv: ["claude"] }];
      worker(moved, true, pid, { status: "waiting", waitingFor: "permission prompt" });
      expect(await claudeForegroundWaiting(processes)).toBe("permission prompt");
      list();
      worker(moved, false, pid, { status: "waiting", waitingFor: "permission prompt" });
      expect(await claudeForegroundWaiting(processes)).toBeNull();
    });
  });

  function launch(pinned = false) {
    const hooks = permissionHooks(root, pane, front.pid, pinned);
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

  // the first message after a start: nothing has asked for this Claude's conversation yet
  describe("a message sent at once before anyone looked at this Claude", () => {
    const record = () => join(root, "sessions", `${front.pid}.json`);
    /** The message comes a minute after Claude started and made its record. */
    const later = () => {
      const now = Date.now.bind(Date);
      spyOn(Date, "now").mockImplementation(() => now() + 60_000);
    };
    /** The record written by that clock: a file's own times go by the real one. */
    const rewritten = (sessionId: string) => {
      select(sessionId);
      utimesSync(record(), Date.now() / 1000, Date.now() / 1000);
    };

    it("goes to the conversation Claude's record named before the message came", async () => {
      later();
      const bound = await claudeQueue(pane, Promise.resolve()).now();
      expect(bound).toEqual([claudeGeneration(pane, original)]);
      expect(bound[0]).toBeDefined();
    });

    it.each([
      ["names another conversation", () => rewritten(next)],
      ["was written again, so nothing says what it named then", () => rewritten(original)],
      ["is gone", () => rmSync(record())],
    ])("is refused once the record %s since the message came", async (_what, happens) => {
      later();
      const lane = Promise.withResolvers<void>();
      const queue = claudeQueue(pane, lane.promise);
      const sent = queue.now();
      happens();
      lane.resolve();
      expect(await sent).toEqual([]);
      expect(queue.refusal()).toBe("pending_target_changed");
    });

    it.each([
      // read again, it has the time of the new one
      ["once", (reads: number) => { if (reads === 1) rewritten(next); }],
      // each time another size, by the real clock: only the guard tells
      ["at every read", (reads: number) => { select(next); appendFileSync(record(), " ".repeat(reads)); }],
    ] as const)("has no conversation proven by a record written again after it was opened and before it is read, %s", async (_what, write) => {
      later();
      const read = claudeSessions.claudeForegroundSession;
      let reads = 0;
      spyOn(claudeSessions, "claudeForegroundSession").mockImplementationOnce((front, home, capture) =>
        read(front, home, (unchanged, writtenAt) => { capture?.(unchanged, writtenAt); write(++reads); }));
      expect(await claudeGenerationAt(pane, Date.now())).toBeUndefined();
      // the read did name the new one
      expect(claudeGeneration(pane, next)).toBeString();
    });

    it.each([
      ["has only just made its record", () => select(original)],
      ["has not made its record yet", () => rmSync(record())],
    ])("is told to wait while a Claude that just started %s", async (_what, happens) => {
      happens();
      const queue = claudeQueue(pane, Promise.resolve());
      expect(await queue.now()).toEqual([]);
      expect(queue.refusal()).toBe("agent_not_ready");
    });

    it("is refused while something else has the pane's input", async () => {
      later();
      const queue = claudeQueue(pane, Promise.resolve(), undefined, true);
      expect(await queue.now()).toEqual([]);
      expect(queue.refusal()).toBe("pending_target_changed");
    });
  });

  it.each(["paste", "Enter"])("rereads the foreground at the queued %s write", async step => {
    await foregroundChoice(pane);
    const queue = claudeQueue(pane, Promise.resolve(), at => { if (at === step) select(next); });
    await queue.submit();
    expect(await queue.drain()).toEqual(step === "paste" ? [] : ["paste"]);
    expect(queue.list()).toMatchObject([{ state: step === "paste" ? "held" : "uncertain" }]);
  });

  const input = (text = "") => ["─".repeat(80), "❯ " + text, "─".repeat(80), "  ? for shortcuts"].join("\n");
  const approval = ["─".repeat(80), " Bash command", "╌".repeat(80), " │ touch other.txt", "╌".repeat(80),
    " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"].join("\n");

  it.each(["paste", "Enter"])("rechecks the screen after a viewport wait at the queued %s", async step => {
    await foregroundChoice(pane);
    let screen = input(), armed = false, opened = false;
    const queue = claudeQueue(pane, Promise.resolve(), at => {
      if (at === step) armed = true;
      return screen;
    });
    const frame = await herdr.paneRead({ paneId: pane, source: "detection" });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ ...frame, text: screen }));
    spyOn(herdr, "paneScrollInfo").mockImplementation(async () => {
      if (armed) { screen = approval; opened = true; armed = false; }
      return { viewport_rows: 24, offset_from_bottom: 0, max_offset_from_bottom: 0 };
    });
    await queue.submit();
    const writes = await queue.drain();
    expect(opened).toBe(true);
    expect(writes).toEqual(step === "Enter" ? ["paste"] : []);
    expect(queue.list()).toMatchObject([{ state: step === "Enter" ? "uncertain" : "held" }]);
  });

  it.each(["paste", "Enter"])("rechecks Claude's screen after targetGuard foreground confirmation at queued %s", async step => {
    await foregroundChoice(pane);
    let screen = input(), armed = false, opened = false;
    const queue = claudeQueue(pane, Promise.resolve(), at => {
      if (at === step) armed = true;
      return screen;
    });
    const frame = await herdr.paneRead({ paneId: pane, source: "detection" });
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ ...frame, text: screen }));
    const info = await herdr.paneProcessInfo(pane);
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
      if (armed) { screen = approval; opened = true; armed = false; }
      return info;
    });
    await queue.submit();
    const writes = await queue.drain();
    expect(opened).toBe(true);
    expect(writes).toEqual(step === "Enter" ? ["paste"] : []);
    expect(queue.list()).toMatchObject([{ state: step === "Enter" ? "uncertain" : "held" }]);
  });

  it.each(["FOLLOWUP", "my own draft", " FOLLOWUP", "FOLLOWUP ", "FOLLOWUP extra", "FOLLOWUP\n", "FOL\n  LOWUP", "\u001b[2mrun the tests\u001b[0m", "[Pasted text #2 +2 lines]", "FOLLOWUP\n────────\nother"])(
    "commits only the queued paste that is still in the input box (%s)", async text => {
      await foregroundChoice(pane);
      const queue = claudeQueue(pane, Promise.resolve(), step => input(step === "paste" ? "" : text));
      await queue.submit();
      expect(await queue.drain()).toEqual(text === "FOLLOWUP" ? ["paste", "Enter"] : ["paste"]);
      expect(queue.list()).toMatchObject(text === "FOLLOWUP" ? [] : [{ state: "uncertain" }]);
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

  const box = (text: string) => ["─".repeat(80), "❯ " + text, "─".repeat(80), "  ? for shortcuts"].join("\n");
  const trust = readFileSync(join(import.meta.dir, "../fixtures/herdr-core-cards/claude-folder-trust-2.1.321.txt"), "utf8");

  describe("a launch's first message, while its Claude is still starting", () => {
    const unnamed = () => rmSync(join(root, "sessions", `${front.pid}.json`));
    const starting = (start: Parameters<typeof claudeQueue>[4] = {}) => {
      const queue = claudeQueue(pane, Promise.resolve(), step => box(step === "paste" ? "" : "FIRST"), false, start);
      queue.show(box(""));
      return queue;
    };
    const sent = ["paste", "Enter"];

    it("goes by itself once Claude names its conversation, also where the runtime called it idle before", async () => {
      unnamed();
      const queue = starting();
      await queue.first();
      queue.rest();
      await queue.looked(5);
      expect(queue.firsts()).toMatchObject([{ state: "queued" }]);
      expect(queue.writes).toEqual([]);
      select(original);
      await queue.settled;
      expect(queue.writes).toEqual(sent);
      expect(queue.firsts()).toEqual([]);
    });

    it("stays waiting after a Send now that came before Claude was there, and goes by itself", async () => {
      unnamed();
      const queue = starting();
      await queue.first();
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.firsts()).toMatchObject([{ state: "queued" }]);
      expect(queue.firsts()[0]?.error).toBeUndefined();
      expect(queue.writes).toEqual([]);
      queue.rest();
      select(original);
      await queue.settled;
      expect(queue.writes).toEqual(sent);
    });

    it("goes by itself where Claude had named its conversation and nobody had looked yet", async () => {
      expect(claudeGeneration(pane)).toBeUndefined();
      const queue = starting();
      await queue.first();
      expect(await queue.drain()).toEqual(sent);
    });

    it("is held where something was typed meanwhile, and Send now delivers it to the conversation that is there", async () => {
      unnamed();
      let typed = 0;
      const queue = starting({ typed: () => typed });
      await queue.first();
      queue.rest();
      typed++;
      select(next);
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      expect(queue.writes).toEqual([]);
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it.each([false, true])("goes on the first Send now after a hold, with the agent named by the runtime only after it was queued: %p", async (namedLate) => {
      const queue = starting({ namedLate });
      await queue.first(null);
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "first_message_unattended" } }]);
      queue.rest();
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it("goes on Send now after typing held it, with the agent named by the runtime only after it was queued", async () => {
      unnamed();
      let typed = 0;
      const queue = starting({ typed: () => typed, namedLate: true });
      await queue.first();
      typed++;
      select(original);
      queue.rest();
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it("goes on Send now also where the person had Claude start over after it was held", async () => {
      unnamed();
      let typed = 0;
      const queue = starting({ typed: () => typed });
      await queue.first();
      queue.rest();
      typed++;
      select(original);
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      select(next);
      expect(await queue.steer()).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(queue.writes).toEqual([]);
      expect(await queue.steer(1)).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it("is held where something was typed after Claude had named its conversation", async () => {
      let typed = 0;
      const queue = starting({ typed: () => typed });
      await queue.first();
      typed++;
      expect(await queue.drain()).toEqual([]);
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      expect(await queue.steer()).toMatchObject({ ok: true });
    });

    it("is held where a message of the composer went first", async () => {
      const queue = starting();
      await queue.first();
      inputLedger.record(pane, ovisWriter("composer", "another"));
      expect(await queue.drain()).toEqual([]);
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
    });

    it.each(["composer", "pending"] as const)("is held where another message (%s) went while nobody looked, and had Claude change the conversation", async (source) => {
      unnamed();
      const queue = starting({ pollMs: 60_000 });
      await queue.first();
      // a /clear or a /resume
      inputLedger.record(pane, ovisWriter(source, "another"));
      select(next);
      queue.rest();
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      expect(queue.writes).toEqual([]);
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it("takes no message for an answer to Claude's question, not one that went before a look saw the question answered either", async () => {
      unnamed();
      const queue = starting({ typed: () => typed, pollMs: 60_000 });
      let typed = 0;
      queue.show(trust);
      await queue.first();
      queue.rest();
      await queue.looked(1);
      typed += 2;
      queue.show(box(""));
      inputLedger.record(pane, ovisWriter("pending", "another"));
      select(next);
      queue.rest();
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "typed_while_waiting" } }]);
      expect(queue.writes).toEqual([]);
    });

    describe("where the launch answered before its Claude stood in front, as Herdr 1 does while the shell still starts", () => {
      const settings = "0123abcd.json";
      const launchedAs = (argv: readonly string[]) => argv.some(word => word.endsWith(settings));
      const shell = 4_194_001;
      const inFront = (argv: string[]) => spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: pane, shell_pid: shell, foreground_processes: [{ pid: front.pid, name: "claude", argv }] });
      const early = async () => {
        unnamed();
        spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: pane, shell_pid: shell, foreground_processes: [{ pid: shell, name: "bash", argv: ["bash"] }, { pid: 4_194_002, name: "lesspipe" }] });
        const queue = starting({ launchedAs });
        await queue.first();
        return queue;
      };

      it("goes into the Claude that runs as the launch started it", async () => {
        const queue = await early();
        inFront(["claude", "--settings", `/hooks/${settings}`]);
        queue.rest();
        select(original);
        await queue.settled;
        expect(queue.writes).toEqual(sent);
      });

      it("is held for a person where another Claude stands there first, and only their Send now takes that one", async () => {
        const queue = await early();
        inFront(["claude"]);
        queue.rest();
        select(original);
        await queue.settled;
        expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "pending_target_changed" } }]);
        expect(queue.writes).toEqual([]);
        expect(await queue.steer()).toMatchObject({ ok: true });
        expect(queue.writes).toEqual(sent);
      });

      it("needs one more Send now where the conversation changed after the one it was held for", async () => {
        const queue = await early();
        inFront(["claude"]);
        queue.rest();
        select(original);
        await queue.settled;
        select(next);
        expect(await queue.steer()).toMatchObject({ ok: false, code: "pending_target_changed" });
        expect(queue.writes).toEqual([]);
        expect(await queue.steer(1)).toMatchObject({ ok: true });
        expect(queue.writes).toEqual(sent);
      });
    });

    it.each(["/clear", "/resume"])("is held after a %s that came before it went", async () => {
      const queue = starting();
      await queue.first();
      select(next);
      expect(await queue.drain()).toEqual([]);
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "pending_target_changed" } }]);
      expect(await queue.steer()).toMatchObject({ ok: false, code: "pending_target_changed" });
      expect(queue.writes).toEqual([]);
    });

    it("is held where another Claude is in the terminal", async () => {
      unnamed();
      const queue = starting();
      await queue.first();
      queue.rest();
      const child = Bun.spawn(["bash", "-c", "echo; read -r line"], { env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      try {
        await child.stdout.getReader().read();
        spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: pane, foreground_processes: [{ pid: child.pid, name: "claude", argv: ["claude"] }] });
        select(original, child.pid);
        await queue.settled;
        expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "pending_target_changed" } }]);
        expect(queue.writes).toEqual([]);
      } finally { child.kill(); await child.exited; }
    });

    it("waits under Claude's folder-trust question with nothing typed, and goes once the person has answered it", async () => {
      unnamed();
      let typed = 0;
      const queue = starting({ typed: () => typed });
      const now = Date.now;
      let ahead = 0;
      using _clock = spyOn(Date, "now").mockImplementation(() => now() + ahead);
      queue.show(trust);
      await queue.first();
      queue.rest();
      await queue.looked(1);
      // longer than a start may take: the question waits for the person
      ahead = 60_000;
      await queue.looked(3);
      expect(queue.firsts()).toMatchObject([{ state: "queued" }]);
      expect(queue.writes).toEqual([]);
      typed += 2;
      queue.show(box(""));
      select(original);
      await queue.settled;
      expect(queue.writes).toEqual(sent);
    });

    it("is held once a start took too long, says so on Send now, and goes on Send now when Claude is there", async () => {
      unnamed();
      const queue = starting({ ms: 40 });
      await queue.first();
      queue.rest();
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "agent_not_ready" } }]);
      expect(await queue.steer()).toMatchObject({ ok: false, code: "input_not_ready" });
      expect(queue.firsts()).toMatchObject([{ state: "held", text: "FIRST" }]);
      expect(queue.writes).toEqual([]);
      select(original);
      expect(await queue.steer(1)).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });

    it("is held also where the screen cannot be read any more after Claude asked something, and goes on Send now", async () => {
      unnamed();
      const queue = starting({ ms: 40 });
      queue.show(trust);
      await queue.first();
      queue.rest();
      await queue.looked(1);
      queue.reads(false);
      await queue.settled;
      expect(queue.firsts()).toMatchObject([{ state: "held", error: { code: "agent_not_ready" } }]);
      queue.reads(true);
      queue.show(box(""));
      select(original);
      expect(await queue.steer()).toMatchObject({ ok: true });
      expect(queue.writes).toEqual(sent);
    });
  });

  it("cannot recover a cold queue on a session first seen after a busy lane", async () => {
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, lane.promise, undefined, true);
    const submitted = queue.submit();
    select(next);
    lane.resolve();
    await submitted;
    const writes = await queue.drain();
    expect(writes).toEqual([]);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    expect(await queue.steer()).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual([]);
  });

  it("recovers a cold queue only on a verified Send now", async () => {
    const queue = claudeQueue(pane, Promise.resolve(), step => box(step === "paste" ? "" : "FOLLOWUP"));
    expect(claudeGeneration(pane)).toBeUndefined();
    await queue.submit();
    const writes = await queue.drain();
    expect(writes).toEqual([]);
    expect((await foregroundChoice(pane))?.value).toBe(original);
    expect(await queue.steer()).toMatchObject({ ok: true });
    expect(writes).toEqual(["paste", "Enter"]);
  });

  it("cannot recover a cold queue request if input takes the lane before the request book schedules it", async () => {
    const lane = Promise.withResolvers<void>();
    const queue = claudeQueue(pane, Promise.resolve());
    const submitted = queue.submit();
    const prior = queue.occupy(lane.promise);
    select(next);
    lane.resolve();
    await prior;
    await submitted;
    const writes = await queue.drain();
    expect(writes).toEqual([]);
    expect((await foregroundChoice(pane))?.value).toBe(next);
    const answer = await queue.steer();
    expect(writes).toEqual([]);
    expect(answer).toMatchObject({ ok: false, code: "pending_target_changed" });
  });

  it.each(["first", "queue"])("keeps late Pi evidence from admission when recovering a cold %s", async kind => {
    const discovery = Promise.withResolvers<null>();
    let originalLookup: (() => void) | undefined;
    spyOn(pi, "piTranscriptPath").mockResolvedValue(null).mockImplementationOnce(async (_pane, _dir, options) => {
      originalLookup = options?.onForegroundPi;
      return discovery.promise;
    });
    try {
      const queue = claudeQueue(pane, Promise.resolve(), step => {
        if (step === "paste") originalLookup!();
      });
      if (kind === "first") await queue.first();
      else await queue.submit();
      const writes = await queue.drain();
      expect(writes).toEqual([]);
      expect(originalLookup).toBeFunction();
      expect((await foregroundChoice(pane))?.value).toBe(original);
      const answer = await queue.steer();
      expect(writes).toEqual([]);
      expect(answer).toMatchObject({ ok: false, code: "pending_target_changed" });
    } finally { discovery.resolve(null); }
  });

  it.each(["switched", "returned", "unreadable", "never verified", "during steer"])("keeps a cold row held without the same target (%s)", async state => {
    if (state === "never verified") rmSync(join(root, "sessions", `${front.pid}.json`));
    const queue = claudeQueue(pane, Promise.resolve());
    await queue.submit();
    const writes = await queue.drain();
    expect(writes).toEqual([]);
    if (state === "unreadable") rmSync(join(root, "sessions", `${front.pid}.json`));
    else if (state === "never verified") {
      select(original);
      await foregroundChoice(pane);
    } else if (state !== "during steer") {
      select(next);
      await foregroundChoice(pane);
      if (state === "returned") {
        select(original);
        await foregroundChoice(pane);
      }
    }
    const answer = queue.steer();
    if (state === "during steer") select(next);
    expect(await answer).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(writes).toEqual([]);
    expect(queue.list()).toMatchObject([{ state: "held" }]);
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

  it("revokes a ready write when the kernel gives the terminal to another foreground group", async () => {
    const ready = Promise.withResolvers<void>(), switched = Promise.withResolvers<void>();
    let output = "";
    const child = Bun.spawn(["bash", "-c", "set -m; echo ready; read -r line; bash -c 'echo switched; read -r line'; :"], {
      env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root },
      terminal: { cols: 80, rows: 24, data: (_terminal, bytes) => {
        output += new TextDecoder().decode(bytes);
        if (output.includes("ready")) ready.resolve();
        if (output.includes("switched")) switched.resolve();
      } },
    });
    try {
      await ready.promise;
      select(original, child.pid);
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({
        pane_id: pane, foreground_processes: [{ pid: child.pid, name: "claude", argv: ["claude"] }],
      });
      const target = claudeWriteTarget(pane, (await foregroundChoice(pane))?.selection);
      expect(await target.confirm(async () => true)).toBe(true);
      expect(target.current()).toBe(true);
      child.terminal!.write("\n");
      await switched.promise;
      expect(target.current()).toBe(false);
      expect(await target.confirm(async () => true)).toBe(false);
    } finally {
      child.terminal?.close();
      child.kill();
      await child.exited;
    }
  });

  // Claude writes its record in place: it empties the file, then writes it
  describe.each([["before what was opened is read", true], ["after an empty one was read", false]] as const)("with a record that Claude writes %s", (_when, opened) => {
    it.each([["the same conversation", original, true], ["another conversation", next, false]] as const)("lets the write go only to %s", async (_what, sessionId, passes) => {
      const target = claudeWriteTarget(pane, (await foregroundChoice(pane))?.selection);
      writeFileSync(join(root, "sessions", `${front.pid}.json`), "");
      if (opened) {
        const read = claudeSessions.claudeForegroundSession;
        let written = false;
        spyOn(claudeSessions, "claudeForegroundSession").mockImplementation((processes, home, capture, strict) =>
          read(processes, home, capture && ((...guard) => {
            capture(...guard);
            if (!written) select(sessionId);
            written = true;
          }), strict));
      } else spyOn(Bun, "sleep").mockImplementationOnce(async () => select(sessionId));
      expect(await target.confirm(async () => true)).toBe(passes);
      expect([target.current(), target.selected(), target.rewritten()]).toEqual([passes, passes, false]);
    });
  });

  it.each(["same", "different"])("rejects the same approval on a replacement foreground PID with the %s session", async session => {
    const other = Bun.spawn(["bash", "-c", "echo; read -r line"], {
      env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: root }, stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    try {
      await other.stdout.getReader().read();
      select(session === "same" ? original : next, other.pid);
      let switched = false;
      const writes = await screenPermission(pane, { duringLastScreen: () => {
        switched = true;
        spyOn(herdr, "paneProcessInfo").mockResolvedValue({
          pane_id: pane, foreground_processes: [{ pid: other.pid, name: "claude", argv: ["claude"] }],
        });
      } });
      const { prompt } = await readPrompt(pane);
      if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
      const response = await answerPrompt({ signal: new AbortController().signal },
        { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
      expect(switched).toBe(true);
      expect(writes).toEqual([]);
      expect(response.status).toBe(409);
    } finally {
      other.kill();
      await other.exited;
    }
  });

  it.each([1, 2])("refuses a command changed during foreground check %i at the write", async at => {
    let checked = 0;
    const writes = await screenPermission(pane, { initial: approval, duringForeground: screen => {
      checked++;
      return checked === at ? screen.replace("touch other.txt", "touch replaced.txt") : screen;
    } });
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
    expect(checked).toBeGreaterThanOrEqual(at);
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

  it.each([
    ["plain", "     middle"],
    ["plain", "   middle\n"],
    ["plain", "   middle  "],
    ["plain", "   different"],
    ["dashed", " │     middle"],
    ["dashed", " │ middle\n │ "],
    ["marked", " │ middle  "],
    ["unchanged", "   middle"],
  ] as const)("binds Yes to the exact multiline Bash command (%s, %p)", async (style, replacement) => {
    const dashed = style === "dashed" || style === "marked";
    const prefix = dashed ? " │ " : "   ";
    const divider = dashed ? ["╌".repeat(80)] : [];
    const panel = (middle: string) => [
      "─".repeat(80), " Bash command", ...divider, prefix + 'printf "%s" "first', middle, prefix + 'last" > log.txt',
      ...divider, ...(style === "marked" ? [" This command requires approval"] : []),
      " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend",
    ].join("\n");
    const writes = await screenPermission(pane, { initial: panel(prefix + "middle"), duringConfirm: () => panel(replacement) });
    const { prompt } = await readPrompt(pane);
    if (prompt?.kind !== "approval") throw new Error("Expected the Bash approval");
    const response = await answerPrompt({ signal: new AbortController().signal },
      { pane_id: pane, prompt_id: prompt.id, option_index: 0 }, { beforeKey: async () => {} });
    expect(writes).toEqual(style === "unchanged" ? ["enter"] : []);
    expect(response.status).toBe(style === "unchanged" ? 200 : 409);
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

  it("still blocks a delayed prompt in the wrong pinned mode after an approval arrives", async () => {
    const { approvals, held, ask, send } = launch(true);
    await foregroundChoice(pane);
    const read = await pauseRead(pane);
    const old = send({ session_id: original, permission_mode: "default", hook_event_name: "UserPromptSubmit", prompt: "go" });
    await read.started;
    const approval = ask(original);
    await held;
    read.release();
    expect(JSON.parse(await old ?? "null")).toMatchObject({ decision: "block" });
    approvals.stop();
    await approval;
  });

  it("a slow permission hook cannot displace a newer request in the same generation", async () => {
    const { approvals, held, second, ask, send } = launch();
    await foregroundChoice(pane);
    const read = await pauseRead(pane);
    const old = ask(original);
    await read.started;
    const recent = send({ session_id: original, permission_mode: "plan", hook_event_name: "PermissionRequest",
      tool_name: "Bash", tool_input: { command } });
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Expected the newer permission");
    read.release();
    expect(await Promise.race([second.then(() => "held"), old])).toBe("{}");
    expect(approvals.toldMode(pane)?.mode).toBe("plan");
    expect(approvals.shown(pane, { command })?.id).toBe(card.id);
    expect(await approvals.answer(pane, { command }, card.id, "allow")).toBe(true);
    expect(JSON.parse(await recent ?? "null")).toMatchObject({ hookSpecificOutput: { decision: { behavior: "allow" } } });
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

  const askOther = (send: ReturnType<typeof launch>["send"]) => send({ session_id: original, permission_mode: "default",
    hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "echo other" } });

  it.each(["arrives", "leaves", "arrives and leaves"].flatMap(change => [[change, "looked at again"], [change, "not looked at"]] as const))(
    "gives an answer to its request when another one, not in its dialog, %s meanwhile, unless the screen is %s", async (change, screen) => {
    const { approvals, held, second, ask, send } = launch();
    const looked = screen === "looked at again";
    const first = ask(original);
    await held;
    let reply: ReturnType<typeof askOther> | undefined;
    if (change === "leaves") {
      reply = askOther(send);
      await second;
    }
    const card = approvals.shown(pane, { command });
    if (card?.command !== command) throw new Error("Missing first approval");
    const read = await pauseRead(pane);
    const answer = approvals.answer(pane, { command }, card.id, "allow", looked ? async () => true : undefined);
    await read.started;
    if (change !== "leaves") {
      reply = askOther(send);
      await second;
    }
    const beside = approvals.held(pane).find(request => request.command === "echo other")!;
    if (change !== "arrives") approvals.settle(pane, beside.id, null);
    read.release();
    expect(await answer).toBe(looked);
    const told = JSON.parse(await first ?? "null") as { hookSpecificOutput?: { decision: { behavior: string } } };
    expect(told.hookSpecificOutput?.decision.behavior).toBe(looked ? "allow" : undefined);
    // the other request got none of it
    if (change === "arrives") {
      expect(approvals.held(pane).map(({ id }) => id)).toEqual([beside.id]);
      approvals.settle(pane, beside.id, null);
    }
    expect(await reply).toBe("{}");
  });

  // a card's answer looks at the screen again only where this PC runs the Claude (claudePaneTarget)
  it.each(["this PC", "another PC"])("answers a card while another request arrives only where its route looks at the screen again (%s)", async where => {
    const prior = process.env["OVIS_HC_MACHINE"];
    if (where === "another PC") process.env["OVIS_HC_MACHINE"] = "lab";
    try {
      const { approvals, held, second, ask, send } = launch();
      const first = ask(original);
      await held;
      // the dashed rules show the command whole
      const writes = await screenPermission(pane, { initial: ["─".repeat(80), " Bash command", " Say it", "╌".repeat(80), ` ${command}`, "╌".repeat(80),
        " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend"].join("\n") });
      const { prompt } = await readPrompt(pane);
      expect(approvalDialog(prompt)).toEqual({ command });
      const card = withHeldPermission(pane, prompt, approvals);
      if (!card?.id.includes(".")) throw new Error("Expected a hook-bound card");
      const answer = approvals.answer.bind(approvals);
      let reply: ReturnType<typeof askOther> | undefined;
      spyOn(approvals, "answer").mockImplementation(async (...args) => {
        expect(args[4] !== undefined).toBe(where === "this PC");
        const read = await pauseRead(pane);
        const given = answer(...args);
        await read.started;
        reply = askOther(send);
        await second;
        read.release();
        return await given;
      });
      const response = await answerPrompt({ signal: new AbortController().signal },
        { pane_id: pane, prompt_id: card.id, option_index: 0 }, { approvals });
      expect(response.status).toBe(where === "this PC" ? 200 : 409);
      expect(await first).toContain(where === "this PC" ? "allow" : "{}");
      expect(writes).toEqual([]);
      expect(approvals.held(pane).map(request => request.command)).toEqual(["echo other"]);
      approvals.stop();
      expect(await reply).toBe("{}");
    } finally {
      if (prior === undefined) delete process.env["OVIS_HC_MACHINE"];
      else process.env["OVIS_HC_MACHINE"] = prior;
    }
  });

  it.each(["same words", "same words, asked meanwhile", "clipped"])("gives no decision when a request its dialog may show leaves while the answer is checked (%s)", async kind => {
    const { approvals, held, second, ask, send } = launch();
    const meanwhile = kind === "same words, asked meanwhile";
    const one = kind === "clipped" ? askOther(send) : ask(original);
    await held;
    let other: ReturnType<typeof ask> | undefined;
    if (!meanwhile) {
      other = ask(original);
      await second;
    }
    const dialog = { command: kind === "clipped" ? null : command };
    const card = approvals.shown(pane, dialog);
    if (!card) throw new Error("Missing approval");
    const read = await pauseRead(pane);
    const answer = approvals.answer(pane, dialog, card.id, "allow", async () => true);
    await read.started;
    if (meanwhile) {
      other = ask(original);
      await second;
    }
    const leaves = approvals.held(pane).find(request => request.id !== card.id);
    if (!leaves) throw new Error("Missing the other approval");
    approvals.settle(pane, leaves.id, null);
    read.release();
    expect(await answer).toBe(false);
    expect([await one, await other]).toEqual(["{}", "{}"]);
  });

  it.each(["answered twice", "withdrawn"])("gives at most one decision, and none to a request that is gone (%s while its answer is checked)", async state => {
    const { approvals, held, ask } = launch();
    const reply = ask(original);
    await held;
    const card = approvals.shown(pane, { command });
    if (!card) throw new Error("Missing approval");
    const read = await pauseRead(pane);
    const allow = approvals.answer(pane, { command }, card.id, "allow");
    await read.started;
    const deny = state === "answered twice" ? approvals.answer(pane, { command }, card.id, "deny") : approvals.settle(pane, card.id, null) && false;
    read.release();
    const given = await Promise.all([allow, deny]);
    expect(given.filter(Boolean)).toHaveLength(state === "answered twice" ? 1 : 0);
    const told = JSON.parse(await reply ?? "null") as { hookSpecificOutput?: { decision: { behavior: string } } };
    expect(told.hookSpecificOutput?.decision.behavior).toBe(given[0] ? "allow" : given[1] ? "deny" : undefined);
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

  describe("a read that another one overtook, beside a record that was only written again", () => {
    /** The next read of the record tells no conversation, and one that began later has told the same one as before. */
    const overtaken = () => spyOn(claudeSessions, "claudeForegroundSession").mockImplementationOnce(async () => {
      expect((await foregroundChoice(pane))?.value).toBe(original);
      return null;
    });

    it.each(["before the screen", "after it"])("ends a send's check for good, %s: it may have seen another conversation", async when => {
      const target = claudeWriteTarget(pane, (await foregroundChoice(pane))?.selection);
      if (when === "before the screen") overtaken();
      expect(await target.confirm(async () => { if (when !== "before the screen") overtaken(); return true; })).toBe(false);
      expect([target.selected(), target.rewritten()]).toEqual([true, false]);
    });

    it("is not what a check says whose record was written again while another read ran", async () => {
      const target = claudeWriteTarget(pane, (await foregroundChoice(pane))?.selection);
      expect(await target.confirm(async () => { select(original); await foregroundChoice(pane); return true; })).toBe(false);
      expect([target.selected(), target.rewritten()]).toEqual([true, true]);
      expect(await target.confirm(async () => true)).toBe(true);
    });

    it("proves no conversation for a first message", async () => {
      const later = Date.now() + 60_000;
      expect(await claudeGenerationAt(pane, later)).toBe(claudeGeneration(pane, original)!);
      overtaken();
      expect(await claudeGenerationAt(pane, later)).toBeUndefined();
    });
  });

  it("does not repeat a read of the pane that failed for another reason", async () => {
    const reads = spyOn(herdr, "paneGet").mockRejectedValue(new herdr.HerdrError("pane_not_found", "gone"));
    await expect(selectedPane(pane)).rejects.toMatchObject({ code: "pane_not_found" });
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("asks for the process in front again when another read overtakes one that rests on a snapshot's processes", async () => {
    spyOn(herdr, "snapshotProcessInfo").mockReturnValue({ pane_id: pane, foreground_processes: [{ pid: process.pid, name: "claude", argv: ["claude"] }] });
    const overtaken = () => spyOn(claudeSessions, "claudeForegroundSession").mockImplementationOnce(async () => {
      expect((await foregroundChoice(pane))?.value).toBe(original);
      return null;
    });
    const raw = await herdr.agentGet(pane);
    overtaken();
    await expect(selectedClaudePane(raw)).rejects.toMatchObject({ code: "cancelled", check: "claude-read-overtaken" });
    overtaken();
    expect((await currentClaudePane(raw)).agent_session).toMatchObject({ value: original, selection: claudeGeneration(pane) });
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

// Claude's folder-trust check comes before it writes its PID record, so no session can be pinned for it: the pane's one
// Claude process is, and only while it has named no session
describe("pre-session Claude target", () => {
  const paneId = "claude-pending";

  it("belongs to the one Claude its first confirm finds, and to no other process, two of them, or a named session", async () => {
    using claude = claudesWithNoSession(paneId);
    const found = async (...claudes: [number, number][]) => {
      claude.runs(...claudes);
      const target = claudePendingTarget(paneId);
      expect(target.current()).toBe(false);
      expect(await target.confirm(async () => true)).toBe(true);
      expect(target.current()).toBe(true);
      return target;
    };
    const first = await found([4101, 1]);
    claude.runs([4102, 2]);
    expect(await first.confirm()).toBe(false);
    expect(first.current()).toBe(false);
    // a target that lost its Claude stays lost, and a new one is of the new Claude
    claude.runs([4101, 1]);
    expect(await first.confirm()).toBe(false);
    const second = await found([4102, 2]);
    expect(second.selection()).not.toBe(first.selection());
    claude.runs([4102, 2], [4103, 3]);
    expect(await second.confirm()).toBe(false);
    const third = await found([4102, 2]);
    claude.session.mockResolvedValue(crypto.randomUUID());
    expect(await third.confirm()).toBe(false);
    expect(third.current()).toBe(false);
  });

  it("tells a later Claude with the same pid by its start, and takes none whose start is not known", async () => {
    using claude = claudesWithNoSession(paneId);
    claude.runs([4101, 1]);
    const target = claudePendingTarget(paneId);
    expect(await target.confirm()).toBe(true);
    claude.runs([4101, 2]);
    expect(await target.confirm()).toBe(false);
    if (process.platform === "win32") spyOn(windowsProcesses, "tryWindowsProcessTable").mockResolvedValue(null);
    else spyOn(processStart, "processStartIdentity").mockReturnValue(null);
    expect(await claudePendingTarget(paneId).confirm()).toBe(false);
  });

  it("refuses when another Claude takes the pane during the last dialog read", async () => {
    using claude = claudesWithNoSession(paneId);
    claude.runs([4401, 1]);
    let reads = 0;
    expect(await claudePendingTarget(paneId).confirm(async () => {
      if (++reads === 2) claude.runs([4402, 2]);
      return true;
    })).toBe(false);
    expect(reads).toBe(2);
  });

  it.each([["linux", false], ["win32", false], ["win32", true]] as const)("refuses when its Claude ends while its session record is read, and right after the last look (%s, table by PowerShell: %p)", async (os, cim) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: os });
    try {
      using claude = claudesWithNoSession(paneId, cim);
      claude.runs([4501, 1]);
      const target = claudePendingTarget(paneId);
      expect(await target.confirm(async () => true)).toBe(true);
      let looks = 0;
      claude.session.mockImplementation(async () => {
        if (++looks === 3) claude.runs([4502, 2]);
        return null;
      });
      expect(await target.confirm(async () => true)).toBe(false);
      expect(looks).toBe(3);
      // between a confirm that held and the key itself
      const next = claudePendingTarget(paneId);
      expect(await next.confirm(async () => true)).toBe(true);
      claude.runs([4503, 3]);
      expect(next.current()).toBe(false);
      // it ended or was suspended, and the system still tells its start
      const last = claudePendingTarget(paneId);
      expect(await last.confirm(async () => true)).toBe(true);
      claude.leaves();
      expect(last.current()).toBe(false);
    } finally { Object.defineProperty(process, "platform", platform); }
  });

  it.skipIf(process.platform !== "linux")("refuses once the kernel gives the terminal to another foreground group, its Claude still running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-pending-"));
    mkdirSync(join(dir, "sessions"));
    const ready = Promise.withResolvers<void>(), switched = Promise.withResolvers<void>();
    let output = "";
    const child = Bun.spawn(["bash", "-c", "set -m; echo ready; read -r line; bash -c 'echo switched; read -r line'; :"], {
      env: { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: dir },
      terminal: { cols: 80, rows: 24, data: (_terminal, bytes) => {
        output += new TextDecoder().decode(bytes);
        if (output.includes("ready")) ready.resolve();
        if (output.includes("switched")) switched.resolve();
      } },
    });
    using _front = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: paneId, foreground_processes: [{ pid: child.pid, name: "claude", argv: ["claude"] }],
    });
    try {
      await ready.promise;
      const target = claudePendingTarget(paneId);
      expect(await target.confirm(async () => true)).toBe(true);
      expect(target.current()).toBe(true);
      child.terminal!.write("\n");
      await switched.promise;
      expect(target.current()).toBe(false);
      expect(await claudePendingTarget(paneId).confirm()).toBe(false);
    } finally {
      child.terminal?.close();
      child.kill();
      await child.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("looks in a process table read now on Windows, not in the one the polls share for a few seconds", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      using claude = claudesWithNoSession(paneId);
      windowsProcesses.forgetWindowsProcessTable();
      claude.runs([51, 1]);
      const target = claudePendingTarget(paneId);
      expect(await target.confirm()).toBe(true);
      expect((await recentProcessTable()).map((row) => row.pid)).toEqual([51]);
      claude.runs([52, 2]);
      expect(await target.confirm(async () => true)).toBe(false);
      const next = claudePendingTarget(paneId);
      expect(await next.confirm(async () => true)).toBe(true);
      expect(next.selection()).toBe("pending:52@2");
    } finally { Object.defineProperty(process, "platform", platform); }
  });

  it("takes no unreadable PID record for a Claude with no session", async () => {
    const pid = 4_190_002;
    const dir = mkdtempSync(join(tmpdir(), "ovis-pending-"));
    // a directory where the record should be: there, and not readable as one
    mkdirSync(join(dir, "sessions", `${pid}.json`), { recursive: true });
    const argv = process.platform === "win32" ? "claude.exe" : "claude";
    claudeSessions.processDirs.set(`${pid}\0${argv}`, { read: { source: { state: "override", dir }, legacy: dir }, at: Date.now() });
    using claude = claudesWithNoSession(paneId);
    claude.session.mockRestore();
    claude.runs([pid, 1]);
    try {
      expect(await claudePendingTarget(paneId).confirm()).toBe(false);
      rmSync(join(dir, "sessions"), { recursive: true });
      expect(await claudePendingTarget(paneId).confirm()).toBe(true);
    } finally {
      claudeSessions.processDirs.delete(`${pid}\0${argv}`);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses when the dialog no longer matches", async () => {
    using claude = claudesWithNoSession(paneId);
    claude.runs([4201, 1]);
    expect(await claudePendingTarget(paneId).confirm(async () => false)).toBe(false);
  });
});
