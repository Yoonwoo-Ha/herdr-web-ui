import { afterAll, afterEach, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../agents/claude/claude-selection.ts";
import * as herdr from "../herdr/client.ts";
import * as agy from "../panes/agy-selection.ts";
import * as starts from "../platform/process-start.ts";
import * as served from "../runtime/capabilities.ts";
import { HERDR, HERDR_CORE, type RuntimeCapabilities } from "../runtime/capabilities.ts";
import { openWorker } from "./native-task-routes.ts";

const HARNESSES = ["claude", "codex", "agy"] as const;
type Harness = typeof HARNESSES[number];
const UNCONFIRMED = "task_target_unconfirmed";
const FIRST_PROMPT = "codex_first_prompt";
const PERSON_WAIT = 30 * 60;
// on Windows every Codex is refused for its platform before its runtime or setting is looked at
const windows = process.platform === "win32";

const optedIn = process.env["OVIS_CODEX_SHELL"];
beforeAll(() => { process.env["OVIS_CODEX_SHELL"] = "1"; });
afterAll(() => {
  if (optedIn === undefined) delete process.env["OVIS_CODEX_SHELL"];
  else process.env["OVIS_CODEX_SHELL"] = optedIn;
});
afterEach(() => mock.restore());

/** What the new tab shows: `named`, whether the agent told its conversation; `detected`, whether the runtime names the agent. */
const NEW = { detected: true, named: false, session: "first", status: "unknown", readable: true, screen: "" };
/** Changes of the tab, each from its second on. */
type Changes = readonly (readonly [second: number, change: Partial<typeof NEW>])[];

/** Follows a new worker's tab to its end on a clock that moves only while the host sleeps. */
async function open(runtime: RuntimeCapabilities, agent: Harness, changes: Changes, { spawn = false, cancelled = Infinity } = {}) {
  let ms = 0;
  const tab = (): typeof NEW => Object.assign({}, NEW, ...changes.filter(([second]) => second * 1000 <= ms).map(([, change]) => change));
  const session = (source: string) => ({ agent, kind: "id", value: tab().session, selection: tab().session, source });
  spyOn(served, "capabilities").mockReturnValue(runtime);
  spyOn(claude, "selectedClaudePane").mockImplementation(async pane => ({ ...pane, agent_session: tab().named ? session("ovis:claude") : null }));
  spyOn(claude, "claudeSelectionCurrent").mockReturnValue(true);
  spyOn(agy, "agySelection").mockImplementation(async () => tab().named ? tab().session : null);
  spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: tab().screen }) as never);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async id => {
    if (!tab().readable) throw new Error("no answer");
    return { pane_id: id, shell_pid: 123, foreground_processes: [{ pid: 456, name: agent, argv: [agent] }] } as never;
  });
  spyOn(starts, "processStartIdentity").mockReturnValue(1);
  spyOn(starts, "processStartUpperBound").mockReturnValue(null);
  const core = {
    sessions: { create: async () => ({ workspace_id: "w", pane_id: "B", terminal_id: "terminal-B" }) },
    agents: { asSaved: (launch: unknown) => launch, launch: async () => ({ agent_started: true }) },
    delegations: { asks: () => false }, broadcastAll() {},
    passiveSnapshot: async () => ({ herdr_lifetime: "r1", workspaces: [{ workspace_id: "w" }], tabs: [], agents: [], panes: [{
      pane_id: "B", terminal_id: "terminal-B", workspace_id: "w", tab_id: "tab-B", cwd: "/tmp",
      agent: tab().detected ? agent : null, agent_status: tab().status, agent_session: agent === "codex" && tab().named ? session("ovis:codex") : null,
    }] }),
  };
  const told: { reason: string | undefined; second: number }[] = [];
  const end = await openWorker({ ctx: { services: { core } } } as never, { workspaceId: "w", agent }, "r1", () => ms < cancelled * 1000, () => true,
    spawn ? undefined : reason => { told.push({ reason, second: ms / 1000 }); },
    { now: () => 1_800_000_000_000 + ms, sleep: async wait => { ms += wait; } });
  return { sent: end.target !== undefined, reason: end.failure?.reason, state: end.failure?.state, second: ms / 1000, told, reasons: told.map(({ reason }) => reason) };
}

