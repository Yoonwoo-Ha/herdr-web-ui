import { describe, expect, it } from "bun:test";
import { classifyStart, failureWords, listeningInodes, parseLsofHolder, parseWindowsHolder, portHolder, quitPrompt, refusalWords, reportUrl, requestedAction, runStartAction, withHolder, type PortHolder, type StartAction, type StartActionHost, type StartFailure } from "./startFailure.ts";
import { desktopText, type DesktopLocale } from "./text.ts";
import { readlinkSync } from "node:fs";
import { processStart } from "../../../packages/protocol/desktop-process.ts";
import { HC_UPDATE_REQUIRED, MIN_HC_VERSION } from "../../../packages/protocol/hc-version.ts";

/**
 * What each failure says: captured from real runs where the note says "captured", else the sentence its code writes
 * (apps/host, children.ts) or the format a note names.
 */
const REAL = {
  // captured: the staged ovis-server, PORT= a port another program listens on
  portInUse: "The Ovis server stopped (exit code 1)\nRuntime: herdr-core (OVIS_RUNTIME=herdr-core)\nPTY host: Rust (/opt/Ovis/resources/ovis/server/bin/ovis-pty-sidecar)\nOvis cannot listen on 127.0.0.1:43817: the port is in use. Another app (or Ovis) may already use it; start with another PORT=, or open http://127.0.0.1:43817 if it is this app.\n{\"time\":\"2026-12-17T18:18:35.871Z\",\"event\":\"herdr.rpc.failed\",\"operation\":\"session.snapshot\",\"code\":\"connect_failed\",\"failures\":1}",
  // captured: a second ovis-server on the same hc session as a running one, another state folder
  otherInstance: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis already serves this herdr-core (/tmp/odq/run/herdr-core/qa.sock): the Ovis app (pid 4043173, state folder /tmp/odq/a), open at http://127.0.0.1:45011. Close it to serve the core from this one, or open that one.",
  otherInstanceNoUrl: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis already serves this herdr-core (/tmp/odq/run/herdr-core/qa.sock): close it to serve the core from this one, or open that one.",
  stateFolderHeld: "The Ovis server stopped (exit code 1)\nOvis cannot start: Another Ovis owns this state directory: /home/u/.config/Ovis/server/serve.lock is held. Quit that Ovis first, or give this one its own OVIS_STATE_DIR.",
  // captured: OVIS_STATE_DIR on a folder the account may not write
  stateUnwritable: "The Ovis server stopped (exit code 1)\nOvis cannot start: EACCES: permission denied, mkdir '/tmp/odq/ro/server'.",
  stateReadOnlyFs: "The Ovis server stopped (exit code 1)\nOvis cannot start: EROFS: read-only file system, open '/media/ro/server/telemetry.json'.",
  logUnwritable: "EACCES: permission denied, open '/home/u/.config/Ovis/logs/ovis.log'",
  diskFull: "The Ovis server stopped (exit code 1)\nOvis cannot start: ENOSPC: no space left on device, write.",
  diskFullSaving: "ENOSPC: no space left on device, open '/home/u/.config/Ovis/desktop.json.tmp'",
  // captured: the app's copy of hc deleted from <userData>/bin/hc-…/ (live start on Linux)
  hcCopyGone: "/tmp/ods/hc/ud/bin/hc-0.1.23-10efdba0 holds another hc",
  // captured: startCore through runProcess (bash's exec on Linux and macOS): hc not executable, gone, not a program for this system
  hcNotExecutable: "herdr-core did not start (exit code 126)\novis: line 1: /tmp/odcap/Application Support/Ovis/bin/hc-0.1.23-10efdba0/herdr-core: Permission denied",
  hcGone: "herdr-core did not start (exit code 127)\novis: line 1: /tmp/odcap/Application Support/Ovis/bin/hc-0.1.23-10efdba0/nope: No such file or directory",
  hcWrongFormat: "herdr-core did not start (exit code 126)\novis: line 1: /tmp/odcap/Application Support/Ovis/bin/hc-0.1.23-10efdba0/garbage: cannot execute binary file: Exec format error",
  // bash in another language (its ko translation of "Permission denied"): the exit code says the same
  hcNotExecutableLocalized: "herdr-core did not start (exit code 126)\novis: 줄 1: /home/u/.config/Ovis/bin/hc-0.1.23-10efdba0/herdr-core: 허가 거부",
  // captured with node: its own spawn error (Windows, where nothing goes through bash), on a path with a space
  hcSpawnSpace: "herdr-core did not start (timed out)\nspawn /tmp/odcap/Application Support/Ovis/bin/hc-0.1.23-10efdba0/herdr-core EACCES",
  hcSpawnGoneSpace: "herdr-core did not start (timed out)\nspawn /tmp/odcap/Application Support/Ovis/bin/hc-0.1.23-10efdba0/nope ENOENT",
  hcNotAnswering: "The Ovis server stopped (exit code 1)\nOvis cannot start: no herdr-core found: the app's own hc (OVIS_HC_BIN=/tmp/odq/nope/herdr-core) did not answer `--version` with `hc …` within 10s, nor did herdr-core or hc in ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, mise, Nix, cargo, the PATH or the login shell's PATH. Reinstall the app, or install herdr-core (https://herdr.dev/core)..",
  hcExit: "herdr-core did not start (exit code 1)\nError: failed to bind socket /run/user/1000/herdr-core/default.sock: Address in use",
  hcStartedNoAnswer: "The Ovis server stopped (exit code 1)\nOvis cannot start: herdr-core did not answer: herdr-core was started but does not answer yet: try again in a moment.",
  hcOutdated: `The Ovis server stopped (exit code 1)\nOvis cannot start: ${HC_UPDATE_REQUIRED}.\nClosing the server`,
  // hc (Rust) on Windows: std's io::Error text is the system's message and its code, `<message> (os error N)`
  hcWindowsDiskFull: "herdr-core did not start (exit code 1)\nError: There is not enough space on the disk. (os error 112)",
  hcWindowsDiskFullLocalized: "herdr-core did not start (exit code 1)\nError: 디스크 공간이 부족합니다. (os error 112)",
  hcWindowsDenied: "herdr-core did not start (exit code 1)\nError: Access is denied. (os error 5)",
  bundleMissing: "This build has no bundled herdr-core and Ovis server in /opt/Ovis/resources/ovis. Build it with `bun scripts/build.ts stage` in apps/desktop.",
  serverBinaryGone: "The Ovis server could not run: spawn /opt/Ovis/resources/ovis/server/ovis-server ENOENT",
  serverCrashed: "The Ovis server stopped (exit code 3)\nerror: Cannot find module \"./chunk-x1.js\" from \"/$bunfs/root/ovis-server\"",
  // a warning the server logs and lives on (index.ts, the desktop listener record), then a crash for another reason
  serverCrashedAfterWarning: "The Ovis server stopped (exit code 3)\nCannot record the desktop listener: Error: EACCES: permission denied, open '/home/u/.config/Ovis/desktop.json.listening'\nerror: Cannot find module \"./chunk-x1.js\" from \"/$bunfs/root/ovis-server\"",
  serverSignal: "The Ovis server stopped (signal SIGSEGV)\n",
  // captured: the app's server held from listening (SIGSTOP) during a live start
  serverSlow: "The Ovis server did not start within 60 seconds\nRuntime: herdr-core (OVIS_RUNTIME=herdr-core)\nPTY host: Rust (/opt/Ovis/resources/ovis/server/bin/ovis-pty-sidecar)",
  stoppedLater: "The Ovis server stopped (exit code 137). Its output is in the logs.",
  windowsPortInUse: "The Ovis server stopped (exit code 1)\r\nOvis cannot listen on 127.0.0.1:52011: the port is in use. Another app (or Ovis) may already use it; start with another PORT=, or open http://127.0.0.1:52011 if it is this app.\r\n",
  windowsAccess: "The Ovis server stopped (exit code 1)\r\nOvis cannot start: EPERM: operation not permitted, mkdir 'C:\\Users\\u\\AppData\\Roaming\\Ovis\\server\\agent-tools'.",
  odd: "something nobody wrote down",
};

