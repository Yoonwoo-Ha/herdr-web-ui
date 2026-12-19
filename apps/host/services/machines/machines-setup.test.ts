/**
 * Pins MachineManager's setup and install group on a real manager over a temp dir: setup and its run, install and the
 * connect after it, the address lookups before them, the install's card, a job's approve, answer and cancel, the
 * preparation's and the own update's view of the manager, and the bridge's verification. Each decision, refusal and
 * write here is a row a moved or reordered step changes. Only the edges are stand-ins: SSH, the installer's runs and
 * the bridge's HTTP answers.
 */
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type Machine, type MachineEvent, type PcInstallJob, type SetupJob, type SshTarget } from "../../../../packages/protocol/machines.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { MachineActionRequired } from "./machine-setup.ts";
import { MachineManager, PcUpdateRefused } from "./machines.ts";
import { ADDRESS_PC_UPDATES, HC_MACHINE_MANAGED, JOBS_FULL, PREVIEW_INSTALLS_NOTHING, PREVIEW_NO_ACCOUNT_ADD, RELAY_PC_UPDATES, UNREAD_RELEASE } from "./machines-parts.ts";
import type { InstallConnect } from "./pc-install.ts";
import { SshConnection } from "./ssh.ts";
import { forgetSshAddresses, literalAddress, sshAddresses } from "./ssh-address.ts";

const SAVED = "00000000-0000-4000-8000-0000000000aa";
const LAB: SshTarget = { destination: "me@lab.invalid" };

type Rt = {
  machine: Machine; generation: number; triedAt?: number; ssh?: SshConnection; updateCancelled?: boolean; remoteRevision?: string;
  installFix?: { mode: "replace" | "restart"; pid: number; target: SshTarget; token?: string; socket?: string };
  ownJob?: { id: string; abort: AbortController; asked?: boolean; finished?: Promise<void> } | undefined;
};
type Job = {
  public: SetupJob; update: boolean; auto: boolean; abort: AbortController; timer: ReturnType<typeof setTimeout>; finished: Promise<void>;
  pending?: { resolve(value: string): void; reject(error: Error): void }; ssh?: SshConnection; runtime?: Rt; fromInstall?: boolean; expectedRevision?: string;
  ownCancel?: () => Promise<string>; closing?: boolean; cancelling?: Promise<void>; timedOut?: boolean; headlessStart?: boolean; installationApproved?: boolean;
  accountAdd?: Record<string, unknown>; offeredRevision?: string; defaultSocket?: boolean;
};
type Internals = {
  machines: Map<string, Rt>; jobs: Map<string, Job>;
  installer: { start(request: unknown): PcInstallJob; runningAt(target: SshTarget): unknown; runningFor(id: string): unknown; running(): { target: SshTarget }[] };
  remoteDiagnostics: { failed(id: string, reason: string, details: unknown): void };
  profileState: { allowConnection(id: string, target: SshTarget): void; approve(id: string, target: SshTarget): void };
  reconnect(runtime: Rt): Promise<void>; prepare(runtime: Rt, job?: Job): Promise<void>; observe(runtime: Rt): Promise<void>; persist(): void;
  retryLater(runtime: Rt): void; disconnect(runtime: Rt): void; nextOwn(): void; updateOwn(runtime: Rt, shown?: string): string; emit(event?: MachineEvent): void;
  stage(job: Job, phase: SetupJob["phase"], step: unknown): void; step(job: Job, step: unknown): void; showUpdate(job: Job): void; wait(job: Job): Promise<string>;
  progress(job: Job, stage: string, done: number, total: number | null): void; mayManageBridge(runtime: Rt): boolean; pause(signal?: AbortSignal): Promise<void>;
  tunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<{ url: string; token: string }>;
  ownOffer(...args: unknown[]): unknown; runOwnUpdate(...args: unknown[]): unknown;
  installConnect: InstallConnect; showInstall(job: PcInstallJob): void; cancelJob(id: string, timedOut?: boolean, asked?: boolean): void;
  verify(ssh: SshConnection, descriptor: BridgeDescriptor, expectedSocket: string, forReplacement?: boolean, discover?: boolean): Promise<{ endpoint: { url: string; token: string }; identity: unknown }>;
  prepareManager: Record<string, unknown> & { stopped: boolean; previewProfile: boolean; sshDir: string; stateDir: string; machines: unknown };
  ownUpdateManager: Record<string, unknown> & { stopped: boolean; ownUpdateCheckMs: number; ownUpdateStartMs: number };
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  const failures: unknown[] = [];
  try {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try { await cleanup(); } catch (error) { failures.push(error); }
    }
  } finally {
    mock.restore();
    forgetSshAddresses();
  }
  if (failures.length > 0) throw new AggregateError(failures, "a fixture's cleanup failed");
});

/** How the stand-in SSH answers a start: `hold` waits until the connection is closed; a function decides. */
type SshAnswer = "hold" | "connect" | Error | ((ssh: SshConnection, prompt: ((prompt: string, hostKey: boolean) => Promise<string>) | undefined) => Promise<void>);

