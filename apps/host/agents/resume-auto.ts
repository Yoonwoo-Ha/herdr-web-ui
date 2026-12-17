/**
 * local patch 26B: the kept conversations (resume-candidates.ts) Ovis resumes by itself after a reboot of this PC, only
 * where the person turned it on for that mode, and only where it is proven that the conversation ran until the reboot,
 * in the same terminal, folder, store and permissions, with the same program, config and hooks.
 *
 * Codex 0.178 withholds its own resume for `--yolo` and Agy's is withheld for `--dangerously-skip-permissions` (an
 * agent started with no one there approves every tool by itself; the session may have rewritten the program it would
 * come back as). This does not change that for anyone who did not ask for it: every mode is off until
 * `resume-policy.json` in Ovis's state folder turns it on, and that file counts only when no one but this user can
 * have written it. What cannot be told holds the resume for a person, with the reason (the banner shows it).
 *
 * A reboot, not a core or Ovis restart: the record's process ran in the boot before this one (the journal's previous
 * boot id), last seen running at most LIVE_MS before that boot's last entry, not gone (an agent that died before the
 * reboot is a person's to resume; one a person ended was dropped as hc told its front changed, resume-report.ts). hc
 * keeps no screen across its restart, so nothing after the reboot tells such an end: an end in the second before the
 * shutdown, before that look, is not told. One try per boot, recorded
 * before it starts, so a restart of Ovis after it never starts it twice. Only the conversation is opened: nothing it
 * was sent before is sent again.
 */
import { existsSync, lstatSync, readFileSync, type Stats, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { candidateService, resumeCandidate, type CandidateService } from "./resume-candidate-service.ts";
import { folderIdentity, type ResumeCandidate } from "./resume-candidates.ts";
import { listedTeamHomes } from "./codex/codex-launch-options.ts";

/** the modes a person may let Ovis resume by itself after a reboot; each off unless the policy file turns it on */
export interface RebootPolicy { codexYolo: boolean; codexTeamYolo: boolean; agySkipPermissions: boolean }
const OFF: RebootPolicy = { codexYolo: false, codexTeamYolo: false, agySkipPermissions: false };
const KEYS = Object.keys(OFF) as (keyof RebootPolicy)[];

export type PolicyRead = { policy: RebootPolicy; problem: string | null };

/**
 * The policy at `path`: `{ "afterReboot": { "codexYolo": true, ... } }`. Missing: every mode off. Trusted only as a
 * regular file (no link) owned by this user and written by no one else, in a folder of this user that no one else can
 * write; any other shape, key or value turns every mode off and names the problem.
 */
export function readRebootPolicy(path: string, uid = process.getuid?.() ?? -1): PolicyRead {
  const unsafe = (stat: Stats) => stat.uid !== uid || (stat.mode & 0o022) !== 0;
  try {
    const folder = lstatSync(dirname(path));
    if (!folder.isDirectory() || unsafe(folder)) return { policy: OFF, problem: "policy_folder_unsafe" };
    let file;
    try { file = lstatSync(path); } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { policy: OFF, problem: null } : { policy: OFF, problem: "policy_unreadable" };
    }
    if (!file.isFile() || unsafe(file)) return { policy: OFF, problem: "policy_file_unsafe" };
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const after = (value as { afterReboot?: unknown } | null)?.afterReboot;
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => key !== "afterReboot")
      || after === null || typeof after !== "object" || Array.isArray(after)
      || Object.entries(after).some(([key, on]) => !KEYS.includes(key as keyof RebootPolicy) || typeof on !== "boolean")) {
      return { policy: OFF, problem: "policy_invalid" };
    }
    return { policy: { ...OFF, ...(after as Partial<RebootPolicy>) }, problem: null };
  } catch { return { policy: OFF, problem: "policy_unreadable" }; }
}

/** the mode a candidate ran in, as the policy names it; null for one no policy lets Ovis resume by itself */
export function policyMode(entry: Pick<ResumeCandidate, "agent" | "permission" | "home">): keyof RebootPolicy | null {
  if (entry.agent === "agy") return entry.permission === "skip-permissions" ? "agySkipPermissions" : null;
  if (entry.permission !== "yolo") return null;
  return entry.home === null ? "codexYolo" : "codexTeamYolo";
}

