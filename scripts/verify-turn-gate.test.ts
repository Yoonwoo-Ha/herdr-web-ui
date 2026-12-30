import { afterAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, type Config, explore, loadClass, VARIANTS } from "../.claude/skills/verify-turn-gate/explore.ts";
import { fail, read, repo } from "./source-scan.ts";
import {
  computeTurnGatePins,
  diffTurnGatePins,
  extractAgentStatusSlice,
  extractCallerGateSlice,
  extractCodexSteeringSlice,
  extractPendingInputGateSlice,
  TURN_GATE_PINS_PATH,
} from "./verify-turn-gate.ts";

afterAll(() => cleanup());

const PROCEDURE = "Check changed steps against the turn-gate model, then run bun scripts/verify-turn-gate.ts --record.";

describe("verify-turn-gate enforcement", () => {
  it("keeps the targeted turn-gate AST pins in sync with the check", () => {
    const expected = JSON.parse(readFileSync(join(repo, TURN_GATE_PINS_PATH), "utf8")) as Record<string, string>;
    const actual = computeTurnGatePins();
    fail(diffTurnGatePins(expected, actual), PROCEDURE);
  });

  it("pins both shared status predicates independently of the display vocabulary", () => {
    const status = read("packages/protocol/agent-status.ts");
    const evidence = extractAgentStatusSlice(status);
    expect(extractAgentStatusSlice(status.replace('status === "done"', 'status === "unknown"'))).not.toBe(evidence);
    expect(extractAgentStatusSlice(status.replace('status === "blocked"', 'status === "waiting"'))).not.toBe(evidence);
    expect(extractAgentStatusSlice(status.replace("blocked: 6", "blocked: 7"))).toBe(evidence);
  });

  it("ignores comments and unrelated code inside shared handlers while catching turn-gate and guard edits", () => {
    const pendingInput = read("apps/host/panes/pending-input.ts");
    const pendingInputSlice = extractPendingInputGateSlice(pendingInput);
    expect(extractPendingInputGateSlice(`${pendingInput}\n// comment only\nexport const UNRELATED_CONSTANT = 1;\n`))
      .toBe(pendingInputSlice);
    expect(extractPendingInputGateSlice(pendingInput.replace("if (isAgentAtRest(status) && gate.sawWorking) {", "if (isAgentAtRest(status)) {")))
      .not.toBe(pendingInputSlice);
    expect(extractPendingInputGateSlice(pendingInput.replace("PENDING_START_TIMEOUT_MS = 10_000", "PENDING_START_TIMEOUT_MS = 1_000")))
      .not.toBe(pendingInputSlice);
    expect(extractPendingInputGateSlice(pendingInput.replace("LOOK_TIMEOUT_MS = 1_000", "LOOK_TIMEOUT_MS = 10_000")))
      .not.toBe(pendingInputSlice);
    // the Enter's wait ending when the turn's end can no longer be told, with no status that showed it
    expect(extractPendingInputGateSlice(pendingInput.replace("else if (!turn.gate.sawWorking) turn.gate.deadline = this.now() + this.startTimeoutMs;", "else this.gates.delete(paneId);")))
      .not.toBe(pendingInputSlice);

    const steering = read("apps/host/agents/codex/codex-steering.ts");
    expect(extractCodexSteeringSlice(steering.replace("Ask Codex to do anything", "Ask Codex anything")))
      .toBe(extractCodexSteeringSlice(steering));
    expect(extractCodexSteeringSlice(steering.replace("restart: false", "restart: true")))
      .not.toBe(extractCodexSteeringSlice(steering));
  });

  it("pins the order, arguments and wiring of pending dispatch and frame handlers", () => {
    const caller = read("apps/host/core/pending.ts");
    const callerSlice = extractCallerGateSlice("apps/host/core/pending.ts", caller);
    expect(extractCallerGateSlice("apps/host/core/pending.ts", `${caller}\nfunction unrelatedHelper() { return 42; }\n`))
      .toBe(callerSlice);
    // pendingFrames, which takes a page's frames about its pending messages, lives in pending-frames.ts.
    // Editing an unrelated statement inside pendingFrames.submit must NOT trip the turn-gate pin.
    const FRAMES = "apps/host/core/pending-frames.ts";
    const frames = read(FRAMES);
    const framesSlice = extractCallerGateSlice(FRAMES, frames);
    const unrelated = frames.replace("confirmations.set(message.pane_id, refusal);", "confirmations.set(message.pane_id, { ...refusal });");
    expect(unrelated).not.toBe(frames);
    expect(extractCallerGateSlice(FRAMES, unrelated)).toBe(framesSlice);
    // dispatchPendingText, which types a pending message, lives in pending-dispatch.ts: its gate calls are pinned there.
    // Editing arguments, control-flow guards, or steerMark initialization MUST trip the pin.
    const DISPATCH = "apps/host/core/pending-dispatch.ts";
    const dispatch = read(DISPATCH);
    const dispatchSlice = extractCallerGateSlice(DISPATCH, dispatch);
    expect(extractCallerGateSlice(DISPATCH, dispatch.replace("committing(true, false, steerMark);", "committing(true, false, pending.mark(paneId));")))
      .not.toBe(dispatchSlice);
    // the steer's commit moved from its writing callback to the end of its checkPane callback, before thread/loaded/list:
    // the gate calls keep their order, only the callback that owns the commit changes
    const checkEnd = "            await noMaskedPrompt(paneId, lease.cols(), identity);\n          }, () => {\n";
    const commitInCheck = dispatch.replace("            committing(true, false, steerMark);\n", "")
      .replace(checkEnd, checkEnd.replace("          }, () => {\n", "            committing(true, false, steerMark);\n          }, () => {\n"));
    expect(commitInCheck).toContain("identity);\n            committing(true, false, steerMark);\n          }, () => {\n            authorizePending(");
    expect(extractCallerGateSlice(DISPATCH, commitInCheck))
      .not.toBe(dispatchSlice);
    expect(extractCallerGateSlice(DISPATCH, dispatch.replace("let steerMark = mark;", "let steerMark = 0;")))
      .not.toBe(dispatchSlice);
    expect(extractCallerGateSlice(FRAMES, frames.replace("!pending.waiting(message.pane_id, queue)", "true")))
      .not.toBe(framesSlice);
    expect(extractCallerGateSlice("apps/host/core/pending.ts", caller.replace("if (!pending.claim(item, true)) return;", "if (false) return;")))
      .not.toBe(callerSlice);
    // the queue no longer drained when Codex's own server tells the turn's end, or no longer going behind that turn
    expect(extractCallerGateSlice("apps/host/core/pending.ts", caller.replace("pending.turnOver(paneId, wait, told); drainPending(paneId);", "pending.turnOver(paneId, wait, told);")))
      .not.toBe(callerSlice);
    expect(extractCallerGateSlice(DISPATCH, dispatch.replace("          behindCodexTurn(paneId, viaData.over);\n          noteSubmitted(", "          noteSubmitted(")))
      .not.toBe(dispatchSlice);
    // the factory returning a wrapper in place of dispatchPendingText, one that drops its committing argument
    const wrapped = dispatch.replace("  return dispatchPendingText;\n}", "  return (...args: Parameters<typeof dispatchPendingText>) => dispatchPendingText(args[0], args[1], args[2], args[3], args[4], args[5], args[6], undefined, ...args.slice(8) as []);\n}");
    expect(wrapped).not.toBe(dispatch);
    expect(extractCallerGateSlice(DISPATCH, wrapped)).not.toBe(dispatchSlice);
    // the delivery handing dispatchPendingText another function as behindCodexTurn, while both files' calls stay as they are
    const swapped = caller.replace(/(createPendingTextDispatch\(\{[^}]*?)\bbehindCodexTurn, /, "$1behindCodexTurn: () => {}, ");
    expect(swapped).not.toBe(caller);
    expect(extractCallerGateSlice("apps/host/core/pending.ts", swapped))
      .not.toBe(callerSlice);
    const framesRewritten = frames.replace("  return pendingFrames;\n}", "  pendingFrames.submit = async () => {};\n  return pendingFrames;\n}");
    expect(framesRewritten).not.toBe(frames);
    expect(extractCallerGateSlice(FRAMES, framesRewritten)).not.toBe(framesSlice);
    const framesReturned = frames.replace("  return pendingFrames;\n}", "  return { ...pendingFrames, submit: async () => {} };\n}");
    expect(framesReturned).not.toBe(frames);
    expect(extractCallerGateSlice(FRAMES, framesReturned)).not.toBe(framesSlice);
    const framesSwapped = caller.replace(/(createPendingFrames\(\{[^}]*?)\bdrainPending, /, "$1drainPending: () => {}, ");
    expect(framesSwapped).not.toBe(caller);
    expect(extractCallerGateSlice("apps/host/core/pending.ts", framesSwapped))
      .not.toBe(callerSlice);
  });

  it("pins the status collector, snapshot readers and their queue callbacks", () => {
    const statusCode = read("apps/host/core/status.ts");
    const statusSlice = extractCallerGateSlice("apps/host/core/status.ts", statusCode);
    expect(extractCallerGateSlice("apps/host/core/status.ts", statusCode.replace("pending.status(paneId,", "if (false) pending.status(paneId,")))
      .not.toBe(statusSlice);
    // the collector's handlers ask the hub's gate from status-collector.ts: a baseline no longer drained MUST trip the pin
    const COLLECTOR = "apps/host/core/status-collector.ts";
    const collectorCode = read(COLLECTOR);
    const undrained = collectorCode.replace("gate.baseline(pane.pane_id, status, askedAt);\n        gate.drain(pane.pane_id);", "gate.baseline(pane.pane_id, status, askedAt);");
    expect(undrained).not.toBe(collectorCode);
    expect(extractCallerGateSlice(COLLECTOR, undrained)).not.toBe(extractCallerGateSlice(COLLECTOR, collectorCode));
    // the hub handing the collector's handlers another gate, while both files' calls stay as they are
    const swappedGate = statusCode.replace(/(statusCollectorArgs\(\{[\s\S]*?)\bgate,/, "$1gate: { status() {}, baseline() {}, drain() {} },");
    expect(swappedGate).not.toBe(statusCode);
    expect(extractCallerGateSlice("apps/host/core/status.ts", swappedGate)).not.toBe(statusSlice);
    // the gate's baseline waiting a turn before it reaches the queue: the collector's drain then comes first
    const lateBaseline = statusCode.replace("baseline: (paneId: string, status: AgentStatus, askedAt: number): void => { pending.baseline(",
      "baseline: async (paneId: string, status: AgentStatus, askedAt: number): Promise<void> => { await Promise.resolve(); pending.baseline(");
    expect(lateBaseline).not.toBe(statusCode);
    expect(extractCallerGateSlice("apps/host/core/status.ts", lateBaseline)).not.toBe(statusSlice);

    // the second look: asked before its wait is taken, told as evidence without one, or taking a mark that is not herdr's
    for (const [file, before, after] of [
      ["turn-looks", "const read = await agentGet(", "await Promise.resolve(); const read = await agentGet("],
      // herdr's own time limit for it, and what an answer that did not come ends in
      ["turn-looks", ", LOOK_TIMEOUT_MS);", ");"],
      ["turn-looks", "if (reading === null) pending.unanswered(paneId, look); else ", "if (reading !== null) "],
      ["turn-looks", "if (pane && pending.sending(paneId)) pane.reading = false;\n    else ", ""],
      ["pending-frames", "\n                  .finally(() => { pending.sent(message.pane_id); })", ""],
      ["turn-looks", "turnMark(read, ", "turnMark({ ...read, revision: 0 }, "],
      ["status", "pending.heard(paneId, queued);", "pending.status(paneId, queued);"],
      ["status", "      turnLooks.heard(paneId, { heard, status: queued, agent });\n", ""],
      ["status", "queued: (paneId, agent, read) => queueStatus(paneId, resting(paneId, agent, read))", "queued: (_paneId, _agent, read) => read"],
    ] as const) {
      const path = `apps/host/core/${file}.ts`;
      const source = read(path);
      expect(source.split(before)).toHaveLength(2);
      expect(extractCallerGateSlice(path, source.replace(before, after))).not.toBe(extractCallerGateSlice(path, source));
    }
    const MARK = "apps/host/panes/turn-mark.ts", markCode = read(MARK);
    expect(extractCallerGateSlice(MARK, markCode.replace("agent.completion_seq ?? null", "agent.state_change_seq ?? null"))).not.toBe(extractCallerGateSlice(MARK, markCode));

    // the snapshot a send's gate reads, as SessionManager builds it and AgentController hands it to the delivery
    for (const [file, before, after] of [
      ["status-raw-snapshot", "hub.roster.withCurrentOccupants(snapshot, order)", "snapshot"],
      ["status-raw-snapshot", "current: () => !hub.stopped && current()", "current: () => true"],
      ["session-manager", "this.startup.before(deliverySnapshot)", "sessionSnapshot()"],
      ["session-manager", "if (!current()) return deliverySnapshot();", "if (!current()) return passiveSnapshot();"],
      ["agent-controller", "clientSnapshot: deliverySnapshot", "clientSnapshot: sessionSnapshot"],
    ] as const) {
      const path = `apps/host/core/${file}.ts`;
      const source = read(path);
      const changed = source.replace(before, after);
      expect(changed).not.toBe(source);
      expect(extractCallerGateSlice(path, changed)).not.toBe(extractCallerGateSlice(path, source));
    }

    const serverCore = read("apps/host/core/server-core.ts");
    expect(extractCallerGateSlice("apps/host/core/server-core.ts", serverCore.replace("for (const paneId of pending.expire())", "for (const paneId of ([] as string[]))")))
      .not.toBe(extractCallerGateSlice("apps/host/core/server-core.ts", serverCore));
  });

  it("matches every broken variant against apps/host/panes/pending-input.ts", async () => {
    for (const name of Object.keys(VARIANTS)) {
      await expect(loadClass(name)).resolves.toBeDefined();
    }
  }, 90_000);

  // Each exploration is its own test with its own limit: run back to back in one test they overran it on a loaded runner.
  const base: Config = {
    name: "gate-smoke",
    agent: "codex",
    messages: 1,
    owners: ["a"],
    free: true,
    rest: "idle",
    overtake: false,
    ownQueue: false,
    lateEvents: false,
    pastTimeout: false,
    looks: "none",
    noAnswers: 0,
    marks: "turn",
    sendNow: true,
    steerPastEnd: true,
    sendNowDuringRestart: true,
    baseline: true,
    atOnce: true,
    slowEnter: false,
    served: false,
    others: 0,
    blocks: 0,
    gone: true,
    moves: true,
    holds: true,
    rules: ["QueueWaitsForTurnEvidence"],
    expect: "holds",
  };

  for (const variant of ["sent-ends-wait", "uncertain-ends-wait"] as const) {
    it(`breaks QueueWaitsForTurnEvidence with the ${variant} variant`, async () => {
      const brokenResult = await explore({
        ...base,
        name: `broken-${variant}`,
        messages: 3,
        gone: false,
        moves: false,
        holds: false,
        variant,
        expect: "QueueWaitsForTurnEvidence",
      });
      expect(brokenResult.broken?.rule).toBe("QueueWaitsForTurnEvidence");
    }, 90_000);
  }

  it("holds QueueWaitsForTurnEvidence in the live gate smoke over more than 100 states", async () => {
    const smoke = await explore(base);
    expect(smoke.broken).toBeNull();
    expect(smoke.states).toBeGreaterThan(100);
  }, 90_000);

  it("holds QueueWaitsForTurnEvidence where herdr answers the second look with anything at any time", async () => {
    const smoke = await explore({ ...base, name: "gate-looks-smoke", agent: "claude", looks: "apart", gone: false, moves: false, holds: false });
    expect(smoke.broken).toBeNull();
    expect(smoke.states).toBeGreaterThan(100);
  }, 90_000);
});