function fixture(options: ConstructorParameters<typeof MachineManager>[4] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-machines-setup-"));
  writeFileSync(join(dir, "machines.json"), JSON.stringify([{ id: SAVED, name: "Lab", target: LAB, enabled: true }]));
  spyOn(MachineManager.prototype as unknown as Internals, "reconnect").mockImplementation(async () => {});
  const resolved: string[] = [];
  spyOn(sshAddresses, "resolve").mockImplementation(async (target) => { resolved.push(`${target.destination}:${target.port ?? ""}`); return literalAddress(target); });
  forgetSshAddresses();
  const trace: string[] = [];
  const prompts: (((prompt: string, hostKey: boolean) => Promise<string>) | undefined)[] = [];
  const closers = new Map<SshConnection, () => void>();
  let answer: SshAnswer = "hold";
  spyOn(SshConnection.prototype, "start").mockImplementation(function (this: SshConnection, prompt) {
    trace.push(`ssh.start ${this.target.destination}`);
    prompts.push(prompt);
    const how = answer;
    if (how === "connect") return Promise.resolve();
    if (how instanceof Error) return Promise.reject(how);
    if (how === "hold") return new Promise<void>((_, reject) => { closers.set(this, () => reject(new Error("SSH connection closed"))); });
    return how(this, prompt);
  });
  spyOn(SshConnection.prototype, "close").mockImplementation(function (this: SshConnection) { trace.push(`ssh.close ${this.target.destination}`); closers.get(this)?.(); });
  spyOn(SshConnection.prototype, "connected").mockImplementation(() => false);
  // a local herdr that never answers: its refresh tells no listener anything while a pin counts what it is told
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}), options);
  const internals = manager as unknown as Internals;
  cleanups.push(async () => {
    // the stand-in jobs a pin set by hand are not the manager's to cancel at its stop
    for (const [id, job] of internals.jobs) if (!job.abort) internals.jobs.delete(id);
    await manager.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const saved = () => internals.machines.get(SAVED)!;
  const emits = (): { count: number } => {
    const seen = { count: 0 };
    manager.subscribe(() => { seen.count++; }, { internal: true });
    seen.count = 0;
    return seen;
  };
  return { dir, manager, internals, saved, trace, prompts, resolved, emits, answer: (how: SshAnswer) => { answer = how; } };
}

function thrown(call: () => unknown): Error {
  try { call(); } catch (error) { return error as Error; }
  throw new Error("it did not throw");
}

/** offers the saved PC an install, as a connect that found its Ovis there refusing to update does */
function offerInstall(runtime: Rt, mode: "replace" | "restart", extra: Partial<NonNullable<Rt["installFix"]>> = {}): void {
  Object.assign(runtime.machine, { state: "error", action_required: "setup", remote_ovis: { version: "0.4.9", latest_version: "0.5.0", updatable: false, reason: "too old", address: "lab.invalid:7317", url: null } });
  runtime.installFix = { mode, pid: 4242, target: { ...LAB }, ...extra };
}

describe("install", () => {
  it("refuses a preview app before anything else it is asked", () => {
    const { manager } = fixture({ previewProfile: true });
    const error = thrown(() => manager.install({ destination: "me@new.invalid", name: "x".repeat(101) }));
    expect(error).toBeInstanceOf(PcUpdateRefused);
    expect(error.message).toBe(PREVIEW_INSTALLS_NOTHING);
  });

  it("refuses a long name, an unknown PC, and a saved PC with nothing to install, each with its words", () => {
    const { manager, saved } = fixture();
    expect(thrown(() => manager.install({ destination: "me@new.invalid", name: "x".repeat(101) })).message).toBe("PC name must be at most 100 characters");
    expect(thrown(() => manager.install({ destination: "me@new.invalid", name: 7 as unknown as string })).message).toBe("PC name must be at most 100 characters");
    expect(thrown(() => manager.install({ machine_id: "00000000-0000-4000-8000-0000000000ff" })).message).toBe("PC not found");
    const nothing = thrown(() => manager.install({ machine_id: SAVED }));
    expect(nothing).toBeInstanceOf(PcUpdateRefused);
    expect(nothing.message).toContain("Nothing on that PC needs installing from here");
    // an install offered for another session of that PC is not this one's
    offerInstall(saved(), "replace", { target: { ...LAB, session: "work" } });
    expect(thrown(() => manager.install({ machine_id: SAVED })).message).toContain("Nothing on that PC needs installing from here");
  });

  it("refuses a saved PC that is updating, or that another job installs or connects, a closing job included", () => {
    const { manager, internals, saved } = fixture();
    offerInstall(saved(), "replace");
    saved().ownJob = { id: "own-1", abort: new AbortController() };
    expect(thrown(() => manager.install({ machine_id: SAVED })).message).toBe("This PC is already updating.");
    saved().ownJob = undefined;
    const running = spyOn(internals.installer, "runningAt").mockReturnValue({ id: "other" });
    expect(thrown(() => manager.install({ machine_id: SAVED })).message).toContain("being installed or connected already");
    running.mockReturnValue(undefined);
    internals.jobs.set("closing", { public: { id: "closing", machine_id: "other", target: { ...LAB }, phase: "cancelled" }, closing: true } as unknown as Job);
    expect(thrown(() => manager.install({ machine_id: SAVED })).message).toContain("being installed or connected already");
  });

  it("refuses an install its card does not offer, and a restart whose release was never read", () => {
    const { manager, internals, saved } = fixture();
    offerInstall(saved(), "replace");
    const manage = spyOn(internals, "mayManageBridge").mockReturnValue(false);
    expect(thrown(() => manager.install({ machine_id: SAVED })).message).toContain("Review the bridge update");
    manage.mockRestore();
    offerInstall(saved(), "restart");
    const error = thrown(() => manager.install({ machine_id: SAVED }));
    expect(error).toBeInstanceOf(PcUpdateRefused);
    expect(error.message).toBe(UNREAD_RELEASE);
  });

  it("starts a saved PC's install with its plan only, its last error cleared, and a restart bound to the release shown", () => {
    const { manager, internals, saved } = fixture();
    const start = spyOn(internals.installer, "start").mockImplementation(() => ({ id: `install-${start.mock.calls.length}` }) as PcInstallJob);
    offerInstall(saved(), "replace", { token: "t".repeat(64), socket: "/run/herdr.sock" });
    saved().machine.update_error = "the last one failed";
    expect(manager.install({ machine_id: SAVED }, "f".repeat(40)).id).toBe("install-1");
    expect(start.mock.calls[0]![0]).toEqual({ target: LAB, machine_id: SAVED, plan: { mode: "replace", pid: 4242, token: "t".repeat(64), socket: "/run/herdr.sock" } });
    expect(saved().machine.update_error).toBeNull();
    offerInstall(saved(), "restart");
    saved().remoteRevision = "d".repeat(40);
    manager.install({ machine_id: SAVED });
    expect(start.mock.calls[1]![0]).toEqual({ target: LAB, machine_id: SAVED, plan: { mode: "restart", pid: 4242 }, revision: "d".repeat(40) });
    manager.install({ machine_id: SAVED }, "e".repeat(40));
    expect(start.mock.calls[2]![0]).toMatchObject({ revision: "e".repeat(40) });
  });

  it("installs on a new PC under its trimmed name, never on one added here or one a job holds", () => {
    const { manager, internals } = fixture();
    const start = spyOn(internals.installer, "start").mockImplementation(() => ({ id: "install-1" }) as PcInstallJob);
    const added = thrown(() => manager.install({ destination: "me@lab.invalid" }));
    expect(added).toBeInstanceOf(PcUpdateRefused);
    expect(added.message).toBe("That PC is already added here; update it from its card.");
    internals.jobs.set("busy", { public: { id: "busy", machine_id: "x", target: { destination: "me@busy.invalid" }, phase: "connecting" } } as unknown as Job);
    expect(thrown(() => manager.install({ destination: "me@busy.invalid" })).message).toContain("being installed or connected already");
    manager.install({ destination: "me@new.invalid", name: "  New  " });
    manager.install({ destination: "me@other.invalid", name: "   " });
    expect(start.mock.calls.map(([request]) => request)).toEqual([{ target: { destination: "me@new.invalid" }, name: "New" }, { target: { destination: "me@other.invalid" } }]);
    // a PC saved with a named session is another herdr session there, not that PC added
    internals.machines.get(SAVED)!.machine.target = { ...LAB, session: "work" };
    manager.install({ destination: "me@lab.invalid" });
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("refuses everything once the server stops", async () => {
    const { manager } = fixture();
    await manager.stop();
    expect(thrown(() => manager.install({ destination: "me@new.invalid" })).message).toBe("Server stopping");
    expect(thrown(() => manager.setup({ destination: "me@new.invalid" })).message).toBe("Server stopping");
  });
});

describe("resolveFor", () => {
  it("looks up the address asked, the saved PC named, the running jobs and installs, and every SSH PC; never an option", async () => {
    const { manager, internals, resolved } = fixture();
    resolved.length = 0; forgetSshAddresses();
    internals.jobs.set("live", { public: { phase: "connecting", target: { destination: "me@job.invalid" } } } as unknown as Job);
    internals.jobs.set("closing", { public: { phase: "failed", target: { destination: "me@closing.invalid" } }, closing: true } as unknown as Job);
    internals.jobs.set("done", { public: { phase: "failed", target: { destination: "me@done.invalid" } } } as unknown as Job);
    spyOn(internals.installer, "running").mockReturnValue([{ target: { destination: "me@install.invalid" } }]);
    await manager.resolveFor({ destination: "me@new.invalid", port: 2222, machine_id: SAVED });
    expect(new Set(resolved)).toEqual(new Set(["me@new.invalid:2222", "me@lab.invalid:", "me@job.invalid:", "me@closing.invalid:", "me@install.invalid:"]));
    resolved.length = 0; forgetSshAddresses();
    await manager.resolveFor({ destination: "-oProxyCommand=touch /tmp/x", port: "22" });
    expect(new Set(resolved)).toEqual(new Set(["me@lab.invalid:", "me@job.invalid:", "me@closing.invalid:", "me@install.invalid:"]));
    resolved.length = 0; forgetSshAddresses();
    await manager.resolveFor(null);
    expect(resolved).not.toContain("me@done.invalid:");
    // the PC the dialog names is looked up by its own row, whatever its kind, not only as one of the SSH PCs
    internals.machines.get(SAVED)!.machine.kind = "hc";
    resolved.length = 0; forgetSshAddresses();
    await manager.resolveFor({ machine_id: SAVED });
    expect(resolved).toContain("me@lab.invalid:");
  });
});

describe("showInstall", () => {
  const job = (fields: Partial<PcInstallJob>): PcInstallJob => ({ id: "install-1", machine_id: SAVED, target: LAB, mode: "replace", phase: "installing", step: "Installing", error: null, error_code: null, connect_job: null, ...fields });

  it("shows a running install on its PC's card, clears it at its end, keeps its error, and starts the next own update after", async () => {
    const { internals, saved, emits } = fixture();
    const next = spyOn(internals, "nextOwn").mockImplementation(() => {});
    const seen = emits();
    internals.showInstall(job({}));
    expect(saved().machine.updating).toEqual({ job_id: "install-1", step: "Installing", progress: null, ovis: true });
    expect(seen.count).toBe(1);
    internals.showInstall(job({ phase: "connecting_pc", step: "Connecting" }));
    expect(saved().machine.updating).toMatchObject({ step: "Installing" });
    await Promise.resolve();
    expect(next).not.toHaveBeenCalled();
    internals.showInstall(job({ phase: "failed", error: "it broke" }));
    expect(saved().machine.updating).toBeNull();
    expect(saved().machine.update_error).toBe("it broke");
    expect(seen.count).toBe(3);
    expect(next).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("leaves another job's progress alone and a PC it does not know untouched", async () => {
    const { internals, saved, emits } = fixture();
    spyOn(internals, "nextOwn").mockImplementation(() => {});
    saved().machine.updating = { job_id: "other", step: "Other", progress: null };
    internals.showInstall(job({ phase: "connected" }));
    expect(saved().machine.updating).toMatchObject({ job_id: "other" });
    const seen = emits();
    internals.showInstall(job({ machine_id: "00000000-0000-4000-8000-0000000000ff" }));
    internals.showInstall(job({ machine_id: null }));
    expect(seen.count).toBe(0);
  });
});

describe("installConnect", () => {
  type Outcome = Partial<SetupJob> & { offeredRevision?: string };
  function connects(manager: MachineManager, internals: Internals) {
    const asked: { request: unknown; options: unknown }[] = [];
    const outcomes: Outcome[] = [];
    const held: ReturnType<typeof Promise.withResolvers<void>>[] = [];
    spyOn(manager, "setup").mockImplementation((request, options) => {
      asked.push({ request, options });
      const { offeredRevision, ...outcome } = outcomes.shift() ?? {};
      const done = Promise.withResolvers<void>();
      held.push(done);
      const job = { id: `job-${asked.length}`, phase: "connecting", error: null, step: "Connecting", ...outcome } as SetupJob;
      internals.jobs.set(job.id, { finished: done.promise, public: job, ...(offeredRevision ? { offeredRevision } : {}) } as Job);
      return job;
    });
    return { asked, outcomes, held };
  }

  it("connects keys only, as the install that asked, under its name and PC", async () => {
    const { manager, internals } = fixture();
    const { asked, outcomes, held } = connects(manager, internals);
    outcomes.push({ phase: "failed", error: null, step: "Refused" });
    const handle = internals.installConnect({ target: { destination: "me@new.invalid", port: 2200 }, name: "New", machine_id: SAVED, update: false });
    expect(handle.job_id).toBe("job-1");
    expect(asked).toEqual([{ request: { destination: "me@new.invalid", port: 2200, name: "New", machine_id: SAVED }, options: { keysOnly: true, fromInstall: true } }]);
    held[0]!.resolve();
    expect(await handle.finished).toBe("The connection to that PC ended: Refused");
  });

  it("asks for the update after it as an automatic one bound to the release checked, and tells the install its job", async () => {
    const { manager, internals } = fixture();
    const { asked, outcomes, held } = connects(manager, internals);
    outcomes.push({ phase: "failed", action_required: "update_bridge", error: "older", remote_ovis: { latest_version: "0.5.0" } as NonNullable<SetupJob["remote_ovis"]>, offeredRevision: "b".repeat(40) }, { phase: "connected" });
    const jobs: string[] = [];
    const handle = internals.installConnect({ target: LAB, machine_id: SAVED, update: true, revision: "c".repeat(40), onJob: (id) => jobs.push(id) });
    held[0]!.resolve();
    for (let i = 0; i < 50 && asked.length < 2; i++) await Promise.resolve();
    expect(asked[1]).toEqual({ request: { ...LAB, machine_id: SAVED, update_remote: true }, options: { auto: true, expectedRevision: "c".repeat(40), keysOnly: true, fromInstall: true } });
    expect(jobs).toEqual(["job-2"]);
    held[1]!.resolve();
    expect(await handle.finished).toBeNull();
  });

  it("cancels as the person's cancel: the setup asked, and the own update it started told and aborted", async () => {
    const { manager, internals, saved } = fixture();
    const { outcomes, held } = connects(manager, internals);
    const cancel = spyOn(internals, "cancelJob").mockImplementation(() => {});
    outcomes.push({ phase: "connected" });
    saved().machine.state = "connected";
    const own = { id: "own-1", abort: new AbortController(), finished: Promise.withResolvers<void>() };
    spyOn(internals, "updateOwn").mockImplementation((runtime) => { runtime.ownJob = { id: own.id, abort: own.abort, finished: own.finished.promise }; return own.id; });
    const handle = internals.installConnect({ target: LAB, machine_id: SAVED, update: true, revision: "c".repeat(40) });
    held[0]!.resolve();
    for (let i = 0; i < 50 && !saved().ownJob; i++) await Promise.resolve();
    expect(saved().ownJob?.id).toBe("own-1");
    handle.cancel();
    expect(cancel).toHaveBeenCalledWith("job-1", false, true);
    expect(saved().ownJob?.asked).toBe(true);
    expect(own.abort.signal.aborted).toBe(true);
    own.finished.resolve();
    expect(await handle.finished).toBe("Cancelled");
  });

  it("ends with Cancelled, asking for no update, when cancelled before the first connect ends", async () => {
    const { manager, internals } = fixture();
    const { asked, outcomes, held } = connects(manager, internals);
    spyOn(internals, "cancelJob").mockImplementation(() => {});
    outcomes.push({ phase: "failed", action_required: "update_bridge", error: "older", remote_ovis: { latest_version: "0.5.0" } as NonNullable<SetupJob["remote_ovis"]>, offeredRevision: "b".repeat(40) });
    const handle = internals.installConnect({ target: LAB, machine_id: SAVED, update: true, revision: "c".repeat(40) });
    handle.cancel();
    held[0]!.resolve();
    expect(await handle.finished).toBe("Cancelled");
    expect(asked).toHaveLength(1);
  });
});

describe("setup", () => {
  it("refuses an address ssh could read as an option, a long name, an unknown PC, and a PC an install holds", () => {
    const { manager, internals } = fixture();
    expect(() => manager.setup({ destination: "-oProxyCommand=touch /tmp/x" })).toThrow();
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", name: "x".repeat(101) })).message).toBe("PC name must be at most 100 characters");
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", machine_id: "00000000-0000-4000-8000-0000000000ff" })).message).toBe("PC not found");
    const at = spyOn(internals.installer, "runningAt").mockReturnValue({ id: "i" });
    expect(thrown(() => manager.setup({ destination: "me@new.invalid" })).message).toContain("Ovis is being installed on this PC");
    at.mockReturnValue(undefined);
    const forPc = spyOn(internals.installer, "runningFor").mockImplementation((id) => id === SAVED ? { id: "i" } : undefined);
    expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED })).message).toContain("Ovis is being installed on this PC");
    // the install's own connect is not refused by the install that runs it
    at.mockReturnValue({ id: "i" });
    expect(manager.setup({ destination: "me@new.invalid" }, { fromInstall: true, keysOnly: true }).phase).toBe("connecting");
    forPc.mockRestore();
  });

  it("refuses account adds that are not their own dialog's, on a herdr session, or from a preview app", () => {
    const { manager } = fixture();
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", account_add: true, update_remote: true })).message).toBe("An account add is its own setup, asked in its dialog");
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", account_add: true }, { keysOnly: true })).message).toBe("An account add is its own setup, asked in its dialog");
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", account_add: true, herdr_socket: "/home/me/.config/herdr/herdr.sock" })).message).toContain("not to a herdr session");
    expect(thrown(() => manager.setup({ destination: "me@new.invalid", account_add: true, start_new_herdr: true })).message).toContain("not to a herdr session");
    const preview = fixture({ previewProfile: true });
    expect(thrown(() => preview.manager.setup({ destination: "me@new.invalid", account_add: true })).message).toBe(PREVIEW_NO_ACCOUNT_ADD);
  });

  it("refuses PCs whose own Ovis or herdr-core owns them, and a PC herdr manages anywhere but at its saved address", () => {
    const { manager, saved } = fixture();
    for (const [kind, words] of [["relay", RELAY_PC_UPDATES], ["address", ADDRESS_PC_UPDATES], ["hc", HC_MACHINE_MANAGED]] as const) {
      saved().machine.kind = kind;
      expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED })).message).toBe(words);
    }
    saved().machine.kind = "ssh";
    saved().machine.herdr_profile_id = "profile-1";
    expect(thrown(() => manager.setup({ destination: "me@elsewhere.invalid", machine_id: SAVED })).message).toContain("managed by herdr");
    expect(thrown(() => manager.setup({ ...LAB, identity_file: "/home/me/.ssh/id", machine_id: SAVED })).message).toContain("SSH connection details are managed by herdr");
    saved().machine.enabled = false;
    expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED })).message).toContain("managed by herdr");
  });

  it("keeps a herdr-managed PC's SSH identity, taking only the session choice from the dialog, and no name", () => {
    const { manager, saved } = fixture();
    saved().machine.herdr_profile_id = "profile-1";
    saved().machine.target = { ...LAB, port: 2200 };
    // herdr names it: a name the dialog sends is not read, not even to refuse it
    const job = manager.setup({ ...LAB, port: 2200, name: "x".repeat(101), herdr_socket: "/home/me/.config/herdr/herdr.sock", machine_id: SAVED });
    expect(job.target).toEqual({ ...LAB, port: 2200, herdr_socket: "/home/me/.config/herdr/herdr.sock" });
    expect(saved().machine.name).toBe("Lab");
  });

  it("refuses a second job for one PC, a fifth job at once, and tells an update it was refused", () => {
    const { manager } = fixture();
    manager.setup({ ...LAB, machine_id: SAVED });
    expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED, session: "work" })).message).toBe("A connection job for this PC is already running");
    expect(thrown(() => manager.setup({ ...LAB, session: "work" })).message).toContain("already connecting to this PC");
    manager.setup({ destination: "me@b.invalid" });
    manager.setup({ destination: "me@c.invalid" });
    manager.setup({ destination: "me@d.invalid" });
    const full = thrown(() => manager.setup({ destination: "me@e.invalid" }));
    expect(full.message).toBe(JOBS_FULL);
    expect(full).not.toBeInstanceOf(PcUpdateRefused);
    expect(thrown(() => manager.setup({ destination: "me@e.invalid", update_remote: true }))).toBeInstanceOf(PcUpdateRefused);
  });

  it("hands back the job waiting for a Windows sign-in instead of starting another, unless it is an update", () => {
    const { manager, internals } = fixture();
    const first = manager.setup({ ...LAB, machine_id: SAVED });
    Object.assign(internals.jobs.get(first.id)!.public, { phase: "starting", action_required: "windows_login" });
    expect(manager.setup({ ...LAB, machine_id: SAVED })).toBe(first);
    expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED, identity_file: "/home/me/.ssh/other" })).message).toBe("A connection job for this PC is already running");
    expect(thrown(() => manager.setup({ ...LAB, machine_id: SAVED, update_remote: true })).message).toBe("A connection job for this PC is already running");
  });

  it("starts a new PC's job with its own key and no saved row, and an account add with the user's keys alone", () => {
    const { dir, manager, internals, trace } = fixture();
    const job = manager.setup({ destination: "me@new.invalid", name: "  New " });
    const state = internals.jobs.get(job.id)!;
    expect(job).toMatchObject({ target: { destination: "me@new.invalid" }, phase: "connecting", step_code: { code: "connecting" }, challenge: null, installations: [], error: null, ssh_output: null, progress: null });
    expect(job.machine_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(state.ssh).toMatchObject({ stateDir: join(dir, "ssh"), keyPath: join(dir, "ssh", job.machine_id), publicKeyOnly: false });
    expect(state).toMatchObject({ update: false, auto: false });
    expect(state.accountAdd).toBeUndefined();
    expect(internals.machines.has(job.machine_id)).toBe(false);
    expect(trace).toEqual(["ssh.start me@new.invalid"]);
    const add = manager.setup({ destination: "me@add.invalid", account_add: true });
    const added = internals.jobs.get(add.id)!;
    expect(added.ssh).toMatchObject({ keyPath: undefined, publicKeyOnly: true });
    expect(added.accountAdd).toEqual({});
  });

  it("binds an update to its saved PC: its last error cleared, a cancelled update taken back unless automatic", () => {
    const { manager, internals, saved } = fixture({ now: () => 1234 });
    const disconnect = spyOn(internals, "disconnect");
    saved().machine.update_error = "the last one failed";
    saved().updateCancelled = true;
    const generation = saved().generation;
    const job = internals.jobs.get(manager.setup({ ...LAB, machine_id: SAVED, update_remote: true }).id)!;
    expect(job.runtime).toBe(saved());
    expect(job).toMatchObject({ update: true, auto: false });
    expect(saved().machine.update_error).toBeNull();
    expect(saved().updateCancelled).toBe(false);
    // one for the old connection it drops, one for its own
    expect(saved().generation).toBe(generation + 2);
    expect(saved().triedAt).toBe(1234);
    expect(saved().ssh).toBe(job.ssh!);
    expect(disconnect).toHaveBeenCalledWith(saved());
    expect(saved().machine.updating).toMatchObject({ job_id: job.public.id });
  });

  it("runs automatically only an update of a saved PC or an install's, and keeps a cancelled automatic update cancelled", () => {
    const { manager, internals, saved } = fixture();
    const fresh = internals.jobs.get(manager.setup({ destination: "me@new.invalid", update_remote: true }, { auto: true }).id)!;
    expect(fresh.auto).toBe(false);
    const installs = internals.jobs.get(manager.setup({ destination: "me@inst.invalid", update_remote: true }, { auto: true, fromInstall: true, expectedRevision: "a".repeat(40) }).id)!;
    expect(installs).toMatchObject({ auto: true, fromInstall: true, expectedRevision: "a".repeat(40) });
    expect(internals.jobs.get(manager.setup({ destination: "me@plain.invalid" }, { auto: true }).id)!.auto).toBe(false);
    saved().updateCancelled = true;
    const automatic = internals.jobs.get(manager.setup({ ...LAB, machine_id: SAVED, update_remote: true }, { auto: true }).id)!;
    expect(automatic.auto).toBe(true);
    expect(saved().updateCancelled).toBe(true);
  });

  it("keeps 40 jobs, dropping the oldest ended one other than the new", () => {
    const { manager, internals } = fixture();
    for (let i = 0; i < 40; i++) internals.jobs.set(`old-${i}`, { public: { id: `old-${i}`, machine_id: "x", target: { destination: `me@old${i}.invalid` }, phase: i < 2 ? "connecting" : "failed" } } as unknown as Job);
    const job = manager.setup({ destination: "me@new.invalid" });
    expect(internals.jobs.size).toBe(40);
    expect(internals.jobs.has("old-0")).toBe(true);
    expect(internals.jobs.has("old-2")).toBe(false);
    expect(internals.jobs.has(job.id)).toBe(true);
  });
});

