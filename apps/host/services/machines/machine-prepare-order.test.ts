/**
 * What MachineManager.prepare asks of an SSH PC, in order, for each kind of connect: the host's calls, the commands
 * run over SSH, the ports forwarded, the bridge's answers read and the setup stages shown, then how it ends. It pins
 * prepare before its phases, setup, the update flow and the members that never read the manager move out (CUTS 8.3,
 * unit 4): a step reordered, dropped or added there changes a row.
 *
 * Only the edges are stand-ins: the host's calls, the SSH connection and the bridge's HTTP answers. Everything the
 * manager does between them is its own code.
 */
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type Machine, type SetupJob, type SshTarget } from "../../../../packages/protocol/machines.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { WAITING_FOR_WINDOWS_LOGIN } from "../../herdr-host/windows-herdr-start.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { channelInFront, FIXTURE_BRIDGE } from "./machine-tunnel.fixture.ts";
import { MachineManager } from "./machines.ts";
import * as remoteHost from "./remote-host.ts";
import type { HostInspection, RemoteHost } from "./remote-host.ts";

const HOME = "/home/fixture";
const DEFAULT_SOCKET = `${HOME}/.config/herdr/herdr.sock`;
const CORE_SOCKET = `${HOME}/.local/state/ovis/herdr-core.sock`;
const SOCKET_ID = "64769:1234";
const token = (n: number) => String(n).repeat(64).slice(0, 64);
const bridge = (fields: Partial<BridgeDescriptor> = {}): BridgeDescriptor => {
  const made = { socket_path: DEFAULT_SOCKET, pid: 4100, port: 41000, token: token(1), bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, managed_remote: true, birth: { platform: "linux", value: "00000000-0000-4000-8000-000000000000:4100" }, ...fields };
  // its protected channel answers on the port its forward names, with the stand-ins' one key
  return { ...made, bridge_key: FIXTURE_BRIDGE.publicKey, channel_port: made.port };
};
const olderBundle = String(Number(REMOTE_BUNDLE_VERSION) - 1);

interface Scenario {
  /** the PC as the dialog or the saved row names it */
  target?: Partial<SshTarget>;
  kind?: RemoteHost["kind"];
  /** a setup job, else a reconnect; \`expectedRevision\`: the release the person was shown */
  job?: { update?: boolean; auto?: boolean; accountAdd?: boolean; expectedRevision?: string };
  /** registered bridges, and the one a start (or the PC's own update) registers */
  listed: BridgeDescriptor[];
  started?: BridgeDescriptor;
  updated?: BridgeDescriptor;
  bundleReady?: boolean;
  herdrPath?: string;
  herdrVersion?: string;
  /** pids alive before a stop; a stopped one is gone */
  alive?: number[];
  notice?: string;
  found?: { gone: boolean; sessions: { socket_path: string; label: string }[] };
  /** the setup moves the saved PC to this session (Runtime.move) */
  moveTo?: Partial<SshTarget>;
  /** the PC's own Ovis this PC last saw at this address (Runtime.ownOvisAt) */
  ownOvisAt?: boolean;
  /** what a registered bridge's /api/bridge says of itself */
  identity?: (descriptor: BridgeDescriptor) => Record<string, unknown>;
  updates?: Record<string, unknown>;
  /** what happens while a step is under way: the job cancelled, or another connect of the PC begun */
  during?: { step: "host.installBundle" | "fetch /api/bridge"; then: "cancel" | "newer connect" };
}

const REV = "a".repeat(40);
const managedIdentity = (descriptor: BridgeDescriptor) => ({ ...descriptor, socket_id: SOCKET_ID, herdr: { protocol: 22, version: "0.9.3", runtime: "herdr" } });
const coreIdentity = (descriptor: BridgeDescriptor) => ({ ...descriptor, socket_id: SOCKET_ID, herdr: { protocol: 22, version: "0.1.23", runtime: "herdr-core" }, found_herdr_sessions: [] });
const ownOffer = { managed: true, revision_bound_install: true, available: true, latest_revision: REV, current_version: "0.5.15", latest_version: "0.5.17", port: 41000 };
const newBridge = bridge({ pid: 4200, port: 42000, token: token(2) });

