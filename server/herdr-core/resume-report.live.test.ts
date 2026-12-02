import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { meetsMinVersion } from "../../shared/agent-catalog.ts";
import { IsolatedCore, stoppedCleanly } from "../../scripts/test-hc.ts";
import { HcConnection } from "./connection.ts";
import { platformProcesses, RESUME_REPORT_MIN_VERSION, type ResumeProcesses, ResumeReports } from "./resume-report.ts";

/**
 * A report Ovis writes into a kept terminal's pty, against a real hc in a core of its own: from 0.1.23 hc takes it, and
 * after its holder is killed (as the OOM killer ended every terminal of one) brings the terminal back running the
 * reported command; an older hc is reported nothing. Linux and macOS, where Ovis reports (platformProcesses); runs where
 * OVIS_TEST_HC_BIN names an hc.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const WAIT_MS = 10_000;
const TEST_MS = 60_000;
const MARK = "RESUMED-BY-OVIS";
/** a program that waits, and none of Apple's own: macOS shows no other process the environment of those, the token in it included */
const IDLE = `'${process.execPath}' -e 'setInterval(() => {}, 1 << 30)'`;

type Event = { type: string; terminal?: string; data?: Record<string, unknown> };

const pc = platformProcesses();

describe.skipIf(!bin || pc === null)("resume reports against a real hc", () => {
  let core: IsolatedCore;
  let hc: HcConnection;
  const events: Event[] = [];
  const waiters = new Set<() => void>();
  const until = (label: string, check: () => boolean): Promise<void> => {
    if (check()) return Promise.resolve();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => { waiters.delete(wake); reject(new Error(`no ${label} within ${WAIT_MS}ms`)); }, WAIT_MS);
    const wake = () => { if (check()) { clearTimeout(timer); waiters.delete(wake); resolve(); } };
    waiters.add(wake);
    return promise;
  };

  beforeAll(async () => {
    core = new IsolatedCore(bin!);
    await core.start();
    hc = new HcConnection(() => {
      const child = Bun.spawn([core.bin, "connect"], { env: core.env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      return {
        readable: child.stdout,
        write: (bytes: Uint8Array) => { child.stdin.write(bytes); void child.stdin.flush(); },
        exited: child.exited,
        kill: () => child.kill(),
      };
    });
    let pending = "";
    await hc.open("events.subscribe", {}, {
      onData: (payload) => {
        pending += new TextDecoder().decode(payload);
        for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
          const message = JSON.parse(pending.slice(0, at)) as { method: string; params: Event };
          pending = pending.slice(at + 1);
          if (message.method === "event") events.push(message.params);
        }
        for (const wake of [...waiters]) wake();
      },
      onClose: () => {},
    });
  }, TEST_MS);

  afterAll(async () => {
    hc?.close();
    if (core) expect(stoppedCleanly(await core.stop())).toBe(true);
  }, TEST_MS);

  it("brings a lost kept terminal back on the reported command, from 0.1.23 only", async () => {
    const { address } = await hc.call("terminal.run", { argv: ["sh", "-c", `exec ${IDLE}`], keep: true });
    await until("foreground", () => events.some((event) => event.terminal === address && event.type === "foreground"));
    const written: number[] = [];
    const processes: ResumeProcesses = { ...pc!, write: (tty, text) => {
      const ok = pc!.write(tty, text);
      if (ok) written.push(Number(/pid=(\d+)/.exec(text)![1]));
      return ok;
    } };
    const reports = new ResumeReports({
      hc,
      processes,
      resumeOf: async (terminal) => terminal.address === address ? { key: "live", argv: ["sh", "-c", `echo ${MARK}; exec ${IDLE}`] } : null,
    });
    const before = await hc.call("terminal.get", { terminal: address });
    await reports.sweep();
    const { version } = await hc.hello();
    if (!meetsMinVersion(version, RESUME_REPORT_MIN_VERSION)) {
      expect(written).toEqual([]);
      return;
    }
    expect(written).toEqual([before.foreground!.pid]);

    const status = await hc.call("server.status", {});
    process.kill(status.holder!.pid, "SIGKILL");
    const restarted = () => events.findIndex((event) => event.terminal === address && event.type === "restarted");
    await until("restart", () => restarted() >= 0);
    await until("the resumed program", () => events.slice(restarted()).some((event) => event.terminal === address && event.type === "foreground"
      && (event.data?.["argv"] as string[] | undefined)?.[0] === process.execPath));
    expect((await hc.call("terminal.read", { terminal: address, lines: 50 })).text).toContain(MARK);

    // hc uses a report once: the program it brought back is reported again
    const after = await hc.call("terminal.get", { terminal: address });
    await reports.sweep();
    expect(written).toEqual([before.foreground!.pid, after.foreground!.pid]);
  }, TEST_MS);
});
