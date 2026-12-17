import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { type PreviousBoot, previousBootFromJournal, readRebootPolicy, rebootRefusal, resumeAfterReboot } from "./resume-auto.ts";
import type { CandidateService } from "./resume-candidate-service.ts";
import { type CandidateLaunch, type Fingerprint, ResumeCandidates } from "./resume-candidates.ts";
import { type FrontedTerminal, ResumeReports } from "./resume-report.ts";

const THREAD = "019a7c2e-1b2c-7d3e-8f40-5a6b7c8d9e0f";
const CODEX = "/opt/codex/bin/codex";
const BOOT_A = "11111111-1111-1111-1111-111111111111";
const BOOT_B = "22222222-2222-2222-2222-222222222222";
const PRIOR: PreviousBoot = { id: "11111111111111111111111111111111", endMs: 1_000_000, clean: true };
const ON = { codexYolo: true, codexTeamYolo: true, agySkipPermissions: true };

function terminal(pid: number, front: { pid: number; argv: string[] }, more: Partial<Terminal> = {}): Terminal {
  return { address: "t1", argv: ["/bin/zsh"], cols: 80, rows: 24, created_ms: 1000, cwd: "/w", labels: {}, screen: "exact", state: "live", keep: true, pid,
    foreground: { cwd: "/w", name: front.argv[0]!.split("/").at(-1)!, pid: front.pid, argv: front.argv }, ...more };
}
const launch = (): CandidateLaunch => ({ agent: "codex", conversation: THREAD, cwd: "/w", home: null, permission: "yolo", args: ["resume", THREAD, "--yolo"], executable: CODEX, config: "/u/.codex/config.toml" });
const print = (path: string | null): Fingerprint | null => path === null ? null : { path, size: 1, mtimeMs: 1, ino: 1, digest: "d" };