describe("a setup's run", () => {
  function traced(f: ReturnType<typeof fixture>) {
    const { internals, trace } = f;
    const stage = internals.stage.bind(internals);
    spyOn(internals, "stage").mockImplementation((job, phase, step) => { trace.push(`stage ${phase}`); stage(job, phase, step); });
    const persist = internals.persist.bind(internals);
    spyOn(internals, "persist").mockImplementation(() => { trace.push("persist"); persist(); });
    spyOn(internals, "observe").mockImplementation(async () => { trace.push("observe"); });
    // what the card shows of the job, as a row: its own deferred tell (a 250 ms timer) is not this group's
    spyOn(internals, "showUpdate").mockImplementation(() => { trace.push("showUpdate"); });
    spyOn(internals, "retryLater").mockImplementation((runtime) => { trace.push(`retryLater ${runtime.machine.id === SAVED ? "saved" : "new"}`); });
    spyOn(internals.remoteDiagnostics, "failed").mockImplementation((_id, reason) => { trace.push(`diagnostics ${reason}`); });
    f.manager.subscribe(() => { trace.push("emit"); }, { internal: true });
    trace.length = 0;
  }

  it("signs in, prepares, saves the PC and shows it connected, in that order", async () => {
    const f = fixture();
    traced(f);
    const { dir, manager, internals, trace } = f;
    f.answer("connect");
    spyOn(internals, "prepare").mockImplementation(async () => { trace.push(`prepare ${internals.machines.size}`); });
    const job = manager.setup({ destination: "me@new.invalid", name: "New" });
    await internals.jobs.get(job.id)!.finished;
    expect(trace).toEqual(["showUpdate", "ssh.start me@new.invalid", "stage checking", "showUpdate", "prepare 1", "observe", "persist", "stage connected", "showUpdate", "emit"]);
    expect(job.phase).toBe("connected");
    const row = internals.machines.get(job.machine_id)!;
    expect(row.machine).toMatchObject({ name: "New", enabled: true, kind: "ssh", target: { destination: "me@new.invalid" } });
    expect((JSON.parse(readFileSync(join(dir, "machines.json"), "utf8")) as { id: string }[]).map(({ id }) => id)).toEqual([SAVED, job.machine_id]);
    expect(internals.jobs.get(job.id)!.ssh).toBeUndefined();
  });

  it("records a herdr PC's approvals only after it connected, and saves the default session as herdr to start", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, saved, trace } = f;
    f.answer("connect");
    saved().machine.herdr_profile_id = "profile-1";
    spyOn(internals.profileState, "allowConnection").mockImplementation((id, target) => { trace.push(`allowConnection ${id} ${JSON.stringify(target)}`); });
    spyOn(internals.profileState, "approve").mockImplementation((id) => { trace.push(`approve ${id}`); });
    spyOn(internals, "prepare").mockImplementation(async (_runtime, job) => { trace.push("prepare"); job!.installationApproved = true; job!.defaultSocket = true; });
    const job = manager.setup({ ...LAB, herdr_socket: "/home/me/.config/herdr/herdr.sock", machine_id: SAVED }, { keysOnly: true });
    await internals.jobs.get(job.id)!.finished;
    expect(f.prompts).toEqual([undefined]);
    expect(trace).toEqual(["showUpdate", "ssh.start me@lab.invalid", "stage checking", "showUpdate", "prepare", "observe", `allowConnection profile-1 ${JSON.stringify({ ...LAB, start_new_herdr: true })}`, "approve profile-1", "persist", "stage connected", "showUpdate", "emit"]);
    expect(saved().machine.target).toEqual({ ...LAB, start_new_herdr: true });
  });

  it("turns a disabled PC it connected on, and saves it so", async () => {
    const f = fixture();
    const { dir, manager, internals, saved } = f;
    f.answer("connect");
    spyOn(internals, "prepare").mockResolvedValue(undefined);
    spyOn(internals, "observe").mockResolvedValue(undefined);
    saved().machine.enabled = false;
    const job = manager.setup({ ...LAB, machine_id: SAVED });
    await internals.jobs.get(job.id)!.finished;
    expect(job.phase).toBe("connected");
    expect(saved().machine.enabled).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "machines.json"), "utf8"))).toMatchObject([{ id: SAVED, enabled: true }]);
  });

  it("records no bridge approval for a herdr PC whose preparation asked none, and keeps the socket it chose", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, saved, trace } = f;
    f.answer("connect");
    saved().machine.herdr_profile_id = "profile-1";
    spyOn(internals.profileState, "allowConnection").mockImplementation((id) => { trace.push(`allowConnection ${id}`); });
    spyOn(internals.profileState, "approve").mockImplementation((id) => { trace.push(`approve ${id}`); });
    spyOn(internals, "prepare").mockImplementation(async () => { trace.push("prepare"); });
    const job = manager.setup({ ...LAB, machine_id: SAVED });
    await internals.jobs.get(job.id)!.finished;
    expect(trace).toEqual(["showUpdate", "ssh.start me@lab.invalid", "stage checking", "showUpdate", "prepare", "observe", "allowConnection profile-1", "persist", "stage connected", "showUpdate", "emit"]);
    expect(saved().machine.target).toEqual(LAB);
  });

  it("asks the person a password through the job, and takes their answer", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, trace } = f;
    const answered = Promise.withResolvers<string>();
    f.answer(async (_ssh, prompt) => { answered.resolve(await prompt!("Password:", false)); });
    spyOn(internals, "prepare").mockImplementation(async () => { trace.push("prepare"); });
    const job = manager.setup({ destination: "me@new.invalid" });
    for (let i = 0; i < 50 && !job.challenge; i++) await Promise.resolve();
    expect(job).toMatchObject({ phase: "authentication", step_code: { code: "authentication" }, challenge: { kind: "secret", prompt: "Password:" } });
    expect(() => manager.action(job.id, { action: "answer", challenge_id: "another", answer: "x" })).toThrow("SSH question changed");
    expect(() => manager.action(job.id, { action: "answer", challenge_id: job.challenge!.id, answer: "a\nb" })).toThrow("Invalid SSH response");
    expect(() => manager.action(job.id, { action: "answer", challenge_id: job.challenge!.id, answer: "x".repeat(4097) })).toThrow("Invalid SSH response");
    expect(() => manager.action(job.id, { action: "approve" })).toThrow("No installation is awaiting approval");
    manager.action(job.id, { action: "answer", challenge_id: job.challenge!.id, answer: "hunter2" });
    expect(job).toMatchObject({ phase: "connecting", step_code: { code: "connecting" }, challenge: null });
    expect(await answered.promise).toBe("hunter2");
    await internals.jobs.get(job.id)!.finished;
    expect(job.phase).toBe("connected");
    expect(() => manager.action(job.id, { action: "approve" })).toThrow("This setup step has already changed");
  });

  it("asks a new host key as a fingerprint, answered yes or no only; an automatic update asks nothing", async () => {
    const f = fixture();
    const { manager, internals } = f;
    f.answer(async (_ssh, prompt) => { await prompt!("Fingerprint SHA256:abc", true); });
    const job = manager.setup({ destination: "me@new.invalid" });
    for (let i = 0; i < 50 && !job.challenge; i++) await Promise.resolve();
    expect(job).toMatchObject({ step_code: { code: "fingerprint" }, challenge: { kind: "host_key" } });
    expect(() => manager.action(job.id, { action: "answer", challenge_id: job.challenge!.id, answer: "maybe" })).toThrow("Confirm or reject the fingerprint");
    manager.action(job.id, { action: "cancel" });
    await internals.jobs.get(job.id)!.finished;
    f.answer("hold");
    const update = manager.setup({ ...LAB, machine_id: SAVED, update_remote: true }, { auto: true });
    expect(f.prompts.at(-1)).toBeUndefined();
    manager.action(update.id, { action: "cancel" });
  });

  it("fails a new PC that needs the person's action: nothing saved, the job and the diagnostics told", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, trace } = f;
    f.answer("connect");
    spyOn(internals, "prepare").mockImplementation(async () => { throw new MachineActionRequired("Update the bridge", "update_bridge"); });
    const job = manager.setup({ destination: "me@new.invalid" });
    await internals.jobs.get(job.id)!.finished;
    expect(job).toMatchObject({ phase: "failed", step_code: { code: "failed" }, error: "Update the bridge", error_code: null, action_required: "update_bridge" });
    expect(trace).toEqual(["showUpdate", "ssh.start me@new.invalid", "stage checking", "showUpdate", "diagnostics action_required", "ssh.close me@new.invalid", "emit"]);
    expect(internals.machines.has(job.machine_id)).toBe(false);
  });

  it("keeps an unreachable saved PC's update retrying, with its error on the card and on the job", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, saved, trace } = f;
    f.answer(new Error("ssh: connect to host lab.invalid port 22: Connection refused"));
    const job = manager.setup({ ...LAB, machine_id: SAVED, update_remote: true }, { auto: true });
    await internals.jobs.get(job.id)!.finished;
    expect(trace).toEqual(["showUpdate", "ssh.start me@lab.invalid", "diagnostics connection_lost", "ssh.close me@lab.invalid", "retryLater saved", "emit", "emit"]);
    expect(job).toMatchObject({ phase: "failed", action_required: "update_bridge", error: "ssh: connect to host lab.invalid port 22: Connection refused" });
    expect(saved().machine).toMatchObject({ error: job.error, update_error: job.error, action_required: null, updating: null });
  });

  it("shows a refused saved PC as an error to act on, and a cancelled update as cancelled, retrying", async () => {
    const f = fixture();
    traced(f);
    const { manager, internals, saved, trace } = f;
    f.answer(new Error("me@lab.invalid: Permission denied (publickey)."));
    const refused = manager.setup({ ...LAB, machine_id: SAVED, update_remote: true }, { auto: true });
    await internals.jobs.get(refused.id)!.finished;
    expect(saved().machine).toMatchObject({ state: "error", error: "me@lab.invalid: Permission denied (publickey).", action_required: "update_bridge" });
    expect(trace).not.toContain("retryLater saved");
    trace.length = 0;
    f.answer("hold");
    const cancelled = manager.setup({ ...LAB, machine_id: SAVED, update_remote: true });
    manager.action(cancelled.id, { action: "cancel" });
    await internals.jobs.get(cancelled.id)!.finished;
    expect(cancelled).toMatchObject({ phase: "cancelled", step_code: { code: "cancelled" } });
    expect(trace).toEqual(["showUpdate", "ssh.start me@lab.invalid", "ssh.close me@lab.invalid", "ssh.close me@lab.invalid", "retryLater saved", "emit"]);
    expect(saved().updateCancelled).toBe(true);
    expect(saved().machine).toMatchObject({ error: null, action_required: null });
  });
});

