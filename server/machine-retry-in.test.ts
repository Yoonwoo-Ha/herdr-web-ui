import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine, MachineEvent } from "../shared/machines.ts";
import type { AgentRowTokens } from "../shared/pane-tokens.ts";
import type { CompletionTracker } from "./completion.ts";
import { subscribeMachineEvents } from "./machine-events.ts";
import { MachineActionRequired, MachineManager } from "./machines.ts";
import type { PushService } from "./push.ts";

type Runtime = { machine: Machine; attempts: number; retry?: ReturnType<typeof setTimeout> };
type Internals = { runtime(machine: Machine): Runtime; machines: Map<string, Runtime>; retryLater(runtime: Runtime): void; reconnect(runtime: Runtime): Promise<void>; lost(runtime: Runtime, generation: number, error: unknown): void };

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

it("tells how long until it tries a PC again on its own only while that try waits", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-retry-at-"));
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("fixture local offline"); });
  const internals = manager as unknown as Internals;
  const reconnect = spyOn(internals, "reconnect").mockImplementation(async () => {});
  cleanups.push(() => { reconnect.mockRestore(); manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = internals.runtime({ id: "pc", kind: "ssh", name: "PC", target: { destination: "pc" }, enabled: true, state: "reconnecting", snapshot: null, error: "ssh: connect to host pc port 22: Connection refused" });
  internals.machines.set("pc", runtime);
  const listed = () => manager.list().find((machine) => machine.id === "pc")!;
  expect(listed().retry_in_ms).toBeUndefined();

  let clock = 1_000;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  cleanups.push(() => now.mockRestore());
  runtime.attempts = 3;
  internals.retryLater(runtime);
  // the fourth try waits 8 s
  expect(listed().retry_in_ms).toBe(8_000);
  clock += 3_000;
  expect(listed().retry_in_ms).toBe(5_000);

  manager.retryNow("pc");
  expect(reconnect).toHaveBeenCalledTimes(1);
  expect(listed().retry_in_ms).toBeUndefined();
});

it("tells how long tries have failed in a row since the PC was last up, never counting a session lost, a sign-in wait or a run a person ended", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-failing-ms-"));
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("fixture local offline"); });
  const internals = manager as unknown as Internals;
  const reconnect = spyOn(internals, "reconnect").mockImplementation(async () => {});
  cleanups.push(() => { reconnect.mockRestore(); manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = internals.runtime({ id: "pc", kind: "ssh", name: "PC", target: { destination: "pc" }, enabled: true, state: "connected", snapshot: null, error: null }) as Runtime & { generation: number };
  internals.machines.set("pc", runtime);
  const listed = () => manager.list().find((machine) => machine.id === "pc")!;
  const fail = (error: string | Error) => internals.lost(runtime, runtime.generation, typeof error === "string" ? new Error(error) : error);
  let clock = 1_000;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  cleanups.push(() => now.mockRestore());

  // a session that was up and is lost: nothing has failed yet, its first try again is waited for
  fail("SSH bridge connection interrupted");
  expect([listed().state, listed().failing_ms]).toEqual(["reconnecting", undefined]);
  clock += 1_000;
  fail("Remote herdr unavailable (503)");
  expect(listed().failing_ms).toBe(0);
  clock += 4_000;
  fail("Remote herdr unavailable (503)");
  expect(listed().failing_ms).toBe(4_000);

  // a try that waits on a Windows sign-in ends the run: the failure after the sign-in starts a new one
  fail(new MachineActionRequired("Sign in to Windows on PC", "windows_login"));
  expect(listed().failing_ms).toBeUndefined();
  clock += 60_000;
  runtime.machine.action_required = null;
  fail("Remote herdr unavailable (503)");
  expect(listed().failing_ms).toBe(0);

  // turned off and on again by a person: a new run too
  clock += 30_000;
  manager.patch("pc", { enabled: false });
  manager.patch("pc", { enabled: true });
  fail("Remote herdr unavailable (503)");
  expect(listed().failing_ms).toBe(0);

  runtime.machine.state = "connected";
  expect(listed().failing_ms).toBeUndefined();
});

it("tells the time left in the machine events SSE and the socket send, read again when sidebar tokens change", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-retry-in-events-"));
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("fixture local offline"); });
  const internals = manager as unknown as Internals;
  const reconnect = spyOn(internals, "reconnect").mockImplementation(async () => {});
  let clock = 1_000;
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  cleanups.push(() => { now.mockRestore(); reconnect.mockRestore(); manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = internals.runtime({ id: "pc", kind: "ssh", name: "PC", target: { destination: "pc" }, enabled: true, state: "reconnecting", snapshot: null, error: "ssh: connect to host pc port 22: Connection refused" });
  internals.machines.set("pc", runtime);
  runtime.attempts = 3;
  internals.retryLater(runtime);
  let changeTokens: (rows: AgentRowTokens | null) => void = () => {};
  const herdrSidebar = { get: () => null, subscribe(listener: (rows: AgentRowTokens | null) => void) { changeTokens = listener; return () => {}; } };
  const told: MachineEvent[] = [];
  const stop = subscribeMachineEvents({ manager, herdrSidebar }, (event) => told.push(event));
  cleanups.push(stop);
  const lastRetryIn = () => told.filter((event): event is Extract<MachineEvent, { type: "machines" }> => event.type === "machines").at(-1)?.machines.find((machine) => machine.id === "pc")?.retry_in_ms;
  expect(lastRetryIn()).toBe(8_000);
  clock += 3_000;
  changeTokens({ rows: null, by_agent: {} });
  expect(lastRetryIn()).toBe(5_000);
});