const cause = (stage: Parameters<typeof classifyStart>[0], text: string, platform: NodeJS.Platform = "linux") => {
  const { cause, action } = classifyStart(stage, text, platform);
  return `${cause}/${action}`;
};
const python: PortHolder = { pid: 77, name: "python3", path: "/usr/bin/python3.12", started: "Thu Dec 17 18:00:00 2026" };

describe("classifyStart: a start failure as one coded cause and its one action", () => {
  it("names each cause from the words the failing step said", () => {
    expect({
      portInUse: cause("server", REAL.portInUse),
      windowsPortInUse: cause("server", REAL.windowsPortInUse),
      otherInstance: cause("server", REAL.otherInstance),
      otherInstanceNoUrl: cause("server", REAL.otherInstanceNoUrl),
      stateFolderHeld: cause("server", REAL.stateFolderHeld),
      stateUnwritable: cause("server", REAL.stateUnwritable),
      stateReadOnlyFs: cause("server", REAL.stateReadOnlyFs),
      windowsAccess: cause("server", REAL.windowsAccess),
      logUnwritable: cause("launch", REAL.logUnwritable),
      diskFull: cause("server", REAL.diskFull),
      diskFullSaving: cause("launch", REAL.diskFullSaving),
      hcCopyGone: cause("core", REAL.hcCopyGone),
      hcNotExecutable: cause("core", REAL.hcNotExecutable),
      hcGone: cause("core", REAL.hcGone),
      hcWrongFormat: cause("core", REAL.hcWrongFormat),
      hcNotExecutableLocalized: cause("core", REAL.hcNotExecutableLocalized),
      hcSpawnSpace: cause("core", REAL.hcSpawnSpace),
      hcSpawnGoneSpace: cause("core", REAL.hcSpawnGoneSpace),
      hcNotAnswering: cause("server", REAL.hcNotAnswering),
      hcExit: cause("core", REAL.hcExit),
      hcStartedNoAnswer: cause("server", REAL.hcStartedNoAnswer),
      hcWindowsDiskFull: cause("core", REAL.hcWindowsDiskFull, "win32"),
      hcWindowsDiskFullLocalized: cause("core", REAL.hcWindowsDiskFullLocalized, "win32"),
      hcWindowsDenied: cause("core", REAL.hcWindowsDenied, "win32"),
      bundleMissing: cause("bundle", REAL.bundleMissing),
      serverBinaryGone: cause("server", REAL.serverBinaryGone),
      serverCrashed: cause("server", REAL.serverCrashed),
      serverCrashedAfterWarning: cause("server", REAL.serverCrashedAfterWarning),
      serverSignal: cause("server", REAL.serverSignal),
      serverSlow: cause("server", REAL.serverSlow),
      stoppedLater: cause("stopped", REAL.stoppedLater),
      odd: cause("server", REAL.odd),
      oddLaunch: cause("launch", REAL.odd),
    }).toEqual({
      portInUse: "port-in-use/retry",
      windowsPortInUse: "port-in-use/retry",
      otherInstance: "other-instance/open-other",
      otherInstanceNoUrl: "other-instance/retry",
      stateFolderHeld: "other-instance/retry",
      stateUnwritable: "state-unwritable/retry",
      stateReadOnlyFs: "state-unwritable/retry",
      windowsAccess: "state-unwritable/retry",
      logUnwritable: "state-unwritable/retry",
      diskFull: "disk-full/retry",
      diskFullSaving: "disk-full/retry",
      hcCopyGone: "hc-missing/reinstall-hc",
      hcNotExecutable: "hc-missing/reinstall-hc",
      hcGone: "hc-missing/reinstall-hc",
      hcWrongFormat: "hc-missing/reinstall-hc",
      hcNotExecutableLocalized: "hc-missing/reinstall-hc",
      hcSpawnSpace: "hc-missing/reinstall-hc",
      hcSpawnGoneSpace: "hc-missing/reinstall-hc",
      hcNotAnswering: "hc-missing/reinstall-hc",
      hcExit: "hc-failed/open-logs",
      hcStartedNoAnswer: "hc-failed/open-logs",
      hcWindowsDiskFull: "disk-full/retry",
      hcWindowsDiskFullLocalized: "disk-full/retry",
      hcWindowsDenied: "state-unwritable/retry",
      bundleMissing: "update-incomplete/reinstall-app",
      serverBinaryGone: "update-incomplete/reinstall-app",
      serverCrashed: "server-crashed/report",
      serverCrashedAfterWarning: "server-crashed/report",
      serverSignal: "server-crashed/report",
      serverSlow: "server-slow/retry",
      stoppedLater: "server-stopped/retry",
      odd: "unknown/report",
      oddLaunch: "unknown/report",
    });
  });

  it("keeps what the action needs: the port, the other Ovis's own address, the folder", () => {
    expect(classifyStart("server", REAL.portInUse).port).toBe(43817);
    expect(classifyStart("server", REAL.windowsPortInUse).port).toBe(52011);
    expect(classifyStart("server", REAL.otherInstance).other).toBe("http://127.0.0.1:45011");
    expect(classifyStart("server", REAL.stateUnwritable).path).toBe("/tmp/odq/ro/server");
    expect(classifyStart("server", REAL.windowsAccess).path).toBe("C:\\Users\\u\\AppData\\Roaming\\Ovis\\server\\agent-tools");
  });

  it("explains an old core without offering to replace it or stop its terminals", () => {
    expect(cause("core", HC_UPDATE_REQUIRED)).toBe("hc-outdated/retry");
    const failure = classifyStart("server", REAL.hcOutdated);
    expect(failure).toMatchObject({ cause: "hc-outdated", action: "retry" });
    for (const locale of ["en", "ko", "ja", "zh"] as const) {
      const text = desktopText(locale);
      const words = failureWords(failure, text);
      expect(words.sentence).toContain(MIN_HC_VERSION);
      expect(words.action).toBe(text("Try again"));
      expect(words.quit).toBeNull();
    }
  });

  it("offers no other Ovis but one on this PC's loopback", () => {
    const remote = REAL.otherInstance.replace("http://127.0.0.1:45011", "http://evil.example:80");
    expect(cause("server", remote)).toBe("other-instance/retry");
    expect(classifyStart("server", REAL.otherInstance.replace("127.0.0.1", "[::1]")).other).toBe("http://[::1]:45011");
  });
});

