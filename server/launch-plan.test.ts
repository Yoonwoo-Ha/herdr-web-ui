import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchPlan, probeHost } from "./launch-plan.ts";
import { dropOtherReleases, handOver } from "./launcher-updates.ts";
import { MARKER } from "./profile-marker.ts";
import { runtimeFile } from "./herdr-core/runtime-file.ts";
import { updateStateDir } from "./update-state.ts";

let scratch: string;
beforeEach(() => { scratch = realpathSync(mkdtempSync(join(tmpdir(), "ovis-launch-plan-"))); });
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe("launchPlan", () => {
  it("runs a checkout that is no git checkout from itself, with the supervisor's settings and the checkout's own lock", async () => {
    const root = join(scratch, "root");
    const state = join(scratch, "state");
    mkdirSync(root);
    const plan = await launchPlan({ OVIS_SOURCE_ROOT: root, OVIS_STATE_DIR: state, PORT: "7400", HOST: "0.0.0.0", HERDR_SOCKET: join(scratch, "herdr.sock") }, "linux");
    if (typeof plan === "string") throw new Error(plan);
    const updates = updateStateDir(root, 7400, state);
    expect(plan.state_dir).toBe(updates);
    expect(plan.lock).toBe(join(updates, "launcher.lock"));
    expect(plan.probe).toBe("127.0.0.1:7400");
    expect(plan.herdr).toBe(join(scratch, "herdr.sock"));
    expect(plan.argv).toEqual([process.execPath, "server/index.ts"]);
    expect(plan.env).toEqual({ OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1", OVIS_LAUNCHER: "1", OVIS_STATE_DIR: state, OVIS_SOURCE_ROOT: root, HERDR_SOCKET: join(scratch, "herdr.sock") });
    expect(plan.release).toEqual({ directory: root, revision: "" });
    expect(plan.source).toEqual({ directory: root, revision: "" });
  });

  it("refuses, for a launcher that took over with a release, a plan naming the checkout instead, and falls back to that release only", async () => {
    const root = join(scratch, "root");
    mkdirSync(root);
    const env = { OVIS_SOURCE_ROOT: root, OVIS_STATE_DIR: join(scratch, "state"), PORT: "7400" };
    expect(await launchPlan({ ...env, OVIS_LAUNCHER_RELEASE: join(scratch, "release-x") }, "linux")).toContain("runs only the release it took over with");
    const plan = await launchPlan({ ...env, OVIS_LAUNCHER_RELEASE: root }, "linux");
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.source).toEqual(plan.release);
  });

  it.skipIf(process.platform === "win32")("plans an installed binary from its install's link, running its own release, and names its folders for the launcher", async () => {
    const home = join(scratch, "ovis");
    const release = join(home, "releases", "0.5.15-ab");
    mkdirSync(join(release, "dist"), { recursive: true });
    writeFileSync(join(release, "dist", "build.json"), JSON.stringify({ revision: "c".repeat(40), dirty: false }));
    symlinkSync(join("releases", "0.5.15-ab"), join(home, "bin"));
    const env = { OVIS_STATE_DIR: join(scratch, "state"), PORT: "7400" };
    const server = { compiled: true, root: release, execPath: join(release, "ovis-server") };
    const plan = await launchPlan(env, "linux", server);
    if (typeof plan === "string") throw new Error(plan);
    // the update state is the install's, the same for every release the link names
    expect(plan.state_dir).toBe(updateStateDir(join(home, "bin"), 7400, join(scratch, "state")));
    expect(plan.env["OVIS_SOURCE_ROOT"]).toBe(join(home, "bin"));
    expect(plan.release).toEqual({ directory: release, revision: "c".repeat(40) });
    expect(plan.source).toEqual(plan.release);
    expect(plan.argv).toEqual([join(release, "ovis-server"), "serve"]);
    expect(plan.binary).toEqual({ link: join(home, "bin"), releases: join(home, "releases"), name: "ovis-server" });
    // Windows' installed folder is the release itself: no link, so no folders to name
    const windows = await launchPlan(env, "win32", server);
    if (typeof windows === "string") throw new Error(windows);
    expect(windows.binary).toBeUndefined();
  });

  it("names herdr's socket as the named pipe Windows reaches it at", async () => {
    const plan = await launchPlan({ OVIS_SOURCE_ROOT: scratch, OVIS_STATE_DIR: join(scratch, "state"), HERDR_SOCKET: "C:\\Users\\me\\AppData\\Roaming\\herdr\\herdr.sock" }, "win32");
    if (typeof plan === "string") throw new Error(plan);
    expect(plan.herdr).toEndWith("herdr.sock");
    expect(plan.herdr).toStartWith("\\\\.\\pipe\\");
  });

  it("refuses a machine profile's state folder, as the supervisor does, and starts nothing there", async () => {
    const state = join(scratch, "state");
    mkdirSync(state);
    writeFileSync(join(state, MARKER), JSON.stringify({ profile: "machine" }));
    const plan = await launchPlan({ OVIS_SOURCE_ROOT: scratch, OVIS_STATE_DIR: state });
    expect(plan).toContain("is a machine profile's");
  });

  it("asks a server bound to every address at loopback, and an IPv6 one in brackets", () => {
    expect(probeHost("0.0.0.0")).toBe("127.0.0.1");
    expect(probeHost("::")).toBe("[::1]");
    expect(probeHost("fd7a:115c::1")).toBe("[fd7a:115c::1]");
    expect(probeHost("100.64.0.1")).toBe("100.64.0.1");
  });
});

describe("launch-plan restore-runtime", () => {
  const restore = (state: string, id: string) => Bun.spawnSync([process.execPath, join(import.meta.dir, "launch-plan.ts"), "restore-runtime", id], {
    env: { ...process.env, OVIS_STATE_DIR: state, OVIS_SOURCE_ROOT: scratch, PORT: "7401" }, stdout: "pipe", stderr: "pipe",
  }).exitCode;

  it("puts back the runtime from before the switch it names, and nothing for another switch", () => {
    const state = join(scratch, "state");
    mkdirSync(state);
    const file = join(state, runtimeFile(7401));
    writeFileSync(file, JSON.stringify({ runtime: "herdr-core", previous: "herdr", id: "switch-1" }));
    expect(restore(state, "switch-0")).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8")).runtime).toBe("herdr-core");
    expect(restore(state, "switch-1")).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ runtime: "herdr", previous: null });
  });
});

