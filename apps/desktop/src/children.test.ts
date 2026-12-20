import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { readSaved } from "../../../packages/protocol/desktop-command-listener.ts";
import { HC_UPDATE_REQUIRED } from "../../../packages/protocol/hc-version.ts";
import { processStart, processStartSync, runProcess, windowsProcessQuery, withoutInherited } from "../../../packages/protocol/desktop-process.ts";
import { RENAMED } from "../../host/platform/legacy-env.ts";
import { HC_POINTER, selectedHc } from "../../../packages/hc/app-hc.ts";
import { sessionSocket } from "../../../packages/hc/core-socket.ts";
import { choosePort, compareVersions, coreEnv, endLeftover, installCore, layout, openLog, portFree, processCommand, repairCore, serverEnv, settleLaunch, startAppCore, startCore, startServer, stopServer, writeSaved } from "./children.ts";

const dirs: string[] = [];
const listeners: Server[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const listener of listeners.splice(0)) listener.close();
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-desktop-"));
  dirs.push(dir);
  return dir;
}

function fakeServer(script: string): ReturnType<typeof layout> {
  const root = tempDir();
  mkdirSync(join(root, "server"), { recursive: true });
  writeFileSync(join(root, "script.ts"), script);
  writeFileSync(join(root, "server", "ovis-server"), `#!/bin/sh\n[ "$1" = serve ] || exit 64\nexec "${process.execPath}" "${join(root, "script.ts")}"\n`);
  chmodSync(join(root, "server", "ovis-server"), 0o755);
  return layout(root);
}

it("uses the staged server folder as the binary working directory", () => {
  const resources = tempDir();
  for (const platform of ["linux", "win32"] as const) {
    const actual = layout(resources, platform);
    expect(actual.server).toBe(join(resources, "server"));
    expect(actual.serverBinary).toBe(join(actual.server, platform === "win32" ? "ovis-server.exe" : "ovis-server"));
  }
});

