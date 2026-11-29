import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationTurn } from "../../../shared/protocol.ts";
import type { Terminal } from "../../herdr-core/hc-api.generated.ts";
import { Ledger } from "../ledger.ts";
import { RunStore, type Run } from "../runs.ts";
import { TerminalDriver, type TraceEntry } from "./terminal.ts";
import { AGENT_DESCRIPTIONS, modeHeld, terminalWire } from "../../../shared/agent-descriptions.ts";

/**
 * One contract script against the terminal wire, per recorded agent version (fixtures/terminal, FAP design 8): the
 * driver gets what it saw in the recording (TraceEntry, recorded with OVIS_FAP_TRACE) on a clock of the recording's
 * own, and must give the recorded tier, receipts, turn ids, ends and answers. The ACP wire runs the same script over
 * its recorded adapters in child.contract.test.ts.
 */
interface Fixture {
  readonly harness: string; readonly version: string; readonly tier: string; readonly opened_at: number;
  readonly turns: readonly { task: string; sent_t: number; turn: number; receipt: string;
    expected: { stop_reason: string; end_from: string; answer_from: string | null; turn_end: string; fidelity: string; answer: string | null } }[];
  readonly entries: readonly (TraceEntry extends infer E ? E extends TraceEntry ? Omit<E, "at" | "pane"> & { t: number } : never : never)[];
}
const DIR = join(import.meta.dir, "..", "fixtures", "terminal");
const FIXTURES = readdirSync(DIR).filter(name => name.endsWith(".json")).sort().map(name => ({ name, ...JSON.parse(readFileSync(join(DIR, name), "utf8")) as Fixture }));
/** how far past the last recorded fact the script waits for a result: a terminal end waits out the hook's grace */
const SLACK_MS = 20_000;
const STEP_MS = 100;
/** drivers/terminal.ts ANSWER_GRACE_MS */
const ANSWER_GRACE_MS = 4_000;

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "fap-contract-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("has a recorded fixture for every agent with a terminal wire an agent may open", () => {
  const openable = AGENT_DESCRIPTIONS.map(d => d.id).filter(id => { const wire = terminalWire(id); return wire !== null && modeHeld(wire); });
  expect(FIXTURES.map(fixture => fixture.harness).sort()).toEqual(openable.sort());
});