/**
 * the boot before this one, as the journal tells it: its id, the time of its last entry, and whether it shut down: PID 1
 * reached a final target (power off, reboot, halt, kexec) and the journal's own "Journal stopped" is its last entry. A
 * power cut, a crash or a held power key leaves neither: what ran then cannot be told to have run until the end.
 */
export interface PreviousBoot { id: string; endMs: number; clean: boolean }

/** "Journal stopped" (systemd's catalog) and "Reached target" */
const JOURNAL_STOPPED = "d93fb3c9c24d451a97cea615ce59c00b";
const TARGET_REACHED = "39f53479d3a045ac8e11786248231fbf";
const FINAL_TARGETS = new Set(["poweroff.target", "reboot.target", "halt.target", "kexec.target"]);
type JournalEntry = Record<string, string | undefined>;

/** The previous boot from its last journal entry and the targets PID 1 reached in it (journalctl -o json fields). */
export function previousBootFromJournal(last: JournalEntry | null, targets: readonly JournalEntry[]): PreviousBoot | null {
  const id = last?._BOOT_ID;
  const micros = Number(last?.__REALTIME_TIMESTAMP);
  if (id === undefined || !/^[0-9a-f]{32}$/.test(id) || !Number.isSafeInteger(micros)) return null;
  const final = targets.some((entry) => entry._BOOT_ID === id && FINAL_TARGETS.has(entry.UNIT ?? "") && Number(entry.__REALTIME_TIMESTAMP) <= micros);
  return { id, endMs: Math.floor(micros / 1000), clean: final && last!.MESSAGE_ID === JOURNAL_STOPPED };
}

async function journal(args: string[]): Promise<JournalEntry[] | null> {
  const child = Bun.spawn(["journalctl", "-b", "-1", "-o", "json", "--no-pager", ...args], { stdout: "pipe", stderr: "ignore", timeout: 10_000 });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0) return null;
  return text.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as JournalEntry);
}

let previous: Promise<PreviousBoot | null> | null = null;
/** read once per server: the boot before this one does not change while it runs */
export function previousBoot(): Promise<PreviousBoot | null> {
  previous ??= (async () => {
    try {
      const [last, targets] = await Promise.all([
        journal(["-n", "1", "--output-fields=_BOOT_ID,__REALTIME_TIMESTAMP,MESSAGE_ID"]),
        journal(["_PID=1", `MESSAGE_ID=${TARGET_REACHED}`, "--output-fields=_BOOT_ID,__REALTIME_TIMESTAMP,UNIT"]),
      ]);
      return last === null || targets === null ? null : previousBootFromJournal(last.at(-1) ?? null, targets);
    } catch { return null; }
  })();
  return previous;
}

/** the journal's boot id is /proc's without its dashes */
export const journalBootId = (boot: string): string => boot.replaceAll("-", "").toLowerCase();

/**
 * How long before the previous boot's last entry a record must have been seen running: its sweeps run every 10 s and
 * its time is saved with each (resume-candidates.ts HEARTBEAT_MS), with slack for the shutdown itself. A record this
 * close is no proof the agent ran until the end: an end in those last seconds that hc's front event did not bring to
 * a look before Ovis stopped (resume-report.ts watchFronts) is not told from a shutdown.
 */
export const LIVE_MS = 30_000;

/** why the candidate is not resumed by itself after this reboot; null: it may be */
export function rebootRefusal(entry: ResumeCandidate, boot: string, prior: PreviousBoot | null, now = Date.now()): string | null {
  const reboot = entry.reboot;
  if (reboot === undefined) return "not_rebooted";
  if (journalBootId(reboot.to) !== journalBootId(boot)) return "not_rebooted";
  if (prior === null) return "boot_unknown";
  if (journalBootId(reboot.from) !== prior.id) return "not_previous_boot";
  // no shutdown on record (a power cut, a crash, a held power key): it cannot be told the agent ran until then
  if (!prior.clean) return "unclean_shutdown";
  if (reboot.gone > 0) return "ended_before_reboot";
  // the record is seen before Ovis stops, which is before the journal stops, on the same clock: no later, not by a
  // millisecond (an integer time before the end is no later than the end rounded down to milliseconds)
  if (reboot.seenMs > prior.endMs || reboot.seenMs > now) return "clock_untrusted";
  if (prior.endMs - reboot.seenMs > LIVE_MS) return "stale_record";
  return null;
}

