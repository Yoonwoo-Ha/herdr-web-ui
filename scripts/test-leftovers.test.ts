import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itself } from "../packages/agents/homes.fixture.ts";
import { collectOutput, endLeftovers, fileExit, findLeftovers, findLeftoversIn, leftoverReport, parseStat, RUN_TOKEN, type Leftover } from "./test-leftovers.ts";

// no process group has this number: Linux pids stop at 2^22
const NO_GROUP = 2 ** 30;
const started: Bun.Subprocess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

/** A detached `sleep 30`, once it is one: a look before then would not find the token it is given. */
function detachedSleep(token: string | null): Bun.Subprocess {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env[RUN_TOKEN];
  if (token !== null) env[RUN_TOKEN] = token;
  const child = Bun.spawn(["sleep", "30"], { env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  started.push(child);
  return itself(child);
}

const pids = (list: readonly { pid: number }[] | null | undefined) => (list ?? []).map(({ pid }) => pid);

describe("parseStat", () => {
  it("reads the state, group and start time past a command name that holds a parenthesis and spaces", () => {
    const stat = "42 (a) b (c) S 1 777 777 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 1 0 98765 1234567 300";
    expect(parseStat(42, stat)).toEqual({ pid: 42, state: "S", group: 777, started: "98765", flags: 4194560 });
    expect(parseStat(42, "42 (a) S 1 777")).toBeNull();
  });
});

describe.skipIf(process.platform !== "linux")("on Linux", () => {
  it("finds a detached child, which left the group, by the run's token and names its pid and command", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    expect((await findLeftovers(NO_GROUP, token))?.found).toEqual([{ pid: child.pid, command: "sleep 30", started: expect.any(String), inGroup: false }]);
  });

  it("names a command as it was written, in UTF-8", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const env: Record<string, string | undefined> = { ...process.env, [RUN_TOKEN]: token };
    const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)", "café"], { env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    started.push(child);
    const deadline = Date.now() + 5_000;
    let found = (await findLeftovers(2 ** 30, token))?.found ?? [];
    while (!found.some(({ command }) => command.endsWith(" café")) && Date.now() < deadline) {
      await Bun.sleep(10);
      found = (await findLeftovers(2 ** 30, token))?.found ?? [];
    }
    expect(found.map(({ pid, command }) => [pid, command.split(" ").at(-1)])).toEqual([[child.pid, "café"]]);
  });

  it("passes over a process that neither is in the group nor carries the token", async () => {
    const child = detachedSleep(null);
    expect(pids((await findLeftovers(NO_GROUP, `leftovers-test-${crypto.randomUUID()}`))?.found)).not.toContain(child.pid);
  });

  it("passes over the processes it is told to, such as the group's anchor", async () => {
    const child = detachedSleep(null);
    const token = `leftovers-test-${crypto.randomUUID()}`;
    expect(pids((await findLeftovers(child.pid, token, [process.pid, child.pid]))?.found)).toEqual([]);
    expect(pids((await findLeftovers(child.pid, token))?.found)).toEqual([child.pid]);
  });

  it("finds a process of the group with no token", async () => {
    const child = detachedSleep(null);
    expect((await findLeftovers(child.pid, `leftovers-test-${crypto.randomUUID()}`))?.found).toEqual([{ pid: child.pid, command: "sleep 30", started: expect.any(String), inGroup: true }]);
  });

  it("ends what is still running after the grace and reports it", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    const { left, unknown } = await endLeftovers(NO_GROUP, token, 0);
    expect([pids(left), unknown]).toEqual([[child.pid], false]);
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    expect(leftoverReport(left)).toContain(`pid ${child.pid}: sleep 30`);
  });

  // endLeftovers lists the processes before it returns to this test (the first look is synchronous on Linux), so the
  // child is alive when the grace starts and ends while it runs: a grace that did not look again would report it
  it("does not report a process that ends by itself within the grace", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    const ending = endLeftovers(NO_GROUP, token, 30_000);
    child.kill("SIGTERM");
    expect(await ending).toEqual({ left: [], unknown: false });
    await child.exited;
    expect(child.signalCode).toBe("SIGTERM");
  });
});

describe("a search that fails", () => {
  const seen: Leftover = { pid: 2 ** 30, command: "sleep 30", started: "1", inGroup: false };

  it("keeps what an earlier search found and says the processes could not be listed", async () => {
    let calls = 0;
    const find = async () => (calls++ === 0 ? { found: [seen], pending: [] } : null);
    expect(await endLeftovers(1, "t", 5_000, find)).toEqual({ left: [seen], unknown: true });
  });

  it("fails a file whose test passed when it left a process, its output stayed open, or its processes could not be listed", () => {
    expect(fileExit(0, [], false, true)).toBe(0);
    expect(fileExit(0, [seen], false, true)).toBe(1);
    expect(fileExit(0, [], true, true)).toBe(1);
    expect(fileExit(0, [], false, false)).toBe(1);
    expect(fileExit(3, [], false, true)).toBe(3);
  });
});

