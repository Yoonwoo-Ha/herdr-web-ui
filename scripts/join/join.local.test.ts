// join.sh outside containers: a scratch HOME, a stand-in herdr (a compiled program that listens on the default session's
// socket and answers `status server`), and systemctl and loginctl that fail, so the trial runs in the background mode.
// Unix socket paths hold at most 107 bytes, so the scratch folder is kept short.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { version as packageVersion } from "../../package.json";
import { makeKit } from "./kit.ts";

const origins = { url: "https://kit.join.test:7443/kit", relay: "wss://relay.join.test:8443", account: "https://account.join.test:9443", app: "https://app.join.test:7441" };
const linux = process.platform === "linux" && process.arch === "x64";
const root = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "jl-"));
const processes: Bun.Subprocess[] = [];
let standIn = "", stubs = "", kit = "", sums = "";

beforeAll(() => {
  if (!linux) return;
  writeFileSync(join(root, "stand-in.ts"), [
    'if (Bun.argv.includes("status")) { process.stdout.write("version: 0.9.5\\nprivate_protocol: 22\\n"); process.exit(0); }',
    "Bun.listen({ unix: Bun.argv[2]!, socket: { data() {} } });",
  ].join("\n"));
  mkdirSync(join(root, "hb"));
  standIn = join(root, "hb", "herdr");
  const built = Bun.spawnSync(["bun", "build", "--compile", join(root, "stand-in.ts"), "--outfile", standIn], { stderr: "pipe" });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  stubs = join(root, "stubs");
  mkdirSync(stubs);
  for (const name of ["systemctl", "loginctl"]) { writeFileSync(join(stubs, name), "#!/bin/sh\nexit 1\n"); chmodSync(join(stubs, name), 0o755); }
  const server = join(root, "ovis-server"), pty = join(root, "ovis-pty-sidecar");
  writeFileSync(server, `#!/bin/sh\n# version ${JSON.stringify(packageVersion)}\necho 'usage: ovis-server <serve|plugin>' >&2\nexit 2\n`);
  writeFileSync(pty, "#!/bin/sh\necho 'pty-sidecar: usage: ovis-pty-sidecar <cols> <rows> <command>' >&2\nexit 2\n");
  chmodSync(server, 0o755);
  chmodSync(pty, 0o755);
  kit = join(root, "kit");
  makeKit({ server, pty, out: kit, testKit: true, ...origins });
  sums = createHash("sha256").update(readFileSync(join(kit, "SHA256SUMS"))).digest("hex");
}, 120_000);
afterAll(() => {
  for (const child of processes) child.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

const folder = (name: string) => { const dir = join(root, name); mkdirSync(dir, { recursive: true }); return dir; };
const listening = (socket: string) => readFileSync("/proc/net/unix", "utf8").split("\n").some((row) => row.endsWith(` ${socket}`));

async function home(name: string): Promise<{ home: string; trial: string }> {
  const dir = folder(name);
  const socket = join(dir, ".config", "herdr", "herdr.sock");
  mkdirSync(join(dir, ".config", "herdr"), { recursive: true });
  processes.push(Bun.spawn([standIn, socket], { stdio: ["ignore", "ignore", "ignore"] }));
  for (let i = 0; i < 200 && !listening(socket); i++) await Bun.sleep(50);
  expect(listening(socket)).toBe(true);
  return { home: dir, trial: join(dir, ".local", "share", "ovis-machine") };
}

/** An earlier join's trial folder, its receipt only, with `count` background servers: copies of the stand-in, run as `<trial>/bin/ovis-server serve`. */
async function earlierTrial(trial: string, count: number): Promise<Bun.Subprocess[]> {
  mkdirSync(join(trial, "bin"), { recursive: true, mode: 0o700 });
  writeFileSync(join(trial, "receipt"), `home ${trial}\n`);
  copyFileSync(standIn, join(trial, "bin", "ovis-server"));
  const cwds = Array.from({ length: count }, () => mkdtempSync(join(root, "s")));
  const servers = cwds.map((cwd) => Bun.spawn([join(trial, "bin", "ovis-server"), "serve"], { cwd, stdio: ["ignore", "ignore", "ignore"] }));
  processes.push(...servers);
  for (let i = 0; i < 200 && !cwds.every((cwd) => existsSync(join(cwd, "serve"))); i++) await Bun.sleep(50);
  expect([cwds.every((cwd) => existsSync(join(cwd, "serve"))), servers.map((server) => server.exitCode)]).toEqual([true, servers.map(() => null)]);
  return servers;
}

async function join_(args: readonly string[], env: Record<string, string>, shell = "sh"): Promise<{ code: number; out: string }> {
  // detached: a session of its own, so join.sh never finds the runner's terminal to ask its question on
  const child = Bun.spawn([shell, join(kit, "join.sh"), ...args], {
    detached: true, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { PATH: `${stubs}:${process.env["PATH"] ?? ""}`, LANG: "C", XDG_RUNTIME_DIR: folder("run"), OVIS_JOIN_TEST_PLAIN_SERVER: "1", ...env },
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out: out + err };
}
const joinArgs = (...more: string[]) => ["--kit", `file://${kit}`, "--sums", sums, "--relay", origins.relay, "--account", origins.account, "--app", origins.app, "--trial", ...more];
const lastLine = (out: string) => out.trim().split("\n").pop() ?? "";

describe.skipIf(!linux)("join.sh, outside containers", () => {
  test("a TMPDIR whose path holds a backslash passes the kit's check (the join then ends at its question, exit 22)", async () => {
    const { home: dir } = await home("a");
    const result = await join_(joinArgs(), { HOME: dir, TMPDIR: folder("ta\\x") });
    expect([result.code, lastLine(result.out)]).toEqual([22, "Ovis: there is no terminal to answer on: run the line in a terminal, or add --yes to agree; nothing was changed"]);
  }, 60_000);

  test("a run again whose copy of the kit's programs fails says that the earlier install stays, stopped", async () => {
    const { home: dir, trial } = await home("b");
    const [server] = await earlierTrial(trial, 1);
    // bin/ovis-server's temporary name is a folder, which the copy's rm -f cannot remove
    mkdirSync(join(trial, "bin", "ovis-server.new", "x"), { recursive: true });
    const result = await join_(joinArgs("--yes"), { HOME: dir, TMPDIR: folder("tb") });
    await server!.exited;
    expect([result.code, lastLine(result.out)]).toEqual([14, `Ovis: the kit's programs cannot be copied into ${trial}; the install stays, stopped (undo: sh ${trial}/join.sh --uninstall)`]);
  }, 90_000);

  test("an undo that cannot stop two background servers gives one ls -l /proc/<pid>/exe for each, and names the (deleted) form", async () => {
    const { home: dir, trial } = await home("c");
    const servers = await earlierTrial(trial, 2);
    // kill a no-op inside join.sh only (bash reads BASH_ENV first), so both servers outlive TERM and KILL
    writeFileSync(join(root, "no-kill.sh"), "kill() { return 0; }\n");
    const result = await join_(["--uninstall"], { HOME: dir, TMPDIR: folder("tc"), BASH_ENV: join(root, "no-kill.sh") }, "bash");
    const [a, b] = servers.map((server) => server.pid);
    expect(result.code).toBe(14);
    expect(result.out).toContain(`Ovis: the trial server (pid ${a} ${b}) did not end; nothing was removed: look at it first: ps -o pid,user,args -p ${a} ${b}, or ls -l /proc/${a}/exe, ls -l /proc/${b}/exe, which shows its program; stop it only if that is ${trial}/bin/ovis-server or ${trial}/bin/ovis-server (deleted), then run the undo again`);
  }, 60_000);
});