export interface AutoDeps {
  service: CandidateService;
  policy: () => PolicyRead;
  previous?: () => Promise<PreviousBoot | null>;
  /** the CODEX_HOMEs listed for team Codex (local patch 26, codex-team-homes.json) */
  listed?: () => readonly string[];
  /** a folder's identity now (resume-candidates.ts folderIdentity) */
  identity?: (path: string) => string | null;
  /**
   * where a try that could not be saved is marked for the rest of this boot: a folder a reboot empties
   * ($XDG_RUNTIME_DIR), so a restart of Ovis that can save again still leaves those resumes to a person
   */
  unsavedMark?: string | null;
}

/**
 * One pass after a sweep: each conversation kept across a reboot that a mode turned on lets Ovis resume is resumed in
 * its own terminal, or held for a person with the reason. A try is recorded before it starts, once per boot.
 */
export async function resumeAfterReboot(deps: AutoDeps): Promise<void> {
  const { service } = deps;
  const store = service.store;
  const boot = store.bootNow();
  const read = deps.policy();
  const due = store.list().filter((entry) => entry.state === "restorable" && entry.reboot !== undefined && entry.auto?.boot !== boot && policyMode(entry) !== null);
  if (due.length === 0) return;
  const prior = await (deps.previous ?? previousBoot)();
  const mark = deps.unsavedMark === undefined ? defaultUnsavedMark(boot) : deps.unsavedMark;
  const unsaved = mark !== null && existsSync(mark);
  const trusted = store.trusted();
  const listed = deps.listed ?? listedTeamHomes;
  const identity = deps.identity ?? folderIdentity;
  for (const entry of due) {
    const mode = policyMode(entry)!;
    const hold = (code: string) => { store.setAuto(entry.id, { boot, outcome: "held", code }); };
    // off, by default or by a policy that cannot be trusted: a person resumes it, as before this patch
    if (!read.policy[mode]) { hold(read.problem ?? "policy_off"); continue; }
    // records someone else could have written are no ground to start an agent no one confirms
    if (!trusted) { hold("candidates_untrusted"); continue; }
    if (unsaved) { hold("record_unsaved"); continue; }
    const refusal = rebootRefusal(entry, boot, prior);
    if (refusal !== null) { hold(refusal); continue; }
    // a team Codex comes back by itself only in a home listed for team Codex (local patch 26), the same folder it ran in
    if (mode === "codexTeamYolo") {
      const home = entry.home!;
      const now = identity(home);
      if (!listed().some((other) => other === home || (now !== null && identity(other) === now))) { hold("home_not_listed"); continue; }
      if (now === null || entry.homeIdentity == null || now !== entry.homeIdentity) { hold("home_unverified"); continue; }
    }
    // the try is on disk before it starts, or it does not start: a restart of Ovis must find it (no second start)
    if (!store.setAuto(entry.id, { boot, outcome: "starting", code: null })) {
      hold("record_unsaved");
      if (mark !== null) { try { writeFileSync(mark, "", { mode: 0o600 }); } catch { /* nothing else to mark it in */ } }
      continue;
    }
    const answer = await resumeCandidate(service, entry.id, []);
    const code = answer.status === 200 ? null : ((answer.body as { error?: { code?: string } }).error?.code ?? "resume_failed");
    store.setAuto(entry.id, { boot, outcome: code === null ? "started" : "held", code });
  }
}

/** this boot's mark of a try not saved, in the user's runtime folder; null where there is none */
function defaultUnsavedMark(boot: string): string | null {
  const runtime = process.env["XDG_RUNTIME_DIR"];
  return runtime && runtime.startsWith("/") ? join(runtime, `ovis-resume-unsaved-${journalBootId(boot)}`) : null;
}

/** the pass resumeAfterReboot makes with the service Ovis serves now (index.ts), none while herdr-core is not this PC's */
export async function resumeServedAfterReboot(policyPath: string): Promise<void> {
  const service = candidateService();
  if (service !== null) await resumeAfterReboot({ service, policy: () => readRebootPolicy(policyPath) });
}