describe.each(FIXTURES)("the terminal wire replaying $name", fixture => {
  it("gives the recorded tier, receipts, turn ids, ends and answers", async () => {
    let clock = Math.max(0, fixture.entries.find(entry => entry.kind === "hc" && entry.terminal?.status)!.t);
    const due = (kind: string) => fixture.entries.filter(entry => entry.kind === kind && entry.t <= clock);
    const latest = <K extends string>(kind: K) => due(kind).at(-1) as Extract<Fixture["entries"][number], { kind: K }> | undefined;
    const fired = new Set<unknown>();
    let current = 0;
    let waiting = null as (() => void) | null;
    const pane = "t2";
    const fire = () => {
      for (const entry of due("hook")) if (!fired.has(entry)) { fired.add(entry); driver.hookTurn(pane, (entry as Extract<typeof entry, { kind: "hook" }>).turn); }
    };
    const terminal = (): Terminal | null => {
      const seen = latest("hc")?.terminal;
      return seen === undefined || seen === null ? null : { address: pane, argv: [], cols: 120, rows: 40, created_ms: 0, cwd: "/", labels: {}, ...seen } as unknown as Terminal;
    };
    const ledger = new Ledger(dir), runs = new RunStore(dir);
    const run: Run = { id: "r1", self: "t1", depth: 0, started_by: null, root: "r1", harness: "claude", created_ms: 0 };
    const driver = new TerminalDriver({
      core: {
        run: async () => ({ address: pane }) as Terminal,
        get: async address => address === pane ? terminal() : ({ address, labels: {} }) as unknown as Terminal,
        send: async () => {
          const sent = fixture.entries.filter(entry => entry.kind === "sent")[current]! as Extract<Fixture["entries"][number], { kind: "sent" }>;
          clock = Math.max(clock, sent.t); fire();
          return { turn: sent.result.turn, status: "working", started: sent.result.started ?? null };
        },
        interrupt: async () => ({ key: "esc", outcome: "stopped" }),
        kill: async () => {},
        events: () => () => {},
      },
      ledger, runs, now: () => fixture.opened_at + clock, address: join(dir, "hub.sock"), which: binary => `/bin/${binary}`, version: async () => fixture.version,
      approvals: {
        launchArgs: (_kind, _pane, args) => ["--hook", ...(args ?? [])], rebind: () => {}, held: () => [],
        // Claude's hook tells its mode with every prompt; the launch pinned the one the file names
        toldMode: () => fixture.harness === "claude" ? { mode: "default", session: "s1" } : null, toldSession: () => null,
      },
      conversation: async () => (latest("conversation")?.turns ?? []) as ConversationTurn[], answerGraceMs: 0,
      servers: { codex: {
        launch: () => "/work/launch", rebind: () => {}, forget: () => {},
        // the server is up for a turn whose end it told in the recording
        serving: () => fixture.entries.some(entry => entry.kind === "sdk" && entry.t >= fixture.turns[current]!.sent_t && entry.t < (fixture.turns[current + 1]?.sent_t ?? Infinity)),
        lastEnd: () => "answered",
        startTurn: async () => {
          const told = fixture.entries.find(entry => entry.kind === "sdk" && entry.t >= fixture.turns[current]!.sent_t) as Extract<Fixture["entries"][number], { kind: "sdk" }>;
          const { promise, resolve } = Promise.withResolvers<boolean>();
          waiting = () => { if (clock >= told.t) { resolve(told.told); waiting = null; } };
          return { turn: "started", over: promise };
        },
      } },
    });
    const key = runs.reserve(1);
    const row = await driver.open({ run, kind: fixture.harness, cwd: dir, key, args: {}, regranted: () => null });
    if ("error" in row) throw new Error(JSON.stringify(row));
    expect(driver.ref(row)).toMatchObject({ drive: "terminal", tier: fixture.tier, harness: fixture.harness, version: fixture.version });

    const got: unknown[] = [];
    for (const [i, turn] of fixture.turns.entries()) {
      current = i;
      // the send goes before the TUI showed it and before the agent wrote it down: hc answered only after both
      const written = fixture.entries.flatMap(entry => entry.kind === "conversation" ? entry.turns : [])
        .find(entry => entry.role === "user" && entry.parts.some(part => part.kind === "text" && part.text === turn.task))?.ts;
      clock = Math.max(clock, Math.min(turn.sent_t - 10, written ? Date.parse(written) - fixture.opened_at - 10 : Infinity));
      const accepted = await driver.send(row, { task: turn.task }) as Record<string, any>;
      expect(accepted).toMatchObject({ kind: "accepted", turn_id: `${row.id}.${turn.turn}`, receipt: { delivery: turn.receipt } });
      const last = fixture.entries.at(-1)!.t + SLACK_MS;
      let result: Record<string, any> = {};
      for (; clock <= last; clock += STEP_MS) {
        fire(); waiting?.();
        await Promise.resolve();
        result = await driver.result(row, `${row.id}.${turn.turn}`) as Record<string, any>;
        if (result.kind === "result") break;
      }
      // a result waits up to ANSWER_GRACE_MS of real time for the transcript to hold the answer: here, on the recording's clock
      for (const until = clock + ANSWER_GRACE_MS; result.kind === "result" && result.final_message === null && clock < until;) {
        clock += STEP_MS;
        result = await driver.result(row, `${row.id}.${turn.turn}`) as Record<string, any>;
      }
      got.push({ stop_reason: result.stop_reason, end_from: result.end_from, answer_from: result.answer_from, turn_end: result.turn_end, fidelity: result.fidelity, answer: result.final_message?.text ?? null });
    }
    expect(got).toEqual(fixture.turns.map(turn => turn.expected));
    expect(await driver.interrupt(row, undefined)).toMatchObject({ outcome: "already_ended" });
  });
});
