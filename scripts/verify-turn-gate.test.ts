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

/**
 * What to do when the pin fails, whole: the one place the procedure is written, so it reaches whoever changed the code
 * at the moment it matters. The runs' times were measured on a loaded P620 since #4118; all the runs started at once were
 * killed at a 48 GB memory cap. turns-claude's states and memory were measured alone on a pen-cc VM (4 cores, 16 GB, #6185).
 */
const PROCEDURE = [
  "The turn-gate code that .claude/skills/verify-turn-gate/pins.json pins changed, in the slices listed below: #TurnGate is the gate methods of PendingInputs, #SEND_NOW Codex's Send now, #readSnapshot CompletionTracker's reads, #serialize the pane's lane, #gate-calls the calls into the gate in that file. The check explores the real PendingInputs class, but its steps describe the callers.",
  "1. If your change moved, added or removed a step (a call on `pending`, an `await` between two such calls, a new source of `pending.status`), first change the steps of .claude/skills/verify-turn-gate/explore.ts that stand for that code: each step's comment names its code.",
  "2. Run the check from the repository root, each run as its own process, side by side. A main run takes from ten minutes (gate-two-pages) to over half an hour (turns-claude, about 34 million states and 9.4 GB at its peak) and holds its states in memory: start four at a time, never all of them at once, which needs more than 48 GB; on a 16 GB machine run turns-claude alone. This starts them four at a time, one log a run, and prints each run's exit code as it ends:",
  "     mkdir -p ~/.cache/ovis-tmp/turn-gate && bun .claude/skills/verify-turn-gate/check.ts --list | TMPDIR=$HOME/.cache/ovis-tmp/turn-gate xargs -P 4 -I{} sh -c 'bun .claude/skills/verify-turn-gate/check.ts {} > $HOME/.cache/ovis-tmp/turn-gate/{}.log 2>&1; echo \"{}: exit $?\"'",
  "   One run alone: bun .claude/skills/verify-turn-gate/check.ts <run>. With no run, check.ts does every run one after another in one process.",
  "3. It holds when every run exits 0 and no log has a WRONG line: a gate-* or turns-* run says \"every rule holds\", and a broken-*, finding-* or limit-* run says its rule \"breaks\" and shows the path. A WRONG run, or a broken-* run that says its text is not in apps/host/panes/pending-input.ts, is your change or a wrong check: .claude/skills/verify-turn-gate/README.md says how to tell them apart, what the check assumes and what it leaves out.",
  "4. Then record the pins and commit pins.json with your change: bun scripts/verify-turn-gate.ts --record. Never record only to make this test quiet.",
].join("\n");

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
  }, 30_000);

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
    }, 30_000);
  }

  it("holds QueueWaitsForTurnEvidence in the live gate smoke over more than 100 states", async () => {
    const smoke = await explore(base);
    expect(smoke.broken).toBeNull();
    expect(smoke.states).toBeGreaterThan(100);
  }, 30_000);
});