describe("environments", () => {
  it("gives hc the session the install chose unless HC_SESSION names one", () => {
    expect(coreEnv({ PATH: "/bin" }, "default")["HC_SESSION"]).toBe("default");
    expect(coreEnv({ PATH: "/bin" }, "ovis")["HC_SESSION"]).toBe("ovis");
    expect(coreEnv({ HC_SESSION: " test-1 " }, "default")["HC_SESSION"]).toBe("test-1");
    expect(coreEnv({ ELECTRON_RUN_AS_NODE: "1" }, "ovis")).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(coreEnv({ HC_SOCKET: "/run/user/1000/herdr-core/default.sock" }, "default")).not.toHaveProperty("HC_SOCKET");
  });

  it("keeps the AppImage's own settings out of hc and the terminals that outlive the app", () => {
    const mount = "/tmp/.mount_OvisAb12";
    const env = coreEnv({
      APPDIR: mount, APPIMAGE: "/home/u/Ovis.AppImage", ARGV0: "Ovis.AppImage", OWD: "/home/u",
      PATH: `${mount}:${mount}/usr/sbin:/usr/bin::/bin`,
      LD_LIBRARY_PATH: `${mount}/usr/lib`,
      XDG_DATA_DIRS: `${mount}/usr/share/:/usr/local/share:/usr/share:/usr/share/gnome:/usr/local/share/:/usr/share/`,
      GSETTINGS_SCHEMA_DIR: `${mount}/usr/share/glib-2.0/schemas:/opt/schemas`,
    }, "ovis", `${mount}/ovis`);
    for (const name of ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH"]) expect(env).not.toHaveProperty(name);
    // the user's own empty entry (the current folder) stays
    expect(env["PATH"]).toBe("/usr/bin::/bin");
    expect(env["XDG_DATA_DIRS"]).toBe("/usr/local/share:/usr/share:/usr/share/gnome:/usr/local/share/:/usr/share/");
    expect(env["GSETTINGS_SCHEMA_DIR"]).toBe("/opt/schemas");
  });

  it("leaves the environment alone outside an AppImage", () => {
    const base = { PATH: "/usr/bin", LD_LIBRARY_PATH: "/opt/lib", XDG_DATA_DIRS: "/usr/share" };
    expect(coreEnv(base, "ovis", "/opt/Ovis/ovis")).toMatchObject(base);
  });

  const options = { hc: "/hc", stateDir: "/s", port: 1, session: "ovis" };
  const guiPath = "/usr/bin:/bin:/usr/sbin:/sbin";

  it("gives the macOS server the login shell PATH in its original order", async () => {
    const base = { PATH: guiPath };
    const env = await serverEnv(base, { ...options, terminalPath: async () => "/user/bin::relative:/other/bin:.:/usr/bin" }, "darwin");
    expect(env.PATH).toBe("/user/bin:/other/bin:/usr/bin");
    expect(base.PATH).toBe(guiPath);
  });

  it("keeps the inherited macOS PATH if shell resolution fails or yields no absolute directories", async () => {
    for (const result of [null, "", ":.:relative:"]) {
      const env = await serverEnv({ PATH: guiPath }, { ...options, terminalPath: async () => result }, "darwin");
      expect(env.PATH).toBe(guiPath);
    }
    const env = await serverEnv({ PATH: guiPath }, { ...options, terminalPath: async () => { throw new Error("shell failed"); } }, "darwin");
    expect(env.PATH).toBe(guiPath);
  });

  it.each(["linux", "win32"] as const)("uses the inherited PATH on %s without probing the shell", async (platform) => {
    let called = false;
    const env = await serverEnv({ PATH: guiPath }, { ...options, terminalPath: async () => {
      called = true;
      return "/user/bin";
    } }, platform);
    expect(called).toBe(false);
    expect(env.PATH).toBe(guiPath);
  });

  it("keeps another AppImage's settings the app was only started under", () => {
    const base = { APPDIR: "/tmp/.mount_Other", APPIMAGE: "/home/u/Other.AppImage", PATH: "/tmp/.mount_Other/usr/bin:/usr/bin", LD_LIBRARY_PATH: "/tmp/.mount_Other/usr/lib" };
    expect(coreEnv(base, "ovis", "/opt/Ovis/ovis")).toMatchObject(base);
  });

  it("runs the server on herdr-core through the bundled hc, on the session the install chose, on loopback, in the app's state folder", async () => {
    const env = await serverEnv({ PATH: "/bin", HOST: "0.0.0.0", HERDR_PLUGIN_ROOT: "/p", OVIS_MANAGED: "1", HERDR_SOCKET: "/s", OVIS_TOKEN: "t" }, { hc: "/app/bin/herdr-core", stateDir: "/data/server", port: 4321, session: "default" });
    expect(env).toMatchObject({ PATH: "/bin", OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: "/app/bin/herdr-core", OVIS_HC_BIN_BUNDLED: "1", OVIS_STATE_DIR: "/data/server", HOST: "127.0.0.1", PORT: "4321", HC_SESSION: "default", OVIS_DESKTOP_APP: "1" });
    for (const name of ["HERDR_PLUGIN_ROOT", "OVIS_MANAGED", "HERDR_SOCKET", "OVIS_TOKEN"]) expect(env).not.toHaveProperty(name);
  });

  it("hands the server none of a machine bridge's own overrides, so the session it serves is the one the switch probed and saves", async () => {
    const inherited = { OVIS_HC_ENV: JSON.stringify({ HC_SESSION: "ovis", HC_SOCKET: "/run/user/1000/herdr-core/ovis.sock" }), OVIS_HC_MACHINE: "box", OVIS_HC_MACHINE_ID: "m1" };
    const env = await serverEnv(inherited, { ...options, session: "default" });
    expect({ session: env["HC_SESSION"], overrides: Object.keys(env).filter((name) => name.startsWith("OVIS_HC_") && name !== "OVIS_HC_BIN" && name !== "OVIS_HC_BIN_BUNDLED") })
      .toEqual({ session: "default", overrides: [] });
  });

  it("passes the terminal command folder when the app names one", async () => {
    expect(await serverEnv({}, { ...options, commandDir: "/app/cli" })).toHaveProperty("OVIS_TERMINAL_COMMAND_DIR", "/app/cli");
  });

  it("drops a token set under its name from before the rename, which the server would take back", async () => {
    const old = (name: string) => Object.keys(RENAMED).find((legacy) => RENAMED[legacy] === name)!;
    const env = await serverEnv({ [old("OVIS_TOKEN")]: "t", [old("OVIS_TELEMETRY")]: "0" }, options);
    expect(env).not.toHaveProperty(old("OVIS_TOKEN"));
    expect(env).toHaveProperty(old("OVIS_TELEMETRY"), "0");
  });

  it("passes the own window's secret only when the app made one, never one it was started with", async () => {
    const inherited = { OVIS_WINDOW_SECRET: "from-elsewhere" };
    expect(await serverEnv(inherited, options)).not.toHaveProperty("OVIS_WINDOW_SECRET");
    expect(await serverEnv(inherited, { ...options, windowSecret: "this-launch" })).toHaveProperty("OVIS_WINDOW_SECRET", "this-launch");
  });
});

describe("withoutInherited", () => {
  it.if(process.platform !== "win32")("does not use the macOS child's PATH to run the descriptor cleanup", () => {
    const bin = tempDir();
    const ran = join(bin, "ran");
    writeFileSync(join(bin, "ls"), '#!/bin/sh\n: > "$PROBE_RAN"\n', { mode: 0o755 });
    const [command, args] = withoutInherited("/bin/bash", ["-c", 'printf "%s" "$PATH"'], "/bin/bash", "darwin");
    const child = spawnSync(command, args, { encoding: "utf8", env: { PATH: bin, PROBE_RAN: ran } });
    expect(child.status).toBe(0);
    expect(child.stdout).toBe(bin);
    expect(existsSync(ran)).toBe(false);
  });

  it.if(process.platform === "linux")("starts a program without the descriptors its parent left open", () => {
    const [command, args] = withoutInherited("ls", ["/proc/self/fd"]);
    // the parent holds fd 9 and 23 open across exec, as Chromium does
    const listed = spawnSync("/bin/bash", ["-c", 'exec 9</dev/null 23</dev/null; exec "$@"', "parent", command, ...args], { encoding: "utf8" });
    const fds = listed.stdout.split("\n");
    expect(fds).toContain("2");
    expect(fds).not.toContain("9");
    expect(fds).not.toContain("23");
    const control = spawnSync("/bin/bash", ["-c", 'exec 9</dev/null 23</dev/null; exec "$@"', "parent", "ls", "/proc/self/fd"], { encoding: "utf8" });
    expect(control.stdout.split("\n")).toContain("23");
  });

  it("starts the program directly without bash", () => {
    expect(withoutInherited("/app/bin/bun", ["index.ts"], "/no/bash")).toEqual(["/app/bin/bun", ["index.ts"]]);
  });

  it("starts the program directly on Windows, whatever bash the PC has", () => {
    expect(withoutInherited("C:\\app\\bin\\bun.exe", ["index.ts"], process.execPath, "win32")).toEqual(["C:\\app\\bin\\bun.exe", ["index.ts"]]);
  });
});

describe("layout", () => {
  it("names the Windows programs with .exe", () => {
    expect(layout("/r", "win32")).toEqual({ hc: join("/r", "bin", "herdr-core.exe"), server: join("/r", "server"), serverBinary: join("/r", "server", "ovis-server.exe") });
    expect(layout("/r", "linux").hc).toBe(join("/r", "bin", "herdr-core"));
  });
});

// the stand-ins below are POSIX shell scripts, which Windows cannot run
const posix = process.platform !== "win32";

describe.skipIf(!posix)("startCore", () => {
  it("starts the core in the home folder, where a workspace with no folder opens, not in the app's", async () => {
    const root = tempDir();
    const hc = join(root, "herdr-core");
    writeFileSync(hc, `#!/bin/sh\npwd > "$(dirname "$0")/cwd"\n`);
    chmodSync(hc, 0o755);
    const log = openLog(join(root, "ovis.log"));
    await startCore(hc, process.env, log);
    expect(realpathSync(readFileSync(join(root, "cwd"), "utf8").trim())).toBe(realpathSync(homedir()));
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it("still starts the core when the home folder is not there", async () => {
    const root = tempDir();
    const hc = join(root, "herdr-core");
    writeFileSync(hc, `#!/bin/sh\npwd > "$(dirname "$0")/cwd"\n`);
    chmodSync(hc, 0o755);
    const log = openLog(join(root, "ovis.log"));
    await startCore(hc, process.env, log, 30_000, join(root, "gone"));
    expect(realpathSync(readFileSync(join(root, "cwd"), "utf8").trim())).toBe(realpathSync(process.cwd()));
    await new Promise<void>((resolve) => log.end(resolve));
  });
});

describe.skipIf(!posix)("startServer", () => {
  it("resolves with the address the server says it listens on, and stops it", async () => {
    const programs = fakeServer(`process.on("SIGTERM", () => process.exit(0)); console.log("Ovis listening on http://127.0.0.1:" + process.env.PORT); setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "logs", "ovis.log"));
    const server = await startServer(programs, { ...process.env, PORT: "45678" }, log, 20_000);
    expect(server.url).toBe("http://127.0.0.1:45678");
    await stopServer(server, 5_000);
    expect(await server.exited).toBe(0);
    log.end();
  });

  it("fails with the end of the output when the server ends first", async () => {
    const programs = fakeServer(`console.error("Ovis cannot start: no herdr-core found."); process.exit(1);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    await expect(startServer(programs, process.env, log, 20_000)).rejects.toThrow(/stopped \(exit code 1\)\nOvis cannot start: no herdr-core found\./);
    log.end();
  });

  it("finds where it listens after more output than it keeps", async () => {
    const programs = fakeServer(`process.on("SIGTERM", () => process.exit(0)); process.stdout.write("x".repeat(200 * 1024) + "\\n"); console.log("Ovis listening on http://127.0.0.1:" + process.env.PORT); setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    const server = await startServer(programs, { ...process.env, PORT: "45679" }, log, 20_000);
    expect(server.url).toBe("http://127.0.0.1:45679");
    await stopServer(server, 5_000);
    log.end();
  });

  it("fails when the server says nothing in time, and ends it", async () => {
    const programs = fakeServer(`setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    await expect(startServer(programs, process.env, log, 300)).rejects.toThrow(/did not start within/);
    log.end();
  });

  it("ends a server that ignores SIGTERM once the grace time is over", async () => {
    const programs = fakeServer(`process.on("SIGTERM", () => {}); console.log("Ovis listening on http://127.0.0.1:1"); setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    const server = await startServer(programs, process.env, log, 20_000);
    await stopServer(server, 200);
    expect(server.child.signalCode).toBe("SIGKILL");
    log.end();
  });
});

describe("installCore", () => {
  function fakeHc(dir: string, tag: string): string {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "herdr-core");
    writeFileSync(path, `#!/bin/sh\nif [ "$1" = --version ]; then echo "hc ${tag}"; exit 0; fi\necho "$@" >> "$(dirname "$0")/ran"\n`);
    chmodSync(path, 0o755);
    return path;
  }
  /** a bundled hc with the ConPTY Windows runs terminals on beside it, its files reading `tag` */
  function bundle(root: string, version: string, tag = version): string {
    const bundled = fakeHc(join(root, "bundle"), version);
    mkdirSync(join(root, "bundle", "conpty", "x64"), { recursive: true });
    writeFileSync(join(root, "bundle", "conpty", "conpty.dll"), tag);
    writeFileSync(join(root, "bundle", "conpty", "x64", "OpenConsole.exe"), tag);
    return bundled;
  }
  /** every file under `dir`, by its path there, and what it holds */
  function files(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) out[relative(dir, join(entry.parentPath, entry.name))] = readFileSync(join(entry.parentPath, entry.name), "utf8");
    return out;
  }
  const pointer = (bin: string) => readFileSync(join(bin, HC_POINTER), "utf8").trim();

  it.skipIf(!posix)("puts the bundled hc and its ConPTY whole in a folder of their own, names it in hc-current, then leaves it alone", async () => {
    const root = tempDir();
    const bundled = bundle(root, "0.1.23");
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const installed = await installCore(bundled, bin, process.env, log);
    expect({ installed, selected: selectedHc(bin, "herdr-core"), set: files(dirname(installed)) }).toEqual({
      installed: join(bin, pointer(bin), "herdr-core"),
      selected: installed,
      set: { "herdr-core": readFileSync(bundled, "utf8"), "conpty/conpty.dll": "0.1.23", "conpty/x64/OpenConsole.exe": "0.1.23" },
    });
    expect(pointer(bin)).toMatch(/^hc-0\.1\.23-[0-9a-f]{8}$/);
    expect(await installCore(bundled, bin, process.env, log)).toBe(installed);
    expect(existsSync(join(dirname(installed), "ran"))).toBe(false);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("adds a newer hc beside the set before and selects it for the next start, moving or changing no file of that set, asking hc nothing", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const older = await installCore(bundle(root, "0.1.23"), bin, process.env, log);
    // a starter (an hc server start, a core) holding the set before: none of its files goes anywhere
    const held = files(dirname(older));
    rmSync(join(root, "bundle"), { recursive: true });
    const newer = await installCore(bundle(root, "0.1.24"), bin, process.env, log);
    expect({ held: files(dirname(older)), newer: dirname(newer) !== dirname(older), selected: selectedHc(bin, "herdr-core"), asked: existsSync(join(dirname(older), "ran")) })
      .toEqual({ held, newer: true, selected: newer, asked: false });
    expect(files(dirname(newer))["conpty/conpty.dll"]).toBe("0.1.24");
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("leaves the app's copy from before (bin/herdr-core and bin/conpty) as it is, a newer hc beside it", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const flat = fakeHc(bin, "0.1.17");
    mkdirSync(join(bin, "conpty"));
    writeFileSync(join(bin, "conpty", "conpty.dll"), "old");
    const log = openLog(join(root, "ovis.log"));
    const newer = await installCore(bundle(root, "0.1.24"), bin, process.env, log);
    expect({ flat: readFileSync(flat, "utf8").includes("hc 0.1.17"), conpty: readFileSync(join(bin, "conpty", "conpty.dll"), "utf8"), selected: selectedHc(bin, "herdr-core") })
      .toEqual({ flat: true, conpty: "old", selected: newer });
    expect(newer).not.toBe(flat);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("uses the staged set for this start when the pointer is locked and the old selection cannot run", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const previous = fakeHc(bin, "0.1.22");
    mkdirSync(join(bin, `${HC_POINTER}.new`));
    const bundled = bundle(root, "0.1.23");
    const chosen = await installCore(bundled, bin, process.env, log);
    expect(chosen).not.toBe(previous);
    expect(readFileSync(chosen)).toEqual(readFileSync(bundled));
    expect(selectedHc(bin, "herdr-core")).toBe(previous);
    expect(existsSync(join(bin, "ran"))).toBe(false);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("refuses an old bundle and never falls back to an old selection if staging fails", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const previous = fakeHc(bin, "0.1.22");
    await expect(installCore(bundle(root, "0.1.23-rc.1"), bin, process.env, log)).rejects.toThrow(HC_UPDATE_REQUIRED);
    const bundled = bundle(root, "0.1.23");
    const installed = await installCore(bundled, bin, process.env, log);
    rmSync(join(bin, HC_POINTER));
    rmSync(installed);
    await expect(installCore(bundled, bin, process.env, log)).rejects.toThrow("holds another hc");
    expect(selectedHc(bin, "herdr-core")).toBe(previous);
    expect(existsSync(join(bin, "ran"))).toBe(false);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("keeps the set selected before when hc-current cannot be written", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const older = await installCore(bundle(root, "0.1.23"), bin, process.env, log);
    const before = pointer(bin);
    // the pointer is written whole aside, then renamed: a folder where that file would go stops the write
    mkdirSync(join(bin, `${HC_POINTER}.new`));
    rmSync(join(root, "bundle"), { recursive: true });
    expect(await installCore(bundle(root, "0.1.24"), bin, process.env, log)).toBe(older);
    expect({ pointer: pointer(bin), selected: selectedHc(bin, "herdr-core") }).toEqual({ pointer: before, selected: older });
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("repairCore puts back the files the bundled hc's set lost, changing none it still has, so the next start runs from it", async () => {
    const root = tempDir();
    const bundled = bundle(root, "0.1.23");
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const installed = await installCore(bundled, bin, process.env, log);
    const set = dirname(installed);
    rmSync(installed);
    rmSync(join(set, "conpty", "x64", "OpenConsole.exe"));
    writeFileSync(join(set, "conpty", "conpty.dll"), "in use");
    await expect(installCore(bundled, bin, process.env, log)).rejects.toThrow("holds another hc");
    await repairCore(bundled, bin, process.env);
    expect(files(set)).toEqual({ "herdr-core": readFileSync(bundled, "utf8"), "conpty/conpty.dll": "in use", "conpty/x64/OpenConsole.exe": "0.1.23" });
    expect(await installCore(bundled, bin, process.env, log)).toBe(installed);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("repairCore replaces a damaged hc in the bundled hc's set with the bundled one, checked byte for byte", async () => {
    const root = tempDir();
    const bundled = bundle(root, "0.1.23");
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const installed = await installCore(bundled, bin, process.env, log);
    writeFileSync(installed, "#!/bin/sh\necho 'hc 0.1.23' # damaged\n");
    chmodSync(installed, 0o644);
    rmSync(join(bin, HC_POINTER));
    await expect(installCore(bundled, bin, process.env, log)).rejects.toThrow("holds another hc");
    await repairCore(bundled, bin, process.env);
    expect(readFileSync(installed, "utf8")).toBe(readFileSync(bundled, "utf8"));
    expect(await installCore(bundled, bin, process.env, log)).toBe(installed);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(!posix)("keeps a newer hc selected instead of going back to an older bundled one", async () => {
    const root = tempDir();
    const bin = join(root, "data", "bin");
    const log = openLog(join(root, "ovis.log"));
    const newer = await installCore(bundle(root, "0.1.24"), bin, process.env, log);
    rmSync(join(root, "bundle"), { recursive: true });
    expect(await installCore(bundle(root, "0.1.23"), bin, process.env, log)).toBe(newer);
    expect(selectedHc(bin, "herdr-core")).toBe(newer);
    await new Promise<void>((resolve) => log.end(resolve));
  });
});

describe.skipIf(!posix)("startAppCore", () => {
  /** a bundled hc whose `server start` runs `start` (shell), then exits with `code` */
  function bundledHc(root: string, code: number, start = ""): string {
    mkdirSync(join(root, "bundle"), { recursive: true });
    const path = join(root, "bundle", "herdr-core");
    writeFileSync(path, `#!/bin/sh\nif [ "$1" = --version ]; then echo "hc 0.1.23"; exit 0; fi\n${start}\nexit ${code}\n`);
    chmodSync(path, 0o755);
    return path;
  }
  /** the runtime folder removal (before-remove.sh) works the session's socket out under: /run/user/<uid> where it is there */
  const userRun = existsSync(`/run/user/${process.getuid?.()}`) ? `/run/user/${process.getuid?.()}` : undefined;
  /** a launch whose session's socket is the one removal will find: the user's own home and runtime folder, a config of its own */
  const removable = (root: string, session: string) => ({ PATH: process.env["PATH"], HOME: homedir(), HC_SESSION: session, XDG_CONFIG_HOME: join(root, "config"), ...(userRun ? { XDG_RUNTIME_DIR: userRun } : {}) });
  const recorded = (root: string) => readFileSync(join(root, "data", "hc-session"), "utf8");
  function prior(root: string): void {
    mkdirSync(join(root, "data"));
    mkdirSync(join(root, "config", "herdr-core"), { recursive: true });
    writeFileSync(join(root, "data", "hc-session"), "ovis\n");
  }

  it("keeps the session the app recorded before when this launch's core does not start, so its removal still means that one", async () => {
    const root = tempDir();
    prior(root);
    const log = openLog(join(root, "ovis.log"));
    await expect(startAppCore(bundledHc(root, 1), join(root, "data"), removable(root, "work"), log)).rejects.toThrow(/did not start/);
    expect(recorded(root)).toBe("ovis\n");
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.skipIf(process.platform !== "linux")("records this launch's session once its core started at the address removal will find", async () => {
    const root = tempDir();
    prior(root);
    const log = openLog(join(root, "ovis.log"));
    await startAppCore(bundledHc(root, 0), join(root, "data"), removable(root, "work"), log);
    expect(recorded(root)).toBe(`work\n${sessionSocket("work", { env: removable(root, "work") })}\n`);
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it("records the socket under this launch's own runtime folder on Linux, where removal looks for it by the record, and keeps the one before elsewhere", async () => {
    const root = tempDir();
    prior(root);
    const log = openLog(join(root, "ovis.log"));
    await startAppCore(bundledHc(root, 0), join(root, "data"), { ...removable(root, "work"), XDG_RUNTIME_DIR: join(root, "run") }, log);
    expect(recorded(root)).toBe(process.platform === "linux" ? `work\n${join(root, "run", "herdr-core", "work.sock")}\n` : "ovis\n");
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.each(["HC_SOCKET", "config"] as const)("keeps the session the app recorded before when this launch's start reached another address (%s), as a start succeeds on a core already running there", async (redirect) => {
    const root = tempDir();
    prior(root);
    if (redirect === "config") writeFileSync(join(root, "config", "herdr-core", "config.toml"), `socket = "${join(root, "elsewhere.sock")}"\n`);
    const env = { ...removable(root, "work"), ...(redirect === "HC_SOCKET" ? { HC_SOCKET: join(root, "elsewhere.sock") } : {}) };
    const log = openLog(join(root, "ovis.log"));
    await startAppCore(bundledHc(root, 0), join(root, "data"), env, log);
    expect(recorded(root)).toBe("ovis\n");
    await new Promise<void>((resolve) => log.end(resolve));
  });

  it.each(["removed", "added"] as const)("keeps the session recorded before when a config redirect is %s while the core starts", async (change) => {
    const root = tempDir();
    prior(root);
    const config = join(root, "config", "herdr-core", "config.toml");
    if (change === "removed") writeFileSync(config, `socket = "${join(root, "elsewhere.sock")}"\n`);
    const start = `if [ "$1" = server ]; then ${change === "removed" ? `rm -f '${config}'` : `printf 'socket = "%s"\\n' '${join(root, "elsewhere.sock")}' > '${config}'`}; fi`;
    const log = openLog(join(root, "ovis.log"));
    await startAppCore(bundledHc(root, 0, start), join(root, "data"), removable(root, "work"), log);
    expect({ recorded: recorded(root), config: existsSync(config) }).toEqual({ recorded: "ovis\n", config: change === "added" });
    await new Promise<void>((resolve) => log.end(resolve));
  });
});

describe("installCore after a rollback", () => {
  it("orders versions by number", () => {
    expect(compareVersions([0, 1, 18], [0, 1, 17])).toBeGreaterThan(0);
    expect(compareVersions([0, 2, 0], [0, 10, 0])).toBeLessThan(0);
    expect(compareVersions([0, 1, 17], [0, 1, 17])).toBe(0);
  });
});

describe("openLog", () => {
  it("keeps the previous run's log as .1", async () => {
    const path = join(tempDir(), "logs", "ovis.log");
    const first = openLog(path);
    await new Promise<void>((resolve) => first.end("first run\n", resolve));
    const second = openLog(path);
    await new Promise<void>((resolve) => second.end("second run\n", resolve));
    expect(readFileSync(`${path}.1`, "utf8")).toBe("first run\n");
    expect(readFileSync(path, "utf8")).toBe("second run\n");
  });

  it("has the file open once it returns, so its folder going away later does not fail the stream", async () => {
    const dir = tempDir();
    const path = join(dir, "ovis.log");
    const log = openLog(path);
    expect(existsSync(path)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
    const failed = new Promise<Error>((resolve) => log.once("error", resolve));
    const closed = new Promise<null>((resolve) => log.once("close", () => resolve(null)));
    log.end("after the folder went\n");
    expect(await Promise.race([failed, closed])).toBeNull();
  });
});

describe("settleLaunch", () => {
  it("leaves no start on its way: a retry whose port cannot be chosen again fails with its reason, each time", async () => {
    let status = { server: "pending", detail: "" };
    const seen: { server: string; detail: string }[] = [];
    // as the app's launch: the status set to pending first, then choosePort rejecting
    const launch = async () => {
      status = { server: "pending", detail: "" };
      throw new Error("listen EACCES: permission denied 127.0.0.1:7317");
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await settleLaunch(launch, (detail) => { status = { server: "failed", detail }; });
      seen.push(status);
    }
    expect(seen).toEqual([
      { server: "failed", detail: "listen EACCES: permission denied 127.0.0.1:7317" },
      { server: "failed", detail: "listen EACCES: permission denied 127.0.0.1:7317" },
    ]);
  });
});

describe("choosePort", () => {
  it("keeps the saved port while it is free", async () => {
    const port = await choosePort(null);
    expect(await choosePort(port)).toBe(port);
  });

  it("takes another port when the saved one is in use", async () => {
    const taken = await new Promise<number>((resolve) => {
      const listener = createServer().listen({ host: "127.0.0.1", port: 0 }, () => {
        const address = listener.address();
        resolve(typeof address === "object" && address !== null ? address.port : 0);
      });
      listeners.push(listener);
    });
    expect(await portFree(taken)).toBe(false);
    const port = await choosePort(taken);
    expect(port).not.toBe(taken);
    expect(port).toBeGreaterThan(0);
  });
});

describe("saved settings", () => {
  it("round-trips, and reads a missing or broken file as nothing saved", () => {
    const dir = tempDir();
    const path = join(dir, "desktop.json");
    expect(readSaved(path)).toEqual({ port: null, server: null });
    writeSaved(path, { port: 4321, server: { pid: 99, bun: "/app/bin/bun", started: "Wed Nov  4 08:00:00 2026" } });
    expect(readSaved(path)).toEqual({ port: 4321, server: { pid: 99, bun: "/app/bin/bun", started: "Wed Nov  4 08:00:00 2026" } });
    writeFileSync(path, "{");
    expect(readSaved(path)).toEqual({ port: null, server: null });
  });
});

describe("endLeftover", () => {
  it.skipIf(!posix)("ends only the same process: this app's server binary serving, started at the recorded time", async () => {
    const programs = fakeServer(`process.on("SIGTERM", () => process.exit(0)); console.log("Ovis listening on http://127.0.0.1:1"); setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    let spawned = 0;
    const server = await startServer(programs, process.env, log, 20_000, () => { spawned += 1; });
    expect(spawned).toBe(1);
    const pid = server.child.pid!;
    const binary = programs.serverBinary;
    const ours = { command: async () => `${binary} serve`, started: async () => "then" };
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, command: async () => `/other/ovis-server serve` })).toBe(false);
    // the same binary running another entry is not the app's server
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, command: async () => `${binary} plugin status` })).toBe(false);
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, command: async () => null })).toBe(false);
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, started: async () => "later" })).toBe(false);
    expect(await endLeftover({ pid, bun: binary, started: null }, ours)).toBe(false);
    expect(server.child.exitCode).toBeNull();
    // Windows quotes a program path with a space in it; a quoted other program is still not ours
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, command: async () => `"/other/ovis-server" serve` })).toBe(false);
    expect(await endLeftover({ pid, bun: binary, started: "then" }, { ...ours, command: async () => `"${binary}" serve` })).toBe(true);
    expect(await server.exited).toBe(0);
    log.end();
  });

  for (const source of ["server/index.ts", "apps/host/index.ts"]) it.skipIf(!posix)(`ends this app's leftover Bun serving ${source}`, async () => {
    const programs = fakeServer(`process.on("SIGTERM", () => process.exit(0)); console.log("Ovis listening on http://127.0.0.1:1"); setInterval(() => {}, 1000);`);
    const log = openLog(join(tempDir(), "ovis.log"));
    const server = await startServer(programs, process.env, log, 20_000);
    const pid = server.child.pid!;
    const legacyBun = join(dirname(programs.server), "bin", "bun");
    const ours = { command: async () => `${legacyBun} ${programs.server}/${source}`, started: async () => "then" };
    try {
      expect(await endLeftover({ pid, bun: legacyBun, started: "then" }, { ...ours, command: async () => `/other/bun ${programs.server}/${source}` })).toBe(false);
      expect(await endLeftover({ pid, bun: legacyBun, started: "then" }, ours)).toBe(true);
      expect(await server.exited).toBe(0);
    } finally { await stopServer(server); log.end(); }
  });

  /**
   * A Windows lookup is PowerShell running a CIM query, and gives null when it is not done in 15 s. A null that was
   * not meant says how long the lookup took and which of these tests' lookups it was (the first can meet a cold PowerShell or CIM), and then
   * how long PowerShell alone takes to start and the same query takes on its own: a slow PowerShell or a stalled CIM.
   */
  let cimLookups = 0;
  const lookedUp = async (what: string, pid: number, field: "command" | "started", lookup: () => Promise<string | null>): Promise<string | null> => {
    cimLookups += 1;
    const nth = cimLookups;
    const began = performance.now();
    const value = await lookup();
    if (value !== null || process.platform !== "win32") return value;
    const took = Math.round(performance.now() - began);
    const timed = async (command: string, args: string[]) => {
      const start = performance.now();
      // 10 s each, so both still report inside the test's 90 s after a lookup that ran into its 15 s
      const { code, output } = await runProcess(command, args, process.env, null, 10_000);
      return `exit ${code} after ${Math.round(performance.now() - start)} ms${output.trim() ? `: ${JSON.stringify(output.trim().slice(0, 200))}` : ""}`;
    };
    const powershell = await timed("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "1"]);
    const cim = await timed(...windowsProcessQuery(pid, field));
    throw new Error(`${what} gave null after ${took} ms (lookup ${nth} of these tests${nth === 1 ? ", the first: PowerShell or CIM may have been cold" : ""}); then PowerShell alone: ${powershell}; the same query again: ${cim}`);
  };

  it("reads a live process's start time and command, and nothing for one that is gone", async () => {
    // ps's `Wed Nov  4 08:00:00 2026`, or CIM's UTC `2026-11-04T08:00:00.1234560Z` on Windows
    expect(await lookedUp("the start time", process.pid, "started", () => processStart(process.pid))).toMatch(process.platform === "win32" ? /^\d{4}-\d\d-\d\dT.*Z$/ : /\d{4}$/);
    expect(processStartSync(process.pid)).toBe(await lookedUp("the start time again", process.pid, "started", () => processStart(process.pid)));
    expect(await lookedUp("the command line", process.pid, "command", () => processCommand(process.pid))).toContain("bun");
    const gone = Bun.spawn(process.platform === "win32" ? ["cmd.exe", "/c", "exit"] : ["true"]);
    await gone.exited;
    expect(await processStart(gone.pid)).toBeNull();
    // each lookup on Windows starts PowerShell for its CIM query: over 5 s for the four on a cold runner, at most 15 s each
  }, 90_000);

  it.skipIf(process.platform !== "win32")("reads a command line whose path is not ASCII whole, as a user name may be", async () => {
    const dir = join(tempDir(), "오비스 사용자");
    mkdirSync(dir);
    const exe = join(dir, "ping.exe");
    copyFileSync(join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "ping.exe"), exe);
    const child = Bun.spawn([exe, "-n", "60", "127.0.0.1"], { stdout: "ignore", stderr: "ignore" });
    try {
      expect(await lookedUp("the non-ASCII command line", child.pid, "command", () => processCommand(child.pid))).toContain(dir);
    } finally {
      child.kill();
      await child.exited;
    }
  }, 90_000);
});