const SCENARIOS: Record<string, Scenario> = {
  "reconnect to a live bridge": { listed: [bridge()], alive: [4100] },
  "an older herdr before any remote change": { job: { auto: true }, listed: [], herdrVersion: "herdr 0.9.2", bundleReady: false },
  "reconnect after the bridge died": { listed: [bridge()], started: newBridge },
  "setup on a PC without the bridge bundle": { job: { auto: true }, listed: [], bundleReady: false, started: newBridge },
  "setup that waits for the person's approval": { job: {}, listed: [], bundleReady: false, started: newBridge },
  "setup cancelled while the bundle installs": { job: { auto: true }, listed: [], bundleReady: false, started: newBridge, during: { step: "host.installBundle", then: "cancel" } },
  "a setup cancelled while the new bridge answers": { job: { auto: true }, listed: [], bundleReady: false, started: newBridge, during: { step: "fetch /api/bridge", then: "cancel" } },
  "an update whose current bridge answers from an older version": {
    job: { update: true, auto: true }, listed: [bridge()], alive: [4100], identity: (descriptor) => ({ ...managedIdentity(descriptor), bundle_version: olderBundle }),
  },
  "a newer connect while the bridge answers": { listed: [bridge()], alive: [4100], during: { step: "fetch /api/bridge", then: "newer connect" } },
  "update of an older bridge": { job: { update: true, auto: true }, listed: [bridge({ bundle_version: olderBundle })], alive: [4100], started: newBridge },
  "reconnect to the PC's own Ovis": {
    target: { own_ovis: CORE_SOCKET }, listed: [bridge({ socket_path: CORE_SOCKET, managed_remote: false })], alive: [4100], identity: coreIdentity,
  },
  "the PC's own Ovis is older": {
    listed: [bridge({ managed_remote: false, bundle_version: olderBundle })], alive: [4100], updates: { managed: false },
  },
  "the PC's own Ovis updates itself": {
    job: { update: true, auto: true, expectedRevision: REV }, listed: [bridge({ managed_remote: false, bundle_version: olderBundle })], alive: [4100], updates: ownOffer,
    updated: bridge({ pid: 4300, port: 43000, token: token(3), managed_remote: false }),
  },
  "the PC's own Ovis offers another release than the one shown": {
    job: { update: true, auto: true, expectedRevision: "b".repeat(40) }, listed: [bridge({ managed_remote: false, bundle_version: olderBundle })], alive: [4100], updates: ownOffer,
  },
  "the PC's own Ovis last seen here is away": { ownOvisAt: true, listed: [] },
  "a bridge registered as this app's answers as the PC's own Ovis": {
    ownOvisAt: true, job: { update: true, auto: true }, listed: [bridge({ bundle_version: olderBundle })], alive: [4100],
    identity: (descriptor) => ({ ...managedIdentity(descriptor), managed_remote: false }),
  },
  "the chosen session is gone when the bridge starts": { job: { auto: true }, listed: [], found: { gone: true, sessions: [{ socket_path: `${HOME}/.config/herdr/sessions/work/herdr.sock`, label: "work" }] } },
  "a newer connect while the old bridge is checked for its update": {
    job: { update: true, auto: true }, listed: [bridge({ bundle_version: olderBundle })], alive: [4100], started: newBridge, during: { step: "fetch /api/bridge", then: "newer connect" },
  },
  "an update when the bridge is already this app's": { job: { update: true, auto: true }, listed: [bridge()], alive: [4100] },
  "a Windows PC without herdr": { kind: "windows", job: { auto: true }, listed: [], herdrPath: "", started: newBridge },
  "a setup that moves the PC to another session": { job: { auto: true }, moveTo: { session: "work" }, listed: [], started: bridge({ pid: 4200, port: 42000, token: token(2), socket_path: `${HOME}/.config/herdr/sessions/work/herdr.sock` }) },
  "an account add": { job: { accountAdd: true }, listed: [bridge({ managed_remote: false, recover_socket: `${HOME}/.config/ovis/recover.sock` })], alive: [4100] },
  "a Windows PC waiting for its sign-in": { kind: "windows", job: { update: true, auto: true }, listed: [], notice: WAITING_FOR_WINDOWS_LOGIN },
};

let dir = "";
let steps: string[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "machine-prepare-order-")); steps = []; });
afterEach(() => { mock.restore(); rmSync(dir, { recursive: true, force: true }); });
afterAll(() => mock.restore());

