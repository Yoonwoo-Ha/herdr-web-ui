import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coreFolder, corePids } from "../../../scripts/test-hc.ts";
import {
  callerEnv,
  callerHome,
  createWithCoreHarness,
  hcBinEnv,
  leftovers,
  NOTHING_LEFT,
  type Run,
  TEST_MS,
  TOOL_ENV,
  WAIT_MS,
} from "./with-core.fixture.ts";

/**
 * The helper's CLI options, stand-in cleanup and --pty paths (no real hc binary required).
 * Real-hc tests live in with-core-live.contract.test.ts and with-core-signals.live.test.ts.
 */
const harness = createWithCoreHarness();
const { helper, standInHc, gatedHc } = harness;

describe("with-core's options", () => {
  it("runs both gate waits through gtimeout found outside the system PATH", async () => {
    const timer = Bun.which("timeout") ?? Bun.which("gtimeout");
    if (!timer) throw new Error("the gate contract needs GNU timeout or gtimeout");
    const tools = join(harness.scratch, "homebrew-bin");
    mkdirSync(tools);
    const log = join(tools, "timer-ran");
    const gtimeout = join(tools, "gtimeout");
    writeFileSync(gtimeout, `#!/bin/sh\necho timer >> '${log}'\nexec '${timer}' "$@"\n`);
    chmodSync(gtimeout, 0o755);
    const path = process.env["PATH"];
    let hc: ReturnType<typeof gatedHc>;
    try {
      process.env["PATH"] = tools;
      hc = gatedHc("portable-gate", { gate: "start" }, "/bin/echo");
    } finally {
      if (path === undefined) delete process.env["PATH"];
      else process.env["PATH"] = path;
    }
    const child = Bun.spawn([hc.path, "server", "start"], { env: TOOL_ENV, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    try {
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited, hc.open()]);
      expect({ out, err, code }).toEqual({ out: "server start\n", err: "", code: 0 });
      expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe("timer\ntimer\n");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
    }
  }, TEST_MS);

  it("sees a detached system command in its run's working directory after the helper exits", async () => {
    const run = helper(["--no-core", "--", "true"], callerEnv());
    expect(await run.exited).toBe(0);
    // No marker in argv or the environment: SIP does not disclose these commands' environments.
    const stray = Bun.spawn(["/bin/sleep", "30"], { env: TOOL_ENV, cwd: run.cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    try {
      expect(leftovers(run)).toEqual({ ...NOTHING_LEFT, processes: [stray.pid] });
    } finally {
      stray.kill();
      await stray.exited;
    }
  }, TEST_MS);

  for (const [what, args, env] of [
    ["an unknown option", ["--frobnicate", "--", "true"], {}],
    ["--size without --pty", ["--no-core", "--size", "40x5", "--", "true"], {}],
    ["a --size that is not COLSxROWS", ["--no-core", "--pty", "--size", "40", "--", "true"], {}],
    ["an --answer that is not y or n", ["--no-core", "--pty", "--answer", "maybe", "--", "true"], {}],
    ["an empty --keys list", ["--no-core", "--pty", "--keys", "", "--", "true"], {}],
    ["no command", ["--no-core"], {}],
    ["a limit that is not a number", ["--limit", "soon", "--", "true"], {}],
    ["a limit longer than a timer holds", ["--no-core", "--limit", "2147484", "--", "true"], {}],
    ["no hc named", ["--", "true"], hcBinEnv(undefined)],
  ] as const) {
    it(`exits 2 on ${what}, before anything runs`, async () => {
      const run = helper([...args], callerEnv(env));
      expect(await run.exited).toBe(2);
      expect(run.stderr()).not.toContain("root=");
      expect(run.stderr().trim().split("\n")).toHaveLength(1);
    }, TEST_MS);
  }

  it("refuses --core-env with a socket outside ~/.cache/ovis-tmp/ before anything runs", async () => {
    const file = join(harness.scratch, "outside.env");
    const marker = join(harness.scratch, "ran");
    writeFileSync(file, "HC_SOCKET=/var/empty/hc.sock\nHC_SESSION=elsewhere\nXDG_RUNTIME_DIR=/var/empty\n");
    const run = helper(["--core-env", file, "--", "sh", "-c", `touch '${marker}'`], callerEnv());
    expect(await run.exited).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(run.stderr()).not.toContain("root=");
  }, TEST_MS);

  it("refuses --core-env with a relative socket, or a socket that is a link out of ~/.cache/ovis-tmp/, before anything runs", async () => {
    // a HOME of the test's own, run from inside its ~/.cache/ovis-tmp/: each input would pass but for the check it tests, on any machine
    const home = join(harness.scratch, "home");
    const trials = join(home, ".cache", "ovis-tmp");
    const links = join(trials, "links");
    const cwd = join(trials, "cwd");
    mkdirSync(links, { recursive: true });
    mkdirSync(cwd);
    // a link to a file that is there and one to nothing, both pointing outside that ~/.cache/ovis-tmp/
    symlinkSync("/bin/sh", join(links, "there.sock"));
    symlinkSync("/var/empty/hc.sock", join(links, "nothing.sock"));
    for (const socket of ["run/hc.sock", join(links, "there.sock"), join(links, "nothing.sock")]) {
      const file = join(harness.scratch, "linked.env");
      const marker = join(harness.scratch, "ran-linked");
      writeFileSync(file, `HC_SOCKET=${socket}\nHC_SESSION=elsewhere\n`);
      const run = helper(["--core-env", file, "--", "sh", "-c", `touch '${marker}'`], callerEnv({ HOME: home }), { cwd });
      expect({ socket, exit: await run.exited, ran: existsSync(marker) }).toEqual({ socket, exit: 2, ran: false });
      expect(run.stderr()).not.toContain("root=");
    }
  }, TEST_MS);

  it("runs a command whose first word starts with a dash after `-- --`, and refuses it as an option after one `--`", async () => {
    const dir = join(harness.scratch, "dash");
    mkdirSync(dir);
    writeFileSync(join(dir, "-dash"), "#!/bin/sh\necho dashed \"$@\"\n");
    chmodSync(join(dir, "-dash"), 0o755);
    const env = callerEnv({ PATH: `${dir}:${process.env["PATH"]}`, ...hcBinEnv(undefined) });
    const ran = helper(["--no-core", "--", "--", "-dash", "x"], env);
    expect(await ran.exited).toBe(0);
    expect(ran.stdout()).toBe("dashed x\n");
    // bun drops a `--` right after the script, so one `--` leaves the dash word where options are read
    const refused = helper(["--", "-dash"], env);
    expect(await refused.exited).toBe(2);
    expect(refused.stderr()).not.toContain("root=");
  }, TEST_MS);

  it("runs the command as the leader of a process group and session of its own", async () => {
    // `s` in ps's state is a session leader on both Linux and macOS.
    const run = helper(["--no-core", "--", "sh", "-c", 'exec /bin/ps -p "$$" -o pid= -o pgid= -o stat='], callerEnv(hcBinEnv(undefined)));
    expect(await run.exited).toBe(0);
    expect(run.stdout().trim()).toMatch(/^([1-9]\d*)\s+\1\s+\S*s\S*$/);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("redirects plugin discovery and status away from the caller's herdr and Ovis", async () => {
    const env = callerEnv({
      HERDR_SOCKET: "/not-the-test/herdr.sock", PORT: "7317",
      HERDR_PLUGIN_CONFIG_DIR: "/not-the-test/config", HERDR_PLUGIN_STATE_DIR: "/not-the-test/state",
      HC_SOCKET: "/not-the-test/hc.sock", ...hcBinEnv(undefined),
    });
    const run = helper(["--no-core", "--", "sh", "-c",
      'printf "%s\\n" "${HERDR_SOCKET-unset}" "$PORT" "$HC_SOCKET" "$HERDR_PLUGIN_CONFIG_DIR" "$HERDR_PLUGIN_STATE_DIR"'], env);
    expect(await run.exited).toBe(0);
    const root = run.stderr().match(/root=(\S+)/)?.[1];
    expect(root).toBeDefined();
    expect(run.stdout().trimEnd().split("\n")).toEqual([
      "unset", "1", `${root}/run/hc.sock`, `${root}/plugin-config`, `${root}/plugin-state`,
    ]);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("--no-core starts no hc: a stand-in hc first on PATH logs nothing", async () => {
    const dir = join(harness.scratch, "standin");
    mkdirSync(dir);
    const log = join(dir, "calls.log");
    writeFileSync(join(dir, "hc"), `#!/bin/sh\necho "$@" >> '${log}'\n`);
    chmodSync(join(dir, "hc"), 0o755);
    const env = callerEnv({ PATH: `${dir}:${process.env["PATH"]}`, ...hcBinEnv(join(dir, "hc")) });
    const run = helper(["--no-core", "--", "sh", "-c", 'test ! -e "$HC_SOCKET" && test "$HOME" != "$CALLER_HOME" && test -z "$HC_TERMINAL_ID"'], { ...env, CALLER_HOME: callerHome });
    expect(await run.exited).toBe(0);
    expect(existsSync(log)).toBe(false);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
    // the stand-in does log when it is run
    expect(await Bun.spawn([join(dir, "hc"), "control"], { env }).exited).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("control\n");
  }, TEST_MS);
});

describe("with-core cleanup with a CLI stand-in", () => {
  for (const mode of ["start", "status", "status-read"] as const) {
    it(`cleans up before the test releases inherited hc pipes: ${mode}`, async () => {
      const dir = mkdtempSync(join(harness.scratch, "pipes-"));
      const gate = join(dir, "gate");
      const seen = join(dir, "seen");
      const python = Bun.which("python3");
      if (!python) throw new Error("the inherited-pipe contract needs Python 3 for SCM_RIGHTS");
      // SCM_RIGHTS transfers the real inherited writers to a child whose handle the test owns. This works for
      // Bun's socketpair-backed pipes too; opening /proc/<pid>/fd cannot duplicate those descriptors.
      const holder = Bun.spawn([python, "-I", "-c", [
        "import contextlib, os, socket, sys",
        "with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:",
        "    server.bind(sys.argv[1])",
        "    server.listen(1)",
        '    print("listening", flush=True)',
        "    conn, _ = server.accept()",
        "    with conn:",
        "        _, fds, _, _ = socket.recv_fds(conn, 1, 2)",
        "    with contextlib.ExitStack() as stack:",
        "        for fd in fds:",
        '            stack.enter_context(os.fdopen(fd, "wb"))',
        '        print("holding", flush=True)',
        "        sys.stdin.read()",
      ].join("\n"), gate], { env: TOOL_ENV, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      const reader = holder.stdout.getReader();
      let output = "";
      let holding = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const until = async (word: string) => {
        const read = async () => {
          while (!output.includes(word)) {
            const part = await reader.read();
            if (part.done) throw new Error(`pipe holder ended before ${word}: ${output}`);
            output += new TextDecoder().decode(part.value);
          }
        };
        try {
          await Promise.race([read(), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`no pipe holder ${word}`)), WAIT_MS);
          })]);
        } finally { clearTimeout(timer); }
      };
      const sendFds = [
        "import socket, sys",
        "with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:",
        "    conn.connect(sys.argv[1])",
        '    socket.send_fds(conn, [b"x"], [1, 2])',
      ].join("\n");
      const path = join(dir, "hc");
      writeFileSync(path, [
        `#!${process.execPath}`,
        'import { existsSync, unlinkSync, writeFileSync } from "node:fs";',
        "const verb = process.argv[3];",
        'if (verb === "start") writeFileSync(process.env.HC_SOCKET, "stand-in");',
        'if (verb === "status") console.log(JSON.stringify({ pid: process.pid }));',
        'if (verb === "stop" && existsSync(process.env.HC_SOCKET)) unlinkSync(process.env.HC_SOCKET);',
        `if (verb === ${JSON.stringify(mode === "start" ? "start" : "status")} && !existsSync(${JSON.stringify(seen)})) {`,
        `  writeFileSync(${JSON.stringify(seen)}, "seen");`,
        '  console.error("stderr prefix");',
        `  const sender = Bun.spawn([${JSON.stringify(python)}, "-I", "-c", ${JSON.stringify(sendFds)}, ${JSON.stringify(gate)}], { env: process.env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });`,
        "  if (await sender.exited !== 0) process.exit(1);",
        "}",
      ].join("\n"));
      chmodSync(path, 0o755);
      const folder = mode === "status-read" ? coreFolder() : null;
      let run: Run | null = null;
      let status: Promise<boolean> | null = null;
      try {
        await until("listening");
        run = folder ? null : helper(["--limit", "1", "--", "/bin/true"], callerEnv(hcBinEnv(path)));
        status = folder ? corePids(path, folder.env).then(() => false, (error: unknown) => error instanceof Error && error.message.includes("exited 124")) : null;
        await until("holding");
        holding = true;
        if (run) {
          await run.line(/with-core: stopped pids=/);
          expect(await run.exited).toBe(124);
          expect(existsSync(run.stderr().match(/root=(\S+)/)![1]!)).toBe(false);
        } else {
          const bounded = await Promise.race([status, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), WAIT_MS); })]);
          expect(bounded).toBe(true);
        }
        expect(holder.exitCode).toBeNull();
        expect(holder.signalCode).toBeNull();
      } finally {
        clearTimeout(timer);
        await holder.stdin.end();
        if (!holding && holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
        await holder.exited;
        reader.releaseLock();
        expect(await new Response(holder.stderr).text()).toBe("");
        if (run) await run.exited;
        if (status) await status;
        if (folder) rmSync(folder.root, { recursive: true, force: true });
      }
      if (run) expect(leftovers(run)).toEqual(NOTHING_LEFT);
    }, TEST_MS);
  }

  for (const verb of ["start", "status", "stop"] as const) {
    it(`an hc server ${verb} that ignores SIGTERM cannot strand cleanup`, async () => {
      const hc = standInHc(`blocked-${verb}`, verb);
      const run = helper(["--limit", "1", "--", "/bin/true"], callerEnv(hcBinEnv(hc.path)));
      // Once the command ended, with-core clears --limit before normal cleanup; its successful exit still wins.
      expect(await run.exited).toBe(verb === "stop" ? 0 : 124);
      expect(readFileSync(hc.log, "utf8")).toContain(`${verb}\n`);
      expect(existsSync(hc.watchdog)).toBe(false);
      expect(leftovers(run)).toEqual(NOTHING_LEFT);
    }, TEST_MS);
  }

  it("a dump WASM failure stops the started core and removes its folder", async () => {
    const hc = standInHc("dump-failure");
    const preload = join(harness.scratch, "fail-dump.js");
    writeFileSync(preload, 'WebAssembly.Module = new Proxy(WebAssembly.Module, { construct() { throw new Error("forced dump WASM failure"); } });\n');
    const run = helper(["--pty", "--dump", "--", "/bin/sh", "-c", "printf rendered"], callerEnv(hcBinEnv(hc.path)), { preload });
    const code = await run.exited;
    expect({
      code, renderingFailed: run.stderr().includes("forced dump WASM failure"),
      calls: readFileSync(hc.log, "utf8").trim().split("\n"), left: leftovers(run),
    }).toEqual({ code: 125, renderingFailed: true, calls: ["start", "status", "stop"], left: NOTHING_LEFT });
  }, TEST_MS);
});

