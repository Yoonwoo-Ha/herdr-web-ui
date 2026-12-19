import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectRuntime, runtimeTraces } from "../apps/host/herdr-core/runtime-choice.ts";
import { installerSandbox, ROOT, type Pc } from "./install-sh.test-helpers.ts";

/**
 * Which runtime install.sh and the server pick by themselves on Linux and macOS. They read one set of traces
 * (runtime-choice.ts runtimeTraces): any trace of herdr's TUI or an Ovis that ran as a herdr plugin keeps herdr;
 * otherwise an answering hc is taken, the Herdr app's included. Only the installer installs the pinned one where none
 * answers, and never because of the Herdr app: there it keeps herdr.
 */

const { pc, sh, cleanup } = installerSandbox(
  ["say", "fail", "kill_tree", "bounded", "is_core", "core_dirs", "saved_setting", "usual_hc_dirs", "find_core", "on_path", "herdr_here", "system_apps", "herdr_app_here", "ovis_plugin_here", "hc_pin", "at_least", "pick_runtime"],
  "ovis-install-default-",
  ["BIN_DIR", "MIN_HC_VERSION"],
);
afterAll(cleanup);

const CORE = `[ "$1" = --version ] && echo "hc 0.1.23" || exit 1`;
const STAND_IN = `install_hc() { echo INSTALL_HC; core="$BIN_DIR/herdr-core"; }`;
const found = { bin: "/stand-in/herdr-core", version: "0.1.23" };

type Fixture = (at: Pc) => Record<string, string>;

/** what install.sh picks (" + install" where it installs hc) and what the server picks, on one PC */
async function choices(setup: Fixture, platform: "linux" | "darwin", hc: boolean): Promise<{ installer: string; server: string }> {
  const at = pc(hc ? { "herdr-core": CORE } : {});
  const apps = join(at.home, "system-apps");
  const env = { ...at.env, ...setup(at) };
  const shell = sh(`os=${platform}; platform=${platform}-arm64; system_apps() { echo '${apps}'; }; ${STAND_IN}; pick_runtime; echo "RUNTIME $runtime"`, env).out;
  const installer = `${/RUNTIME (\S+)/.exec(shell)?.[1]}${shell.includes("INSTALL_HC") ? " + install" : ""}`;
  const systemAppDirs = platform === "darwin" ? [apps] : [];
  const traces = runtimeTraces({ env, home: at.home, platform, systemAppDirs });
  const server = (await detectRuntime({ env, home: at.home, platform, systemAppDirs, traces, find: async () => (hc ? found : null) })).runtime;
  return { installer, server };
}

describe("the runtime a Linux or macOS PC gets by itself", () => {
  it("is herdr-core on a PC with nothing of herdr: the installer installs hc where none answers, the server takes one that does", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(await choices(() => ({}), platform, false)).toEqual({ installer: "herdr-core + install", server: "herdr" });
      expect(await choices(() => ({}), platform, true)).toEqual({ installer: "herdr-core", server: "herdr-core" });
    }
  });

  it("is the Herdr app's herdr-core where its hc answers, and herdr where none does: the installer installs no hc for it", async () => {
    const apps: [string, Fixture, "linux" | "darwin"][] = [
      ["the Herdr app", ({ home }) => dir(join(home, ".local", "share", "herdr-app")), "linux"],
      ["the Herdr app in the system folder", ({ home }) => dir(join(home, "system-apps", "Herdr.app")), "darwin"],
    ];
    for (const [name, setup, platform] of apps) {
      expect({ name, ...(await choices(setup, platform, true)) }).toEqual({ name, installer: "herdr-core", server: "herdr-core" });
      expect({ name, ...(await choices(setup, platform, false)) }).toEqual({ name, installer: "herdr", server: "herdr" });
    }
  });

  it("is herdr where an Ovis ran as a herdr plugin, whether or not hc answers", async () => {
    const markers: [string, Fixture, "linux" | "darwin"][] = [
      ["the compiled plugin", ({ home }) => dir(join(home, ".local", "share", "ovis", "plugin")), "linux"],
      ["a source plugin's state in herdr", ({ home }) => dir(join(home, ".local", "state", "herdr", "plugins", "devswha.ovis")), "darwin"],
      ["the plugin under its old id", ({ home }) => ({ ...dir(join(home, "st", "herdr", "plugins", "devswha.herdr-web-ui")), XDG_STATE_HOME: join(home, "st") }), "linux"],
    ];
    for (const [name, setup, platform] of markers) {
      for (const hc of [false, true]) {
        expect({ name, hc, ...(await choices(setup, platform, hc)) }).toEqual({ name, hc, installer: "herdr", server: "herdr" });
      }
    }
  });

  it("is herdr wherever herdr's TUI left a trace, even where hc answers", async () => {
    const traces: Fixture[] = [
      ({ home }) => touch(join(home, ".local", "bin", "herdr")),
      ({ bin }) => touch(join(bin, "herdr"), 0o644),
      ({ home }) => touch(join(home, ".config", "herdr", "config.toml")),
      ({ home }) => touch(join(home, ".config", "herdr", "sessions", "work", "herdr.sock")),
      ({ home }) => ({ ...touch(join(home, "run", "h.sock")), HERDR_SOCKET_PATH: join(home, "run", "h.sock") }),
    ];
    for (const [index, trace] of traces.entries()) {
      expect({ index, ...(await choices(trace, "linux", true)) }).toEqual({ index, installer: "herdr", server: "herdr" });
    }
  });
});

