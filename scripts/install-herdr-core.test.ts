import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findHc, usualHcDirs } from "../apps/host/herdr-core/discovery.ts";
import { fn, installerSandbox, ROOT } from "./install-sh.test-helpers.ts";

/**
 * install.sh on a PC with herdr-core (hc) and no herdr: which runtime it picks, the settings file it
 * writes and the user service it registers, in install-sh.test-helpers.ts's sandbox with stand-in hc,
 * systemctl, loginctl and launchctl. A PC with neither herdr nor herdr-core is
 * install-runtime-default.test.ts's.
 */

const { pc, sh, cleanup } = installerSandbox(["say", "fail", "kill_tree", "bounded", "is_core", "core_dirs", "saved_setting", "usual_hc_dirs", "find_core", "on_path", "herdr_here", "system_apps", "herdr_app_here", "ovis_plugin_here", "hc_pin", "pick_runtime", "at_least", "reads_first_runtime", "core_settings", "core_first_start", "xml_text", "unit_text", "core_service", "export_core_settings", "install_core", "install_core_binary", "path_advice"], "ovis-install-core-", ["BIN_DIR", "FIRST_RUNTIME_SINCE", "MIN_HC_VERSION"]);
afterAll(cleanup);

const CORE = `[ "$1" = --version ] && echo "hc 0.1.23" || { echo "ran $*" >> "$(dirname "$0")/ran"; exit 1; }`;

describe("find_core", () => {
  it("takes an answering hc from the second PATH folder behind an unrelated hc, as the server's findHc does", async () => {
    const { home, env } = pc();
    const [first, second] = [join(home, "first"), join(home, "second")];
    mkdirSync(first);
    mkdirSync(second);
    writeFileSync(join(first, "hc"), "#!/bin/sh\necho herbstclient 0.9\n", { mode: 0o755 });
    writeFileSync(join(second, "hc"), `#!/bin/sh\n${CORE}\n`, { mode: 0o755 });
    const path = { ...env, PATH: `${first}:${second}:${env["PATH"]}` };
    expect(sh(`find_core && echo "CORE $core"`, path).out).toContain(`CORE ${second}/hc`);
    expect((await findHc({ env: path, home, platform: process.platform, usualDirs: [], loginShellPath: async () => null }))?.bin).toBe(join(second, "hc"));
  });

  it("counts only a full `hc X.Y.Z`, as the server's hcVersion does", () => {
    expect(sh(`find_core || echo NONE`, pc({ hc: `echo "hc 1.2"` }).env).out).toContain("NONE");
    const pre = pc({ hc: `echo "hc 0.1.24-beta.1 (abc)"` });
    expect(sh(`find_core && echo "CORE $core"`, pre.env).out).toContain(`CORE ${pre.bin}/hc`);
  });

  it("looks in the server's usual folders, NixOS's system profile among them", () => {
    const { home, env } = pc();
    expect(sh(`${fn("usual_hc_dirs")}\nusual_hc_dirs`, env).out.trimEnd().split("\n")).toEqual(usualHcDirs(home, "linux", env));
  });

  it("takes herdr-core that answers `hc <version>`, asking it only --version", () => {
    const { bin, env } = pc({ "herdr-core": CORE });
    const result = sh(`find_core && echo "CORE $core"`, env);
    expect(result.out).toContain(`CORE ${bin}/herdr-core`);
    expect(existsSync(join(bin, "ran"))).toBe(false);
  });

  it("passes over an hc that is another program, and one that hangs, within its bound", () => {
    const other = pc({ hc: `echo "hc 3.2 window manager client" >&2; echo "herbstclient 0.9"` });
    expect(sh(`find_core || echo NONE`, other.env).out).toContain("NONE");
    const hung = pc({ hc: `echo $$ > "$(dirname "$0")/pid"; exec sleep 60` });
    const trace = join(hung.home, "trace");
    const result = sh(`exec 2>"${trace}"; set -x; find_core || echo NONE`, hung.env, 15_000);
    // an overrun says where the shell stood and what became of the hung probe (a T in its stat: stopped, not killed)
    const probe = () => {
      if (!existsSync(join(hung.bin, "pid"))) return "the probe never started";
      const pid = readFileSync(join(hung.bin, "pid"), "utf8").trim();
      return `the probe ${pid}: ${Bun.spawnSync(["ps", "-o", "pid=,ppid=,stat=,command=", "-p", pid]).stdout.toString().trim() || "gone"}`;
    };
    const overrun = result.out.includes("NONE") && result.ms < 15_000 ? "" : [
      `after ${Math.round(result.ms)} ms, the trace ends:`, ...readFileSync(trace, "utf8").trimEnd().split("\n").slice(-12), probe(),
    ].join("\n");
    expect(result.out, overrun).toContain("NONE");
    expect(result.ms, overrun).toBeLessThan(15_000);
  }, 20_000);

  it("takes hc when there is no herdr-core", () => {
    const { bin, env } = pc({ hc: CORE });
    expect(sh(`find_core && echo "CORE $core"`, env).out).toContain(`CORE ${bin}/hc`);
  });

  it("takes the hc an earlier run saved when the PATH has none, and passes over a saved one that is gone", () => {
    const { home, env } = pc();
    const own = join(home, "own-hc");
    writeFileSync(own, `#!/bin/sh\n${CORE}\n`, { mode: 0o755 });
    mkdirSync(join(home, ".config", "ovis"), { recursive: true });
    writeFileSync(join(home, ".config", "ovis", "env"), `OVIS_RUNTIME=herdr-core\nOVIS_HC_BIN="${own}"\n`);
    expect(sh(`find_core && echo "CORE $core"`, env).out).toContain(`CORE ${own}`);
    writeFileSync(join(home, ".config", "ovis", "env"), `OVIS_HC_BIN=${join(home, "gone")}\n`);
    expect(sh(`find_core || echo NONE`, env).out).toContain("NONE");
  });

  it("passes over one that says `hc <version>` but fails", () => {
    expect(sh(`find_core || echo NONE`, pc({ hc: `echo "hc 0.1.17"; exit 1` }).env).out).toContain("NONE");
  });

  it("takes OVIS_HC_BIN first, and looks where cargo puts it when the PATH has none", () => {
    const { home, env } = pc({ hc: CORE });
    const own = join(home, "own-hc");
    writeFileSync(own, `#!/bin/sh\n${CORE}\n`, { mode: 0o755 });
    expect(sh(`find_core && echo "CORE $core"`, { ...env, OVIS_HC_BIN: own }).out).toContain(`CORE ${own}`);
    const cargo = pc();
    mkdirSync(join(cargo.home, ".cargo", "bin"), { recursive: true });
    writeFileSync(join(cargo.home, ".cargo", "bin", "herdr-core"), `#!/bin/sh\n${CORE}\n`, { mode: 0o755 });
    expect(sh(`find_core && echo "CORE $core"`, cargo.env).out).toContain(`CORE ${cargo.home}/.cargo/bin/herdr-core`);
  });
});