describe("a busy port: Try again is the action; quitting its holder is only ever asked for", () => {
  const busy = classifyStart("server", REAL.portInUse);
  it("keeps Try again (it starts on another free port) and adds the holder, when one of this account's programs is found", () => {
    expect(withHolder(busy, python)).toMatchObject({ action: "retry", holder: python });
    expect(withHolder(busy, null)).toMatchObject({ action: "retry", holder: null });
  });

  it("offers quitting the holder as a second choice, naming its program and pid", () => {
    const words = failureWords(withHolder(busy, python), desktopText("en"));
    expect([words.action, words.quit?.includes("python3"), words.quit?.includes("77")]).toEqual(["Try again", true, true]);
    expect(failureWords(withHolder(busy, null), desktopText("en")).quit).toBeNull();
  });

  it("asks before quitting it, naming its program, pid and path, and on Windows says it is closed at once", () => {
    const linux = quitPrompt(python, desktopText("en"), "linux");
    const windows = quitPrompt({ pid: 9120, name: "python", path: "C:\\Python312\\python.exe", started: null }, desktopText("en"), "win32");
    expect([linux.message.includes("python3"), linux.message.includes("77"), linux.detail.includes("/usr/bin/python3.12"), windows.detail.includes("C:\\Python312\\python.exe")]).toEqual([true, true, true, true]);
    expect(windows.detail).not.toBe(linux.detail.replace("/usr/bin/python3.12", "C:\\Python312\\python.exe"));
  });
});