/** a conversation seen running at `seenMs` in boot A, then its terminal back with a new shell in `boot` */
function kept(file: string | null, options: { boot?: string; seenMs?: number; gone?: number } = {}) {
  const clock = { now: options.seenMs ?? 990_000, boot: BOOT_A };
  const deps = { now: () => clock.now, boot: () => clock.boot, started: (pid: number) => pid * 10, print, title: () => null };
  const store = new ResumeCandidates(file, deps);
  const running = terminal(10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
  store.observe([running], [{ terminal: running, launch: launch() }]);
  const shell = terminal(10, { pid: 10, argv: ["/bin/zsh"] });
  for (let at = 0; at < (options.gone ?? 0); at++) store.observe([shell], [], new Map());
  clock.boot = options.boot ?? BOOT_B;
  clock.now = 2_000_000;
  store.observe([terminal(60, { pid: 60, argv: ["/bin/zsh"] })], []);
  return { store, clock, deps };
}

function service(store: ResumeCandidates, started: string[], listed: Terminal[] = [terminal(60, { pid: 60, argv: ["/bin/zsh"] })]): CandidateService {
  return {
    store, hc: { call: (async () => ({ terminals: listed })) as never }, launch: async (paneId) => { started.push(paneId); return { agent_started: true }; },
    read: { codex: async () => null, agy: async () => null, codexHome: async () => null }, kept: () => true, changed: () => [], folder: () => true, processes: {},
  };
}
const policy = (on = ON) => () => ({ policy: on, problem: null });

describe("readRebootPolicy", () => {
  function folder() {
    const dir = mkdtempSync(join(tmpdir(), "resume-policy-"));
    chmodSync(dir, 0o700);
    return { dir, path: join(dir, "resume-policy.json") };
  }

  it("turns every mode off until a file of this user's own turns one on", () => {
    const { dir, path } = folder();
    expect(readRebootPolicy(path)).toEqual({ policy: { codexYolo: false, codexTeamYolo: false, agySkipPermissions: false }, problem: null });
    writeFileSync(path, JSON.stringify({ afterReboot: { codexTeamYolo: true } }), { mode: 0o600 });
    expect(readRebootPolicy(path)).toEqual({ policy: { codexYolo: false, codexTeamYolo: true, agySkipPermissions: false }, problem: null });
    expect(readRebootPolicy(path, 12345).problem).toBe("policy_folder_unsafe");
    chmodSync(path, 0o664);
    expect(readRebootPolicy(path)).toMatchObject({ policy: { codexTeamYolo: false }, problem: "policy_file_unsafe" });
    chmodSync(path, 0o600);
    chmodSync(dir, 0o770);
    expect(readRebootPolicy(path).problem).toBe("policy_folder_unsafe");
  });

  it("refuses a link, an unknown key and a value that is not true or false", () => {
    for (const [body, problem] of [[{ afterReboot: { claudeYolo: true } }, "policy_invalid"], [{ afterReboot: { codexYolo: "yes" } }, "policy_invalid"], [{ other: 1 }, "policy_invalid"]] as const) {
      const { path } = folder();
      writeFileSync(path, JSON.stringify(body), { mode: 0o600 });
      expect(readRebootPolicy(path)).toMatchObject({ policy: { codexYolo: false }, problem });
    }
    const { dir, path } = folder();
    const real = join(dir, "real.json");
    writeFileSync(real, JSON.stringify({ afterReboot: { codexYolo: true } }), { mode: 0o600 });
    symlinkSync(real, path);
    expect(readRebootPolicy(path)).toMatchObject({ policy: { codexYolo: false }, problem: "policy_file_unsafe" });
  });
});

describe("rebootRefusal", () => {
  it("lets only a record of the previous boot, seen running up to its end and not gone, come back by itself", () => {
    expect(rebootRefusal(kept(null).store.list()[0]!, BOOT_B, PRIOR)).toBeNull();
    expect(rebootRefusal(kept(null).store.list()[0]!, BOOT_B, null)).toBe("boot_unknown");
    expect(rebootRefusal(kept(null).store.list()[0]!, BOOT_B, { ...PRIOR, id: "3".repeat(32) })).toBe("not_previous_boot");
    // killed one sweep before the reboot: the shell was seen without it
    expect(rebootRefusal(kept(null, { gone: 1 }).store.list()[0]!, BOOT_B, PRIOR)).toBe("ended_before_reboot");
    // Ovis saw it running long before that boot ended (stopped, or the record is old)
    expect(rebootRefusal(kept(null, { seenMs: 800_000 }).store.list()[0]!, BOOT_B, PRIOR)).toBe("stale_record");
  });

  it("never takes a restart of the core in the same boot for a reboot", () => {
    const { store } = kept(null, { boot: BOOT_A });
    expect(store.list()[0]).toMatchObject({ state: "restorable" });
    expect(store.list()[0]!.reboot).toBeUndefined();
  });
});

describe("resumeAfterReboot", () => {
  it("opens the conversation once per boot, recorded before it starts, a restart of Ovis after it included", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "resume-auto-")), "resume-candidates.json");
    const { store, deps } = kept(file);
    const started: string[] = [];
    await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, unsavedMark: null });
    await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, unsavedMark: null });
    const restarted = new ResumeCandidates(file, deps);
    await resumeAfterReboot({ service: service(restarted, started), policy: policy(), previous: async () => PRIOR, unsavedMark: null });
    expect(started).toEqual(["t1"]);
    expect(restarted.list()[0]!.auto).toMatchObject({ boot: BOOT_B, outcome: "started" });
  });

  it("holds it for a person when the mode is off, the record is not proven or what it runs changed", async () => {
    const cases: [string, Parameters<typeof resumeAfterReboot>[0] extends infer D ? Partial<D> : never, { gone?: number; seenMs?: number }][] = [
      ["policy_off", { policy: policy({ ...ON, codexYolo: false }) }, {}],
      ["ended_before_reboot", {}, { gone: 1 }],
      ["stale_record", {}, { seenMs: 800_000 }],
    ];
    for (const [code, over, options] of cases) {
      const { store } = kept(null, options);
      const started: string[] = [];
      await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, unsavedMark: null, ...over });
      expect(started, code).toEqual([]);
      expect(store.list()[0]!.auto, code).toMatchObject({ outcome: "held", code });
    }
    const { store } = kept(null);
    const started: string[] = [];
    await resumeAfterReboot({ service: { ...service(store, started), changed: () => ["executable"] }, policy: policy(), previous: async () => PRIOR, unsavedMark: null });
    expect(started).toEqual([]);
    expect(store.list()[0]!.auto).toMatchObject({ outcome: "held", code: "candidate_changed" });
  });

});