describe("herdr_here, herdr_app_here and ovis_plugin_here", () => {
  it("read the traces runtimeTraces reads, a file's existence being the trace, on the same fixtures", () => {
    const setups: Fixture[] = [
      () => ({}),
      ({ home }) => touch(join(home, ".local", "bin", "herdr")),
      ({ bin }) => touch(join(bin, "herdr"), 0o755),
      ({ bin }) => touch(join(bin, "herdr"), 0o644),
      ({ home }) => ({ ...touch(join(home, "other", "herdr"), 0o644), PATH: `${join(home, "other")}:/usr/bin:/bin` }),
      ({ home }) => touch(join(home, ".config", "herdr", "config.toml")),
      ({ home }) => touch(join(home, ".config", "herdr", "herdr.sock")),
      ({ home }) => touch(join(home, ".config", "herdr", "sessions", "work", "herdr.sock")),
      ({ home }) => ({ ...touch(join(home, "xdg", "herdr", "sessions", "q", "herdr.sock")), XDG_CONFIG_HOME: join(home, "xdg") }),
      ({ home }) => ({ HERDR_SOCKET: join(home, "gone.sock") }),
      ({ home }) => ({ ...touch(join(home, "run", "h.sock")), HERDR_SOCKET: join(home, "run", "h.sock") }),
      ({ home }) => ({ ...touch(join(home, "run", "p.sock")), HERDR_SOCKET_PATH: join(home, "run", "p.sock") }),
      ({ home }) => ({ HERDR_SOCKET_PATH: join(home, "gone.sock") }),
      ({ home }) => ({ ...touch(join(home, "etc", "herdr.toml")), HERDR_CONFIG_PATH: join(home, "etc", "herdr.toml") }),
      ({ home }) => ({ ...touch(join(home, "opt", "herdr"), 0o644), OVIS_HERDR_BIN: join(home, "opt", "herdr") }),
      ({ bin }) => ({ ...touch(join(bin, "my-herdr"), 0o644), OVIS_HERDR_BIN: "my-herdr" }),
      ({ home }) => ({ OVIS_HERDR_BIN: join(home, "gone") }),
      ({ home }) => dir(join(home, ".local", "share", "herdr-app")),
      ({ home }) => dir(join(home, "Applications", "Herdr.app")),
      ({ home }) => dir(join(home, "system-apps", "Herdr.app")),
      ({ home }) => dir(join(home, ".config", "herdr-app")),
      ({ home }) => ({ ...dir(join(home, "xdg", "herdr-app")), XDG_CONFIG_HOME: join(home, "xdg") }),
      ({ home }) => dir(join(home, ".local", "share", "ovis", "plugin")),
      ({ home }) => dir(join(home, ".local", "state", "herdr", "plugins", "devswha.ovis")),
      ({ home }) => ({ ...dir(join(home, "st", "herdr", "plugins", "devswha.herdr-web-ui")), XDG_STATE_HOME: join(home, "st") }),
    ];
    for (const [setupIndex, setup] of setups.entries()) {
      for (const platform of ["linux", "darwin"] as const) {
        const at = pc();
        const apps = join(at.home, "system-apps");
        const env = { ...at.env, ...setup(at) };
        // the server looks in the system folder on macOS only (/Applications), as herdr_app_here does
        const server = runtimeTraces({ env, home: at.home, platform, systemAppDirs: platform === "darwin" ? [apps] : [] });
        const shell = sh(`os=${platform}; system_apps() { echo '${apps}'; }; herdr_here && echo TUI; herdr_app_here && echo APP; ovis_plugin_here && echo PLUGIN; echo DONE`, env).out;
        expect({ setupIndex, platform, tui: shell.includes("TUI\n"), app: shell.includes("APP\n"), plugin: shell.includes("PLUGIN\n") })
          .toEqual({ setupIndex, platform, tui: server.tuiInstalled || server.tuiRunning, app: server.appInstalled, plugin: server.pluginInstalled });
      }
    }
  });
});

describe("install.sh on a Mac whose shell runs under Rosetta", () => {
  it("asks for the native arm64 herdr-core, as for the Ovis payload, before it picks the runtime", () => {
    // uname says x86_64 (a translated shell) while the Mac is Apple silicon; the download is refused, which ends the run
    const at = pc({
      uname: `case "$1" in -m) echo x86_64 ;; *) echo Darwin ;; esac`,
      sysctl: `[ "$2" = hw.optional.arm64 ] && echo 1 || exit 1`,
      curl: `for a in "$@"; do case "$a" in https://*) echo "$a" >>"$HOME/fetched" ;; esac; done; exit 22`,
    });
    const run = Bun.spawnSync(["/bin/sh", join(ROOT, "install.sh"), "--no-service"], { env: { ...at.env, OVIS_FROM_SOURCE: "1", OVIS_NO_OPEN: "1" }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    const said = run.stdout.toString() + run.stderr.toString();
    expect(run.exitCode, said).toBe(1);
    expect(said).toContain("could not download herdr-core");
    expect(readFileSync(join(at.home, "fetched"), "utf8")).toContain("/herdr-core-macos-aarch64.tar.gz\n");
  });
});

function touch(path: string, mode = 0o644): Record<string, string> {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "", { mode });
  return {};
}

function dir(path: string): Record<string, string> {
  mkdirSync(path, { recursive: true });
  return {};
}
