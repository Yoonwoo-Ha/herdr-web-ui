import { changes, fixture, header, screen, turn, type Backend, type Fixture, type Id } from "./fixture.ts";
import { compile } from "./load.ts";
import type { Mutation } from "./mutants.ts";

type Rule = "ReplayBeforeLive" | "RecoveringBeforeReplay" | "TruncatedReplayRepainted" | "OnePtyPerPane" | "OnlyDriverResizes";
class Violation extends Error {
  constructor(readonly rule: Rule, detail: string) { super(detail); }
}
function demand(rule: Rule, ok: boolean, detail: string) { if (!ok) throw new Violation(rule, detail); }
const exact = (ok: boolean, detail: string) => { if (!ok) throw new Error(detail); };
type Event = "A" | "B" | "resolve" | "detach" | "resize" | "X" | "Y" | "timer" | "exit" | "paint" | "pressure" | "ack" | "retry";
type Graph = Partial<Record<Event, readonly Event[]>>;
function* orders(graph: Graph, prefix: Event[] = []): Generator<Event[]> {
  if (prefix.length === Object.keys(graph).length) yield prefix;
  for (const key of Object.keys(graph) as Event[]) {
    if (!prefix.includes(key) && graph[key]?.every(prior => prefix.includes(prior)))
      yield* orders(graph, [...prefix, key]);
  }
}
type Scenario = "create" | "failure" | "stream" | "recovery" | "repaint" | "repaint-recovery" | "repaint-held" | "mixed" | "pressure";
type Case = { scenario: Scenario; backend: Backend; watch?: boolean; actor?: Id; compress?: Id | undefined };
const graphs: Record<Scenario, Graph> = {
  create: { A: [], B: [], resolve: [], resize: [], detach: [] },
  failure: { A: [], B: [], resolve: ["A", "B"], retry: ["resolve"] },
  stream: { B: [], X: [], Y: ["X"], timer: [] },
  recovery: { B: [], X: [], exit: ["X"], resolve: ["exit"], paint: ["resolve"], timer: [] },
  repaint: { B: [], X: [], Y: ["X"], timer: [] },
  "repaint-recovery": { B: [], X: [], Y: ["X"], exit: ["Y"], resolve: ["exit"], paint: ["resolve"], timer: [] },
  "repaint-held": { B: [], X: [], Y: ["X"], exit: ["Y"], resolve: ["exit"], paint: ["resolve"], timer: [] },
  mixed: { B: [], X: [], Y: ["X"], resize: ["B"], detach: ["resize"], exit: ["X"], resolve: ["exit"], paint: ["resolve"], timer: [] },
  pressure: { B: [], X: [], pressure: ["X"], ack: ["pressure"], timer: [] },
};
const data = (p: Fixture, id: Id) => p.viewers[id].frames.filter(frame => frame.type === "pty-data");
const bytes = (p: Fixture, id: Id) => data(p, id).map(frame => frame.data).join("");
// Each injected stream byte has a distinct value. Neither occurs in the real hc handshake or replacement screen.
const tags = (text: string) => text.match(/[\^~]/g)?.join("") ?? "";
async function quiet(p: Fixture) {
  for (let n = 0; p.clock.tick(); n++) {
    if (n > 12) throw new Error("timer queue did not quiesce");
    await turn();
  }
}