describe("the last-seen time of a running conversation", () => {

  it("keeps a running record of another boot whose terminal the core has not listed yet", () => {
    const clock = { now: 0, boot: BOOT_A };
    const store = new ResumeCandidates(null, { now: () => clock.now, boot: () => clock.boot, started: (pid) => pid * 10, print, title: () => null });
    const running = terminal(10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    store.observe([running], [{ terminal: running, launch: launch() }]);
    clock.boot = BOOT_B;
    store.observe([], []);
    store.observe([], []);
    store.observe([], []);
    expect(store.list()).toMatchObject([{ state: "running" }]);
  });
});

describe("a look as soon as a front changes", () => {
  it("sweeps when hc tells a program in front of a terminal changed, not a whole sweep later, and stops listening when stopped", async () => {
    let looks = 0;
    let push: ((line: string) => void) | null = null;
    let closed = false;
    const opened = Promise.withResolvers<void>();
    const hc = {
      hello: async () => ({ version: "0.1.23", core: { id: "c", name: "pc" }, methods: [], features: [] }),
      call: (async () => { looks += 1; return { terminals: [] }; }) as never,
      open: (async (_method: string, _params: unknown, handlers: { onData: (data: Uint8Array) => void }) => {
        push = (line) => handlers.onData(new TextEncoder().encode(`${line}\n`));
        opened.resolve();
        return { result: { terminals: [] }, channel: { close: async () => { closed = true; } } };
      }) as never,
    };
    const reports = new ResumeReports({ hc, processes: { environ: async () => null, tty: async () => null, write: () => false },
      candidates: { classify: async () => null, observe: () => {}, awaiting: () => [] } });
    reports.start(60_000);
    await opened.promise;
    await reports.sweep();
    const before = looks;
    const swept = Promise.withResolvers<void>();
    const watch = setInterval(() => { if (looks > before) swept.resolve(); }, 20);
    push!(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "foreground", terminal: "t1", data: { pid: 5 } } }));
    await Promise.race([swept.promise, Bun.sleep(3000)]);
    clearInterval(watch);
    expect(looks).toBeGreaterThan(before);
    await reports.stop();
    expect(closed).toBe(true);
  });
});

