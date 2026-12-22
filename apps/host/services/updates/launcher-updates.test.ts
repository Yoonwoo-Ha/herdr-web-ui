import { afterEach, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateStateDir } from "../../platform/update-state.ts";
import { launcherNotice } from "./launcher-updates.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]): string => {
  const run = spawnSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Ovis test", ...args], { cwd, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

// #6980: the Rust launcher started the checkout because the saved release was still starting at its deadline, and keeps
// that release in current.json for the next start
it("runs the checkout's updater when the launcher kept the saved release, and keeps that release's folder", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "ovis-launcher-updates-")));
  roots.push(directory);
  const root = join(directory, "checkout"), config = join(directory, "config");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "launcher-updates-fixture", version: "0.5.0" }));
  git(root, "add", ".");
  git(root, "commit", "-qm", "0.5.0");
  const port = 59_996;
  const updates = updateStateDir(root, port, join(config, "ovis"));
  mkdirSync(updates, { recursive: true });
  const kept = join(updates, "release-kept"), other = join(updates, "release-other");
  git(directory, "clone", "-q", root, kept);
  git(kept, "commit", "-q", "--allow-empty", "-m", "next");
  mkdirSync(other);
  const record = JSON.stringify({ directory: kept, revision: git(kept, "rev-parse", "HEAD"), source_revision: git(root, "rev-parse", "HEAD") });
  writeFileSync(join(updates, "current.json"), record);
  const script = join(directory, "server-stand-in.ts");
  writeFileSync(script, `
    import { existsSync } from "node:fs";
    const { launcherUpdates } = await import(${JSON.stringify(join(import.meta.dir, "launcher-updates.ts"))});
    const channel = launcherUpdates();
    const told = [];
    channel.onMessage((message) => told.push(message));
    process.emit("message", { type: "bridge-accepted" });
    // the folders are settled once the release the update before this one left is gone
    const deadline = Date.now() + 10_000;
    while (existsSync(${JSON.stringify(other)}) && Date.now() < deadline) await Bun.sleep(25);
    channel.send({ type: "update-status-request" });
    while (told.length === 0 && Date.now() < deadline) await Bun.sleep(25);
    console.log(JSON.stringify(told.at(-1)?.status ?? null));
    process.exit(0);
  `);
  // an old launcher's settings in the runner's own environment would point the server outside the fixture
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OVIS_") && !name.startsWith("HERDR_WEB_")));
  const child = Bun.spawn([process.execPath, script], { env: { ...env, XDG_CONFIG_HOME: config, PORT: String(port),
    OVIS_SOURCE_ROOT: root, OVIS_AUTO_UPDATE: "0", OVIS_KEPT_RELEASE: kept }, stdout: "pipe", stderr: "pipe" });
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
  try {
    const code = await child.exited;
    const [out, errors] = await output;
    if (code !== 0) throw new Error(`the stand-in exited ${code}:\n${out}\n${errors}`);
    const status = JSON.parse(out.trim().split("\n").at(-1)!) as { current_revision?: string } | null;
    // the checkout runs: the status says so, not the release current.json names
    expect(status?.current_revision).toBe(git(root, "rev-parse", "HEAD"));
    expect(existsSync(other)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    expect(readFileSync(join(updates, "current.json"), "utf8")).toBe(record);
  } finally {
    clearTimeout(timer);
  }
}, 30_000);

// every admitted device reads the notice (UpdateStatus.error), and a launcher is replaced later than its server is
it("shows an earlier launcher's notice only where it names nothing of the PC, and a later one's as it is", () => {
  const shown = (notice: string, protocol?: string) => launcherNotice({ OVIS_UPDATE_NOTICE: notice, OVIS_LAUNCHER_PROTOCOL: protocol });
  const failed = "The new bridge failed its startup health check. Previous version restored.";
  const stopped = "The update stopped 3 times within 5 minutes of starting. Previous version restored.";
  const linked = "/home/somebody/.local/share/ovis/bin was changed by another install while the update started. Previous version restored.";
  const kept = "The update could not be started. Ovis's console or log on the PC says why. Previous version restored.";
  for (const protocol of [undefined, "1", "2"]) {
    expect(shown(failed, protocol)).toBe(failed);
    expect(shown(stopped, protocol)).toBe(stopped);
    expect(shown(linked, protocol)).toBe(kept);
    expect(shown(`${stopped} What records it could not be put back (/home/somebody: denied), so the next start may run the update again.`, protocol)).toBe(kept);
  }
  const current = "Another install changed this Ovis while the update started. Previous version restored.";
  expect(shown(current, "3")).toBe(current);
  expect(launcherNotice({ OVIS_UPDATE_NOTICE: "", OVIS_LAUNCHER_PROTOCOL: "3" })).toBeUndefined();
  expect(launcherNotice({})).toBeUndefined();
});
