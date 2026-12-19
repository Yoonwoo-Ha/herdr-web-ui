import { afterEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrCoreFacts } from "../../../packages/protocol/machines.ts";
import { chooseRuntime, detectRuntime, runtimeLock, runtimeService, runtimeTraces } from "./runtime-choice.ts";
import { readSavedRuntime, restoreRuntime, saveRuntime } from "./runtime-file.ts";

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
});

/** a home and a state folder of their own, and an environment that points nothing at the developer's */
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "ovis-runtime-choice-"));
  cleanup = () => rmSync(root, { recursive: true, force: true });
  const home = join(root, "home");
  const state = join(root, "state");
  mkdirSync(home, { recursive: true });
  const env: Record<string, string> = { HOME: home, PATH: join(root, "empty"), XDG_CONFIG_HOME: join(home, ".config"), XDG_RUNTIME_DIR: join(root, "run"), HC_SESSION: "test" };
  const touch = (path: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, ""); };
  return { root, home, state, env, touch };
}

const core = { bin: "/stand-in/herdr-core", version: "0.1.23" };

it("reads the PC's traces from files alone", () => {
  const { home, env, touch, root } = scratch();
  expect(runtimeTraces({ env, home, platform: "darwin", systemAppDirs: [join(root, "Applications")] })).toEqual({ tuiInstalled: false, tuiRunning: false, appInstalled: false, pluginInstalled: false });
  mkdirSync(join(root, "Applications", "Herdr.app"), { recursive: true });
  expect(runtimeTraces({ env, home, platform: "darwin", systemAppDirs: [join(root, "Applications")] }).appInstalled).toBe(true);
  rmSync(join(root, "Applications"), { recursive: true });
  touch(join(home, ".config", "herdr", "herdr.sock"));
  expect(runtimeTraces({ env: { ...env, HERDR_SOCKET: join(root, "gone.sock") }, home, platform: "linux" }).tuiRunning).toBe(true);
  rmSync(join(home, ".config", "herdr", "herdr.sock"));
  touch(join(home, ".config", "herdr", "config.toml"));
  touch(join(home, ".config", "herdr", "herdr.sock"));
  mkdirSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  mkdirSync(join(home, ".local", "state", "herdr", "plugins", "devswha.ovis"), { recursive: true });
  expect(runtimeTraces({ env, home, platform: "linux" })).toEqual({ tuiInstalled: true, tuiRunning: true, appInstalled: true, pluginInstalled: true });
});

it("reads herdr's traces where herdr keeps them on Windows", () => {
  const { home, env, touch, root } = scratch();
  const appData = join(root, "Roaming");
  const localAppData = join(root, "Local");
  const windows = { ...env, XDG_CONFIG_HOME: "", APPDATA: appData, LOCALAPPDATA: localAppData };
  expect(runtimeTraces({ env: windows, home, platform: "win32" })).toMatchObject({ tuiInstalled: false, tuiRunning: false });
  // herdr's installer puts herdr.exe in %LOCALAPPDATA%\Programs\Herdr\bin, which a service's PATH may not hold
  touch(join(localAppData, "Programs", "Herdr", "bin", "herdr.exe"));
  expect(runtimeTraces({ env: windows, home, platform: "win32" }).tuiInstalled).toBe(true);
  rmSync(join(localAppData, "Programs"), { recursive: true });
  // its config and its socket are in %APPDATA%\herdr
  touch(join(appData, "herdr", "config.toml"));
  touch(join(appData, "herdr", "herdr.sock"));
  expect(runtimeTraces({ env: windows, home, platform: "win32" })).toMatchObject({ tuiInstalled: true, tuiRunning: true });
  // the server asks %APPDATA%\herdr\herdr.sock (herdrSocketPath) even where XDG_CONFIG_HOME is set
  rmSync(join(appData, "herdr", "config.toml"));
  expect(runtimeTraces({ env: { ...windows, XDG_CONFIG_HOME: join(root, "xdg") }, home, platform: "win32" })).toMatchObject({ tuiInstalled: false, tuiRunning: true });
});