async function replay(p: Fixture, path: readonly Event[], c: Case, trace: Event[]) {
  const { scenario, actor = "B", watch = true } = c;
  const creating = scenario === "create" || scenario === "failure";
  if (!creating) { p.resolve(); p.join("A", c.compress); await turn(); }
  if (scenario === "failure") p.fail();
  const drawn = scenario.startsWith("repaint");
  let prior = "", recovering = false, joined = false, departed = false, atDetach = "";
  for (const [i, event] of path.entries()) {
    trace.push(event);
    switch (event) {
      case "A": case "B": p.join(event, c.compress); break;
      case "resolve":
        if (scenario === "repaint-held") {
          // The sole retry starts a session directly: no lookup here.
          for (let n = 0; p.starts.length === 1; n++) exact(n < 4 && p.clock.tick(), "missing held retry");
        } else p.resolve();
        break;
      case "detach":
        if (scenario === "mixed") { departed = true; atDetach = bytes(p, "B"); }
        p.detach(scenario === "mixed" ? "B" : actor);
        break;
      case "resize": p.resize(actor); break;
      case "retry": p.join("A"); break;
      case "X": case "Y": {
        const tag = event === "X" ? "^" : "~";
        const payload = drawn ? (event === "X" ? screen : changes) :
          scenario === "pressure" ? "s".repeat(96 * 1024) + tag : tag;
        p.data(payload);
        prior += tag;
        break;
      }
      case "timer": p.clock.tick(); break;
      case "exit":
        recovering = p.viewers.A.frames.some(f => f.type === "input-ready" && f.ready !== false);
        p.exit(scenario === "repaint-held");
        break;
      case "paint": p.data(screen); break;
      case "pressure": p.pressure(); break;
      case "ack": p.ack(); break;
    }
    await turn();
    if (recovering && p.viewers.A.frames.filter(f => f.type === "input-ready").at(-1)?.ready !== false) recovering = false;
    const pendingFailure = scenario === "failure" && (event === "resolve" || event === "retry");
    exact(p.errors.every(e => pendingFailure && e instanceof Error && e.message === "fixture spawn failure"), `unexpected handler error: ${p.errors}`);
    demand("OnePtyPerPane", p.maximum <= 1, `${p.maximum} live processes for one pane`);
    if (scenario === "failure" && event === "resolve") {
      exact(p.failed === 1 && p.errors.length === 2, "both waiters must see the one constructor failure");
      demand("OnePtyPerPane", !p.registry.attachments.has("p"), "failed process still occupies pane");
    }
    if (scenario === "create") {
      const first = path.find(step => step === "A" || step === "B");
      if (p.starts.length) demand("OnlyDriverResizes", p.starts[0] === (first === "A" ? "80x24" : "90x25"), `spawn grid ${p.starts[0]} (first ${first})`);
      if (p.starts.length > 1) {
        const second = first === "A" ? "B" : "A";
        demand("OnePtyPerPane", p.starts.length === 2 && first === actor && path.indexOf("detach") < path.indexOf(second),
          "two starts without last-viewer detach between requests");
        demand("OnlyDriverResizes", p.starts[1] === (second === "A" ? "80x24" : "90x25"), "wrong spawn grid after last-viewer detach");
      }
      // An explicit interact-mode resize takes the grid, including one queued during lookup.
      const claimedGrid = !watch && actor === "B" && path.slice(0, i + 1).includes("resize");
      if (!claimedGrid) demand("OnlyDriverResizes", !p.resizes.includes("32x12"), "B's non-driving attach resized the pane");
      if (actor === "B" && watch)
        demand("OnlyDriverResizes", !p.resizes.includes("66x33"), "watch resize changed the pane");
    }
    if (!creating && event === "B") {
      joined = true;
      const output = data(p, "B");
      const peer = p.viewers.B.frames;
      const marker = peer.findIndex(f => f.type === "output-recovering");
      const replayAt = peer.findIndex(f => f.type === "pty-data" && f.replay === true);
      if (recovering)
        demand("RecoveringBeforeReplay", marker >= 0 && marker < replayAt, "old screen not preceded by recovery notice");
      else demand("RecoveringBeforeReplay", marker === -1, "recovery notice for a current stream");
      if (!drawn) {
        // Native herdr can still be holding its first bytes (a resize before its screen).
        // Those become live bytes for both viewers, not part of the old screen. hc flushes
        // *all* buffered bytes at join; don't derive that expectation from its own output.
        const replayBytes = c.backend === "cli" ? tags(bytes(p, "A")) : prior;
        demand("ReplayBeforeLive", output.every(frame => frame.replay === true) && output.length <= 1
          && tags(output[0]?.data ?? "") === replayBytes && bytes(p, "B") === bytes(p, "A"),
          `pre-join ${replayBytes || "(empty)"} not delivered exactly once as replay`);
      }
    }
    if (event === "pressure") exact(p.paused, "socket backlog did not pause its PTY");
    if (event === "ack") exact(!p.paused, "ACK after socket drain did not resume its PTY");
    if (joined && (scenario === "stream" || scenario === "mixed")) {
      const received = data(p, "B");
      demand("ReplayBeforeLive", received.every((f, at) => !f.replay || at === 0)
        && prior.startsWith(tags(bytes(p, "B"))), `out-of-order bytes after step ${i + 1}`);
    }
  }
  await quiet(p);
  if (scenario === "pressure") {
    for (const id of ["A", "B"] as const)
      exact(data(p, id).some(f => f.zstd !== undefined) === (id === c.compress), `wrong wire encoding for ${id}`);
  }
  if (departed) exact(bytes(p, "B") === atDetach, "output delivered after detach");
  if (scenario === "failure") demand("OnePtyPerPane", p.starts.length === 1 && p.registry.attachments.size === 1, "retry did not obtain a live process");
  if (scenario === "create") {
    // Each of the two clients attaches once, only one detaches; the survivor must see a process.
    exact(p.registry.attachments.size === 1 && p.maximum === 1, "surviving client has no attachment");
  } else if (drawn) {
    const cut = path.indexOf("B") > path.indexOf("Y");
    if (cut) {
      const tail = data(p, "B").some(f => f.replay && f.data.length >= 128 * 1024);
      if (c.backend === "hc" && p.observed) {
        exact(!tail && p.observed === 1, "joiner received both the stale tail and the new paint");
        exact(bytes(p, "A").split(header).length === (scenario === "repaint" ? 2 : 3), "the original viewer received the joiner's paint");
      } else exact(tail, "truncated replay branch not reached");
      const ready = p.viewers.B.frames.filter(f => f.type === "input-ready").at(-1);
      exact(ready !== undefined && ready.ready !== false, "no ready viewer at quiescence");
      demand("TruncatedReplayRepainted", bytes(p, "B").includes(header), "row one absent at quiescence");
    }
  } else if (!creating) {
    demand("ReplayBeforeLive", (departed || bytes(p, "B") === bytes(p, "A")) && tags(bytes(p, "A")) === prior,
      "bytes missing, repeated or reordered at quiescence");
  }
}