describe("26B2 regressions", () => {
  const teamLaunch = (home: string): CandidateLaunch => ({ ...launch(), home, config: join(home, "config.toml") });
  function keptAt(file: string | null, made: CandidateLaunch, more: { stopping?: () => boolean; identity?: (path: string) => string | null } = {}) {
    const clock = { now: 990_000, boot: BOOT_A };
    const deps = { now: () => clock.now, boot: () => clock.boot, started: (pid: number) => pid * 10, print, title: () => null, ...more };
    const store = new ResumeCandidates(file, deps);
    const running = terminal(10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    store.observe([running], [{ terminal: running, launch: made }]);
    clock.boot = BOOT_B; clock.now = 2_000_000;
    store.observe([terminal(60, { pid: 60, argv: ["/bin/zsh"] })], []);
    return { store, deps };
  }

  it("starts nothing when the try cannot be saved, nor after a restart while it still cannot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "resume-unsaved-"));
    const file = join(dir, "resume-candidates.json");
    const { store, deps } = kept(file);
    const started: string[] = [];
    const mark = join(mkdtempSync(join(tmpdir(), "resume-run-")), "unsaved");
    chmodSync(dir, 0o500);
    try {
      await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, unsavedMark: mark });
      expect(started).toEqual([]);
      expect(store.list()[0]!.auto).toMatchObject({ outcome: "held", code: "record_unsaved" });
      await resumeAfterReboot({ service: service(new ResumeCandidates(file, deps), started), policy: policy(), previous: async () => PRIOR, unsavedMark: mark });
      expect(started).toEqual([]);
    } finally { chmodSync(dir, 0o700); }
    // saving works again after a restart in the same boot: the resume stays a person's
    await resumeAfterReboot({ service: service(new ResumeCandidates(file, deps), started), policy: policy(), previous: async () => PRIOR, unsavedMark: mark });
    expect(started).toEqual([]);
  });

  it("never starts twice after a restart when only the record after the start could not be saved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "resume-unsaved-"));
    const file = join(dir, "resume-candidates.json");
    const { store, deps } = kept(file);
    const started: string[] = [];
    const svc = { ...service(store, started), launch: async (paneId: string) => { started.push(paneId); chmodSync(dir, 0o500); return { agent_started: true as const }; } };
    try {
      await resumeAfterReboot({ service: svc, policy: policy(), previous: async () => PRIOR, unsavedMark: null });
      await resumeAfterReboot({ service: service(new ResumeCandidates(file, deps), started), policy: policy(), previous: async () => PRIOR, unsavedMark: null });
      expect(started).toEqual(["t1"]);
    } finally { chmodSync(dir, 0o700); }
  });

  it("resumes a team YOLO Codex only in a home listed for team Codex, the same folder as when it ran", async () => {
    const root = mkdtempSync(join(tmpdir(), "resume-team-"));
    const home = join(root, ".codex-team");
    mkdirSync(home);
    const ids = { now: "a" };
    for (const [listed, identity, code] of [[[], "a", "home_not_listed"], [[home], "b", "home_unverified"], [[home], null, "home_unverified"]] as const) {
      ids.now = "a";
      const { store } = keptAt(null, teamLaunch(home), { identity: () => ids.now });
      ids.now = identity as string;
      const started: string[] = [];
      await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, listed: () => listed, identity: () => identity, unsavedMark: null });
      expect(started, code).toEqual([]);
      expect(store.list()[0]!.auto, code).toMatchObject({ outcome: "held", code });
    }
    const { store } = keptAt(null, teamLaunch(home), { identity: () => "a" });
    const started: string[] = [];
    await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, listed: () => [home], identity: () => "a", unsavedMark: null });
    expect(started).toEqual(["t1"]);
  });

  it("does not take an agent the shutdown takes for one that ended, so the reboot still brings it back", async () => {
    const stopping = { now: false };
    const clock = { now: 990_000, boot: BOOT_A };
    const store = new ResumeCandidates(null, { now: () => clock.now, boot: () => clock.boot, started: (pid) => pid * 10, print, title: () => null, stopping: () => stopping.now });
    const running = terminal(10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    store.observe([running], [{ terminal: running, launch: launch() }]);
    stopping.now = true;
    const shell = terminal(10, { pid: 10, argv: ["/bin/zsh"] });
    store.observe([shell], [], new Map([["t1", "rise% codex --yolo\nrise%"]]));
    store.observe([shell], [], new Map([["t1", "rise% codex --yolo\nrise%"]]));
    expect(store.list()).toMatchObject([{ state: "running", gone: 0 }]);
    clock.boot = BOOT_B; clock.now = 2_000_000;
    store.observe([terminal(60, { pid: 60, argv: ["/bin/zsh"] })], []);
    expect(rebootRefusal(store.list()[0]!, BOOT_B, PRIOR)).toBeNull();
  });

  it("saves the last-seen time every sweep and takes a record seen over 30 s before the end for an old one", () => {
    const dir = mkdtempSync(join(tmpdir(), "resume-heartbeat-"));
    const file = join(dir, "resume-candidates.json");
    const clock = { now: 0 };
    const deps = { now: () => clock.now, boot: () => BOOT_A, started: (pid: number) => pid * 10, print, title: () => null };
    const store = new ResumeCandidates(file, deps);
    const running = terminal(10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    store.observe([running], [{ terminal: running, launch: launch() }]);
    clock.now = 10_000;
    store.observe([running], [{ terminal: running, launch: launch() }]);
    expect(new ResumeCandidates(file, deps).list()[0]!.seenMs).toBe(10_000);
    expect(rebootRefusal(kept(null, { seenMs: PRIOR.endMs - 40_000 }).store.list()[0]!, BOOT_B, PRIOR)).toBe("stale_record");
  });

  it("holds every resume when the candidates file is one someone else could have written", async () => {
    const dir = mkdtempSync(join(tmpdir(), "resume-trust-"));
    chmodSync(dir, 0o700);
    const file = join(dir, "resume-candidates.json");
    const { store } = kept(file);
    chmodSync(file, 0o664);
    const started: string[] = [];
    await resumeAfterReboot({ service: service(store, started), policy: policy(), previous: async () => PRIOR, unsavedMark: null });
    expect(started).toEqual([]);
    expect(store.list()[0]!.auto).toMatchObject({ outcome: "held", code: "candidates_untrusted" });
  });
});