it("finds a herdr.exe on the Windows Path, whose key Windows spells Path", () => {
  const { home, env, touch, root } = scratch();
  const { PATH: _unused, ...rest } = env;
  const windows = { ...rest, XDG_CONFIG_HOME: "", APPDATA: join(root, "Roaming"), LOCALAPPDATA: join(root, "Local") };
  touch(join(root, "tools", "herdr.exe"));
  expect(runtimeTraces({ env: { ...windows, Path: `${join(root, "empty")};${join(root, "tools")}` }, home, platform: "win32" }).tuiInstalled).toBe(true);
});

it("keeps herdr wherever herdr's TUI left a trace, without looking for hc", async () => {
  const { home, state, env, touch, root } = scratch();
  let looked = 0;
  const find = async () => { looked += 1; return core; };
  for (const trace of [join(home, ".config", "herdr", "config.toml"), join(home, ".local", "bin", "herdr"), join(home, ".config", "herdr", "herdr.sock")]) {
    touch(trace);
    expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "detected" });
    rmSync(trace);
  }
  touch(join(root, "opt", "herdr"));
  expect(await chooseRuntime({ stateDir: state, port: 7, env: { ...env, OVIS_HERDR_BIN: join(root, "opt", "herdr") }, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "detected" });
  touch(join(root, "etc", "herdr.toml"));
  expect(await chooseRuntime({ stateDir: state, port: 7, env: { ...env, HERDR_CONFIG_PATH: join(root, "etc", "herdr.toml") }, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "detected" });
  touch(join(root, "bin", "custom-herdr"));
  chmodSync(join(root, "bin", "custom-herdr"), 0o755);
  expect(await chooseRuntime({ stateDir: state, port: 7, env: { ...env, PATH: join(root, "bin"), OVIS_HERDR_BIN: "custom-herdr" }, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "detected" });
  expect(looked).toBe(0);
});

it("chooses herdr-core on a Linux or macOS PC with no trace of herdr's TUI where an hc answers, and herdr where none does", async () => {
  const { home, state, env, touch, root } = scratch();
  const find = async () => core;
  for (const platform of ["linux", "darwin"] as const) {
    expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform, systemAppDirs: [], find })).toMatchObject({ runtime: "herdr-core", source: "detected" });
    expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform, systemAppDirs: [], find: async () => null })).toMatchObject({ runtime: "herdr", source: "detected" });
  }
  // the Herdr app (macOS's system folder too) runs herdr-core: its core where an hc answers, herdr where none does;
  // an Ovis that ran as a herdr plugin was a herdr TUI user's and keeps herdr whether or not hc answers
  const apps = join(root, "Applications");
  const markers: [string, NodeJS.Platform, "herdr" | "herdr-core"][] = [[join(home, ".local", "share", "herdr-app"), "linux", "herdr-core"],
    [join(apps, "Herdr.app"), "darwin", "herdr-core"], [join(home, ".local", "share", "ovis", "plugin"), "linux", "herdr"],
    [join(home, ".local", "state", "herdr", "plugins", "devswha.herdr-web-ui"), "darwin", "herdr"]];
  for (const [marker, platform, withHc] of markers) {
    mkdirSync(marker, { recursive: true });
    for (const [answer, runtime] of [[core, withHc], [null, "herdr"]] as const) {
      expect({ marker, answer: answer !== null, ...(await chooseRuntime({ stateDir: state, port: 7, env, home, platform, systemAppDirs: [apps], find: async () => answer })) })
        .toMatchObject({ marker, answer: answer !== null, runtime, source: "detected" });
    }
    rmSync(marker, { recursive: true });
  }
  touch(join(root, "run", "herdr-core", "test.sock"));
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr-core", source: "detected" });
});

it("never chooses herdr-core by itself on Windows or where it is not served", async () => {
  const { home, state, env } = scratch();
  mkdirSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  mkdirSync(join(home, "AppData", "Local", "Programs", "herdr-app"), { recursive: true });
  for (const platform of ["win32", "freebsd"] as const) {
    expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform, find: async () => core })).toMatchObject({ runtime: "herdr", source: "detected" });
  }
  saveRuntime(state, 7, { runtime: "herdr-core", previous: null });
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "freebsd", find: async () => core })).toMatchObject({ runtime: "herdr", source: "detected" });
});

