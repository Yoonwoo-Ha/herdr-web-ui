import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IsolatedCore, coreFolder, stoppedCleanly } from "../../../scripts/test-hc.ts";
import { createOvisClient, type OvisClient } from "../../../packages/sdk/index.ts";

/**
 * The mode saved in Settings, on the real command line of what the SDK starts: this server's own process, a runtime of
 * the test's own (Herdr 1, and herdr-core where OVIS_TEST_HC_BIN names it), and stand-in agents that write down the
 * arguments they were started with.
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
  /** the arguments of the next agent that starts, whichever kind */
  const next = async (kind: string) => {
    const file = await until(() => { const files = readdirSync(started).filter((name) => !name.startsWith(".")); return files.length > seen ? files : undefined; }, `${kind} to start`)
      .then((files) => files.find((name) => name.startsWith(`${kind}.`)));
    if (file === undefined) throw new Error(`another agent than ${kind} started`);
    const args = readFileSync(join(started, file), "utf8").split("\n").slice(0, -1);
    rmSync(join(started, file));
    seen = 0;
    return args;
  };
  return { env: own, repo, next };
}

async function serve(root: string, env: Record<string, string>): Promise<{ url: string; client: OvisClient }> {
  const port = 20_000 + Math.floor(Math.random() * 40_000);
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../index.ts")], {
    env: { ...env, HOST: "127.0.0.1", PORT: String(port), OVIS_STATE_DIR: join(root, "ovis-state") }, stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  cleanups.push(async () => { server.kill(); await server.exited; });
  const url = `http://127.0.0.1:${port}`;
  const client = createOvisClient({ url });
  await until(() => server.exitCode !== null ? Promise.reject(new Error("the server exited")) : client.workspaces.list().catch(() => undefined), "the server", 40_000);
  return { url, client };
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

describe.skipIf(process.platform === "win32")("the saved launch mode on an SDK caller's agent", () => {
  it.skipIf(!HC)("reaches the agent's command line on herdr-core", async () => {
    const folder = coreFolder();
    const { root } = folder;
    const env = { ...folder.env, PATH: `${join(root, "bin")}:${folder.env["PATH"]!}`, SHELL: "/bin/sh" };
    const core = new IsolatedCore(HC!, { root, env });
    cleanups.push(async () => { expect(stoppedCleanly(await core.stop())).toBe(true); });
    await core.start();
    await check(root, folder.env, { OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: HC!, OVIS_HC_ENV: JSON.stringify(env) });
  }, TEST_MS);

  it.skipIf(process.env["HERDR_TEST_MODE"] === "unit" || !Bun.which(HERDR))("reaches the agent's command line on Herdr 1", async () => {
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
    await check(root, env, { OVIS_RUNTIME: "herdr", HERDR_SOCKET: socket });
  }, TEST_MS);
});