describe("with-core --pty", () => {
  const noHc = () => callerEnv(hcBinEnv(undefined));

  it("--dump preserves the last alternate screen even after the command restores the terminal", async () => {
    const run = helper(["--no-core", "--pty", "--size", "40x5", "--dump", "--", "sh", "-c",
      "printf 'original-screen\\033[?1049h\\033[Hlast-frame\\033[?1049ldetached\\r\\n'"], noHc());
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toMatch(/^last-frame\n+\s*$/m);
    expect(run.stdout()).not.toMatch(/original-screen|detached/);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("runs the command on a pseudo-terminal of the given size, and --dump prints the final cells", async () => {
    const run = helper(["--no-core", "--pty", "--size", "30x4", "--dump", "--", "sh", "-c", "test -t 0 && test -t 1 && stty size && printf hello"], noHc());
    expect(await run.exited).toBe(0);
    // apps/host/pty/host.ts may say first, on stdout, which PTY host it took; the dump is what ends stdout
    expect(run.stdout().endsWith("\n4 30\nhello\n\n\n") || run.stdout() === "4 30\nhello\n\n\n").toBe(true);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("keeps a finite command's exit code when it prints more than the entry runs' transcript cap", async () => {
    const run = helper(["--no-core", "--pty", "--limit", "60", "--dump", "--", "sh", "-c", "head -c 17825793 /dev/zero | tr '\\0' x; exit 7"], noHc());
    expect(await run.exited).toBe(7);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("without --dump passes the output on as it comes", async () => {
    const run = helper(["--no-core", "--pty", "--", "sh", "-c", "printf streamed"], noHc());
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain("streamed");
  }, TEST_MS);

  it("--answer answers the [Y/n] question and --keys are typed only after the first frame", async () => {
    const script = 'printf "start it? [Y/n] "; read a; printf "\\033[?2026h\\033[?2026l"; read b; echo "a=$a b=$b"';
    const run = helper(["--no-core", "--pty", "--answer", "y", "--keys", "x,ctrl+v,y,enter", "--dump", "--", "sh", "-c", script], noHc());
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain("a=y b=xy");
  }, TEST_MS);

  // the queries in the shell's printf notation, and the replies a terminal sends, as hex
  const DA1 = { query: "\\033[c", reply: "1b5b3f36323b323263" };
  const SYNC = { query: "\\033[?2026$p", reply: "1b5b3f323032363b322479" };
  /** each printf, then what the command reads back after it (that many bytes), all printed as hex on one line at the end */
  const readBack = (...steps: [printf: string, bytes: number][]) =>
    `stty raw -echo; ${steps.map(([printf, bytes], i) => `${printf}; r${i}=$(head -c ${bytes} | od -An -tx1 -v | tr -d ' \\n')`).join("; ")}; printf '%s' ${steps.map((_, i) => `"$r${i}"`).join(" ")}; stty sane`;

  it("answers DA1 as a terminal does", async () => {
    const script = readBack([`printf '${DA1.query}'`, 9]);
    const run = helper(["--no-core", "--pty", "--limit", "20", "--dump", "--", "sh", "-c", script], noHc());
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain(DA1.reply);
  }, TEST_MS);

  for (const [what, script, replies] of [
    ["the start probe's queries (those it does not know left unanswered)", readBack([`printf '\\033[?u${SYNC.query}\\033]10;?\\033\\\\\\033]11;?\\033\\\\\\033]12;?\\033\\\\\\033[16t${DA1.query}'`, 20]), [SYNC, DA1]],
    ["DA1 before DECRQM 2026", readBack([`printf '${DA1.query}${SYNC.query}'`, 20]), [DA1, SYNC]],
    // the rest of the cut query is written only once the DA1 reply came back (two reads for certain), and nothing between
    ["a query cut across two reads", readBack([`printf '${DA1.query}\\033[?20'`, 9], ["printf '26$p'", 11]), [DA1, SYNC]],
  ] as const) {
    it(`answers queries in the order they arrive: ${what}`, async () => {
      const run = helper(["--no-core", "--pty", "--limit", "20", "--dump", "--", "sh", "-c", script], noHc());
      expect(await run.exited).toBe(0);
      expect(run.stdout()).toContain(replies.map((answer) => answer.reply).join(""));
    }, TEST_MS);
  }

  it("types --keys only after the probe's last reply", async () => {
    const script = readBack([`printf '${SYNC.query}${DA1.query}\\033[?2026h\\033[?2026l'`, 23]);
    const run = helper(["--no-core", "--pty", "--limit", "20", "--keys", "x,ctrl+b,y", "--dump", "--", "sh", "-c", script], noHc());
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain(`${SYNC.reply}${DA1.reply}780279`);
  }, TEST_MS);

  it("ends a command that outlives --limit through the PTY host, and leaves nothing", async () => {
    const run = helper(["--no-core", "--pty", "--limit", "1", "--", "sh", "-c", "printf running; exec sleep 30"], noHc());
    expect(await run.exited).toBe(124);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);
});
