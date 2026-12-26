import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IsolatedCore, coreFolder, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { quietPort } from "../../../scripts/quiet-port.ts";
import type { Entity } from "../../../next/protocol/v1.ts";
import type { Machine } from "../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { createOvisClient, type OvisClient } from "../../../packages/sdk/index.ts";

/**
 * What a launch through this server starts on a real runtime: the mode saved in Settings on the agent's command line, and
 * the project's Collie; and what the new screens are told of terminals that were lost. This server's own process, a runtime of the test's own (Herdr 1, and herdr-core where
 * OVIS_TEST_HC_BIN names it), and stand-in agents that write down the arguments they were started with.
 */
const HC = process.env["OVIS_TEST_HC_BIN"];
const HERDR = process.env["HERDR_BIN"] ?? "herdr";
const TEST_MS = 120_000;
const CLAUDE_AUTO = ["--permission-mode", "auto"];
const CODEX_READ_ONLY = ["--sandbox", "read-only", "--ask-for-approval", "on-request"];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); }, TEST_MS);

async function until<T>(read: () => T | undefined | Promise<T | undefined>, what: string, ms = 20_000): Promise<T> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(50)) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

function run(command: string[], env: Record<string, string>, cwd?: string): void {
  const done = Bun.spawnSync(command, { env, ...(cwd && { cwd }), stdout: "ignore", stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")}: ${done.stderr.toString()}`);
}

/** A PC of the test's own: its home, stand-in agents, a repository, and the arguments each started agent got. */
function pc(root: string, env: Record<string, string>) {
  const bin = join(root, "bin"), started = join(root, "started"), repo = join(root, "repo");
  for (const folder of [bin, started, repo]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const kind of ["claude", "codex", "agy"]) {
    writeFileSync(join(bin, kind), `#!/bin/sh\ncase "$1" in --version) exit 1;; esac\nfor arg do printf '%s\\n' "$arg"; done > '${started}/.${kind}'\nmv '${started}/.${kind}' '${started}/${kind}'.$$\nwhile :; do sleep 1; done\n`);
    chmodSync(join(bin, kind), 0o755);
  }
  const own = { ...env, PATH: `${bin}:${env["PATH"]!}`, SHELL: "/bin/sh", LANG: "C.UTF-8" };
  const git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  run(["git", "init", "-q", "-b", "main"], own, repo);
  run([...git, "commit", "-q", "--allow-empty", "-m", "first"], own, repo);
  let seen = 0;
  /** the process and the arguments of the next agent that starts, whichever kind */
  const launched = async (kind: string) => {
    const file = await until(() => { const files = readdirSync(started).filter((name) => !name.startsWith(".")); return files.length > seen ? files : undefined; }, `${kind} to start`)
      .then((files) => files.find((name) => name.startsWith(`${kind}.`)));
    if (file === undefined) throw new Error(`another agent than ${kind} started`);
    const args = readFileSync(join(started, file), "utf8").split("\n").slice(0, -1);
    rmSync(join(started, file));
    seen = 0;
    return { args, pid: Number(file.slice(kind.length + 1)) };
  };
  return { env: own, repo, launched, next: async (kind: string) => (await launched(kind)).args };
}

async function serve(root: string, env: Record<string, string>): Promise<{ url: string; client: OvisClient; stop: () => Promise<void> }> {
  const port = quietPort();
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../index.ts")], {
    env: { ...env, HOST: "127.0.0.1", PORT: String(port), OVIS_STATE_DIR: join(root, "ovis-state") }, stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  const stop = async () => { server.kill(); await server.exited; };
  cleanups.push(stop);
  const url = `http://127.0.0.1:${port}`;
  const client = createOvisClient({ url });
  await until(() => server.exitCode !== null ? Promise.reject(new Error("the server exited")) : client.workspaces.list().catch(() => undefined), "the server", 40_000);
  return { url, client, stop };
}

async function check(root: string, env: Record<string, string>, runtime: Record<string, string>): Promise<void> {
  const { env: own, repo, next } = pc(root, env);
  const { url, client } = await serve(root, { ...own, ...runtime });
  const put = await fetch(`${url}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings: { claudeLaunchMode: "auto", codexLaunchMode: "readOnly", agentPermissions: { agy: "on" } } }) });
  expect(put.status).toBe(200);

  const made = await client.workspaces.create({ cwd: repo, label: "ovis-test-saved-mode", agent: { kind: "claude" } });
  expect(await next("claude")).toEqual(CLAUDE_AUTO);
  expect(made.agent_started).toBe(true);

  await client.workspaces.createTab(made.workspace_id, { agent: { kind: "codex" } });
  expect(await next("codex")).toEqual(CODEX_READ_ONLY);
  await client.workspaces.createTab(made.workspace_id, { agent: { kind: "claude", args: ["--permission-mode", "plan"] } });
  expect(await next("claude")).toEqual(["--permission-mode", "plan"]);

  await client.workspaces.worktrees.create({ workspaceId: made.workspace_id, branch: "saved-mode", path: join(root, "checkout"), agent: { kind: "claude", args: ["--model", "opus"] } });
  expect(await next("claude")).toEqual([...CLAUDE_AUTO, "--model", "opus"]);

  await client.tasks.start({ from: made.pane_id, agent: "claude", key: "saved-mode", prompt: "Say hello." });
  expect(await next("claude")).toEqual(CLAUDE_AUTO);
  await client.tasks.start({ from: made.pane_id, agent: "agy", key: "saved-permission", prompt: "Say hello." });
  expect(await next("agy")).toEqual(["--dangerously-skip-permissions"]);
  const spawned = client.sessions.spawn({ workspaceId: made.workspace_id, agent: "codex" }).catch(() => null);
  expect(await next("codex")).toEqual(CODEX_READ_ONLY);
  await spawned;

  // an Ovis page's dialog: Agent default was picked there, so nothing is added
  const page = await fetch(`${url}/api/tab/create`, { method: "POST", headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ workspace_id: made.workspace_id, agent: { kind: "claude" } }) });
  expect(page.status).toBe(200);
  expect(await next("claude")).toEqual([]);
}

/** The project's Collie, as each device reads it from the server: called once, kept over a restart, and ended with its process. */
async function checkCollie(root: string, env: Record<string, string>, runtime: Record<string, string>): Promise<void> {
  const { env: own, repo, launched } = pc(root, env);
  let server = await serve(root, { ...own, ...runtime });
  const roster = async () => (await (await fetch(`${server.url}/api/session`)).json() as { snapshot: SessionSnapshot }).snapshot;
  const collies = async () => (await roster()).collies;
  const post = (path: string, body: unknown) => fetch(server.url + path, { method: "POST", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });
  const call = (workspace_id: string) => post("/api/tab/create", { workspace_id, label: "Collie", agent: { kind: "claude" }, collie: true });

  const { workspace_id: project } = await server.client.workspaces.create({ cwd: repo, label: "ovis-test-collie" });
  expect(await collies()).toEqual([]);
  expect((await post("/api/tab/create", { workspace_id: project, collie: true })).status).toBe(400);
  // two devices at the same moment
  const answers = await Promise.all([call(project), call(project)]);
  expect(answers.map((answer) => answer.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
  const { pane_id: collie, agent_started: started } = await answers.find((answer) => answer.ok)!.json() as { pane_id: string; agent_started: boolean };
  expect(started).toBe(true);
  expect(await answers.find((answer) => !answer.ok)!.json()).toMatchObject({ error: { code: "collie_exists" } });
  const { pid } = await launched("claude");
  expect(await collies()).toEqual([collie]);
  // the PC list, which a page draws its sidebar from, reads the roster on its own
  const listed = async () => (await (await fetch(`${server.url}/api/machines`)).json() as { machines: Machine[] }).machines.find((machine) => machine.kind === "local")?.snapshot?.collies;
  await until(async () => (await listed())?.includes(collie) || undefined, "the PC list to name the Collie");

  // another agent of the project is none, and the first worktree, which gives the workspace its repository, ends nothing
  expect((await post("/api/tab/create", { workspace_id: project, agent: { kind: "claude" } })).status).toBe(200);
  await launched("claude");
  const side = await server.client.workspaces.worktrees.create({ workspaceId: project, branch: "side", path: join(root, "side") });
  expect(await collies()).toEqual([collie]);
  expect((await call(side.workspace_id)).status).toBe(409);

  await server.stop();
  server = await serve(root, { ...own, ...runtime });
  expect(await collies()).toEqual([collie]);
  expect((await call(project)).status).toBe(409);

  // its process ends, and one of the same kind started in its terminal by hand is not it
  process.kill(pid);
  await until(async () => (await collies())?.length === 0 || undefined, "the Collie to end");
  const terminal = (await roster()).panes.find((pane) => pane.pane_id === collie);
  if (terminal) {
    expect((await post("/api/pane/input", { pane_id: collie, text: "claude" })).status).toBe(200);
    expect((await post("/api/pane/keys", { pane_id: collie, keys: ["Enter"] })).status).toBe(200);
    expect((await launched("claude")).pid).not.toBe(pid);
    expect(await collies()).toEqual([]);
  }
  const again = await call(project);
  expect(again.status).toBe(200);
  await launched("claude");
  expect(await collies()).toEqual([(await again.json() as { pane_id: string }).pane_id]);
}

/** What the new screens (next/) are told of this PC as they open, and while they stay open until it is as `wanted`. */
async function pcAt(url: string, wanted: (pc: Entity & { kind: "pc" }) => boolean = () => true): Promise<Entity & { kind: "pc" }> {
  const decoder = new TextDecoder(), over = AbortSignal.timeout(20_000);
  let told = "", last: Entity | undefined;
  try {
    for await (const bytes of (await fetch(`${url}/v1/events`, { signal: over })).body!) {
      const events = (told += decoder.decode(bytes, { stream: true })).split("\n\n");
      told = events.pop()!;
      for (const event of events) {
        if (!event.startsWith("data: ")) continue;
        const { entities, put } = JSON.parse(event.slice("data: ".length)) as { entities?: Entity[]; put?: Entity[] };
        const pc = (entities ?? put)?.find((entity) => entity.kind === "pc");
        if (pc && wanted(pc)) return pc;
        last = pc ?? last;
      }
    }
  } catch (error) { if (!over.aborted) throw error; }
  throw new Error(`the server never told what is wanted of this PC, but ${JSON.stringify(last)}`);
}

/** Ovis opens its terminals so that a shell comes back in the place of a lost program: herdr-core itself says nothing of the loss then. */
async function checkLost(root: string, env: Record<string, string>, runtime: Record<string, string>): Promise<void> {
  const { url } = await serve(root, { ...env, ...runtime });
  const hc = (...args: string[]) => JSON.parse(Bun.spawnSync([HC!, ...args], { env: JSON.parse(runtime["OVIS_HC_ENV"]!) as Record<string, string>, stderr: "inherit" }).stdout.toString()) as Record<string, unknown>;
  const { address, pid } = hc("run", "--bg", "--no-parent", "--keep", "sleep", "600") as { address: string; pid: number };
  expect(await pcAt(url)).not.toHaveProperty("lost");
  const begun = Date.now(), { holder } = hc("server", "status") as { holder: { pid: number } };
  process.kill(holder.pid, "SIGKILL");
  await until(() => { const now = hc("get", address); return (now["pid"] && now["pid"] !== pid && !now["reason"]) || undefined; }, "a shell in its place");
  // the server hears of it from herdr-core, which may be after the shell is there: a page that is open by then is told a moment later
  const { lost } = await pcAt(url, (pc) => pc.lost !== undefined);
  expect(lost).toBeWithin(begun, Date.now() + 1);
}

type Check = typeof check;

async function onCore(checked: Check): Promise<void> {
  const folder = coreFolder();
  const { root } = folder;
  const env = { ...folder.env, PATH: `${join(root, "bin")}:${folder.env["PATH"]!}`, SHELL: "/bin/sh" };
  const core = new IsolatedCore(HC!, { root, env });
  cleanups.push(async () => { expect(stoppedCleanly(await core.stop())).toBe(true); });
  await core.start();
  await checked(root, folder.env, { OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: HC!, OVIS_HC_ENV: JSON.stringify(env) });
}

async function onHerdr1(checked: Check): Promise<void> {
  const root = mkdtempSync("/tmp/ovis-mode-");
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const session = `ovis-test-mode-${process.pid}`;
  const env = { PATH: process.env["PATH"]!, HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run") };
  for (const folder of ["home", "config", "state", "run"]) mkdirSync(join(root, folder), { mode: 0o700 });
  const socket = join(root, "config", "herdr", "sessions", session, "herdr.sock");
  mkdirSync(join(root, "config", "herdr", "sessions", session), { recursive: true });
  const herdr = Bun.spawn([Bun.which(HERDR)!, "--session", session, "server"], {
    env: { ...env, PATH: `${join(root, "bin")}:${env.PATH}`, SHELL: "/bin/sh" }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  cleanups.push(async () => { herdr.kill(); await herdr.exited; });
  await until(() => existsSync(socket) || undefined, "the herdr session");
  await checked(root, env, { OVIS_RUNTIME: "herdr", HERDR_SOCKET: socket });
}

const NO_HERDR = process.env["HERDR_TEST_MODE"] === "unit" || !Bun.which(HERDR);

describe.skipIf(process.platform === "win32")("the saved launch mode on an SDK caller's agent", () => {
  it.skipIf(!HC)("reaches the agent's command line on herdr-core", () => onCore(check), TEST_MS);
  it.skipIf(NO_HERDR)("reaches the agent's command line on Herdr 1", () => onHerdr1(check), TEST_MS);
});

describe.skipIf(process.platform === "win32")("a project's Collie", () => {
  it.skipIf(!HC)("is one agent, kept over a restart and ended with its process, on herdr-core", () => onCore(checkCollie), TEST_MS);
  it.skipIf(NO_HERDR)("is one agent, kept over a restart and ended with its process, on Herdr 1", () => onHerdr1(checkCollie), TEST_MS);
});

describe.skipIf(process.platform === "win32")("terminals that were lost while no page was open", () => {
  it.skipIf(!HC)("are told of once somebody opens the new screens, though each has a shell again", () => onCore(checkLost), TEST_MS);
});