it("serves on Windows the runtime chosen in Settings", async () => {
  const { home, state, env } = scratch();
  const find = async () => core;
  for (const runtime of ["herdr-core", "herdr"] as const) {
    saveRuntime(state, 7, { runtime, previous: null });
    expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "win32", find })).toMatchObject({ runtime, source: "saved" });
  }
});

it("takes OVIS_RUNTIME first, then the choice saved in Settings, then the PC's facts", async () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  const find = async () => core;
  saveRuntime(state, 7, { runtime: "herdr-core", previous: "herdr" });
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr-core", source: "saved" });
  expect(await chooseRuntime({ stateDir: state, port: 7, env: { ...env, OVIS_RUNTIME: "herdr" }, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "env" });
  await expect(chooseRuntime({ stateDir: state, port: 7, env: { ...env, OVIS_RUNTIME: "tmux" }, home, platform: "linux", find })).rejects.toThrow(/OVIS_RUNTIME=tmux/);
  writeFileSync(join(state, "runtime-7.json"), "{ not json");
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "detected" });
});

it("keeps a PC an install set up on herdr-core there after herdr's TUI appears, unlocked, until Settings switches it", async () => {
  const { home, state, env, touch } = scratch();
  const find = async () => core;
  // what install.sh saves on a fresh PC it set up on herdr-core: Settings' own choice, which every server reads
  saveRuntime(state, 7, { runtime: "herdr-core", previous: null });
  touch(join(home, ".config", "herdr", "config.toml"));
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr-core", source: "saved" });
  expect(runtimeLock({ ...env, OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1" }, "linux", undefined, true)).toBeNull();
  saveRuntime(state, 7, { runtime: "herdr", previous: "herdr-core" });
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "saved" });
});

it("saves OVIS_FIRST_RUNTIME as Settings' choice where none is saved, once, and serves it over the PC's traces", async () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  const first = { ...env, OVIS_FIRST_RUNTIME: "herdr-core" };
  const find = async () => core;
  expect(await chooseRuntime({ stateDir: state, port: 7, env: first, home, platform: "linux", find })).toMatchObject({ runtime: "herdr-core", source: "saved" });
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr-core", previous: null });
  // a later start with the variable still set changes nothing
  const file = join(state, "runtime-7.json");
  const before = statSync(file);
  expect(await chooseRuntime({ stateDir: state, port: 7, env: first, home, platform: "linux", find })).toMatchObject({ runtime: "herdr-core", source: "saved" });
  expect(statSync(file).mtimeMs).toBe(before.mtimeMs);
  expect(statSync(file).ino).toBe(before.ino);
});

it("leaves a saved choice, OVIS_RUNTIME and an OS that does not serve herdr-core as they are, whatever OVIS_FIRST_RUNTIME says", async () => {
  const { home, state, env } = scratch();
  const first = { ...env, OVIS_FIRST_RUNTIME: "herdr-core" };
  const find = async () => core;
  saveRuntime(state, 7, { runtime: "herdr", previous: "herdr-core" });
  expect(await chooseRuntime({ stateDir: state, port: 7, env: first, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "saved" });
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr", previous: "herdr-core" });
  expect(await chooseRuntime({ stateDir: state, port: 8, env: { ...first, OVIS_RUNTIME: "herdr" }, home, platform: "linux", find })).toMatchObject({ runtime: "herdr", source: "env" });
  expect(readSavedRuntime(state, 8)).toBeNull();
  expect(await chooseRuntime({ stateDir: state, port: 9, env: first, home, platform: "freebsd", find })).toMatchObject({ runtime: "herdr" });
  expect(readSavedRuntime(state, 9)).toBeNull();
});

it("takes no runtime from a setting the installer could write, on Windows or elsewhere", async () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  const start = { ...env, OVIS_DEFAULT_RUNTIME: "herdr-core" };
  for (const platform of ["linux", "win32"] as const) {
    expect(await chooseRuntime({ stateDir: state, port: 7, env: start, home, platform, find: async () => core })).toMatchObject({ runtime: "herdr", source: "detected" });
  }
});