describe("a job's actions and cancel", () => {
  it("refuses an unknown job, and a headless start of a job not waiting for Windows sign-in", () => {
    const { manager, internals } = fixture();
    expect(() => manager.action("none", { action: "cancel" })).toThrow("Setup job not found");
    const job = manager.setup({ destination: "me@new.invalid" });
    expect(() => manager.action(job.id, { action: "start_headless" })).toThrow("This PC is not waiting for Windows sign-in");
    Object.assign(job, { phase: "starting", action_required: "update_bridge" });
    expect(() => manager.action(job.id, { action: "start_headless" })).toThrow("This PC is not waiting for Windows sign-in");
    Object.assign(job, { phase: "starting", action_required: "windows_start_failed" });
    manager.action(job.id, { action: "start_headless" });
    expect(job).toMatchObject({ action_required: null, step_code: { code: "headless" } });
    expect(internals.jobs.get(job.id)!.headlessStart).toBe(true);
    expect(() => manager.action(job.id, { action: "nonsense" } as unknown as { action: "approve" })).toThrow("This setup step has already changed");
  });

  it("approves only an installation awaiting it, and goes on installing", () => {
    const { manager, internals } = fixture();
    const job = manager.setup({ destination: "me@new.invalid" });
    const state = internals.jobs.get(job.id)!;
    const asked = Promise.withResolvers<string>();
    state.pending = { resolve: asked.resolve, reject: asked.reject };
    expect(() => manager.action(job.id, { action: "nonsense" } as unknown as { action: "approve" })).toThrow("Unknown setup action");
    job.phase = "approval";
    manager.action(job.id, { action: "approve" });
    expect(job).toMatchObject({ phase: "installing", step_code: { code: "installing" }, challenge: null });
    expect(state.pending).toBeUndefined();
    return expect(asked.promise).resolves.toBe("approved");
  });

  it("cancels a job: its wait refused, its run aborted, its connection closed; a timeout fails it instead", async () => {
    const { manager, internals, trace } = fixture();
    const job = manager.setup({ destination: "me@new.invalid" });
    const state = internals.jobs.get(job.id)!;
    const waited = internals.wait(state);
    const closed = spyOn({ close: async () => {} }, "close");
    state.accountAdd = { channel: { close: closed } };
    internals.cancelJob(job.id);
    expect(job).toMatchObject({ phase: "cancelled", step_code: { code: "cancelled" }, error: null, action_required: null, challenge: null, ssh_output: null });
    expect(state.abort.signal.aborted).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    await expect(waited).rejects.toThrow("Setup cancelled");
    expect(trace).toContain("ssh.close me@new.invalid");
    internals.cancelJob(job.id, true);
    expect(job.phase).toBe("cancelled");
    const timed = manager.setup({ destination: "me@timed.invalid" });
    internals.cancelJob(timed.id, true);
    expect(timed).toMatchObject({ phase: "failed", step_code: { code: "timed_out" }, error: "Connection timed out" });
    expect(internals.jobs.get(timed.id)!.timedOut).toBe(true);
  });

  it("asks the PC to stop its own update only on the person's cancel, closing the connection once it answered", async () => {
    const { manager, internals, trace } = fixture();
    const asked = manager.setup({ destination: "me@asked.invalid" });
    const state = internals.jobs.get(asked.id)!;
    const stopped = Promise.withResolvers<string>();
    state.ownCancel = () => stopped.promise;
    manager.action(asked.id, { action: "cancel" });
    expect(state.closing).toBe(true);
    expect(trace).not.toContain("ssh.close me@asked.invalid");
    stopped.resolve("Its update there was stopped.");
    await state.cancelling;
    expect(asked.error).toBe("Its update there was stopped.");
    expect(state.closing).toBe(false);
    expect(trace).toContain("ssh.close me@asked.invalid");
    const quiet = manager.setup({ destination: "me@quiet.invalid" });
    const own = spyOn({ cancel: async () => "no" }, "cancel");
    internals.jobs.get(quiet.id)!.ownCancel = own;
    internals.cancelJob(quiet.id);
    expect(own).not.toHaveBeenCalled();
    expect(trace).toContain("ssh.close me@quiet.invalid");
  });
});