describe("requestedAction: main runs only the action the page showed", () => {
  const busy = withHolder(classifyStart("server", REAL.portInUse), python);
  it("runs the shown action, and the quit only for the pid the page named", () => {
    expect(requestedAction(busy, { action: "retry" })).toBe("retry");
    expect(requestedAction(busy, { action: "free-port", pid: 77 })).toBe("free-port");
  });

  it("refuses a click on what is no longer shown: another action, another pid, a quit never offered", () => {
    expect(requestedAction(busy, { action: "free-port", pid: 78 })).toBeNull();
    expect(requestedAction(busy, { action: "free-port" })).toBeNull();
    expect(requestedAction(withHolder(busy, null), { action: "free-port", pid: 77 })).toBeNull();
    expect(requestedAction(classifyStart("core", REAL.hcCopyGone), { action: "retry" })).toBeNull();
    expect(requestedAction(busy, { action: "bogus" })).toBeNull();
    expect(requestedAction(busy, null)).toBeNull();
  });
});

describe("port holders, as each system tells them", () => {
  it("reads the listening sockets of /proc/net/tcp and tcp6 for one port", () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:AB29 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 918273 1 0000000000000000 100 0 0 10 0",
      "   1: 0100007F:AB29 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 111111 1 0000000000000000 20 4 30 10 -1",
      "   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222222 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    expect(listeningInodes(tcp, 43817)).toEqual(["918273"]);
    expect(listeningInodes(tcp, 8080)).toEqual(["222222"]);
    expect(listeningInodes(tcp, 1)).toEqual([]);
  });

  it("counts only listeners that block Ovis's 127.0.0.1 bind: 127.0.0.1 and the wildcards, not another loopback address or ::1", () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0200007F:AB29 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 333333 1 0000000000000000 100 0 0 10 0",
      "   1: 0100007F:AB29 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 918273 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    const tcp6 = [
      "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000000000000000000001000000:AB29 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 444444 1 0000000000000000 100 0 0 10 0",
      "   1: 00000000000000000000000000000000:AB29 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 555555 1 0000000000000000 100 0 0 10 0",
      "   2: 0000000000000000FFFF00000100007F:AB29 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 666666 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    expect(listeningInodes(tcp, 43817)).toEqual(["918273"]);
    expect(listeningInodes(tcp6, 43817)).toEqual(["555555", "666666"]);
  });

  it("reads lsof's -Fpcn fields (macOS), keeping only a process listening where it blocks 127.0.0.1", () => {
    expect(parseLsofHolder("p4242\ncnode\nf23\nn127.0.0.1:43817\n", 43817)).toEqual({ pid: 4242, name: "node", path: null, started: null });
    expect(parseLsofHolder("p4242\ncnode\nf23\nn*:43817\n", 43817)).toMatchObject({ pid: 4242 });
    expect(parseLsofHolder("p10\ncother\nf5\nn127.0.0.2:43817\nf6\nn[::1]:43817\np4242\ncnode\nf23\nn127.0.0.1:43817\n", 43817)).toMatchObject({ pid: 4242, name: "node" });
    expect(parseLsofHolder("p10\ncother\nf5\nn127.0.0.2:43817\n", 43817)).toBeNull();
    expect(parseLsofHolder("", 43817)).toBeNull();
  });

  it("reads the PowerShell lookup's tab-separated pid, name and path (Windows)", () => {
    expect(parseWindowsHolder("9120\tpython\tC:\\Program Files\\Python312\\python.exe\r\n")).toEqual({ pid: 9120, name: "python", path: "C:\\Program Files\\Python312\\python.exe", started: null });
    expect(parseWindowsHolder("9120\tpython\t\r\n")).toEqual({ pid: 9120, name: "python", path: null, started: null });
    expect(parseWindowsHolder("\r\n")).toBeNull();
    expect(parseWindowsHolder("4\tSystem\t\r\n")).toBeNull();
  });
});