const between = (value: number, from: number, to: number) => { expect(value).toBeGreaterThanOrEqual(from); expect(value).toBeLessThanOrEqual(to); };

for (const runtime of [HERDR, HERDR_CORE]) describe(`a new worker's tab on ${runtime.runtime}`, () => {
  it.each(HARNESSES)("is handed over at once with a %s that is ready", async agent => {
    expect(await open(runtime, agent, [[0, { named: true, status: "idle" }]])).toMatchObject({ sent: true, second: 0, reasons: [] });
  });

  it.each(HARNESSES)("is handed over when its %s is ready late, and nobody is asked for meanwhile", async agent => {
    const opened = await open(runtime, agent, [[2, { named: true }], [8, { status: "idle" }]]);
    expect(opened).toMatchObject({ sent: true, reasons: [] });
    between(opened.second, 8, 9);
  });

  it.skipIf(windows).each(HARNESSES)("asks for a person after 10 seconds when its %s names no conversation, and ends 30 minutes later", async agent => {
    const reason = agent === "codex" && runtime === HERDR ? FIRST_PROMPT : UNCONFIRMED;
    const opened = await open(runtime, agent, [[0, { status: "idle" }]]);
    expect(opened).toMatchObject({ sent: false, state: "needs_terminal", reason, reasons: [reason] });
    between(opened.told[0]!.second, 9, 10);
    between(opened.second, opened.told[0]!.second + PERSON_WAIT, opened.told[0]!.second + PERSON_WAIT + 2);
    const spawned = await open(runtime, agent, [[0, { status: "idle" }]], { spawn: true });
    expect(spawned).toMatchObject({ sent: false, state: "needs_terminal", reason });
    between(spawned.second, 9, 10);
  });

  it.each(HARNESSES)("asks for a person when its %s is confirmed and never shown ready", async agent => {
    const opened = await open(runtime, agent, [[0, { named: true }]]);
    expect(opened).toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [UNCONFIRMED] });
    between(opened.told[0]!.second, 10, 11);
  });

  it.each(HARNESSES)("is never handed over once its %s shows another conversation", async agent => {
    const early = await open(runtime, agent, [[0, { named: true }], [3, { session: "second", status: "idle" }]]);
    expect(early).toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [] });
    between(early.second, 3, 4);
    const waiting = await open(runtime, agent, [[0, { named: true, status: "blocked" }], [60, { session: "second", status: "idle" }]]);
    expect(waiting).toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [UNCONFIRMED] });
    between(waiting.second, 60, 62);
  });

  it.each(HARNESSES)("is left alone once the task for its %s is cancelled", async agent => {
    for (const [cancelled, status] of [[5, "unknown"], [60, "blocked"]] as const) {
      const opened = await open(runtime, agent, [[0, { named: true, status }], [cancelled, { status: "idle" }]], { cancelled });
      expect(opened).toMatchObject({ sent: false, reasons: status === "blocked" ? [UNCONFIRMED] : [] });
      between(opened.second, cancelled, cancelled + 2);
    }
  });

  it.each(HARNESSES)("asks for nobody while its confirmed %s works, and asks again when that stops at a question", async agent => {
    const opened = await open(runtime, agent, [[0, { status: "blocked" }], [60, { named: true, status: "working" }], [80, { status: "blocked" }],
      [100, { status: "working" }], [120, { status: "idle" }]]);
    expect(opened).toMatchObject({ sent: true, reasons: [UNCONFIRMED, undefined, UNCONFIRMED, undefined] });
    between(opened.told[1]!.second, 60, 62);
    between(opened.second, 120, 122);
  });

  it.each(HARNESSES)("asks for a person again when nothing tells whether its resting %s is still the one it asked them for", async agent => {
    const worked: Changes = [[0, { status: "blocked" }], [60, { named: true, status: "working" }], [90, { status: "idle", readable: false }]];
    const opened = await open(runtime, agent, worked);
    expect(opened).toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [UNCONFIRMED, undefined, UNCONFIRMED] });
    between(opened.told[2]!.second, 90, 102);
    const read = await open(runtime, agent, [...worked, [150, { readable: true }]]);
    expect(read).toMatchObject({ sent: true, reasons: [UNCONFIRMED, undefined, UNCONFIRMED] });
    between(read.second, 150, 152);
  });

  it.each(HARNESSES)("calls nobody over one missed read of which process runs its %s", async agent => {
    for (const status of ["working", "idle"]) {
      const opened = await open(runtime, agent, [[0, { status: "blocked" }], [60, { named: true, status: "working" }], [80, { status, readable: false }],
        [83, { status: "working", readable: true }], [120, { status: "idle" }]]);
      expect(opened).toMatchObject({ sent: true, reasons: [UNCONFIRMED, undefined] });
    }
  });

  it("names the folder trust of its agy no longer once that is given, also while its process cannot be read", async () => {
    const trust = readFileSync(join(import.meta.dir, "../fixtures/agy-1.5.20-trust.txt"), "utf8");
    expect(await open(runtime, "agy", [[0, { status: "blocked", screen: trust }], [60, { named: true, status: "idle", readable: false, screen: "" }]]))
      .toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: ["task_folder_trust", UNCONFIRMED] });
  });

  it.skipIf(windows)("never refuses a Codex for its version on herdr, where that decides nothing, and does on herdr-core", async () => {
    // the runtime has not named the agent, so its screen is all there is to go by
    const opened = await open(runtime, "codex", [[0, { detected: false, screen: "  >_ OpenAI Codex (v0.163.0)\n\n› Ask Codex to do anything\n" }],
      [20, { detected: true, named: true, status: "idle" }]]);
    if (runtime === HERDR) expect(opened).toMatchObject({ sent: true, reasons: [UNCONFIRMED] });
    else expect(opened).toMatchObject({ sent: false, state: "needs_terminal", reason: "codex_version_unsupported", reasons: [] });
  });
});