describe("pick_runtime", () => {
  const pick = (env: Record<string, string>) => sh(`pick_runtime; echo "RUNTIME $runtime"`, env);
  it("leaves an old hc alone without installing or switching runtimes", () => {
    for (const version of ["0.1.17", "0.1.22", "0.1.23-rc.1"]) {
      const { env, home } = pc({ hc: `[ "$1" = --version ] && echo "hc ${version}" || touch "$HOME/started"` });
      for (const runtime of ["", "herdr-core"]) {
        const refused = pick({ ...env, OVIS_RUNTIME: runtime });
        expect(refused.code).toBe(1);
        expect(refused.out).toContain("needs herdr-core 0.1.23 or newer");
        expect(refused.out).not.toContain("RUNTIME ");
        expect(existsSync(join(home, "started"))).toBe(false);
      }
      expect(pick({ ...env, OVIS_RUNTIME: "herdr" }).out).toContain("RUNTIME herdr");
    }
  });

  it("picks herdr-core where there is no herdr and herdr-core answers", () => {
    expect(pick(pc({ "herdr-core": CORE }).env).out).toContain("RUNTIME herdr-core");
  });

  it("keeps herdr where herdr is installed", () => {
    expect(pick(pc({ "herdr-core": CORE, herdr: "echo herdr 0.9.5" }).env).out).toContain("RUNTIME herdr");
    expect(pick(pc({ "herdr-core": CORE, herdr: "echo herdr 0.9.5" }).env).out).not.toContain("herdr-core");
  });

  it("keeps herdr-core for an earlier install on it, even once herdr is installed", () => {
    const { home, env } = pc({ "herdr-core": CORE, herdr: "echo herdr 0.9.5" });
    mkdirSync(join(home, ".local", "share", "ovis", "app", ".git"), { recursive: true });
    expect(pick(env).out).toContain("RUNTIME herdr-core");
  });

  it("does not move an earlier install on herdr-core to herdr when hc does not answer this time", () => {
    const { home, env } = pc({ herdr: "echo herdr 0.9.5" });
    mkdirSync(join(home, ".local", "share", "ovis", "app", ".git"), { recursive: true });
    const result = pick(env);
    expect(result.code).toBe(1);
    expect(result.out).toContain("no herdr-core (hc) answers");
    expect(result.out).not.toContain("RUNTIME herdr");
  });

  it("refuses herdr-core where the herdr plugin already runs Ovis, and says where its runtime is set", () => {
    const plugin = `[ "$1 $2" = "plugin list" ] && echo "- devswha.ovis (Ovis) enabled [github:ovis-sh/ovis@v0.4.22]"; exit 0`;
    const result = pick({ ...pc({ "herdr-core": CORE, herdr: plugin }).env, OVIS_RUNTIME: "herdr-core" });
    expect(result.code).toBe(1);
    expect(result.out).toContain("already runs here as a herdr plugin");
    expect(result.out).toContain("herdr plugin config-dir devswha.ovis");
  });

  it("follows OVIS_RUNTIME, and fails on herdr-core without one or on a runtime it does not know", () => {
    expect(pick({ ...pc({ "herdr-core": CORE }).env, OVIS_RUNTIME: "herdr" }).out).toContain("RUNTIME herdr\n");
    expect(pick({ ...pc({ "herdr-core": CORE, herdr: "echo herdr 0.9.5" }).env, OVIS_RUNTIME: "herdr-core" }).out).toContain("RUNTIME herdr-core");
    const missing = pick({ ...pc().env, OVIS_RUNTIME: "herdr-core" });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("no herdr-core (hc) answers");
    const unknown = pick({ ...pc().env, OVIS_RUNTIME: "tmux" });
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("OVIS_RUNTIME=tmux is not a runtime");
  });
});