it.skipIf(process.platform !== "linux")("portHolder names a real listener of this account by pid, name, file and start time", async () => {
  const child = Bun.spawn([process.execPath, "-e", "const s = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') }); console.log(s.port); setInterval(() => {}, 1e6)"], { stdout: "pipe", stderr: "ignore" });
  try {
    const { value } = await child.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(value).trim());
    const found = await portHolder(port, "linux");
    expect(found).toEqual({ pid: child.pid, name: "bun", path: readlinkSync(`/proc/${child.pid}/exe`), started: await processStart(child.pid) });
    expect(found?.started).not.toBeNull();
  } finally {
    child.kill();
    await child.exited;
  }
}, 15_000);

describe("failureWords: one plain sentence and one action label, in the app's language", () => {
  const causes: StartFailure[] = [
    REAL.portInUse, REAL.otherInstance, REAL.otherInstanceNoUrl, REAL.stateUnwritable, REAL.diskFull, REAL.hcOutdated, REAL.serverCrashed, REAL.serverSlow, REAL.odd,
  ].map((text) => classifyStart("server", text));
  causes.push(classifyStart("core", REAL.hcCopyGone), classifyStart("core", REAL.hcExit), classifyStart("bundle", REAL.bundleMissing), classifyStart("stopped", REAL.stoppedLater), withHolder(causes[0]!, python));
  const locales: DesktopLocale[] = ["en", "ko", "ja", "zh"];

  it("has words for every cause and action in every language, with no placeholder left", () => {
    for (const locale of locales) {
      const text = desktopText(locale);
      for (const failure of causes) {
        const words = failureWords(failure, text);
        for (const shown of [words.sentence, words.action, words.quit ?? "", ...Object.values(quitPrompt(python, text, "win32"))]) expect(shown).not.toMatch(/\{\w+\}/);
        expect(words.sentence.length).toBeGreaterThan(0);
      }
    }
  });

  it("translates every sentence rather than falling back to English", () => {
    for (const locale of ["ko", "ja", "zh"] as const) {
      for (const failure of causes) expect(failureWords(failure, desktopText(locale)).sentence).not.toBe(failureWords(failure, desktopText("en")).sentence);
    }
  });
});