describe("a process caught in the middle of its exec", () => {
  // /proc/<pid>/environ reads empty while execve has put in the new program's memory but not yet its environment
  // (the kernel's env_end is still 0): a detached child of the file seen then shows neither the group nor the token
  const STAT = (pid: number, flags: number, started: number) => `${pid} (sleep) S 1 ${pid} ${pid} 0 -1 ${flags} 0 0 0 0 0 0 0 0 20 0 1 0 ${started} 0 0`;
  function fakeProc(entries: { pid: number; flags?: number; started?: number; environ: string; cmdline?: string }[]): string {
    const root = mkdtempSync(join(tmpdir(), "leftovers-proc-"));
    for (const { pid, flags = 4_194_560, started = 5000, environ, cmdline = "" } of entries) {
      mkdirSync(join(root, String(pid)));
      writeFileSync(join(root, String(pid), "stat"), STAT(pid, flags, started));
      writeFileSync(join(root, String(pid), "environ"), environ);
      writeFileSync(join(root, String(pid), "cmdline"), cmdline);
    }
    return root;
  }

  // the owner of a /proc entry is a POSIX user, which the fixture's directories have on Linux
  it.skipIf(process.platform !== "linux")("holds this user's process whose environment reads empty as not yet told, unless it is a kernel thread or older than the file run", () => {
    const token = "mid-exec";
    const root = fakeProc([
      { pid: 41, environ: "" },
      // PF_KTHREAD: a kernel thread has no environment at all, ever
      { pid: 42, flags: 0x0020_0040, environ: "" },
      { pid: 43, environ: `PATH=/bin\0${RUN_TOKEN}=${token}\0`, cmdline: "sleep\x00300\x00" },
      { pid: 44, environ: "PATH=/bin\0" },
      // started before the file run's anchor (an `env -i` daemon, say): not the file's
      { pid: 45, started: 100, environ: "" },
    ]);
    try {
      expect(findLeftoversIn(root, 2 ** 30, token, [], 4000)).toEqual({
        found: [{ pid: 43, command: "sleep 300", started: "5000", inGroup: false }],
        pending: [{ pid: 41, started: "5000" }],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const child: Leftover = { pid: 2 ** 30, command: "sleep 300", started: "1", inGroup: false };
  const pending = { pid: child.pid, started: "1" };
  /** A finder that answers each look in turn, the last one from then on, and counts the looks. */
  // off Linux, endLeftovers lists the processes once more before each kill, to check each one is the same
  const LINUX = process.platform === "linux";
  function scripted(answers: ({ found: Leftover[]; pending: { pid: number; started: string }[] } | null)[]) {
    let calls = 0;
    return { find: async () => answers[Math.min(calls++, answers.length - 1)] ?? null, looks: () => calls };
  }

  it("looks again at once when a look could not tell a process, and reports the file's child it then sees", async () => {
    const { find, looks } = scripted([{ found: [], pending: [pending] }, { found: [child], pending: [] }]);
    expect(await endLeftovers(1, "t", 0, find)).toEqual({ left: [child], unknown: false });
    // the first look, the look again, (off Linux the listing before the kill,) and the one after the kill
    expect(looks()).toBe(LINUX ? 3 : 4);
  });

  it("takes a process whose environment stays empty for not the file's after one look again, and fails nothing", async () => {
    const { find, looks } = scripted([{ found: [], pending: [{ pid: 7, started: "9" }] }]);
    expect(await endLeftovers(1, "t", 5_000, find)).toEqual({ left: [], unknown: false });
    expect(looks()).toBe(2);
  });

  it("tells a child started after the kill too: a known parent, then a child caught mid-exec, then the child", async () => {
    const parent: Leftover = { pid: 2 ** 30 + 1, command: "sh -c leak", started: "1", inGroup: false };
    const { find } = scripted([
      { found: [parent], pending: [] },
      ...(LINUX ? [] : [{ found: [parent], pending: [] }]),
      { found: [], pending: [pending] },
      { found: [child], pending: [] },
      ...(LINUX ? [] : [{ found: [child], pending: [] }]),
      { found: [], pending: [] },
    ]);
    expect((await endLeftovers(1, "t", 0, find)).left).toEqual([parent, child]);
  });

  const stranger = { pid: 7, started: "9" };
  it("keeps a child it found while a look again sees it mid-exec of its own, and lets it go once no look lists it", async () => {
    // found, then listed only as pending (an exec of its own) while a stranger is told: still the file's
    const kept = scripted([{ found: [child], pending: [stranger] }, { found: [], pending: [pending, stranger] }, { found: [], pending: [pending] }, { found: [], pending: [] }]);
    expect(await endLeftovers(1, "t", 0, kept.find)).toEqual({ left: [child], unknown: false });
    // found, then gone from the next look: it ended by itself
    const gone = scripted([{ found: [child], pending: [stranger] }, { found: [], pending: [] }]);
    expect(await endLeftovers(1, "t", 0, gone.find)).toEqual({ left: [], unknown: false });
  });

  it("keeps a child it found into the grace while the grace's looks see it mid-exec of its own, and lets it go once one no longer lists it", async () => {
    const childPending = { pid: child.pid, started: child.started! };
    const kept = scripted([{ found: [], pending: [childPending] }, { found: [child], pending: [] }, { found: [], pending: [childPending] }]);
    expect(await endLeftovers(1, "t", 100, kept.find)).toEqual({ left: [child], unknown: false });
    const gone = scripted([{ found: [], pending: [childPending] }, { found: [child], pending: [] }, { found: [], pending: [] }]);
    // settledLook sleeps 50 ms on the initial pending entry before the grace loop begins; gone exits on the first grace look
    expect(await endLeftovers(1, "t", 5_000, gone.find)).toEqual({ left: [], unknown: false });
  });

  it("keeps a child it found when the look again cannot list the processes, and says so", async () => {
    const { find } = scripted([{ found: [child], pending: [stranger] }, null]);
    expect(await endLeftovers(1, "t", 0, find)).toEqual({ left: [child], unknown: true });
  });
});

describe("a file's output", () => {
  it("is read whole when the stream ends", async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("3 pass\n")); controller.close(); } });
    expect(await collectOutput(stream).within(60_000)).toEqual({ text: "3 pass\n", complete: true });
  });

  it("keeps what was read when something holds the stream open past the limit", async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("partial\n")); } });
    expect(await collectOutput(stream).within(50)).toEqual({ text: "partial\n", complete: false });
  });
});
