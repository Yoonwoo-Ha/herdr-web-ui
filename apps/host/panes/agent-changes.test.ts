import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { ConversationPart, ConversationTurn } from "../../../packages/protocol/conversation.ts";
import { AgentChanges, lastAnswer } from "./agent-changes.ts";

const pane = (id: string, agent_status: AgentStatus): HerdrPane => ({ pane_id: id, agent_status } as HerdrPane);
const snapshot = (panes: [string, AgentStatus, number][]): SessionSnapshot => ({
  panes: panes.map(([id, status]) => pane(id, status)),
  agents: panes.map(([pane_id, agent_status, state_change_seq]) => ({ pane_id, agent_status, state_change_seq })),
} as unknown as SessionSnapshot);
const repliedOf = (shown: SessionSnapshot, id: string) => shown.panes.find((one) => one.pane_id === id)?.replied_at;
/** one agent pane showing a conversation (agent_session.value), at herdr's counter `seq` */
const showing = (status: AgentStatus, seq: number, value: string, agent = "codex"): SessionSnapshot => ({
  panes: [{ pane_id: "p1", agent, agent_status: status, agent_session: { agent, kind: "session_id", source: "herdr:codex", value } }],
  agents: [{ pane_id: "p1", agent_status: status, state_change_seq: seq }],
} as unknown as SessionSnapshot);
const at = (iso: string) => Date.parse(iso);
const found = (answered: number | undefined, history = "h1") => ({ answered, history });
/** a turn of the conversation, its time on 2026-12-16 (UTC) */
const clock = (time: string) => at(`2026-12-16T${time}Z`);
const text = (phase?: "commentary" | "final_answer"): ConversationPart => ({ kind: "text", text: "words", ...(phase ? { phase } : {}) });
const tool = (): ConversationPart => ({ kind: "tool", name: "bash", summary: "", input: "", output: "" });
const thinking = (): ConversationPart => ({ kind: "thinking", text: "" });
const prompt = (): ConversationTurn => ({ role: "user", ts: null, parts: [{ kind: "text", text: "ask" }] });
const reply = (end: string, ...parts: ConversationPart[]): ConversationTurn => ({ role: "assistant", ts: null, end_ts: `2026-12-16T${end}Z`, parts });