describe("dropOtherReleases", () => {
  it("keeps the release running and the one before it, and removes the others and nothing else", () => {
    const names = ["release-running", "release-before", "release-failed", "release-older", "other"];
    for (const name of names) mkdirSync(join(scratch, name));
    writeFileSync(join(scratch, "current.json"), "{}");
    dropOtherReleases(scratch, [join(scratch, "release-running"), join(scratch, "release-before")]);
    expect(readdirSync(scratch).sort()).toEqual(["current.json", "other", "release-before", "release-running"]);
  });
});

describe("handOver", () => {
  const release = { directory: "/state/release-x", revision: "a".repeat(40), source_revision: "b".repeat(40) };
  const own = process.send;
  afterEach(() => { process.send = own; });

  it("asks the launcher to run the release, and fails with its reason when it refuses", async () => {
    const sent: unknown[] = [];
    process.send = (message: unknown) => { sent.push(message); return true; };
    const handed = handOver(release);
    expect(sent).toEqual([{ type: "activate", release }]);
    process.emit("message", { type: "activate-refused", error: "not a release" }, undefined);
    await expect(handed).rejects.toThrow("The launcher did not start the update: not a release");
  });

  it("fails at once when the launcher is gone", async () => {
    process.send = () => false;
    await expect(handOver(release)).rejects.toThrow("The launcher is gone");
  });
});
