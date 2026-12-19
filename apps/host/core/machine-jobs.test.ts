import { describe, expect, it, spyOn } from "bun:test";
import { fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HcReplyError } from "../../../packages/hc/connection.ts";
import type { Terminal, TerminalRunParams } from "../../../packages/hc/hc-api.generated.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { MachineJobs, type JobConnection } from "./machine-jobs.ts";

const command = { key: "unique-1", argv: ["echo", "sample argument"], cwd: "/tmp" };
function fixture() {
  const calls: string[] = [];
  const state = { lose: false, loseOutput: false, delay: false, output: "partial", matching: true, granted: true };
  const created = Promise.withResolvers<void>();
  let terminal: Terminal;
  const connection: JobConnection = {
    core: "desk",
    check: () => { if (!state.granted) throw new Error("revoked"); },
    hc: {
      call: async (method: string, params: TerminalRunParams & { terminal?: string }, _timeout: number, _signal: AbortSignal, guard: () => void) => {
        guard();
        calls.push(method);
        if (method === "terminal.run") {
          terminal = { ...params, address: "t5", argv: [...command.argv], name: params.name!, cwd: command.cwd, labels: params.labels!,
            state: "live", created_ms: 10, cols: 90, rows: 32, screen: "main", identity: "first" };
          if (state.delay) await created.promise;
          if (state.lose) throw new Error("reply lost");
        }
        if (method === "terminal.read" && state.loseOutput) throw new Error("transient output failure");
        if (method === "terminal.read") return { text: state.output, complete: true };
        if (method === "terminal.kill") {
          expect(params.terminal).toBe(terminal.name!);
          terminal = { ...terminal, state: "finished", signal: 15, finished_ms: Date.now() };
        }
        return state.matching ? terminal : { ...terminal, identity: "replacement" };
      },
    } as never,
  };
  return { connection, calls, state, created };
}