describe("the preparation's and the own update's view of the manager", () => {
  it("reads each value when asked and calls the manager's own members, spied ones included", async () => {
    const { dir, manager, internals } = fixture({ previewProfile: true, ownUpdate: { checkMs: 11, startMs: 22, pollMs: 1 } });
    const prepare = internals.prepareManager;
    const own = internals.ownUpdateManager;
    expect([prepare.stopped, prepare.previewProfile, prepare.sshDir, prepare.stateDir, prepare.machines]).toEqual([false, true, join(dir, "ssh"), dir, internals.machines]);
    expect(prepare.machines).toBe(internals.machines);
    expect([own.stopped, own.ownUpdateCheckMs, own.ownUpdateStartMs]).toEqual([false, 11, 22]);
    const calls: string[] = [];
    const record = (name: keyof Internals) => spyOn(internals, name as "pause").mockImplementation(((...args: unknown[]) => { calls.push(`${name}(${args.length})`); return undefined; }) as never);
    for (const name of ["stage", "verify", "progress", "ownOffer", "wait", "runOwnUpdate", "mayManageBridge", "cancelJob", "pause", "tunnel", "step", "showUpdate"] as const) record(name);
    const job = {} as Job;
    (prepare.stage as (...args: unknown[]) => void)(job, "checking", "x");
    (prepare.verify as (...args: unknown[]) => void)(1, 2, 3, 4, 5);
    (prepare.progress as (...args: unknown[]) => void)(job, "upload", 1, 2);
    (prepare.ownOffer as (...args: unknown[]) => void)(1, 2, 3, 4);
    (prepare.wait as (...args: unknown[]) => void)(job);
    (prepare.runOwnUpdate as (...args: unknown[]) => void)(1, 2, 3, 4, 5, 6);
    (prepare.mayManageBridge as (...args: unknown[]) => void)(1);
    (prepare.cancelJob as (...args: unknown[]) => void)("id", true, false);
    (prepare.pause as (...args: unknown[]) => void)(undefined);
    (own.tunnel as (...args: unknown[]) => void)(1, 2);
    (own.pause as (...args: unknown[]) => void)(undefined);
    (own.stage as (...args: unknown[]) => void)(job, "checking", "x");
    (own.step as (...args: unknown[]) => void)(job, "x");
    (own.showUpdate as (...args: unknown[]) => void)(job);
    expect(calls).toEqual(["stage(3)", "verify(5)", "progress(4)", "ownOffer(4)", "wait(1)", "runOwnUpdate(6)", "mayManageBridge(1)", "cancelJob(3)", "pause(1)", "tunnel(2)", "pause(1)", "stage(3)", "step(2)", "showUpdate(1)"]);
    await manager.stop();
    expect([prepare.stopped, own.stopped]).toEqual([true, true]);
  });
});

