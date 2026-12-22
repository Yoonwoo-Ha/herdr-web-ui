import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as owner from "../platform/process-owner.ts";
import * as starts from "../platform/process-start.ts";
import { workerRuns } from "./delegation-target.ts";

afterEach(() => mock.restore());

const pin = (pid: number | null, start: number | null) => ({ binding: "b", terminal: "t", agent: "claude", pid, start });

it("tells a running worker, one that ended, and one it cannot look at apart", async () => {
  const worker = Bun.spawn([process.execPath, "-e", "await Bun.sleep(60_000)"]);
  const start = starts.processStartIdentity(worker.pid);
  // Windows tells a process's start by its handle, not here
  if (process.platform !== "win32") expect(workerRuns(pin(worker.pid, start))).toBe(true);
  expect(workerRuns(pin(null, null))).toBeUndefined();
  expect(workerRuns(pin(worker.pid, null))).toBeUndefined();
  worker.kill("SIGKILL");
  await worker.exited;
  expect(workerRuns(pin(worker.pid, start ?? 1))).toBe(false);
});

it("takes a process that only has the worker's number, or is not reaped yet, for no worker, and one it cannot read for no answer", () => {
  if (process.platform === "win32") return;
  const start = starts.processStartIdentity(process.pid)!;
  expect(workerRuns(pin(process.pid, start + 1))).toBe(false);
  const reads = spyOn(starts, "processStartIdentity").mockReturnValue(null);
  expect(workerRuns(pin(process.pid, start))).toBeUndefined();
  reads.mockRestore();
  spyOn(owner, "exitedUnreaped").mockReturnValue(true);
  expect(workerRuns(pin(process.pid, start))).toBe(false);
});