it("keeps each port's choice to itself, and a failed switch from the PC's facts goes back to the facts", async () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  saveRuntime(state, 7, { runtime: "herdr-core", previous: "herdr", id: "mine", previous_detected: true });
  expect(await chooseRuntime({ stateDir: state, port: 8, env, home, platform: "linux", find: async () => core })).toMatchObject({ runtime: "herdr", source: "detected" });
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find: async () => core })).toMatchObject({ runtime: "herdr-core", source: "saved" });
  expect(restoreRuntime(state, 7, "mine")).toBe(true);
  expect(readSavedRuntime(state, 7)).toBeNull();
  expect(await chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find: async () => core })).toMatchObject({ runtime: "herdr", source: "detected" });
});

it("tells Settings the runtime the PC's facts pick by themselves, whatever the saved choice serves", async () => {
  const { home, state, env, touch } = scratch();
  const facts = async (start: Record<string, string>, platform: NodeJS.Platform = "linux") => {
    const choice = await chooseRuntime({ stateDir: state, port: 7, env: start, home, platform, find: async () => core });
    // as the server does: a saved choice reads the PC's facts after start
    const detected = await choice.detected;
    const service = runtimeService({ stateDir: state, port: 7, serving: choice.runtime, source: choice.source, detected, env: start, core: () => ({ version: core.version, session: "test", running: false }), restart: () => {}, platform, managed: true, systemAppDirs: [] });
    return service.facts();
  };
  // nothing of herdr or the Herdr app on the PC, and an hc that answers
  expect(await facts(env)).toMatchObject({ serving: "herdr-core", source: "detected", default_runtime: "herdr-core" });
  // herdr chosen in Settings: herdr-core stays the default
  saveRuntime(state, 7, { runtime: "herdr", previous: null });
  expect(await facts(env)).toMatchObject({ serving: "herdr", source: "saved", default_runtime: "herdr-core" });
  // an Ovis that ran as a herdr plugin: herdr is the default
  mkdirSync(join(home, ".local", "share", "ovis", "plugin"), { recursive: true });
  expect(await facts(env)).toMatchObject({ serving: "herdr", source: "saved", default_runtime: "herdr" });
  rmSync(join(home, ".local", "share", "ovis", "plugin"), { recursive: true });
  // the Herdr app and its answering hc: herdr-core is the default
  mkdirSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  expect(await facts(env)).toMatchObject({ serving: "herdr", source: "saved", default_runtime: "herdr-core" });
  rmSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  // Windows keeps herdr by itself
  expect(await facts(env, "win32")).toMatchObject({ source: "saved", default_runtime: "herdr" });
  // herdr's TUI left a trace: herdr, though herdr-core is chosen in Settings
  touch(join(home, ".config", "herdr", "config.toml"));
  saveRuntime(state, 7, { runtime: "herdr-core", previous: "herdr" });
  expect(await facts(env)).toMatchObject({ serving: "herdr-core", source: "saved", default_runtime: "herdr" });
});

it("starts on the saved choice without waiting for hc, and names the default only once the PC's facts are read after start", async () => {
  const { home, state, env } = scratch();
  // nothing of herdr: the facts ask hc --version, which answers only when the test lets it
  saveRuntime(state, 7, { runtime: "herdr", previous: null });
  let answer: (found: typeof core) => void = () => {};
  const hcAnswers = new Promise<typeof core>((resolve) => { answer = resolve; });
  let probed: (marker: "probed hc") => void = () => {};
  const probe = new Promise<"probed hc">((resolve) => { probed = resolve; });
  const find = () => { probed("probed hc"); return hcAnswers; };
  const choice = await Promise.race([chooseRuntime({ stateDir: state, port: 7, env, home, platform: "linux", find }), probe]);
  expect(choice).toMatchObject({ runtime: "herdr", source: "saved" });
  const detection = detectRuntime({ env, home, platform: "linux", find, traces: runtimeTraces({ env, home, platform: "linux" }) }).then((found) => found.runtime);
  const service = runtimeService({ stateDir: state, port: 7, serving: "herdr", source: "saved", detected: detection, env, core: () => ({ version: core.version, session: "test", running: false }), restart: () => {}, platform: "linux", managed: true, systemAppDirs: [] });
  service.up?.();
  expect(service.facts()).toMatchObject({ serving: "herdr", source: "saved" });
  expect(service.facts().default_runtime).toBeUndefined();
  answer(core);
  await detection;
  expect(service.facts()).toMatchObject({ serving: "herdr", source: "saved", default_runtime: "herdr-core" });
});