/** one SSH command by what it asks, never its text: a command reworded keeps its row */
const asked = (command: string) => command.includes(" remote --stop-pinned ") ? "pinned stop" : command.includes("herdr-web-ui/bridges") || command.includes(".ovis/bridges") ? "registration" : command.includes("confined()") ? "confined socket" : command.includes("test -S") ? "served socket" : "other";
/**
 * A remote step that is still under way when its call returns, as an SSH command is: it ends once the caller's own code
 * has run on, so a caller that does not wait for it shows its next step before the step's "done".
 */
const underWay = async (name: string) => { await Promise.resolve(); steps.push(`${name} done`); };

async function connect(name: string): Promise<string[]> {
  const scenario = SCENARIOS[name]!;
  const saved: SshTarget = { destination: "fixture", ...scenario.target };
  const target: SshTarget = { ...saved, ...scenario.moveTo };
  const expectedSocket = scenario.target?.own_ovis ?? (target.session ? `${HOME}/.config/herdr/sessions/${target.session}/herdr.sock` : DEFAULT_SOCKET);
  const alive = new Set(scenario.alive ?? []);
  let registered = [...scenario.listed];
  const register = (descriptor: BridgeDescriptor) => { registered = [...registered.filter((d) => d.pid !== descriptor.pid), descriptor]; alive.add(descriptor.pid); };
  let during = () => {};
  const inspection: HostInspection = {
    platform: scenario.kind === "windows" ? "win32-x64" : "linux-x64", home: HOME, herdrPath: scenario.herdrPath ?? "/usr/local/bin/herdr", expectedSocket, defaultSocket: DEFAULT_SOCKET,
    bundleReady: scenario.bundleReady ?? true, bundleOlder: false, descriptors: registered, runtimeDir: `${HOME}/.local/share/ovis/runtime`, registryDir: `${HOME}/.config/herdr-web-ui/bridges`,
  };
  const host: RemoteHost = {
    kind: scenario.kind ?? "posix", bundleDescription: "bundle", logHint: "log",
    inspect: async () => inspection,
    legacyDescriptors: async () => [],
    herdrVersion: async () => { steps.push("host.herdrVersion"); return scenario.herdrVersion ?? "herdr 0.9.3"; },
    alive: async (_ssh, pid) => { steps.push(`host.alive ${pid}`); return alive.has(pid); },
    authorizeKey: async () => { steps.push("host.authorizeKey"); },
    installBundle: async (_ssh, platform) => {
      steps.push(`host.installBundle ${platform}`);
      if (scenario.during?.step === "host.installBundle") during();
      await underWay("host.installBundle");
    },
    start: async (_ssh, options) => {
      steps.push(`host.start ${options.herdrPath || "(no herdr)"} session=${options.session ?? "-"} ${Object.keys(options).filter((key) => !["inspection", "herdrPath", "session"].includes(key)).sort().join(",")}`);
      await underWay("host.start");
      if (scenario.started) register(scenario.started);
    },
    ...(scenario.kind === "windows" ? { installHerdr: async () => { steps.push("host.installHerdr"); await underWay("host.installHerdr"); return "C:\\Users\\fixture\\herdr\\herdr.exe"; } } : {}),
    startupNotice: async () => { steps.push("host.startupNotice"); return scenario.notice ?? null; },
    foundSessions: async () => { steps.push("host.foundSessions"); return scenario.found ?? null; },
    chosenSocketStatus: async (_ssh, _inspection, socket) => { steps.push(`host.chosenSocketStatus ${socket}`); return "usable"; },
    discoverSessions: async () => { steps.push("host.discoverSessions"); return []; },
    descriptors: async () => { steps.push("host.descriptors"); return registered; },
  };
  spyOn(remoteHost, "detectHost").mockImplementation(async (_ssh, session, socket) => { steps.push(`detectHost session=${session ?? "-"} socket=${socket ?? "-"}`); return { host, inspection }; });
  const stand: { stop(): unknown }[] = [];
  const realFetch = globalThis.fetch;
  const answer = async (descriptor: BridgeDescriptor, request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/fixture/who") return request.headers.get("authorization") === `Bearer ${descriptor.token}` ? new Response(String(descriptor.pid)) : new Response("", { status: 401 });
    const bearer = request.headers.get("authorization");
    // which bridge the request reached, and whether it carried that bridge's own token
    const reached = ` (bridge ${descriptor.pid}${bearer === `Bearer ${descriptor.token}` ? "" : ", another token"})`;
    steps.push(`fetch ${request.method} ${url.pathname}${url.search}${reached}${request.headers.get("x-fixture-how") ?? ""}`);
    if (scenario.during?.step === "fetch /api/bridge" && url.pathname === "/api/bridge") during();
    if (url.pathname === "/api/bridge") return Response.json((scenario.identity ?? managedIdentity)(descriptor));
    if (url.pathname === "/api/updates/install" && request.method === "POST") {
      // the PC's own Ovis installs only the release it was asked for, asked with its own token
      const revision = (JSON.parse(await request.text() || "{}") as { expected_revision?: string }).expected_revision;
      steps.push(`asked to install ${revision === REV ? "the release shown" : revision ?? "no release"}`);
      if (revision !== REV || bearer !== `Bearer ${descriptor.token}`) return Response.json({ error: { code: "refused", message: "not that release" } }, { status: 409 });
      if (scenario.updated) register(scenario.updated);
      return Response.json({}, { status: 202 });
    }
    if (url.pathname === "/api/updates") return Response.json(scenario.updates ?? {});
    return new Response(null, { status: 404 });
  };
  const ssh = {
    usedSecret: false,
    connected: () => true,
    close() {},
    run: async (command: string) => {
      const what = asked(command);
      const descriptor = registered.find((d) => command.includes(`-p ${d.pid} `) || command.includes(`--stop-pinned ${d.pid} `));
      steps.push(`ssh.run ${what}${descriptor ? ` of bridge ${descriptor.pid}` : ""}`);
      if (what === "registration") return JSON.stringify(descriptor ?? {});
      if (what === "confined socket") return `${SOCKET_ID}\n`;
      if (what === "pinned stop" && descriptor) { alive.delete(descriptor.pid); return "stopped"; }
      return "";
    },
    forward: async (remote: number) => {
      steps.push(`ssh.forward ${remote}`);
      const descriptor = registered.find((d) => d.channel_port === remote);
      if (!descriptor) return { port: 0, listening: () => true, close: async () => {} };
      // the bridge as the PC runs it: its protected channel in front of its HTTP side, which says what it was asked
      const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => answer(descriptor, request) });
      const front = channelInFront(http.port!);
      stand.push({ stop: () => http.stop(true) }, front);
      return { port: front.port, listening: () => true, close: async () => {} };
    },
    whenClosed: (stop: () => void) => { stand.push({ stop }); },
  };
  // what only the asking side knows goes along to the bridge's side, which says it with the step
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    headers.set("x-fixture-how", `${url.hostname === "127.0.0.1" ? "" : ` at ${url.hostname}`}${init?.redirect === "manual" ? "" : ", redirects followed"}`);
    return realFetch(input, { ...init, headers });
  }) as unknown as typeof fetch);

  const manager = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null), async () => { throw new Error("isolated"); });
  const internals = manager as unknown as {
    runtime(machine: Machine): { machine: Machine; ssh?: unknown; generation: number; endpoint?: { url: string; token: string }; ownOvisAt?: SshTarget };
    prepare(runtime: unknown, job?: unknown): Promise<void>;
    stage(job: unknown, phase: string, step: unknown): void;
    wait(job: unknown): Promise<string>;
  };
  const stage = internals.stage.bind(manager);
  spyOn(internals, "stage").mockImplementation((job: unknown, phase: string, step: unknown) => {
    stage(job, phase, step);
    // what the job shows the person once the stage is set, not what was asked of it
    const shown = (job as { public: SetupJob }).public;
    const { code, ...told } = shown.step_code ?? { code: shown.step };
    steps.push(`stage ${shown.phase} ${code}${Object.keys(told).length ? ` ${JSON.stringify(told)}` : ""}`);
  });
  // the person approves what the dialog shows when the setup waits for them
  spyOn(internals, "wait").mockImplementation(async () => { steps.push("waits for the person"); await underWay("waits for the person"); return "approved"; });
  const runtime = internals.runtime({ id: "12345678-1234-1234-1234-123456789abc", name: "fixture", kind: "ssh", enabled: true, state: "connecting", target: saved, snapshot: null, error: null }) as ReturnType<typeof internals.runtime> & { move?: { herdr?: unknown } };
  runtime.ssh = ssh;
  runtime.generation = 1;
  if (scenario.ownOvisAt) runtime.ownOvisAt = { ...target };
  // as setup does for a job that moves the PC: what it learns waits apart until the move is saved
  if (scenario.moveTo) runtime.move = {};
  const job = scenario.job && {
    update: scenario.job.update === true, auto: scenario.job.auto === true,
    public: { id: "job-1", machine_id: runtime.machine.id, target, phase: "checking", step: "", step_code: null, challenge: null, installations: [], error: null, ssh_output: null, progress: null } satisfies SetupJob,
    abort: new AbortController(), stageStartedAt: 0, finished: Promise.resolve(),
    ...(scenario.job.expectedRevision ? { expectedRevision: scenario.job.expectedRevision } : {}),
    ...(scenario.job.accountAdd ? { accountAdd: {} as { remoteSocket?: string } } : {}),
  };
  during = () => {
    if (scenario.during?.then === "cancel") { steps.push("cancelled"); job?.abort.abort(); }
    else { steps.push("newer connect"); runtime.generation++; }
  };
  try {
    await internals.prepare(runtime, job);
    steps.push("connected");
  } catch (error) {
    const action = (error as { action?: string }).action;
    const offered = (error as { foundHerdrSessions?: { label?: string; socket_path: string }[] }).foundHerdrSessions;
    const code = (error as { code?: string }).code;
    steps.push(`refused${action ? ` ${action}` : ""}: ${error instanceof Error ? error.message : String(error)}${offered ? ` (offers: ${offered.map((session) => `${session.label} at ${session.socket_path}`).join(", ") || "none"})` : ""}${code ? ` [${code}]` : ""}`);
  } finally {
    await manager.stop();
  }
  // which bridge answers through the endpoint, let in by the token of the bridge it reached: the endpoint holds its adapter's
  // own secret, which the adapter swaps for the token of the bridge its tunnel was opened to
  const through = runtime.endpoint ? await realFetch(`${runtime.endpoint.url}/fixture/who`, { headers: { authorization: `Bearer ${runtime.endpoint.token}` } }).then((response) => response.text(), () => "") : "";
  const kept = registered.find((d) => String(d.pid) === through);
  for (const served of stand) await served.stop();
  steps.push(`endpoint ${runtime.endpoint ? `of bridge ${kept?.pid ?? "unknown"} at ${new URL(runtime.endpoint.url).hostname}, ${kept && runtime.endpoint.token !== kept.token ? "on its tunnel" : "not on its tunnel"}` : "none"}`);
  if (scenario.moveTo) steps.push(`herdr ${runtime.move?.herdr ? "kept apart for the move" : "not kept for the move"}`);
  if (job?.accountAdd) steps.push(`account add through ${job.accountAdd.remoteSocket ?? "no socket"}`);
  return steps;
}