describe("local 25: when an agent last answered", () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });

  it("dates a turn's end from a status frame, whatever it rests on, and keeps it while the agent works again", () => {
    let now = 1_000;
    const changes = new AgentChanges(null, () => now);
    changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "idle" });
    expect(changes.replied("pc", "p1")).toBeUndefined();
    now = 2_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "working" });
    expect(changes.replied("pc", "p1")).toBeUndefined();
    now = 3_000; expect(changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "done" })).toBe(3_000);
    expect(changes.replied("pc", "p1")).toBe(3_000);
    now = 4_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "idle" });
    now = 5_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "working" });
    expect(changes.replied("pc", "p1")).toBe(3_000);
    now = 6_000; changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "blocked" });
    expect(changes.replied("pc", "p1")).toBe(6_000);
    expect(changes.replied("pc", "p2")).toBeUndefined();
  });

  it("dates a turn's end a snapshot shows, names it on the pane, and keeps it over a new herdr run and a restart", () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-agent-changes-"));
    let now = 1_000;
    const changes = new AgentChanges(dir, () => now);
    expect(repliedOf(changes.snapshot("pc", snapshot([["p1", "working", 5], ["p2", "idle", 3]]), true), "p1")).toBeUndefined();
    now = 2_000;
    const ended = changes.snapshot("pc", snapshot([["p1", "done", 6], ["p2", "idle", 3]]), true);
    expect(repliedOf(ended, "p1")).toBe(2_000);
    expect(repliedOf(ended, "p2")).toBeUndefined();
    now = 3_000;
    expect(repliedOf(changes.snapshot("pc", snapshot([["p1", "working", 1], ["p2", "idle", 1]]), true), "p1")).toBe(2_000);
    // a roster from elsewhere names a time of its own clock: only this server's is told
    const theirs = { ...snapshot([["p1", "working", 1]]), panes: [{ ...pane("p1", "working"), replied_at: 99 }] } as SessionSnapshot;
    expect(repliedOf(changes.snapshot("pc", theirs, false), "p1")).toBe(2_000);
    changes.flush();
    const again = new AgentChanges(dir, () => now);
    expect(again.replied("pc", "p1")).toBe(2_000);
  });

  it("reads the last finished answer of an agent that marks none from the turns, never the words or tools of one still being written", () => {
    const turns = [prompt(), reply("18:39:43", text()), prompt(), reply("18:45:00", text())];
    expect(lastAnswer(turns, false)).toBe(clock("18:45:00"));
    // working: the newest answer is under way, the one before it is the last finished
    expect(lastAnswer(turns, true)).toBe(clock("18:39:43"));
    // a prompt just sent: the answer before it stands, working or not
    expect(lastAnswer([...turns, prompt()], true)).toBe(clock("18:45:00"));
    // a turn that rests on a tool, thinking or commentary did not answer; one without an end time is passed over
    expect(lastAnswer([...turns, prompt(), reply("19:00:00", text(), tool())], false)).toBe(clock("18:45:00"));
    expect(lastAnswer([...turns, prompt(), reply("19:00:00", tool(), thinking())], false)).toBe(clock("18:45:00"));
    // commentary is a marking agent's (Codex): none of its turns rests on a final answer, so nothing finished
    expect(lastAnswer([...turns, prompt(), reply("19:00:00", text("commentary"))], false)).toBeUndefined();
    expect(lastAnswer([turns[0]!, turns[1]!, { role: "assistant", ts: null, parts: [text()] }], false)).toBe(clock("18:39:43"));
    expect(lastAnswer([prompt()], false)).toBeUndefined();
  });

  it("takes only a final answer of an agent that marks them, past tools, thinking and a compaction that split the work (t13)", () => {
    // t13 (OmO): the final answer at 03:56:31, then a prompt worked on with tools until 04:04:38, a compaction, and
    // more tools under way
    const t13 = [
      prompt(), reply("03:53:27", tool(), thinking(), text("final_answer")),
      prompt(), reply("03:56:31", thinking(), text("final_answer")),
      prompt(), reply("04:04:38", tool(), thinking(), tool()),
      { role: "user" as const, ts: null, parts: [{ kind: "compact" as const, text: "summary" }] }, reply("04:13:16", thinking(), tool()),
    ];
    expect(lastAnswer(t13, true)).toBe(clock("03:56:31"));
    // the same when the status read rests while the turns still show the work
    expect(lastAnswer(t13, false)).toBe(clock("03:56:31"));
    // words between tools in a marking agent's turn are no answer, at its tail or not
    expect(lastAnswer([...t13.slice(0, 4), prompt(), reply("04:20:00", tool(), text())], false)).toBe(clock("03:56:31"));
    // a final answer the agent went on working after (its turn ends later) is not dated by that later work
    expect(lastAnswer([...t13.slice(0, 4), prompt(), reply("04:20:00", text("final_answer"), tool())], false)).toBe(clock("03:56:31"));
    // a final answer stands while the agent works on, even in the newest turn: a background task woke it (OmO t6)
    expect(lastAnswer([...t13.slice(0, 4), reply("04:30:00", text("final_answer")), reply("04:31:00", tool())], true)).toBe(clock("04:30:00"));
    // no final answer in the turns read: none, as words of a marking agent are no answer
    expect(lastAnswer(t13.slice(4), false)).toBeUndefined();
  });

  it("takes no unmarked words for an answer from an agent whose parser marks every finished one, whatever the turns read show", () => {
    // OmO: the newest two prompts hold only words between tools, none marked; the final answer is further back
    const recent = [prompt(), reply("04:04:38", tool(), text()), prompt(), reply("04:13:16", thinking(), text())];
    const wide = [prompt(), reply("03:56:31", thinking(), text("final_answer")), ...recent];
    for (const source of ["omo-transcript", "claude-transcript", "agy-transcript", "pi-transcript", "omp-transcript", "gjc-transcript", "cmd-transcript"]) {
      expect(lastAnswer(recent, false, source)).toBeUndefined();
      expect(lastAnswer(wide, false, source)).toBe(clock("03:56:31"));
    }
    // an agent that marks none, or a Codex too old to mark its answers, still answers where a turn rests on its words
    expect(lastAnswer(recent, false, "codex-transcript")).toBe(clock("04:13:16"));
    expect(lastAnswer(recent, false, "gemini-transcript")).toBe(clock("04:13:16"));
    expect(lastAnswer(recent, false)).toBe(clock("04:13:16"));
  });

  it("drops a read asked before the pane's status changed, the delayed read again included, with or without a session (stale working flag)", () => {
    for (const value of ["s1", ""]) {
      let now = 1_000;
      const changes = new AgentChanges(null, () => now);
      const asks = (shown: SessionSnapshot) => { changes.snapshot("pc", shown, true); return changes.unanswered("pc", shown.panes); };
      asks(showing("working", 1, value));
      now = 2_000;
      // the turn ends: a read is asked as for a resting agent
      const [end] = asks(showing("idle", 2, value));
      expect(end).toMatchObject({ working: false, ended: true });
      // a prompt starts the next turn before the read (or its read again) lands
      now = 3_000;
      asks(showing("working", 3, value));
      expect(changes.answer("pc", end!, found(2_900))).toBe("stale");
      expect(changes.replied("pc", "p1")).toBe(2_000);
      // the same through a status frame, with no snapshot between
      now = 4_000;
      changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "idle" });
      const [framed] = changes.unanswered("pc", showing("idle", 3, value).panes);
      changes.status("pc", { type: "pane-status", pane_id: "p1", agent_status: "working" });
      expect(changes.answer("pc", framed!, found(3_900))).toBe("stale");
      expect(changes.replied("pc", "p1")).toBe(4_000);
    }
  });

  it("orders by the conversation's own answer before the status's, as a status can settle long after it (t18)", () => {
    let now = at("2026-12-16T18:39:00Z");
    const changes = new AgentChanges(null, () => now);
    changes.snapshot("pc", showing("working", 1, "s1"), true);
    // the status settles 50 s after the answer was written
    now = at("2026-12-16T18:40:33Z");
    changes.snapshot("pc", showing("idle", 2, "s1"), true);
    expect(changes.replied("pc", "p1")).toBe(now);
    const [ask] = changes.unanswered("pc", showing("idle", 2, "s1").panes);
    expect(ask).toMatchObject({ paneId: "p1", session: "codex\ns1", working: false, ended: false });
    expect(changes.answer("pc", ask!, found(at("2026-12-16T18:39:43Z")))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBe(at("2026-12-16T18:39:43Z"));
    expect(repliedOf(changes.snapshot("pc", showing("idle", 2, "s1"), true), "p1")).toBe(at("2026-12-16T18:39:43Z"));
  });

  it("reads each conversation once, again at a status change, and moves the time only for a newer finished answer", () => {
    let now = 1_000;
    const changes = new AgentChanges(null, () => now);
    const asks = (shown: SessionSnapshot) => { changes.snapshot("pc", shown, true); return changes.unanswered("pc", shown.panes); };
    // a conversation open before this server dated anything is read once, for the order to start from
    const [first] = asks(showing("idle", 1, "s1"));
    expect(first).toMatchObject({ session: "codex\ns1", ended: false });
    expect(asks(showing("idle", 1, "s1"))).toEqual([]);
    expect(changes.answer("pc", first!, found(500))).toBe("changed");
    // a prompt sent is read (a conversation switched to first shows there), but its answer is the one before: the
    // time stands, and the words of the answer under way never pull it back
    now = 2_000;
    const [sent] = asks(showing("working", 2, "s1"));
    expect(sent).toMatchObject({ working: true, ended: false });
    expect(changes.answer("pc", sent!, found(500))).toBe("same");
    expect(changes.answer("pc", sent!, found(400))).toBe("same");
    expect(changes.replied("pc", "p1")).toBe(500);
    // the turn's end is read once
    now = 3_000;
    const [end] = asks(showing("done", 3, "s1"));
    expect(end).toMatchObject({ session: "codex\ns1", ended: true });
    // a conversation that does not show the end yet is behind; one showing it moves the time
    expect(changes.answer("pc", end!, found(500))).toBe("behind");
    expect(changes.replied("pc", "p1")).toBe(500);
    expect(changes.answer("pc", end!, found(2_900))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBe(2_900);
    // the turn read as done is no end missed when the agent rests
    now = 4_000;
    const [rest] = asks(showing("idle", 4, "s1"));
    expect(rest).toMatchObject({ ended: false });
    expect(changes.answer("pc", rest!, found(2_900))).toBe("same");
  });

  it("drops the times of a conversation the pane no longer shows (/new, /resume, another agent), and a read of it that lands late", () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-agent-changes-"));
    let now = 1_000;
    const changes = new AgentChanges(dir, () => now);
    changes.snapshot("pc", showing("working", 1, "s1"), true);
    now = 2_000;
    changes.snapshot("pc", showing("idle", 2, "s1"), true);
    const [old] = changes.unanswered("pc", showing("idle", 2, "s1").panes);
    expect(changes.replied("pc", "p1")).toBe(2_000);
    // /resume of another thread herdr names: nothing kept of the one before
    expect(repliedOf(changes.snapshot("pc", showing("idle", 2, "s2"), true), "p1")).toBeUndefined();
    const [resumed] = changes.unanswered("pc", showing("idle", 2, "s2").panes);
    expect(resumed).toMatchObject({ session: "codex\ns2", ended: false });
    // the read of the conversation before lands now: it is not this one's
    expect(changes.answer("pc", old!, found(1_900))).toBe("stale");
    expect(changes.replied("pc", "p1")).toBeUndefined();
    expect(changes.answer("pc", resumed!, found(800, "h2"))).toBe("changed");
    // another agent in the same pane is another conversation, even under the same value
    expect(repliedOf(changes.snapshot("pc", showing("idle", 2, "s2", "claude"), true), "p1")).toBeUndefined();
    // the conversation and its answer outlive a restart, and a read asked again after it
    const [claude] = changes.unanswered("pc", showing("idle", 2, "s2", "claude").panes);
    expect(changes.answer("pc", claude!, found(900, "h3"))).toBe("changed");
    changes.flush();
    const again = new AgentChanges(dir, () => now);
    expect(again.replied("pc", "p1")).toBe(900);
    expect(repliedOf(again.snapshot("pc", showing("idle", 2, "s2", "claude"), true), "p1")).toBe(900);
    const [restarted] = again.unanswered("pc", showing("idle", 2, "s2", "claude").panes);
    // after the restart the same conversation is known by its history: an older page moves nothing
    expect(again.answer("pc", restarted!, found(900, "h3"))).toBe("same");
  });

  it("tells a conversation switched to apart by what the read finds, where herdr names no session (/new, /resume in the terminal)", () => {
    let now = 1_000;
    const changes = new AgentChanges(null, () => now);
    const asks = (shown: SessionSnapshot) => { changes.snapshot("pc", shown, true); return changes.unanswered("pc", shown.panes); };
    const [first] = asks(showing("idle", 1, ""));
    expect(changes.answer("pc", first!, found(500, "old"))).toBe("changed");
    // /new, then a prompt: the read finds another conversation, which has answered nothing yet
    now = 2_000;
    const [sent] = asks(showing("working", 2, ""));
    expect(changes.answer("pc", sent!, found(undefined, "new"))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBeUndefined();
    // its first answer is its own
    now = 3_000;
    const [end] = asks(showing("idle", 3, ""));
    expect(changes.answer("pc", end!, found(2_800, "new"))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBe(2_800);
    // /resume of an older thread, found only when its turn ends: its own last answer, older, stands
    now = 4_000;
    asks(showing("working", 4, ""));
    now = 5_000;
    const [resumed] = asks(showing("idle", 5, ""));
    expect(changes.answer("pc", resumed!, found(4_900, "older"))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBe(4_900);
    // a switch found at a turn's end without a finished answer keeps that end, the status's time, as its own
    now = 6_000;
    asks(showing("working", 6, ""));
    now = 7_000;
    const [ended] = asks(showing("idle", 7, ""));
    expect(changes.answer("pc", ended!, found(undefined, "another"))).toBe("changed");
    expect(changes.replied("pc", "p1")).toBe(7_000);
  });

  it("keeps a time dated before conversations were told apart with the conversation shown now", () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-agent-changes-"));
    const changes = new AgentChanges(dir, () => 5_000);
    changes.snapshot("pc", snapshot([["p1", "working", 1]]), true);
    changes.snapshot("pc", snapshot([["p1", "idle", 2]]), true);
    changes.flush();
    const upgraded = new AgentChanges(dir, () => 6_000);
    expect(repliedOf(upgraded.snapshot("pc", showing("idle", 2, "s1"), true), "p1")).toBe(5_000);
  });
});