// the release this installs: the first that saves OVIS_FIRST_RUNTIME, and the one before it
const NEWER = "binary=1; version=0.5.17;";
const OLDER = "binary=1; version=0.5.16;";

describe("core_settings", () => {
  it("writes no runtime line for a release that saves the first runtime: the hc it found, owner-only, once", () => {
    const { home, env } = pc();
    sh(`${NEWER} core=/opt/hc/herdr-core; core_settings; core_settings`, env);
    const file = join(home, ".config", "ovis", "env");
    expect(readFileSync(file, "utf8")).toBe("OVIS_HC_BIN=/opt/hc/herdr-core\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("writes OVIS_RUNTIME=herdr-core for a release from before, in place of a runtime either file named, as main does", () => {
    const { home, env } = pc();
    const config = join(home, ".config", "ovis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, ".env"), "OVIS_TOKEN=secret\nOVIS_RUNTIME=herdr\n", { mode: 0o600 });
    const result = sh(`${OLDER} core_settings`, env);
    expect(result.out).toContain(".env named another runtime");
    expect(readFileSync(join(config, "env"), "utf8")).toBe("OVIS_RUNTIME=herdr-core\n");
    expect(readFileSync(join(config, ".env"), "utf8")).toBe("OVIS_TOKEN=secret\n");
    expect(statSync(join(config, ".env")).mode & 0o777).toBe(0o600);
  });

  it("leaves the runtime a file names as an earlier install wrote it, for a release that saves the first runtime, and says that it decides", () => {
    const { home, env } = pc();
    const config = join(home, ".config", "ovis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "env"), "PORT=7400\nOVIS_RUNTIME=herdr-core\n", { mode: 0o600 });
    writeFileSync(join(config, ".env"), "OVIS_TOKEN=secret\nOVIS_RUNTIME=herdr\n", { mode: 0o600 });
    const result = sh(`${NEWER} core_settings`, env);
    expect(result.out).toContain("OVIS_RUNTIME");
    expect(readFileSync(join(config, "env"), "utf8")).toBe("PORT=7400\nOVIS_RUNTIME=herdr-core\n");
    expect(readFileSync(join(config, ".env"), "utf8")).toBe("OVIS_TOKEN=secret\nOVIS_RUNTIME=herdr\n");
  });

  it("keeps a file's own lines and ends its last one first", () => {
    const { home, env } = pc();
    const config = join(home, ".config", "ovis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "env"), "OVIS_TOKEN=secret", { mode: 0o600 });
    sh(`${NEWER} core=/opt/hc/herdr-core; core_settings`, env);
    expect(readFileSync(join(config, "env"), "utf8")).toBe("OVIS_TOKEN=secret\nOVIS_HC_BIN=/opt/hc/herdr-core\n");
  });

  it("records the hc find_core checked, in place of one either file had", () => {
    const { home, env } = pc();
    const config = join(home, ".config", "ovis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, ".env"), "OVIS_HC_BIN=/gone/hc\nPORT=7400\n", { mode: 0o600 });
    sh(`${NEWER} core=/opt/hc/herdr-core; core_settings`, env);
    expect(readFileSync(join(config, "env"), "utf8")).toBe("OVIS_HC_BIN=/opt/hc/herdr-core\n");
    expect(readFileSync(join(config, ".env"), "utf8")).toBe("PORT=7400\n");
    expect(statSync(join(config, ".env")).mode & 0o777).toBe(0o600);
    sh(`${NEWER} core=/elsewhere/hc; core_settings`, env);
    expect(readFileSync(join(config, "env"), "utf8")).toBe("OVIS_HC_BIN=/elsewhere/hc\n");
    expect(existsSync(join(config, "env.new"))).toBe(false);
  });

  it("keeps the hc session the installer ran with, unless a file names one", () => {
    const { home, env } = pc();
    sh(`${NEWER} core_settings`, { ...env, HC_SESSION: "work", HC_SOCKET: "/run/hc/work.sock" });
    expect(readFileSync(join(home, ".config", "ovis", "env"), "utf8")).toBe("HC_SESSION=work\nHC_SOCKET=/run/hc/work.sock\n");
    sh(`${NEWER} core_settings`, { ...env, HC_SESSION: "other" });
    expect(readFileSync(join(home, ".config", "ovis", "env"), "utf8")).toContain("HC_SESSION=work\n");
    expect(readFileSync(join(home, ".config", "ovis", "env"), "utf8")).not.toContain("other");
  });

  it("writes to the settings dir from before the rename while only that one exists", () => {
    const { home, env } = pc();
    mkdirSync(join(home, ".config", "herdr-web-ui"), { recursive: true });
    sh(`${NEWER} core=/opt/hc/herdr-core; core_settings`, env);
    expect(readFileSync(join(home, ".config", "herdr-web-ui", "env"), "utf8")).toBe("OVIS_HC_BIN=/opt/hc/herdr-core\n");
    expect(existsSync(join(home, ".config", "ovis"))).toBe(false);
  });
});

describe("Ovis's first start on herdr-core", () => {
  const recorder = (name: string, extra = "") => `echo "${name} $* first=${"$"}{OVIS_FIRST_RUNTIME:-}" >> "$HOME/calls"\n${extra}`;
  const branches = {
    binary: (release: string) => `binary=1; version=${release}; binary_changed=1; install_binary() { mkdir -p "$OVIS_HOME"; }; ovis_cli() { echo "ovis_cli $* first=${"$"}{OVIS_FIRST_RUNTIME:-}" >> "$HOME/calls"; }; install_core_binary`,
    source: (release: string) => `binary=0; mkdir -p "$APP_DIR/.git"; printf '{\\n  "name": "ovis",\\n  "version": "%s"\\n}\\n' '${release}' >"$APP_DIR/package.json"; ref_not_moved() { :; }; running_code() { echo "$1"; }; install_native_helpers() { :; }; install_core`,
  };

  // one test per installer branch and release: each runs its own sandboxed installer, so a slow runner
  // never puts all six runs under one test's time limit
  for (const [branch, call] of Object.entries(branches)) {
    for (const [release, first] of [["0.5.16", ""], ["0.5.17", "herdr-core"], ["0.6.0", "herdr-core"]] as const) {
      it(`hands the server OVIS_FIRST_RUNTIME on the start it makes itself, before any service is set up, from the first release that saves it (${branch}, ${release})`, () => {
        const { home, env } = pc({ bun: recorder("bun"), systemctl: recorder("systemctl"), loginctl: recorder("loginctl", "echo Linger=no") });
        const result = sh(`os=linux; core=/stand-in/hc; ${call(release)}`, env);
        const calls = readFileSync(join(home, "calls"), "utf8").split("\n");
        const start = calls.findIndex((line) => / start first=/.test(line) && !/systemctl/.test(line));
        const enable = calls.findIndex((line) => line.startsWith("systemctl --user enable"));
        expect({ branch, release, code: result.code, first: calls[start]?.endsWith(`first=${first}`), startFirst: start >= 0 && enable > start }, result.out)
          .toEqual({ branch, release, code: 0, first: true, startFirst: true });
        // a server that saves it is never told OVIS_RUNTIME; one from before gets it as main gave it
        expect({ branch, release, locked: readFileSync(join(home, ".config", "ovis", "env"), "utf8").includes("OVIS_RUNTIME=herdr-core") }).toEqual({ branch, release, locked: first === "" });
      });
    }
  }
});

describe("core_service", () => {
  const recorder = (name: string, extra = "") => `echo "${name} $*" >> "$HOME/calls"\n${extra}`;
  const bun = "exit 0";

  it("on Linux, registers ovis.service that runs plugin.ts start and stop, enabled and started now", () => {
    const { home, bin, env } = pc({ bun, systemctl: recorder("systemctl"), loginctl: recorder("loginctl", "echo Linger=no") });
    const result = sh("os=linux; core_settings; core_service", env);
    const unit = readFileSync(join(home, ".config", "systemd", "user", "ovis.service"), "utf8");
    const app = join(home, ".local", "share", "ovis", "app");
    expect(unit).toContain("Type=oneshot\nRemainAfterExit=yes\n");
    expect(unit).toContain(`ExecStart="${bin}/bun" "${app}/scripts/plugin.ts" start\n`);
    expect(unit).toContain(`ExecStop="${bin}/bun" "${app}/scripts/plugin.ts" stop\n`);
    expect(unit).toContain(`Environment="PATH=${env["PATH"]}"\n`);
    expect(unit).toContain(`Environment="HERDR_PLUGIN_CONFIG_DIR=${home}/.config/ovis"\nEnvironment="HERDR_PLUGIN_STATE_DIR=${home}/.local/state/ovis"\n`);
    expect(unit).toContain("WantedBy=default.target");
    expect(readFileSync(join(home, "calls"), "utf8")).toContain("systemctl --user enable --now ovis.service");
    expect(result.out).toContain("starts at login (systemd");
    expect(result.out).toContain("loginctl enable-linger");
  });

  it("escapes what systemd and launchd would read as their own syntax", () => {
    const linux = pc({ bun, systemctl: "exit 0" });
    const odd = `${linux.env["PATH"]}:/opt/50% "tools" \\x & $HOME`;
    sh("os=linux; core_settings; core_service", { ...linux.env, PATH: odd });
    const unit = readFileSync(join(linux.home, ".config", "systemd", "user", "ovis.service"), "utf8");
    expect(unit).toContain(`:/opt/50%% \\"tools\\" \\\\x & $HOME"\n`);
    const mac = pc({ bun, launchctl: "exit 0", id: "echo 501" });
    sh("os=darwin; core_settings; core_service", { ...mac.env, PATH: `${mac.env["PATH"]}:/Users/me/tools & <utilities>` });
    const plist = readFileSync(join(mac.home, "Library", "LaunchAgents", "sh.ovis.server.plist"), "utf8");
    expect(plist).toContain(":/Users/me/tools &amp; &lt;utilities&gt;</string>");
  });

  it("refuses a PATH with a newline, which would start a unit directive of its own", () => {
    const { home, env } = pc({ bun, systemctl: "exit 0" });
    const result = sh("os=linux; core_settings; core_service", { ...env, PATH: `${env["PATH"]}:/bin\nExecStartPost=/bin/true` });
    expect(result.code).toBe(1);
    expect(result.out).toContain("a newline in PATH or HOME");
    expect(existsSync(join(home, ".config", "systemd"))).toBe(false);
  });

  it("says how to start the app where there is no user systemd, or it refuses the unit", () => {
    const none = pc({ bun });
    const without = sh("os=linux; core_settings; core_service", none.env);
    expect(without.code).toBe(0);
    expect(without.out).toContain("no user service manager");
    expect(existsSync(join(none.home, ".config", "systemd"))).toBe(false);
    const refusing = pc({ bun, systemctl: `[ "$2" = show-environment ] && exit 0; exit 1` });
    const refused = sh("os=linux; core_settings; core_service", refusing.env);
    expect(refused.code).toBe(0);
    expect(refused.out).toContain("systemd did not take");
  });

  it("on macOS, loads a LaunchAgent that runs plugin.ts start at load and leaves the server it starts running", () => {
    const { home, bin, env } = pc({ bun, launchctl: recorder("launchctl"), id: `[ "$1" = -u ] && echo 501` });
    const result = sh("os=darwin; core_settings; core_service", env);
    const agent = join(home, "Library", "LaunchAgents", "sh.ovis.server.plist");
    const plist = readFileSync(agent, "utf8");
    expect(plist).toContain(`<array><string>${bin}/bun</string><string>${home}/.local/share/ovis/app/scripts/plugin.ts</string><string>start</string></array>`);
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).toContain(`<key>HERDR_PLUGIN_CONFIG_DIR</key><string>${home}/.config/ovis</string>`);
    expect(plist).toContain(`<key>HERDR_PLUGIN_STATE_DIR</key><string>${home}/.local/state/ovis</string>`);
    expect(plist).toContain("<key>AbandonProcessGroup</key><true/>");
    expect(readFileSync(join(home, "calls"), "utf8")).toBe(`launchctl bootout gui/501/sh.ovis.server\nlaunchctl bootstrap gui/501 ${agent}\n`);
    expect(result.out).toContain("starts at login (launchd");
    // GNUstep's plutil (Linux) fails every file with "non-NSData data argument passed to method",
    // so elsewhere Python's plistlib parses the file instead:
    // https://github.com/gnustep/libs-base/blob/6307e474dd39e36eb2c5f6ee15ade8b51e337970/Source/NSPropertyList.m#L2648-L2650
    const lint = process.platform === "darwin"
      ? ["plutil", "-lint", agent]
      : ["python3", "-c", "import plistlib, sys; plistlib.load(open(sys.argv[1], 'rb'))", agent];
    if (Bun.which(lint[0]!)) expect(Bun.spawnSync(lint).exitCode).toBe(0);
  });
});

describe("--no-service on herdr-core", () => {
  const recorder = (name: string, extra = "") => `echo "${name} $*" >> "$HOME/calls"\n${extra}`;
  const branches = {
    binary: `version=9.9.9; binary_changed=1; install_binary() { mkdir -p "$OVIS_HOME"; }; ovis_cli() { echo "ovis_cli $*" >> "$HOME/calls"; }; install_core_binary`,
    source: `mkdir -p "$APP_DIR/.git"; ref_not_moved() { :; }; running_code() { echo "$1"; }; install_native_helpers() { :; }; install_core`,
  };

  it("starts Ovis once and registers no service or LaunchAgent, on either core branch", () => {
    for (const [branch, call] of Object.entries(branches)) {
      for (const os of ["linux", "darwin"]) {
        const { home, env } = pc({ bun: recorder("bun"), systemctl: recorder("systemctl"), launchctl: recorder("launchctl"), loginctl: recorder("loginctl", "echo Linger=no"), id: "echo 501" });
        const result = sh(`os=${os}; no_service=1; core=/stand-in/hc; ${call}`, env);
        const calls = existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8") : "";
        expect({ branch, os, code: result.code, started: /(ovis_cli|bun) .*start\n/.test(calls), registered: /systemctl --user enable|launchctl bootstrap/.test(calls) }, result.out)
          .toEqual({ branch, os, code: 0, started: true, registered: false });
        expect(existsSync(join(home, ".config", "systemd", "user", "ovis.service")) || existsSync(join(home, "Library", "LaunchAgents", "sh.ovis.server.plist"))).toBe(false);
        expect(result.out).toContain("--no-service");
      }
    }
  });
});

describe("path_advice", () => {
  it("says how to put ~/.local/bin on the PATH on herdr-core, where the ovis command is", () => {
    const { env } = pc();
    const advice = sh(`original_path=/usr/bin:/bin; installed_here=""; herdr_kept=""; runtime=herdr-core; path_advice`, env).out;
    expect(advice).toContain("which your shell does not put on its PATH");
    expect(advice).toContain(`export PATH="$HOME/.local/bin:$PATH"`);
    expect(sh(`original_path="$BIN_DIR:/usr/bin"; installed_here=""; herdr_kept=""; runtime=herdr-core; path_advice`, env).out).toBe("");
  });
});

describe("install_core", () => {
  it("builds the checkout from source after herdr-plugin.toml's pre-flight step, the Rust PTY host aside", () => {
    const manifest = readFileSync(join(ROOT, "herdr-plugin.toml"), "utf8");
    const preflight = [...manifest.matchAll(/\[\[build\]\]\ncommand = (\[.*\])\nplatforms = \["linux", "macos"\]/g)]
      .map((match) => (JSON.parse(match[1]!) as string[]).join(" "))
      .filter((step) => step.includes("preflight"));
    expect(preflight).toEqual(["sh scripts/preflight.sh"]);
    expect(fn("install_core")).toContain(`(cd "$APP_DIR.new" && ${preflight[0]} && sh scripts/with-bun.sh install && sh scripts/with-bun.sh run build)`);
  });
});