const both = (scenario: Scenario): Case[] => (["cli", "hc"] as const).map(backend => ({ scenario, backend }));
const creates = both("create").flatMap(c => [true, false].flatMap(watch => (["A", "B"] as const).map(actor => ({ ...c, watch, actor }))));
export const suites = {
  create: creates, failure: both("failure"), stream: both("stream"), recovery: both("recovery"),
  repaint: [{ scenario: "repaint", backend: "cli" }], "hc-repaint": [{ scenario: "repaint", backend: "hc" }],
  "repaint-recovery": both("repaint-recovery"),
  "repaint-held": [{ scenario: "repaint-held", backend: "cli" }],
  mixed: both("mixed").flatMap(c => (["A", "B"] as const).map(actor => ({ ...c, actor }))),
  pressure: ([undefined, "A", "B"] as const).map(compress => ({ scenario: "pressure", backend: "cli", compress })),
} satisfies Record<string, Case[]>;

export async function explore(cases: Case[], mutation?: Mutation) {
  const started = performance.now();
  const load = compile(mutation);
  let executions = 0, depth = 0;
  for (const c of cases) {
    const graph = { ...graphs[c.scenario] };
    if (c.scenario === "create") {
      graph.detach = [c.actor ?? "B"];
      graph.resize = [c.actor ?? "B"];
    }
    for (const path of orders(graph)) {
      // A resize is a member (or pending claimant) frame; a departed page sends no resize.
      if (c.scenario === "create" && path.indexOf("detach") < path.indexOf("resize")) continue;
      if (c.scenario === "mixed") {
        // A dead stream cannot emit. The replacement begins with its own full paint.
        if (path.indexOf("Y") > path.indexOf("exit") && path.indexOf("Y") < path.indexOf("paint")) continue;
      }
      executions++;
      const trace: Event[] = [];
      const p = fixture(load, c.backend, c.watch);
      try { await replay(p, path, c, trace); }
      catch (error) {
        if (!(error instanceof Violation)) throw new Error(`${JSON.stringify(c)}: ${trace.join(" > ")}`, { cause: error });
        return { executions, depth: Math.max(depth, trace.length), ms: performance.now() - started, rule: error.rule, path: `${JSON.stringify(c)}: ${trace.join(" > ")}: ${error.message}` };
      } finally {
        if (c.compress) p.detach(c.compress); // release this schedule's native zstd context
      }
      depth = Math.max(depth, trace.length);
    }
  }
  return { executions, depth, ms: performance.now() - started, rule: "holds", path: "" };
}