describe.skipIf(windows)("the first prompt a new Codex needs on herdr", () => {
  const first = (...changes: Changes) => open(HERDR, "codex", [[0, { status: "idle" }], ...changes]);

  it("is asked for only until it confirmed the conversation, whatever the status is then", async () => {
    for (const status of ["working", "unknown"]) {
      const opened = await first([60, { named: true, status }], [66, { status: "idle" }]);
      expect(opened).toMatchObject({ sent: true, reasons: [FIRST_PROMPT, undefined] });
      between(opened.told[1]!.second, 60, 62);
      between(opened.second, 66, 68);
    }
  });

  it("is not the reason of a task that ends while its confirmed Codex still works", async () => {
    const opened = await first([60, { named: true, status: "working" }]);
    expect(opened).toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [FIRST_PROMPT, undefined] });
    between(opened.second, opened.told[0]!.second + PERSON_WAIT, opened.told[0]!.second + PERSON_WAIT + 2);
  });

  it("still leaves a person to look while nothing tells which process is in front", async () => {
    const opened = await first([60, { named: true, status: "working", readable: false }], [90, { readable: true }], [120, { status: "idle" }]);
    expect(opened).toMatchObject({ sent: true, reasons: [FIRST_PROMPT, UNCONFIRMED, undefined] });
    expect(await first([60, { named: true, status: "idle", readable: false }]))
      .toMatchObject({ sent: false, state: "needs_terminal", reason: UNCONFIRMED, reasons: [FIRST_PROMPT, UNCONFIRMED] });
  });

  it("is not followed by a call for a person over one missed read of the conversation", async () => {
    const opened = await first([60, { named: true, status: "working" }], [80, { named: false }], [83, { named: true }], [120, { status: "idle" }]);
    expect(opened).toMatchObject({ sent: true, reasons: [FIRST_PROMPT, undefined] });
  });
});