it("judges the default from the PC as it was before this start, not by the socket the start made", async () => {
  const { home, env, touch, root } = scratch();
  const before = runtimeTraces({ env, home, platform: "linux" });
  // the saved herdr-core's start points HERDR_SOCKET at its own adapter, which then exists
  const started = { ...env, HERDR_SOCKET: join(root, "run", "adapter.sock") };
  touch(started.HERDR_SOCKET);
  expect(runtimeTraces({ env: started, home, platform: "linux" }).tuiRunning).toBe(true);
  expect(await detectRuntime({ env: started, home, platform: "linux", find: async () => core, traces: before })).toMatchObject({ runtime: "herdr-core" });
});

it("takes as the default the runtime OVIS_RUNTIME names, which that server never leaves", async () => {
  const { home, state, env, touch } = scratch();
  const facts = async (runtime: "herdr" | "herdr-core") => {
    const start = { ...env, OVIS_RUNTIME: runtime };
    const choice = await chooseRuntime({ stateDir: state, port: 7, env: start, home, platform: "linux", find: async () => core });
    const detected = await choice.detected;
    return runtimeService({ stateDir: state, port: 7, serving: choice.runtime, source: choice.source, detected, env: start, core: () => ({ version: core.version, session: "test", running: false }), restart: () => {}, platform: "linux", managed: true, systemAppDirs: [] }).facts();
  };
  // the desktop app's herdr-core on a PC where herdr's TUI left a trace
  touch(join(home, ".config", "herdr", "config.toml"));
  expect(await facts("herdr-core")).toMatchObject({ serving: "herdr-core", source: "env", default_runtime: "herdr-core" });
  // herdr named on a PC whose facts pick herdr-core
  rmSync(join(home, ".config", "herdr", "config.toml"));
  mkdirSync(join(home, ".local", "share", "herdr-app"), { recursive: true });
  expect(await facts("herdr")).toMatchObject({ serving: "herdr", source: "env", default_runtime: "herdr" });
});