const signal = () => new AbortController().signal;
describe("native long jobs", () => {
  it.skipIf(process.platform === "win32")("refuses an unsynced reservation and releases its unused key", () =>
    withTempDir("jobs-sync-", async dir => {
      const { connection, calls } = fixture();
      const jobs = new MachineJobs(dir);
      const flush = privateStateFs.fsyncSync;
      const fault = spyOn(privateStateFs, "fsyncSync").mockImplementation(fd => {
        if (fstatSync(fd).isDirectory()) throw new Error("no directory sync");
        flush(fd);
      });
      try {
        await expect(jobs.start(connection, command)).rejects.toMatchObject({ code: "job_unavailable" });
        expect(calls).toEqual([]);
        expect(jobs.list()).toEqual([]);
      } finally { fault.mockRestore(); }
      expect(await new MachineJobs(dir).start(connection, command)).toMatchObject({ state: "running" });
      expect(calls).toEqual(["terminal.run"]);
    }));

  it("preserves a confirmed exit while retrying missing output across restarts", () =>
    withTempDir("jobs-output-", async dir => {
      const { connection, state, calls } = fixture();
      const jobs = new MachineJobs(dir);
      const job = await jobs.start(connection, command);
      state.loseOutput = true;
      const exit = await jobs.read(connection, job.id, 0, true, signal());
      expect(exit).toMatchObject({ state: "finished", signal: 15 });
      expect(exit.output).toBeUndefined();
      jobs.stop();
      const next = new MachineJobs(dir);
      state.matching = false;
      expect(await next.read(connection, job.id, 0, false, signal())).toEqual(exit);
      state.matching = true;
      state.loseOutput = false;
      state.output = "last message";
      const recovered = await next.read(connection, job.id, 0, false, signal());
      expect(recovered).toEqual({ ...exit, output: "last message", truncated: false });
      next.stop();
      expect(await new MachineJobs(dir).read(connection, job.id, 0, false, signal())).toEqual(recovered);
      expect(calls.filter(method => method === "terminal.read")).toHaveLength(2);
      expect(calls.filter(method => method === "terminal.kill")).toHaveLength(1);
    }));

  it("reserves the key before launch, refuses a conflicting reuse, and never records argv", () => withTempDir("jobs-", async dir => {
    const { connection, state, calls, created } = fixture();
    const jobs = new MachineJobs(dir);
    state.delay = true;
    const first = jobs.start(connection, command);
    const second = await jobs.start(connection, command);
    expect(second.state).toBe("starting");
    await expect(jobs.start(connection, { ...command, cwd: "/" })).rejects.toMatchObject({ code: "job_key_reused" });
    expect(calls).toEqual(["terminal.run"]);
    expect(readFileSync(join(dir, "machine-jobs-v1.json"), "utf8")).not.toContain(command.argv[1]!);
    created.resolve();
    expect(await first).toMatchObject({ id: second.id, state: "running" });
  }));

  it("recovers a lost receipt across restart by the original terminal, including bounded output", () => withTempDir("jobs-", async dir => {
    const { connection, state, calls } = fixture();
    state.lose = true;
    const first = new MachineJobs(dir);
    const job = await first.start(connection, command);
    expect(job.state).toBe("unknown");
    first.stop();
    const next = new MachineJobs(dir);
    expect((await next.start(connection, command)).id).toBe(job.id);
    expect(await next.read(connection, job.id, 0, false, signal())).toMatchObject({ state: "running", terminalId: "t5", output: "partial" });
    state.output = "x".repeat(20_000) + "tail";
    const cancelled = await next.read(connection, job.id, 0, true, signal());
    expect(cancelled).toMatchObject({ state: "finished", signal: 15, truncated: true });
    expect(cancelled.output!.length).toBe(16_384);
    expect(cancelled.output!.endsWith("tail")).toBe(true);
    next.stop();
    const reopened = new MachineJobs(dir);
    expect(await reopened.read(connection, job.id, 0, true, signal())).toEqual(cancelled);
    expect(reopened.list()[0]).not.toHaveProperty("output");
    expect(calls.filter(method => method === "terminal.run")).toHaveLength(1);
    expect(calls.filter(method => method === "terminal.kill")).toHaveLength(1);
  }));

  it("reclaims a confirmed missing terminal at capacity without freeing the original request key", () =>
    withTempDir("jobs-limit-", async dir => {
      const { connection, state, calls } = fixture();
      const jobs = new MachineJobs(dir);
      state.lose = true;
      const lost = await jobs.start(connection, command);
      for (let index = 1; index < 128; index++) await jobs.start(connection, { ...command, key: "k" + index });
      const fresh = { ...command, key: "k129" };
      await expect(jobs.start(connection, fresh)).rejects.toMatchObject({ code: "job_limit" });
      const gone = { ...connection, hc: { call: async () => { throw new HcReplyError("not_found", "gone"); } } };
      expect(await jobs.read(gone, lost.id, 0, false, signal())).toMatchObject({ state: "unknown", reason: "terminal_missing" });
      state.lose = false;
      expect((await jobs.start(connection, fresh)).state).toBe("running");
      jobs.stop();
      const next = new MachineJobs(dir);
      expect(next.list()).toHaveLength(128);
      await expect(next.start(connection, command)).rejects.toMatchObject({ code: "job_key_reused" });
      expect(calls.filter(call => call === "terminal.run")).toHaveLength(129);
    }), 30_000);

  it("refuses to stop a different core or replacement terminal and sends nothing on revocation", async () => {
    const { connection, calls, state } = fixture();
    const jobs = new MachineJobs();
    const job = await jobs.start(connection, command);
    expect(await jobs.read({ ...connection, core: "other" }, job.id, 0, true, signal())).toMatchObject({ state: "unknown" });
    state.matching = false;
    expect(await jobs.read(connection, job.id, 0, true, signal())).toMatchObject({ state: "unknown" });
    state.granted = false;
    await expect(jobs.read(connection, job.id, 0, true, signal())).rejects.toThrow("revoked");
    expect(calls).toEqual(["terminal.run", "terminal.get"]);
  });
});