describe("runStartAction: what each action does", () => {
  function host(overrides: Partial<StartActionHost> = {}) {
    const calls: string[] = [];
    const base: StartActionHost = {
      retry: async () => { calls.push("retry"); },
      openExternal: async (url) => { calls.push(`open ${url}`); return true; },
      openLogs: () => { calls.push("logs"); },
      reinstallCore: async () => { calls.push("reinstall-hc"); },
      holderOf: async () => python,
      confirmQuit: async (holder) => { calls.push(`ask ${holder.pid}`); return true; },
      quit: (pid) => { calls.push(`quit ${pid}`); },
      portFreed: async () => true,
      lastFailure: () => null,
      stillShown: () => true,
      facts: { version: "0.5.17", platform: "linux", home: "/home/jane" },
    };
    return { calls, host: { ...base, ...overrides } };
  }
  const run = async (failure: StartFailure, requested: StartAction = failure.action, overrides?: Partial<StartActionHost>) => {
    const { calls, host: h } = host(overrides);
    const result = await runStartAction(failure, requested, "the raw detail in /home/jane/.config/Ovis", h);
    return { calls, result };
  };
  const failure = (action: StartAction, extra: Partial<StartFailure> = {}): StartFailure => ({ cause: "unknown", action, other: null, port: null, path: null, holder: null, ...extra });
  const busy = withHolder(classifyStart("server", REAL.portInUse), python);

  it("retry starts Ovis again, also for a busy port: nothing is quit", async () => {
    expect((await run(failure("retry"))).calls).toEqual(["retry"]);
    expect((await run(busy)).calls).toEqual(["retry"]);
  });

  it("open-other opens the other Ovis's address in the browser, and nothing else", async () => {
    expect((await run(classifyStart("server", REAL.otherInstance))).calls).toEqual(["open http://127.0.0.1:45011"]);
    expect((await run(failure("open-other", { other: "http://evil.example" }))).calls).toEqual([]);
  });

  it("an address the system could not open says so, for the other Ovis, the report and the download alike", async () => {
    const refused = { openExternal: async () => false };
    for (const shown of [classifyStart("server", REAL.otherInstance), classifyStart("server", REAL.serverCrashed), classifyStart("bundle", REAL.bundleMissing)]) {
      expect((await run(shown, undefined, refused)).result).toEqual({ refused: "open-failed" });
    }
    expect(refusalWords({ refused: "open-failed" }, desktopText("ja"))).not.toBe(refusalWords({ refused: "open-failed" }, desktopText("en")));
  });

  it("reinstall-hc puts herdr-core back, then starts Ovis again", async () => {
    expect((await run(classifyStart("core", REAL.hcCopyGone))).calls).toEqual(["reinstall-hc", "retry"]);
  });

  it("an action whose failure is gone by the time its own work is done starts nothing: a newer start owns Ovis", async () => {
    let shown = true;
    const reinstall = await run(classifyStart("core", REAL.hcCopyGone), undefined, { reinstallCore: async () => { shown = false; }, stillShown: () => shown });
    expect(reinstall).toEqual({ calls: [], result: null });
    shown = true;
    const freePort = await run(busy, "free-port", { holderOf: async () => { shown = false; return null; }, stillShown: () => shown });
    expect(freePort).toEqual({ calls: [], result: null });
  });

  it("reinstall-hc that could not reinstall says so, with why, and starts nothing", async () => {
    const { calls, result } = await run(classifyStart("core", REAL.hcCopyGone), undefined, { reinstallCore: async () => { throw new Error("EACCES: permission denied, copyfile"); } });
    expect({ calls, result }).toEqual({ calls: [], result: { refused: "reinstall-failed", reason: "EACCES: permission denied, copyfile" } });
    expect(refusalWords(result!, desktopText("en"))).not.toBe(refusalWords({ refused: "reinstall-no-help" }, desktopText("en")));
  });

  it("reinstall-hc after which herdr-core still does not start says the reinstall did not help", async () => {
    const still = classifyStart("core", REAL.hcExit);
    const { calls, result } = await run(classifyStart("core", REAL.hcCopyGone), undefined, { lastFailure: () => still });
    expect(calls).toEqual(["reinstall-hc", "retry"]);
    expect(result).toEqual({ refused: "reinstall-no-help" });
  });

  it("open-logs shows the logs folder", async () => {
    expect((await run(classifyStart("core", REAL.hcExit))).calls).toEqual(["logs"]);
  });

  it("free-port asks first, then quits the very program that still holds the port, then starts Ovis again", async () => {
    expect((await run(busy, "free-port")).calls).toEqual(["ask 77", "quit 77", "retry"]);
  });

  it("free-port the user cancels quits nothing and starts nothing", async () => {
    expect((await run(busy, "free-port", { confirmQuit: async () => false })).calls).toEqual([]);
  });

  it("free-port quits nothing when another program holds the port by now, or none does: it starts again", async () => {
    expect((await run(busy, "free-port", { holderOf: async () => ({ ...python, pid: 78 }) })).calls).toEqual(["retry"]);
    expect((await run(busy, "free-port", { holderOf: async () => ({ ...python, name: "nginx" }) })).calls).toEqual(["retry"]);
    expect((await run(busy, "free-port", { holderOf: async () => ({ ...python, started: "Thu Dec 17 19:00:00 2026" }) })).calls).toEqual(["retry"]);
    expect((await run(busy, "free-port", { holderOf: async () => null })).calls).toEqual(["retry"]);
  });

  it("free-port never quits a holder whose start time is not known: the same pid may be another program", async () => {
    const unproven = withHolder(classifyStart("server", REAL.portInUse), { ...python, started: null });
    expect((await run(unproven, "free-port", { holderOf: async () => ({ ...python, started: null }) })).calls).toEqual(["retry"]);
  });

  it("free-port looks again after the dialog: a pid that became another program (exec) or a reused pid is never quit", async () => {
    let lookups = 0;
    const became = (changed: PortHolder | null) => async () => (++lookups === 1 ? python : changed);
    lookups = 0;
    const exec = await run(busy, "free-port", { holderOf: became({ ...python, name: "sleep", path: "/usr/bin/sleep" }) });
    expect(exec).toEqual({ calls: ["ask 77"], result: { refused: "holder-changed", holder: { ...python, name: "sleep", path: "/usr/bin/sleep" } } });
    lookups = 0;
    const reused = await run(busy, "free-port", { holderOf: became({ ...python, started: "Thu Dec 17 19:00:00 2026" }) });
    expect(reused.calls).toEqual(["ask 77"]);
    expect(reused.result).toMatchObject({ refused: "holder-changed" });
  });

  it("free-port whose holder let go of the port while the dialog was open quits nothing and starts again", async () => {
    let lookups = 0;
    expect((await run(busy, "free-port", { holderOf: async () => (++lookups === 1 ? python : null) })).calls).toEqual(["ask 77", "retry"]);
  });

  it("free-port runs nothing when the failure it was asked for is gone by the time the dialog closes (a restart from the tray)", async () => {
    let shown = true;
    const restartedMeanwhile = { confirmQuit: async () => { shown = false; return true; }, stillShown: () => shown };
    expect(await run(busy, "free-port", restartedMeanwhile)).toEqual({ calls: [], result: null });
  });

  it("free-port whose program had already ended counts it as gone, not as still holding the port", async () => {
    const ended = Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    expect(await run(busy, "free-port", { quit: () => { throw ended; } })).toEqual({ calls: ["ask 77", "retry"], result: null });
  });

  it("free-port whose program does not let go says so and starts nothing", async () => {
    const { calls, result } = await run(busy, "free-port", { portFreed: async () => false });
    expect(calls).toEqual(["ask 77", "quit 77"]);
    expect(result).toEqual({ refused: "port-held", name: "python3" });
  });

  it("report opens a new issue naming the cause, the version and the platform, with the raw detail, home folder hidden", async () => {
    const { calls } = await run(classifyStart("server", REAL.serverCrashed));
    expect(calls.length).toBe(1);
    const url = new URL(calls[0]!.slice("open ".length));
    expect({ origin: url.origin, path: url.pathname }).toEqual({ origin: "https://github.com", path: "/ovis-sh/ovis/issues/new" });
    const body = url.searchParams.get("body") ?? "";
    expect([url.searchParams.get("title")?.includes("server-crashed"), body.includes("0.5.17"), body.includes("linux"), body.includes("the raw detail in ~/.config/Ovis"), body.includes("/home/jane")]).toEqual([true, true, true, true, false]);
  });

  it("reinstall-app opens the site the app is downloaded from", async () => {
    expect((await run(classifyStart("bundle", REAL.bundleMissing))).calls).toEqual(["open https://ovis.sh/"]);
  });
});