it("takes a launcher that does not say it restarts on a switch for no launcher", () => {
  expect(runtimeLock({ OVIS_MANAGED: "1" }, "linux", undefined, true)).toBe("unmanaged");
  expect(runtimeLock({ OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1" }, "linux", undefined, true)).toBeNull();
  expect(runtimeLock({ OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1" }, "linux", undefined, false)).toBe("unmanaged");
});

it("locks the switch when OVIS_RUNTIME decides, the server has no launcher, or herdr-core is not served on the OS", () => {
  expect(runtimeLock({ OVIS_RUNTIME: "herdr-core" }, "linux", true)).toBe("env");
  expect(runtimeLock({}, "linux", false)).toBe("unmanaged");
  expect(runtimeLock({}, "freebsd", true)).toBe("platform");
  expect(runtimeLock({}, "darwin", true)).toBeNull();
  expect(runtimeLock({}, "win32", true)).toBeNull();
});

it("locks the switch in the desktop app, which always serves its own herdr-core, whatever OVIS_RUNTIME it was started with", () => {
  for (const runtime of [undefined, "herdr", "herdr-core"]) {
    expect(runtimeLock({ OVIS_DESKTOP_APP: "1", ...(runtime ? { OVIS_RUNTIME: runtime } : {}) }, "linux", true)).toBe("desktop");
  }
});

it("switches only to a runtime the PC has, saves it with the one it replaces, and asks for one restart", () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  const restarts: string[] = [];
  let coreFacts: HerdrCoreFacts | undefined = { version: null, session: "test", running: false };
  const service = runtimeService({ stateDir: state, port: 7, serving: "herdr", source: "detected", detected: "herdr", env, core: () => coreFacts, restart: (id) => { restarts.push(id); }, platform: "linux", managed: true, systemAppDirs: [] });
  expect(service.facts()).toMatchObject({ serving: "herdr", switch_to: null, locked: null, tui: { installed: true, running: false } });
  expect(service.request("herdr-core")).toMatchObject({ ok: false, status: 409, code: "runtime_unavailable" });
  expect(service.request("tmux")).toMatchObject({ ok: false, status: 400 });
  coreFacts = { version: "0.1.22", session: "test", running: true };
  expect(service.facts().switch_to).toBeNull();
  expect(service.request("herdr-core")).toMatchObject({ ok: false, status: 409, code: "runtime_unavailable", message: expect.stringContaining("0.1.23") });
  expect(restarts).toEqual([]);
  coreFacts = { version: "0.1.23", session: "test", running: false };
  expect(service.facts().switch_to).toBe("herdr-core");
  expect(service.request("herdr")).toMatchObject({ ok: false, code: "runtime_unavailable" });
  expect(readSavedRuntime(state, 7)).toBeNull();
  expect(restarts).toEqual([]);
  expect(service.switching?.()).toBe(false);
  expect(service.request("herdr-core")).toEqual({ ok: true });
  expect(restarts).toHaveLength(1);
  expect(service.switching?.()).toBe(true);
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr-core", previous: "herdr", id: restarts[0], previous_detected: true });
  expect(service.request("herdr-core")).toMatchObject({ ok: false, code: "runtime_switching" });
  expect(restarts).toHaveLength(1);
});

it("refuses a switch, and saves nothing, where something else decides the runtime", () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  const core = () => ({ version: "0.1.23", session: "test", running: true });
  for (const [options, lock] of [[{ env: { ...env, OVIS_RUNTIME: "herdr" }, managed: true }, "env"], [{ env, managed: false }, "unmanaged"]] as const) {
    const service = runtimeService({ stateDir: state, port: 7, serving: "herdr", source: "detected", detected: "herdr", core, restart: () => { throw new Error("no restart"); }, platform: "linux", ...options });
    expect(service.facts()).toMatchObject({ switch_to: null, locked: lock });
    expect(service.request("herdr-core")).toMatchObject({ ok: false, status: 409, code: "runtime_locked" });
  }
  expect(readSavedRuntime(state, 7)).toBeNull();
});

it("saves no switch over a start the launcher has not taken yet, which it may still roll back", () => {
  const { home, state, env, touch } = scratch();
  touch(join(home, ".config", "herdr", "config.toml"));
  let accepted = false;
  const restarts: string[] = [];
  const service = runtimeService({ stateDir: state, port: 7, serving: "herdr", source: "detected", detected: "herdr", env, core: () => ({ version: "0.1.23", session: "test", running: true }), restart: (id) => { restarts.push(id); }, platform: "linux", managed: true, systemAppDirs: [], accepted: () => accepted });
  expect(service.request("herdr-core")).toMatchObject({ ok: false, status: 409, code: "runtime_switching" });
  expect(readSavedRuntime(state, 7)).toBeNull();
  expect(restarts).toEqual([]);
  accepted = true;
  expect(service.request("herdr-core")).toEqual({ ok: true });
  expect(restarts).toHaveLength(1);
});

it("puts back only the choice the failed switch saved, never a later one", () => {
  const { state } = scratch();
  saveRuntime(state, 7, { runtime: "herdr-core", previous: "herdr", id: "first" });
  saveRuntime(state, 7, { runtime: "herdr", previous: "herdr-core", id: "second" });
  expect(restoreRuntime(state, 7, "first")).toBe(false);
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr", previous: "herdr-core", id: "second" });
  expect(restoreRuntime(state, 7, "second")).toBe(true);
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr-core", previous: null });
  expect(restoreRuntime(state, 7, "second")).toBe(false);
  expect(JSON.parse(readFileSync(join(state, "runtime-7.json"), "utf8"))).toEqual({ runtime: "herdr-core", previous: null });
});

it.skipIf(process.platform === "win32")("writes the choice through nothing placed beside it beforehand", () => {
  const { state, root } = scratch();
  mkdirSync(state, { recursive: true });
  const target = join(root, "victim");
  writeFileSync(target, "kept");
  // every name a predictable temporary file could take is a link to the victim
  for (const pid of [process.pid, 1, 2]) symlinkSync(target, join(state, `runtime-7.json.${pid}.tmp`));
  saveRuntime(state, 7, { runtime: "herdr-core", previous: "herdr" });
  expect(readFileSync(target, "utf8")).toBe("kept");
  expect(readSavedRuntime(state, 7)).toEqual({ runtime: "herdr-core", previous: "herdr" });
});
