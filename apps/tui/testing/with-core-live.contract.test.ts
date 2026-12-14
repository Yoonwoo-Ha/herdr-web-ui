import { describe, expect, it } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { IsolatedCore, pidAlive } from "../../../scripts/test-hc.ts";
import {
  callerEnv,
  callerHome,
  createWithCoreHarness,
  leftovers,
  NOTHING_LEFT,
  OLD_TOKEN,
  PROBE_ECHO,
  TEST_MS,
} from "./with-core.fixture.ts";

/**
 * The helper against a real hc where OVIS_TEST_HC_BIN names one: isolation, exit codes, synchronized
 * output, --limit, failed stop cleanup and --core-env. Signal handling runs in with-core-signals.live.test.ts.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const harness = createWithCoreHarness(bin);
const { helper, gatedHc } = harness;

describe.skipIf(!bin)("with-core against a real hc", () => {
  it("gives the command an isolated core and none of the caller's settings", async () => {
    const check = [
      'test -S "$HC_SOCKET"', 'test -z "$HC_TERMINAL_ID"', 'test -z "$HC_TERMINAL_SOCKET"', 'test -z "$HC_SCOPE"', 'test -z "$OVIS_TOKEN"', `test -z "$${OLD_TOKEN}"`,
      'test -z "$OVIS_TEST_HC_BIN"', 'test -n "$HERDR_TEST_SESSION"', `test "$HOME" != '${callerHome}'`, 'test "$HC_SESSION" != default', 'echo isolated',
    ].join(" && ");
    const run = helper(["--", "sh", "-c", check], callerEnv({ OVIS_TEST_HC_BIN: bin, HC_TERMINAL_SOCKET: "/run/user/0/elsewhere.sock" }));
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain("isolated");
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("passes the command's exit code through, 128 plus the signal for a command a signal ended", async () => {
    const failing = helper(["--", "sh", "-c", "exit 7"], callerEnv({ OVIS_TEST_HC_BIN: bin }));
    expect(await failing.exited).toBe(7);
    expect(leftovers(failing)).toEqual(NOTHING_LEFT);
    const signalled = helper(["--", "sh", "-c", "kill -TERM $$"], callerEnv({ OVIS_TEST_HC_BIN: bin }));
    expect(await signalled.exited).toBe(128 + constants.signals.SIGTERM);
    expect(leftovers(signalled)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("a program that enters through apps/tui/host detects synchronized output and gets exactly the typed --keys", async () => {
    const run = helper(["--limit", "20", "--pty", "--size", "100x30", "--keys", "a,b,ctrl+b", "--", process.execPath, PROBE_ECHO], callerEnv({ OVIS_TEST_HC_BIN: bin }));
    expect(await run.exited).toBe(0);
    expect(run.stdout()).toContain("SYNC true\r");
    // a read may cut the typed text in two: text events are taken a character at a time
    const events = [...run.stdout().matchAll(/EVENT ([^\r]*)\r/g)].flatMap(([, event]) => (event!.startsWith("text ") ? event!.slice(5).split("") : [event!]));
    expect(events).toEqual(["a", "b", "key ctrl+B"]);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("--limit ends the command and still cleans up", async () => {
    const started = Date.now();
    const run = helper(["--limit", "2", "--", "sh", "-c", "echo running $$; exec sleep 30"], callerEnv({ OVIS_TEST_HC_BIN: bin }));
    const command = Number((await run.line(/running (\d+)/))[1]);
    expect(await run.exited).toBe(124);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(pidAlive(command)).toBe(false);
    expect(leftovers(run)).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("a stop that does nothing: the recorded core and holder are killed, and the run fails", async () => {
    const hc = gatedHc("nostop", { noStop: true });
    // a terminal of the command's own: its core then has a holder, whose pid is read before the stop
    const script = join(harness.scratch, "run-terminal.ts");
    writeFileSync(script, [
      `import { HcConnection } from ${JSON.stringify(join(import.meta.dir, "../../../packages/hc/connection.ts"))};`,
      `import { connectCoreSocket } from ${JSON.stringify(join(import.meta.dir, "../../../packages/hc/socket-transport.ts"))};`,
      "const transport = await connectCoreSocket(process.env.HC_SOCKET!);",
      "const hc = new HcConnection(() => transport);",
      'await hc.call("terminal.run", { argv: ["sleep", "1000"] });',
      "hc.close();",
    ].join("\n"));
    const run = helper(["--", process.execPath, script], callerEnv({ OVIS_TEST_HC_BIN: hc.path }));
    expect(await run.exited).not.toBe(0);
    expect(run.stderr()).toMatch(/killed=\d+,\d+/);
    expect({ ...leftovers(run), socket: false }).toEqual(NOTHING_LEFT);
  }, TEST_MS);

  it("--core-env runs the command against a core named in a file under ~/.cache/ovis-tmp/, and starts nothing", async () => {
    const core = new IsolatedCore(bin!);
    harness.setOwnCore(core);
    try {
      await core.start();
      const inside = core.socket.startsWith(`${callerHome}/.cache/ovis-tmp/`);
      const file = join(harness.scratch, "core.env");
      writeFileSync(file, Object.entries(core.env).filter(([key]) => key.startsWith("HC_") || key.startsWith("XDG_")).map(([key, value]) => `export ${key}='${value}'`).join("\n"));
      const run = helper(["--core-env", file, "--", "sh", "-c", `test "$HC_SOCKET" = '${core.socket}' && test -S "$HC_SOCKET" && test "$HOME" != '${callerHome}'`], callerEnv({ OVIS_TEST_HC_BIN: undefined }));
      // outside ~/.cache/ovis-tmp (a CI runner's temp folder) the same file is refused
      expect(await run.exited).toBe(inside ? 0 : 2);
      expect(existsSync(core.socket)).toBe(true);
    } finally {
      // still named while it stops: a signal's teardown awaits the same stop
      const report = await core.stop();
      harness.setOwnCore(null);
      expect({ killed: report.killed, alive: report.alive, rootGone: report.rootGone }).toEqual({ killed: [], alive: [], rootGone: true });
    }
  }, TEST_MS);
});