describe("reportUrl", () => {
  const body = (detail: string, platform: string, home: string) => new URL(reportUrl(classifyStart("server", REAL.odd), detail, { version: "0.5.17", platform, home })).searchParams.get("body") ?? "";

  it("writes the home folder as ~ only where the whole folder is named, not a longer name it begins", () => {
    expect(body("open '/home/jan/x' and /home/janet/y; cwd /home/jan", "linux", "/home/jan")).toContain("open '~/x' and /home/janet/y; cwd ~");
  });

  it("on Windows matches the home folder in any case and with either slash", () => {
    const shown = body("C:\\Users\\jane\\a, c:\\users\\JANE\\b, C:/Users/jane/c and C:\\Users\\janet\\d", "win32", "C:\\Users\\jane");
    expect(shown).toContain("~\\a, ~\\b, ~/c and C:\\Users\\janet\\d");
  });

  it("keeps the address within what a browser opens, cutting the detail from its start", () => {
    const long = `${"x".repeat(20_000)}THE END`;
    const url = reportUrl(classifyStart("server", REAL.odd), long, { version: "0.5.17", platform: "win32", home: "C:\\Users\\jane" });
    expect(url.length).toBeLessThanOrEqual(8_000);
    expect(new URL(url).searchParams.get("body")).toContain("THE END");
  });
});