describe("verify", () => {
  const SOCKET = "/home/me/.config/herdr/herdr.sock";
  const descriptor: BridgeDescriptor = { pid: 4100, port: 41000, token: "a".repeat(64), socket_path: SOCKET, bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, managed_remote: true };
  const identity = (fields: Record<string, unknown> = {}) => ({ ...descriptor, socket_id: "64769:1234", herdr: { protocol: 22, version: "0.9.3" }, ...fields });

  function bridge(answer: (url: URL, init: RequestInit | undefined) => Response) {
    const f = fixture();
    const asked: string[] = [];
    spyOn(f.internals, "tunnel").mockImplementation(async (_ssh, d) => ({ url: "http://127.0.0.1:45000", token: d.token }));
    spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      asked.push(`${url.pathname}${url.search} ${new Headers(init?.headers).get("authorization")} redirect=${init?.redirect}`);
      return answer(url, init);
    }) as unknown as typeof fetch);
    const ssh = new SshConnection({ destination: "me@lab.invalid" }, f.dir);
    return { verify: (...args: [string?, boolean?, boolean?]) => f.internals.verify(ssh, descriptor, args[0] ?? SOCKET, args[1], args[2]), asked };
  }

  it("reads the bridge's identity through its tunnel with its token, following no redirect", async () => {
    const { verify, asked } = bridge(() => Response.json(identity()));
    expect(await verify()).toEqual({ endpoint: { url: "http://127.0.0.1:45000", token: "a".repeat(64) }, identity: identity() });
    await verify(SOCKET, false, true);
    expect(asked).toEqual([`/api/bridge Bearer ${"a".repeat(64)} redirect=manual`, `/api/bridge?discover=herdr Bearer ${"a".repeat(64)} redirect=manual`]);
  });

  it("refuses a bridge that answers with an error, by its code only", async () => {
    const { verify } = bridge(() => Response.json({ error: { code: "connect_failed", message: "/home/me secret path" } }, { status: 502 }));
    await expect(verify()).rejects.toThrow("herdr is not answering on the PC");
  });

  it("asks for the right update of a bridge from another version, unless it is read for its replacement", async () => {
    let answer = identity({ bundle_version: "older" });
    const { verify } = bridge(() => Response.json(answer));
    const older = await verify().catch((error: unknown) => error as MachineActionRequired);
    expect(older).toBeInstanceOf(MachineActionRequired);
    expect(older).toMatchObject({ action: "update_bridge" });
    expect(await verify(SOCKET, true)).toMatchObject({ identity: { bundle_version: "older" } });
    answer = identity({ bundle_version: String(Number(REMOTE_BUNDLE_VERSION) + 1) });
    expect(await verify().catch((error: unknown) => error)).toMatchObject({ action: "bridge_conflict", newerServer: true });
    answer = identity({ bundle_version: "older", managed_remote: false });
    expect(await verify().catch((error: unknown) => error)).toMatchObject({ action: "setup" });
    answer = identity({ bridge_protocol: BRIDGE_PROTOCOL + 1 });
    expect(await verify().catch((error: unknown) => error)).toMatchObject({ action: "update_bridge" });
  });

  it("can identify an old herdr during discovery but cannot use it for a connection or replacement", async () => {
    const { verify } = bridge(() => Response.json(identity({ herdr: { version: "0.9.2", protocol: 22 } })));
    expect(await verify(SOCKET, true, true)).toMatchObject({ identity: { herdr: { version: "0.9.2" } } });
    await expect(verify(SOCKET, true)).rejects.toThrow("running herdr must be 0.9.3 or newer");
    await expect(verify()).rejects.toThrow("running herdr must be 0.9.3 or newer");
  });

  it("checks the running herdr even on protocol 22 and leaves herdr-core on its own version scale", async () => {
    let answer = identity();
    const { verify } = bridge(() => Response.json(answer));
    for (const version of ["0.9.0", "0.9.1", "0.9.2", "unknown", undefined]) {
      answer = identity({ herdr: { protocol: 22, version } });
      await expect(verify()).rejects.toThrow("running herdr must be 0.9.3 or newer");
    }
    for (const version of ["0.9.3", "0.9.10", "0.10.0", "1.0.0"]) {
      answer = identity({ herdr: { protocol: 22, version } });
      expect(await verify()).toMatchObject({ identity: { herdr: { version } } });
    }
    answer = identity({ herdr: { protocol: 22, version: "0.1.22", runtime: "herdr-core" } });
    expect(await verify(SOCKET, true, true)).toMatchObject({ identity: { herdr: { runtime: "herdr-core" } } });
    await expect(verify()).rejects.toThrow("herdr-core 0.1.23 or newer");
    answer = identity({ herdr: { protocol: 22, version: "0.1.23", runtime: "herdr-core" } });
    expect(await verify()).toMatchObject({ identity: { herdr: { runtime: "herdr-core" } } });
    answer = identity({ herdr: { protocol: 21, version: "0.1.23", runtime: "herdr-core" } });
    await expect(verify()).rejects.toThrow("protocol 22");
  });

  it("refuses a bridge serving another socket, without its socket id, or on an older herdr protocol", async () => {
    let answer = identity();
    const { verify } = bridge(() => Response.json(answer));
    await expect(verify("/home/me/.config/herdr/sessions/work/herdr.sock")).rejects.toThrow("Remote bridge/socket is incompatible");
    answer = identity({ socket_id: "" });
    await expect(verify()).rejects.toThrow("Remote bridge/socket is incompatible");
    answer = identity({ herdr: { protocol: 21, version: "0.9.3" } });
    await expect(verify()).rejects.toThrow("Remote bridge/socket is incompatible");
  });
});