describe("the time a record was last seen running", () => {
  it("holds a record seen after the previous boot's last journal entry, or later than now: its clock cannot be trusted", () => {
    expect(rebootRefusal(kept(null, { seenMs: PRIOR.endMs + 5_000 }).store.list()[0]!, BOOT_B, PRIOR)).toBe("clock_untrusted");
    expect(rebootRefusal(kept(null, { seenMs: PRIOR.endMs - 1_000 }).store.list()[0]!, BOOT_B, PRIOR, PRIOR.endMs - 60_000)).toBe("clock_untrusted");
  });
});

describe("the previous boot's end, as its journal tells it", () => {
  const ID = "11111111111111111111111111111111";
  // a boot that ended in a power cut (2026-12-17): its last entry a network daemon's, ten seconds after the one before,
  // and the only targets PID 1 reached the ones of its start (ids, names and messages anonymized)
  const cut = {
    last: { _BOOT_ID: ID, __REALTIME_TIMESTAMP: "1797491675891339", SYSLOG_IDENTIFIER: "netd", _PID: "1076" },
    targets: [
      { _BOOT_ID: ID, UNIT: "network-online.target", __REALTIME_TIMESTAMP: "1797491521000000" },
      { _BOOT_ID: ID, UNIT: "multi-user.target", __REALTIME_TIMESTAMP: "1797491522000000" },
    ],
  };
  // a boot powered off by the system (2026-12-17 morning): System Power Off reached, then the journal stopped last
  const off = {
    last: { _BOOT_ID: ID, __REALTIME_TIMESTAMP: "1797472401623347", SYSLOG_IDENTIFIER: "systemd-journald", MESSAGE_ID: "d93fb3c9c24d451a97cea615ce59c00b" },
    targets: [
      { _BOOT_ID: ID, UNIT: "multi-user.target", __REALTIME_TIMESTAMP: "1797462000000000" },
      { _BOOT_ID: ID, UNIT: "poweroff.target", __REALTIME_TIMESTAMP: "1797472401583449" },
    ],
  };

  it("takes only a boot that reached a final target and whose journal stopped last for one that shut down", () => {
    expect(previousBootFromJournal(cut.last, cut.targets)).toEqual({ id: ID, endMs: 1797491675891, clean: false });
    expect(previousBootFromJournal(off.last, off.targets)).toEqual({ id: ID, endMs: 1797472401623, clean: true });
    expect(previousBootFromJournal({ ...off.last, MESSAGE_ID: undefined }, off.targets)?.clean).toBe(false);
    expect(previousBootFromJournal(off.last, off.targets.slice(0, 1))?.clean).toBe(false);
    expect(previousBootFromJournal(null, [])).toBeNull();
  });

  it("holds a record of a boot with no shutdown, however close to its last entry it was seen", () => {
    const prior = previousBootFromJournal(cut.last, cut.targets)!;
    const { store } = kept(null, { seenMs: prior.endMs - 10_000 });
    expect(rebootRefusal(store.list()[0]!, BOOT_B, prior, prior.endMs + 60_000)).toBe("unclean_shutdown");
    const clean = previousBootFromJournal(off.last, off.targets)!;
    expect(rebootRefusal(kept(null, { seenMs: clean.endMs - 10_000 }).store.list()[0]!, BOOT_B, clean, clean.endMs + 60_000)).toBeNull();
  });

  it("allows no record seen after the journal stopped, not even by a millisecond", () => {
    expect(rebootRefusal(kept(null, { seenMs: PRIOR.endMs + 1 }).store.list()[0]!, BOOT_B, PRIOR, PRIOR.endMs + 60_000)).toBe("clock_untrusted");
    expect(rebootRefusal(kept(null, { seenMs: PRIOR.endMs }).store.list()[0]!, BOOT_B, PRIOR, PRIOR.endMs + 60_000)).toBeNull();
  });
});