const EXPECTED: Record<string, string[]> = {
  "reconnect to a live bridge": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "connected",
    "endpoint of bridge 4100 at 127.0.0.1, on its tunnel",
  ],
  "an older herdr before any remote change": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "refused: The installed herdr is incompatible. Update it to 0.9.3 or newer before connecting. It was left unchanged.",
    "endpoint none",
  ],
  "reconnect after the bridge died": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
  ],
  "setup on a PC without the bridge bundle": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "host.installBundle done",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
  ],
  "setup that waits for the person's approval": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage approval review",
    "waits for the person",
    "waits for the person done",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "host.installBundle done",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
  ],
  "setup cancelled while the bundle installs": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "cancelled",
    "host.installBundle done",
    "refused: Setup cancelled",
    "endpoint none",
  ],
  "a setup cancelled while the new bridge answers": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "host.installBundle done",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "cancelled",
    "refused: Setup cancelled",
    "endpoint none",
  ],
  "an update whose current bridge answers from an older version": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "refused bridge_conflict: The running bridge is incompatible with this app. Another app may have reconnected with a different version. Update or disconnect the other app, then reconnect here. The remote bridge was left running.",
    "endpoint none",
  ],
  "a newer connect while the bridge answers": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "newer connect",
    "refused: Setup cancelled",
    "endpoint none",
  ],
  "update of an older bridge": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "host.installBundle done",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "stage starting restart_bridge",
    "ssh.run pinned stop of bridge 4100",
    "host.alive 4100",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
  ],
  "reconnect to the PC's own Ovis": [
    "detectHost session=- socket=-",
    "host.alive 4100",
    "ssh.run registration of bridge 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge?discover=herdr (bridge 4100)",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "ssh.run registration of bridge 4100",
    "ssh.run confined socket",
    "connected",
    "endpoint of bridge 4100 at 127.0.0.1, on its tunnel",
  ],
  "the PC's own Ovis is older": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/updates (bridge 4100)",
    "fetch GET /api/access (bridge 4100)",
    "refused setup: This socket uses an independently managed web server. Update it through its own Settings, then reconnect; it was left running. It cannot be updated from here: That PC's Ovis does not update itself: it was not started by its updater.",
    "endpoint none",
  ],
  "the PC's own Ovis updates itself": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/updates (bridge 4100)",
    "stage installing own_update_ask {\"target\":\"0.5.17\"}",
    "ssh.forward 41000",
    "fetch GET /api/updates (bridge 4100)",
    "fetch POST /api/updates/install (bridge 4100)",
    "asked to install the release shown",
    "host.descriptors",
    "host.alive 4300",
    "stage starting own_update_connect",
    "ssh.forward 43000",
    "fetch GET /api/bridge (bridge 4300)",
    "connected",
    "endpoint of bridge 4300 at 127.0.0.1, on its tunnel",
  ],
  "the PC's own Ovis offers another release than the one shown": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/updates (bridge 4100)",
    "stage installing own_update_ask {\"target\":\"0.5.17\"}",
    "ssh.forward 41000",
    "fetch GET /api/updates (bridge 4100)",
    "refused: That PC offers another release now than the one shown. Look at it again, then update.",
    "endpoint none",
  ],
  "the PC's own Ovis last seen here is away": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "refused: This PC's own Ovis is not running; this PC tries again until it is back. If it stays away, start it on that PC.",
    "endpoint none",
  ],
  "a bridge registered as this app's answers as the PC's own Ovis": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "refused setup: This socket uses an independently managed web server. Update it through its own Settings, then reconnect; it was left running.",
    "endpoint none",
  ],
  "the chosen session is gone when the bridge starts": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "host.foundSessions",
    "refused choose_herdr: The herdr session chosen for this PC is no longer running. Start it on that PC and reconnect, or choose again. (offers: work at /home/fixture/.config/herdr/sessions/work/herdr.sock)",
    "endpoint none",
  ],
  "a newer connect while the old bridge is checked for its update": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "stage installing install_bundle {\"platform\":\"linux-x64\"}",
    "host.installBundle linux-x64",
    "host.installBundle done",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "newer connect",
    "refused: Setup cancelled",
    "endpoint none",
  ],
  "an update when the bridge is already this app's": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "connected",
    "endpoint of bridge 4100 at 127.0.0.1, on its tunnel",
  ],
  "a Windows PC without herdr": [
    "detectHost session=- socket=-",
    "stage installing install_herdr",
    "host.installHerdr",
    "host.installHerdr done",
    "stage starting start_bridge",
    "host.start C:\\Users\\fixture\\herdr\\herdr.exe session=- ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
  ],
  "a setup that moves the PC to another session": [
    "detectHost session=work socket=-",
    "host.herdrVersion",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=work ",
    "host.start done",
    "host.descriptors",
    "ssh.forward 42000",
    "fetch GET /api/bridge (bridge 4200)",
    "connected",
    "endpoint of bridge 4200 at 127.0.0.1, on its tunnel",
    "herdr kept apart for the move",
  ],
  "an account add": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "host.alive 4100",
    "ssh.forward 41000",
    "fetch GET /api/bridge (bridge 4100)",
    "connected",
    "endpoint of bridge 4100 at 127.0.0.1, on its tunnel",
    "account add through /home/fixture/.config/ovis/recover.sock",
  ],
  "a Windows PC waiting for its sign-in": [
    "detectHost session=- socket=-",
    "host.herdrVersion",
    "stage installing install_bundle {\"platform\":\"win32-x64\"}",
    "host.installBundle win32-x64",
    "host.installBundle done",
    "stage starting start_bridge",
    "host.start /usr/local/bin/herdr session=- ",
    "host.start done",
    "host.descriptors",
    "host.foundSessions",
    "host.startupNotice",
    "refused windows_login: Waiting for Windows sign-in on this PC.",
    "endpoint none",
  ],
};

test.each(Object.keys(SCENARIOS))("prepare asks the PC in the same order: %s", async (name: string) => {
  expect(await connect(name)).toEqual(EXPECTED[name]!);
});
