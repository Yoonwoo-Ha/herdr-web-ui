import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateValue } from "./workflow-expression.ts";

const script = fileURLToPath(new URL("./ci-runner-route.sh", import.meta.url));
const labels = '["self-hosted","linux","x64","herdr-ci"]';
const repo = "ovis-sh/ovis";

const created: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ci-runner-route-"));
  created.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

const bin = tempDir();
writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >> "$FAKE_GH/calls"
[ "$1" = api ] || exit 1
# the lists and jobs are paged through; the newest runs unfiltered are one page
if [ "$2" = --paginate ]; then p=$3; else p=$2; fi
case "$p" in
  */jobs*) [ "$2" = --paginate ] || exit 1; id=\${p#*/runs/}; f=jobs-\${id%%/*} ;;
  *status=in_progress*) [ "$2" = --paginate ] || exit 1; f=in_progress ;;
  *status=queued*) [ "$2" = --paginate ] || exit 1; f=queued ;;
  */actions/runs?per_page=*) [ "$2" != --paginate ] || exit 1; f=recent ;;
  *) exit 1 ;;
esac
if [ -f "$FAKE_GH/refuse-$f" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
if [ -f "$FAKE_GH/down-$f" ]; then echo "gh: Service Unavailable (HTTP 503)" >&2; exit 1; fi
if [ -f "$FAKE_GH/fail-$f" ]; then rm "$FAKE_GH/fail-$f"; cat "$FAKE_GH/$f.json"; echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
# no newest-runs page written: GitHub's lists hold every live run
if [ "$f" = recent ] && [ ! -f "$FAKE_GH/recent.json" ]; then echo '{"workflow_runs":[]}'; exit 0; fi
cat "$FAKE_GH/$f.json"
`);
chmodSync(join(bin, "gh"), 0o755);
// the pauses between tries are noted, not waited for
writeFileSync(join(bin, "sleep"), '#!/bin/sh\necho "$1" >> "$FAKE_GH/slept"\n');
chmodSync(join(bin, "sleep"), 0o755);

type Job = { status: string; labels: string[]; name?: string; created_at?: string; started_at?: string };
const ovis = ["self-hosted", "self-hosted-ovis"];
const ago = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const running = (count: number, labels = ovis, startedAgo = 120): Job[] =>
  Array.from({ length: count }, () => ({ status: "in_progress", labels, created_at: ago(startedAgo + 5), started_at: ago(startedAgo) }));
const waiting = (count: number, seconds: number, labels = ovis): Job[] =>
  Array.from({ length: count }, () => ({ status: "queued", labels, created_at: ago(seconds), started_at: ago(seconds) }));

function actions(state: { in_progress?: Record<number, Job[]>; queued?: Record<number, Job[]> }, updatedAgo = 30): string {
  const dir = tempDir();
  for (const status of ["in_progress", "queued"] as const) {
    const runs = state[status] ?? {};
    writeFileSync(join(dir, `${status}.json`), JSON.stringify({ workflow_runs: Object.keys(runs).map((id) => ({ id: Number(id), updated_at: ago(updatedAgo) })) }));
    for (const [id, jobs] of Object.entries(runs)) writeFileSync(join(dir, `jobs-${id}.json`), JSON.stringify({ jobs }));
  }
  return dir;
}

function route(env: Record<string, string>) {
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    timeout: 5_000,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, FAKE_GH: env.FAKE_GH ?? tempDir(), REPOSITORY: repo, ...env },
  });
  expect(result.error).toBeUndefined();
  return result;
}

/** Check the route and its explanation from the same invocation. */
function allOutputs(env: Record<string, string>, ...reasons: (string | RegExp)[]) {
  const { status, stdout, stderr } = route(env);
  expect(status, stderr).toBe(0);
  for (const reason of reasons) {
    if (typeof reason === "string") expect(stderr).toContain(reason);
    else expect(stderr).toMatch(reason);
  }
  const lines = stdout.trimEnd().split("\n");
  expect(lines.map((line) => line.split("=", 1)[0])).toEqual(["linux", "fast", "rust", "integration", "hc", "hook", "windows"]);
  const [linux, fast, rust, integration, hc, hook, windows] = lines.map((line) => JSON.parse(line.slice(line.indexOf("=") + 1)) as unknown);
  return { linux, fast, rust, integration, hc, hook, windows };
}

function outputs(env: Record<string, string>): { linux: unknown; fast: unknown } {
  const { linux, fast } = allOutputs(env);
  return { linux, fast };
}

/** Where the Rust PTY host job goes. */
function rust(env: Record<string, string>): unknown {
  return allOutputs(env).rust;
}

function routed(env: Record<string, string>): unknown {
  return allOutputs(env).linux;
}

describe.skipIf(process.platform === "win32")("CI runner route", () => {
  it("routes a push to the maintainer PC's runners without the variable", () => {
    expect(routed({ EVENT_NAME: "push" })).toEqual(["self-hosted", "self-hosted-ovis"]);
  });

  it("keeps any other event hosted without the variable", () => {
    for (const event of ["workflow_dispatch", "workflow_run", "merge_group", "schedule", ""]) {
      expect(routed({ EVENT_NAME: event, HEAD_REPO: repo })).toBe("ubuntu-24.04");
    }
  });

  describe("a same-repository pull request without the variable", () => {
    const pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo };

    it("goes to the self-hosted runners while no job of theirs has waited four minutes", () => {
      expect(allOutputs({ ...pr, FAKE_GH: actions({}) })).toMatchObject({ linux: ovis, hc: "ubuntu-24.04" });
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(8) }, queued: { 2: waiting(6, 200) } }) })).toEqual(ovis);
    });

    it("goes hosted once a job of theirs has waited more than four minutes", () => {
      const result = route({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(2) }, queued: { 2: [...waiting(1, 30), ...waiting(1, 300)] } }) });
      expect(result.stdout).toStartWith('linux="ubuntu-24.04"\nfast="ubuntu-24.04"\nrust=');
      expect(result.stderr).toMatch(/a self-hosted job has waited 30\ds for a runner/);
      expect(result.stderr).not.toContain("::warning::");
      const light: Job = { ...waiting(1, 300)[0]!, name: "Detect changes" };
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: [...running(2), light] } }) })).toBe("ubuntu-24.04");
    });

    it("counts only jobs waiting for the pull requests' runners", () => {
      const others: Job[] = [
        ...waiting(3, 600, ["self-hosted", "self-hosted-ovis-main"]),
        ...waiting(3, 600, ["ubuntu-24.04"]),
        ...waiting(1, 600, ["self-hosted", "self-hosted-ovis-mac"]),
        { status: "completed", labels: ovis, created_at: ago(900), started_at: ago(600) },
        { status: "waiting", labels: ovis, created_at: ago(900), started_at: ago(900) },
        ...running(2),
      ];
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: others } }) })).toEqual(ovis);
      // a job asking for fewer labels can take those runners too
      for (const labels of [["Self-Hosted", "self-hosted-ovis"], ["self-hosted-ovis"], ["self-hosted"], ["self-hosted", "linux", "x64"]]) {
        expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: [...others, ...waiting(1, 300, labels)] } }) })).toBe("ubuntu-24.04");
      }
    });

    it("ignores a queued record older than a day, which GitHub has dropped", () => {
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(1) }, queued: { 2: waiting(1, 90_000) } }) })).toEqual(ovis);
    });

    it("does not read the jobs of a run nothing has updated for a day", () => {
      const stale = actions({ queued: { 7: waiting(1, 300) } }, 90_000);
      expect(routed({ ...pr, FAKE_GH: stale })).toEqual(ovis);
      expect(readFileSync(join(stale, "calls"), "utf8")).not.toContain("/runs/7/jobs");
    });

    it("goes hosted after a minute when no job of theirs is running: no runner looks online", () => {
      const result = route({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(1, 90) } }) });
      expect(result.stdout).toStartWith('linux="ubuntu-24.04"\nfast="ubuntu-24.04"\nrust=');
      expect(result.stderr).toContain("no runner looks online");
      expect(routed({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(1, 30) } }) })).toEqual(ovis);
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(1) }, queued: { 2: waiting(1, 90) } }) })).toEqual(ovis);
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(1, ["self-hosted-ovis"]) }, queued: { 2: waiting(1, 90) } }) })).toEqual(ovis);
      const stale = running(3, ovis, 2 * 86_400);
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: stale }, queued: { 2: waiting(1, 90) } }) })).toBe("ubuntu-24.04");
      const anywhere = [...running(1, ["self-hosted"]), ...running(1, ["self-hosted", "linux", "x64"])];
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: anywhere }, queued: { 2: waiting(1, 90) } }) })).toBe("ubuntu-24.04");
    });

    it("reads the jobs on every page", () => {
      const state = actions({ in_progress: { 1: running(1) } });
      const page = (jobs: Job[]) => JSON.stringify({ jobs });
      writeFileSync(join(state, "jobs-1.json"), `${page(running(4))}\n${page(waiting(1, 300))}\n`);
      writeFileSync(join(state, "in_progress.json"), `{"workflow_runs":[]}\n{"workflow_runs":[{"id":1,"updated_at":"${ago(30)}"}]}\n`);
      const result = route({ ...pr, FAKE_GH: state });
      expect(result.stdout).toStartWith('linux="ubuntu-24.04"\nfast="ubuntu-24.04"\nrust=');
      expect(result.stderr).toMatch(/has waited 30\ds/);
      expect(result.stderr).not.toContain("::warning::");
    });

    it("stays hosted when the jobs cannot be read", () => {
      const result = route(pr);
      expect(result.status).toBe(0);
      expect(result.stdout).toStartWith('linux="ubuntu-24.04"\nfast="ubuntu-24.04"\nrust=');
      expect(result.stderr).toContain("::warning::");
      const broken = actions({ in_progress: { 1: running(1) } });
      rmSync(join(broken, "jobs-1.json"));
      expect(routed({ ...pr, FAKE_GH: broken })).toBe("ubuntu-24.04");
    });

    it("asks again when one read fails", () => {
      const flaky = actions({ in_progress: { 1: running(5) }, queued: { 2: waiting(5, 30) } });
      for (const file of ["in_progress", "jobs-1", "jobs-2"]) writeFileSync(join(flaky, `fail-${file}`), "");
      expect(routed({ ...pr, FAKE_GH: flaky })).toEqual(ovis);
      const late = actions({ in_progress: { 1: running(5) }, queued: { 2: waiting(1, 300) } });
      writeFileSync(join(late, "fail-jobs-2"), "");
      expect(routed({ ...pr, FAKE_GH: late })).toBe("ubuntu-24.04");
    });

    it("does not ask again what the API refused", () => {
      const refused = actions({ in_progress: { 1: running(1) } });
      writeFileSync(join(refused, "refuse-jobs-1"), "");
      expect(routed({ ...pr, FAKE_GH: refused })).toBe("ubuntu-24.04");
      const calls = readFileSync(join(refused, "calls"), "utf8").trim().split("\n");
      expect(calls.filter((call) => call.includes("/runs/1/jobs"))).toHaveLength(1);
    });

    it("never asks the API for a fork, a configured label set or the hosted override", () => {
      for (const [env, expected] of [
        [{ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork" }, "ubuntu-24.04"],
        [{ ...pr, CONFIGURED_LABELS: labels }, JSON.parse(labels)],
        [{ ...pr, CONFIGURED_LABELS: '"ubuntu-24.04"' }, "ubuntu-24.04"],
      ] as const) {
        const state = actions({});
        expect(routed({ ...env, FAKE_GH: state })).toEqual(expected);
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });
  });

  it("keeps everything on the GitHub-hosted image when the variable names it", () => {
    const hosted = '"ubuntu-24.04"';
    expect(routed({ EVENT_NAME: "push", CONFIGURED_LABELS: hosted })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: labels, CONFIGURED_LABELS: hosted })).toEqual(JSON.parse(labels));
  });

  describe("CI_LINUX_SELF_HOSTED_LABELS", () => {
    const vm = '["self-hosted","ovis-vm"]';

    it("moves the Linux jobs of a push and of a same-repository pull request", () => {
      expect(allOutputs({ EVENT_NAME: "push", REF: "refs/heads/topic", LINUX_LABELS: vm },
        "from repository variable CI_LINUX_SELF_HOSTED_LABELS").linux).toEqual(["self-hosted", "ovis-vm"]);
      expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: repo, LINUX_LABELS: vm })).toEqual(["self-hosted", "ovis-vm"]);
    });

    it("leaves a tag push, a manual run and a workflow that calls ci.yml on CI_SELF_HOSTED_LABELS' routing", () => {
      expect(routed({ EVENT_NAME: "push", REF: "refs/tags/v1.2.3", LINUX_LABELS: vm })).toEqual(["self-hosted", "self-hosted-ovis"]);
      expect(routed({ EVENT_NAME: "workflow_dispatch", LINUX_LABELS: vm })).toBe("ubuntu-24.04");
      expect(routed({ EVENT_NAME: "workflow_dispatch", LINUX_LABELS: vm, CONFIGURED_LABELS: '["self-hosted","self-hosted-ovis"]' })).toEqual(["self-hosted", "self-hosted-ovis"]);
    });

    it("never moves a fork pull request", () => {
      expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", LINUX_LABELS: vm })).toBe("ubuntu-24.04");
    });
  });

  describe("the VM runners while the pool is busy (CI_VM_LABELS)", () => {
    const vmLabels = ["self-hosted", "ovis-vm"];
    const now = Math.floor(Date.now() / 1000);
    const vm = { VM_LABELS: JSON.stringify(vmLabels), VM_SEEN: String(now - 30), ROUTE_NOW: String(now) };
    const pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo, ...vm };

    it("takes a pull request's browser jobs once six pool jobs run or one has waited a minute, and leaves the rest on the pool's route", () => {
      for (const state of [{ in_progress: { 1: running(6) } }, { in_progress: { 1: running(1) }, queued: { 2: waiting(1, 90) } }]) {
        const { linux, fast, integration } = allOutputs({ ...pr, FAKE_GH: actions(state) }, "the pool is busy");
        expect([linux, fast, integration]).toEqual([vmLabels, ovis, ovis]);
      }
      const long = allOutputs({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(6) }, queued: { 2: waiting(1, 300) } }) });
      expect([long.linux, long.fast, long.integration]).toEqual([vmLabels, "ubuntu-24.04", "ubuntu-24.04"]);
      const p620 = '["self-hosted","self-hosted-ovis-p620"]';
      const preferred = allOutputs({ ...pr, FAST_LABELS: p620, INTEGRATION_LABELS: p620, FAKE_GH: actions({ in_progress: { 1: running(6) } }) });
      expect([preferred.linux, preferred.fast, preferred.integration]).toEqual([vmLabels, JSON.parse(p620), JSON.parse(p620)]);
    });

    it("leaves a quiet pool's run on the pool", () => {
      expect(routed({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(5) }, queued: { 2: waiting(1, 50) } }) })).toEqual(ovis);
    });

    it("keeps the pool's own rule while their heartbeat is not fresh or their queue is long", () => {
      const busy = { in_progress: { 1: running(6) }, queued: { 2: waiting(1, 300) } };
      for (const env of [{ VM_SEEN: "" }, { VM_SEEN: String(now - 400) }, { VM_SEEN: String(now + 400) }, { VM_LABELS: "" }, { VM_LABELS: '"ubuntu-24.04"' }]) {
        expect(routed({ ...pr, ...env, FAKE_GH: actions(busy) })).toBe("ubuntu-24.04");
      }
      const full = { in_progress: { 1: [...running(6), ...running(3, vmLabels)] }, queued: { 2: waiting(1, 150, vmLabels) } };
      expect(routed({ ...pr, FAKE_GH: actions(full) })).toEqual(ovis);
      const offline = { in_progress: { 1: running(6) }, queued: { 2: waiting(1, 90, vmLabels) } };
      expect(routed({ ...pr, FAKE_GH: actions(offline) })).toEqual(ovis);
      const busyVms = { in_progress: { 1: [...running(6), ...running(8, vmLabels)] }, queued: { 2: waiting(1, 90, vmLabels) } };
      expect(routed({ ...pr, FAKE_GH: actions(busyVms) })).toEqual(vmLabels);
    });

    it("never takes a fork's run, a push or a manual run", () => {
      const state = actions({ in_progress: { 1: running(8) } });
      expect(routed({ ...pr, HEAD_REPO: "someone/fork", FAKE_GH: state })).toBe("ubuntu-24.04");
      expect(routed({ ...vm, EVENT_NAME: "push", REF: "refs/heads/topic", FAKE_GH: state })).toEqual(ovis);
      expect(routed({ ...vm, EVENT_NAME: "workflow_dispatch", FAKE_GH: state })).toBe("ubuntu-24.04");
    });
  });

  describe("a merge queue's run (CI_QUEUE_SELF_HOSTED)", () => {
    const queue = { EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc" };
    const optIn = { ...queue, QUEUE_SELF_HOSTED: "true" };
    const vmLabels = ["self-hosted", "ovis-vm"];
    const linuxJobs = (env: Record<string, string>): unknown[] => {
      const { linux, fast, integration } = allOutputs(env);
      return [linux, fast, integration];
    };

    it("stays hosted unless the variable is exactly \"true\", and asks the API nothing then", () => {
      for (const value of [undefined, "", "false", "TRUE", "1", " true"]) {
        const state = actions({ in_progress: { 1: running(1) } });
        expect(linuxJobs({ ...queue, FAKE_GH: state, ...(value === undefined ? {} : { QUEUE_SELF_HOSTED: value }) })).toEqual(["ubuntu-24.04", "ubuntu-24.04", "ubuntu-24.04"]);
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });

    it("takes a same-repository pull request's route when it is", () => {
      expect(linuxJobs({ ...optIn, FAKE_GH: actions({ in_progress: { 1: running(2) } }) })).toEqual([ovis, ovis, ovis]);
      // hosted once a pool job has waited four minutes, and when the jobs cannot be read
      expect(linuxJobs({ ...optIn, FAKE_GH: actions({ in_progress: { 1: running(2) }, queued: { 2: waiting(1, 300) } }) })).toEqual(["ubuntu-24.04", "ubuntu-24.04", "ubuntu-24.04"]);
      expect(routed(optIn)).toBe("ubuntu-24.04");
      // the VM runners take the browser jobs alone while the pool is busy
      const now = Math.floor(Date.now() / 1000);
      const vm = { VM_LABELS: JSON.stringify(vmLabels), VM_SEEN: String(now - 30), ROUTE_NOW: String(now) };
      expect(linuxJobs({ ...optIn, ...vm, FAKE_GH: actions({ in_progress: { 1: running(6) } }) })).toEqual([vmLabels, ovis, ovis]);
    });

    it("sends the Rust PTY host to the Rust runners by a pull request's rule when opted in, and keeps it hosted without", () => {
      const now = Math.floor(Date.now() / 1000);
      const rustLabels = ["self-hosted", "self-hosted-ovis-rust"];
      const rustOn = { RUST_SELF_HOSTED: "true", RUST_SEEN: String(now - 30), ROUTE_NOW: String(now) };
      expect(rust({ ...optIn, ...rustOn, FAKE_GH: actions({}) })).toEqual(rustLabels);
      // their queue long: hosted, as a pull request's
      expect(rust({ ...optIn, ...rustOn, FAKE_GH: actions({ queued: { 1: waiting(1, 90, rustLabels) } }) })).toBe("ubuntu-24.04");
      // without the queue opt-in, or without CI_RUST_SELF_HOSTED: hosted
      expect(rust({ ...queue, ...rustOn, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      expect(rust({ ...optIn, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
    });

    it("gives Fast checks and Integration tests the fastest machine's own labels as a pull request's, and not without the opt-in", () => {
      const p620 = ["self-hosted", "self-hosted-ovis-p620"];
      const preferred = { FAST_LABELS: JSON.stringify(p620), INTEGRATION_LABELS: JSON.stringify(p620) };
      expect(linuxJobs({ ...optIn, ...preferred, FAKE_GH: actions({}) })).toEqual([ovis, p620, p620]);
      expect(linuxJobs({ ...optIn, ...preferred, FAKE_GH: actions({ in_progress: { 1: running(1, p620) }, queued: { 2: waiting(1, 150, p620) } }) })).toEqual([ovis, ovis, ovis]);
      expect(linuxJobs({ ...queue, ...preferred, FAKE_GH: actions({}) })).toEqual(["ubuntu-24.04", "ubuntu-24.04", "ubuntu-24.04"]);
    });

    it("keeps its Native Windows install hosted without its own opt-in, while its Rust PTY host takes the Rust runners like a pull request's", () => {
      const now = Math.floor(Date.now() / 1000);
      const ready = { RUST_SELF_HOSTED: "true", RUST_SEEN: String(now - 30), WINVM_READY: String(now - 5), FAKE_GH: actions({}) };
      const out = allOutputs({ ...optIn, ...ready }, "Windows: windows-latest (a merge queue run, and CI_QUEUE_WINVM does not opt winvm in)");
      expect([out.rust, out.windows]).toEqual([["self-hosted", "self-hosted-ovis-rust"], "windows-latest"]);
      expect(allOutputs({ ...optIn, ...ready, QUEUE_WINVM: "true" }).windows).toEqual(["self-hosted", "self-hosted-ovis-win"]);
    });

    it("follows hosted_only and CI_SELF_HOSTED_LABELS first, and is not moved by CI_LINUX_SELF_HOSTED_LABELS", () => {
      expect(routed({ ...optIn, HOSTED_ONLY: "true", FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      expect(routed({ ...optIn, CONFIGURED_LABELS: '"ubuntu-24.04"', FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      // CI_SELF_HOSTED_LABELS naming runners decides before the opt-in is read, as for every event
      expect(linuxJobs({ ...optIn, CONFIGURED_LABELS: labels, FAKE_GH: actions({ queued: { 1: waiting(1, 300) } }) })).toEqual([JSON.parse(labels), JSON.parse(labels), JSON.parse(labels)]);
      expect(routed({ ...optIn, LINUX_LABELS: JSON.stringify(vmLabels), FAKE_GH: actions({}) })).toEqual(ovis);
    });

    it("moves no other event: a fork's pull request and a manual run stay hosted with the variable set", () => {
      expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", QUEUE_SELF_HOSTED: "true", FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      for (const event of ["workflow_dispatch", "workflow_run", "schedule"]) {
        expect(routed({ EVENT_NAME: event, QUEUE_SELF_HOSTED: "true", FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      }
    });
  });

  describe("the VM runners first (CI_VM_FIRST)", () => {
    const vmLabels = ["self-hosted", "ovis-vm"];
    let now: number;
    let vm: Record<string, string>;
    let pr: Record<string, string>;
    let first: Record<string, string>;
    let queueFirst: Record<string, string>;
    const runners = (online: number, idle: number, ago = 30) => `${now - ago} ${online} ${idle}`;
    // running() timestamps jobs during the test. A heartbeat captured at collection can predate
    // even a two-minute-old job once earlier tests have taken 90 seconds.
    beforeEach(() => {
      now = Math.floor(Date.now() / 1000);
      vm = { VM_LABELS: JSON.stringify(vmLabels), VM_SEEN: String(now - 30), VM_RUNNERS: runners(10, 10), ROUTE_NOW: String(now) };
      pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo, ...vm };
      first = { ...pr, VM_FIRST: "true" };
      queueFirst = { ...first, EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc", QUEUE_SELF_HOSTED: "true" };
    });
    // the outputs that move: the browser jobs (linux), Fast checks, Integration tests and herdr-core live contract (hc)
    const moved = (env: Record<string, string>, ...reasons: (string | RegExp)[]): unknown[] => {
      const { linux, fast, integration, hc } = allOutputs(env, ...reasons);
      return [linux, fast, integration, hc];
    };
    const hosted = "ubuntu-24.04";
    // VM jobs in flight: running ones and queued ones (the queued ones waited 30 s, well inside the VMs' queue limit)
    const inFlight = (runningVm: number, queuedVm: number, pool = 0) => actions({ in_progress: { 1: [...running(pool), ...running(runningVm, vmLabels)] }, queued: { 2: waiting(queuedVm, 30, vmLabels) } });

    it("sends a quiet pool's browser jobs to the VMs, and keeps Fast checks and Integration tests on the pool", () => {
      // ten free: seven browser jobs and one live contract leave two free
      expect(moved({ ...first, FAKE_GH: actions({}) },
        "CI_VM_FIRST: 10 VM runners free, 0 CI-only and 10 shared, 0 VM jobs running, 0 queued; 2 shared kept free")).toEqual([vmLabels, ovis, ovis, vmLabels]);
    });

    it("keeps two shared VMs free after the seven browser jobs and the single herdr-core live contract", () => {
      // nine free: seven browser jobs leave two, the live contract goes hosted
      expect(moved({ ...first, FAKE_GH: inFlight(1, 0) })).toEqual([vmLabels, ovis, ovis, hosted]);
      // eight free: the browser jobs go GitHub-hosted (not to the pool), the live contract fits
      expect(moved({ ...first, FAKE_GH: inFlight(1, 1) })).toEqual([hosted, ovis, ovis, vmLabels]);
      // seven free: the same
      expect(moved({ ...first, FAKE_GH: inFlight(2, 1) })).toEqual([hosted, ovis, ovis, vmLabels]);
      // three free: the live contract can take exactly one
      expect(moved({ ...first, FAKE_GH: inFlight(7, 0) })).toEqual([hosted, ovis, ovis, vmLabels]);
      // two free: nothing more goes there
      expect(moved({ ...first, FAKE_GH: inFlight(7, 1) })).toEqual([hosted, ovis, ovis, hosted]);
      // a VM job running for more than an hour is a stale record, not a VM taken
      expect(moved({ ...first, FAKE_GH: actions({ in_progress: { 1: running(3, vmLabels, 2 * 86_400) } }) })).toEqual([vmLabels, ovis, ovis, vmLabels]);
    });

    it("counts the VM runners the heartbeat saw listening and idle, not only the VM jobs: a VM a lane holds offers no runner", () => {
      // seen 2026-12-06: no VM job queued or running, but five of ten runners idle; seven jobs went there and one was never taken
      expect(moved({ ...first, VM_RUNNERS: runners(10, 5), FAKE_GH: actions({}) },
        "CI_VM_FIRST: 5 VM runners free for 7 jobs and 2 kept free")).toEqual([hosted, ovis, ovis, vmLabels]);
      // three VMs held by lanes: seven online and idle
      expect(moved({ ...first, VM_RUNNERS: runners(7, 7), FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, vmLabels]);
      // the idle count is from up to a minute ago: VM jobs that started since take runners from the online ones
      expect(moved({ ...first, VM_RUNNERS: runners(10, 10), FAKE_GH: inFlight(3, 0) })).toEqual([hosted, ovis, ovis, vmLabels]);
      expect(moved({ ...first, VM_RUNNERS: runners(10, 9), FAKE_GH: actions({}) })).toEqual([vmLabels, ovis, ovis, hosted]);
    });

    const ciLabels = ["self-hosted", "ovis-vm-ci"];

    it("sends a merge queue run's batch the CI-only VMs (CI_VM_CI_LABELS) can take alone to their label, with no runner kept free, and any other batch to the shared VMs under the reserve", () => {
      const ci = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // eight free, seven of them CI-only: the seven browser jobs go to the CI-only label; the live contract does not
      // fit there, and the one shared VM is under the reserve
      expect(moved({ ...ci, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) },
        "CI_VM_FIRST: 8 VM runners free, 7 CI-only and 1 shared, 0 VM jobs running, 0 queued")).toEqual([ciLabels, ovis, ovis, hosted]);
      // without CI_VM_CI_LABELS the seven CI-only runners still are not the shared VMs': one is free there, under the reserve
      expect(moved({ ...first, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, hosted]);
      // four free, all CI-only: the browser jobs do not fit, the live contract goes to the CI-only label
      expect(moved({ ...ci, VM_RUNNERS: `${runners(4, 4)} 4`, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, ciLabels]);
      // eleven free, two CI-only: the browser jobs go to the nine shared, leaving the reserve; the live contract takes
      // one CI-only runner
      expect(moved({ ...ci, VM_RUNNERS: `${runners(11, 11)} 2`, FAKE_GH: actions({}) })).toEqual([vmLabels, ovis, ovis, ciLabels]);
      // a VM job queued for the shared label takes no CI-only runner: the seven CI-only stay free, the one shared is taken
      expect(moved({ ...ci, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: inFlight(0, 1) })).toEqual([ciLabels, ovis, ovis, hosted]);
      // a CI-only count above the idle one counts no more than the idle ones
      expect(moved({ ...ci, VM_RUNNERS: `${runners(10, 4)} 9`, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, ciLabels]);
      // no fourth count (an old heartbeat): none is CI-only, routing as without CI_VM_CI_LABELS
      expect(moved({ ...ci, VM_RUNNERS: runners(10, 7), FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, vmLabels]);
    });

    it("sends a pull request's batches to the shared VMs alone, however many CI-only runners are free", () => {
      const pr = { ...first, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // eight CI-only and two shared free: a queue run's seven browser jobs take the CI-only ones; a pull request's find
      // only the two shared, the reserve: only the queue run can use the remaining CI-only runner for the live contract
      expect(moved({ ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 10)} 8`, FAKE_GH: actions({}) })).toEqual([ciLabels, ovis, ovis, ciLabels]);
      expect(moved({ ...pr, VM_RUNNERS: `${runners(10, 10)} 8`, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, hosted]);
      expect(moved({ ...pr, VM_RUNNERS: `${runners(14, 14)} 12`, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, hosted]);
      // nine shared free beside eight CI-only: a pull request's browser jobs take the shared ones
      expect(moved({ ...pr, VM_RUNNERS: `${runners(17, 17)} 8`, FAKE_GH: actions({}) })).toEqual([vmLabels, ovis, ovis, hosted]);
    });

    it("counts a VM job started since the heartbeat counted the runners against its own label's runners", () => {
      const ci = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // the heartbeat 30 s ago: eleven online, nine idle, seven of those CI-only. Two shared jobs that started 120 s ago run
      // (the two it saw busy) and two more started 10 s ago, after it: those took the two idle shared runners
      const since = actions({ in_progress: { 1: [...running(2, vmLabels), ...running(2, vmLabels, 10)] } });
      expect(moved({ ...ci, VM_RUNNERS: `${runners(11, 9)} 7`, FAKE_GH: since })).toEqual([ciLabels, ovis, ovis, hosted]);
      // a pull request's find no shared runner left
      expect(moved({ ...first, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(11, 9)} 7`, FAKE_GH: since })).toEqual([hosted, ovis, ovis, hosted]);
      // two CI-only jobs started since: five CI-only are left, too few for the browser jobs; the two shared are the reserve
      const swapped = actions({ in_progress: { 1: running(2, ciLabels, 10) } });
      expect(moved({ ...ci, VM_RUNNERS: `${runners(11, 9)} 7`, FAKE_GH: swapped })).toEqual([hosted, ovis, ovis, ciLabels]);
    });

    it("gives the CI-only runners back this run's own jobs there, which end before its batches start", () => {
      const ci = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // this run's Detect changes started on a CI-only runner after the heartbeat counted seven idle there
      const after = actions({ in_progress: { 5: running(1, ciLabels, 10) } });
      expect(moved({ ...ci, GITHUB_RUN_ID: "5", VM_RUNNERS: `${runners(10, 9)} 7`, FAKE_GH: after })).toEqual([ciLabels, ovis, ovis, hosted]);
      // another run's job: six are left
      expect(moved({ ...ci, GITHUB_RUN_ID: "6", VM_RUNNERS: `${runners(10, 9)} 7`, FAKE_GH: after })).toEqual([hosted, ovis, ovis, ciLabels]);
      // it started before the heartbeat, which saw it busy: six idle there, and it comes back
      const before = actions({ in_progress: { 5: running(1, ciLabels, 120) } });
      expect(moved({ ...ci, GITHUB_RUN_ID: "5", VM_RUNNERS: `${runners(10, 8)} 6`, FAKE_GH: before })).toEqual([ciLabels, ovis, ovis, hosted]);
      expect(moved({ ...ci, GITHUB_RUN_ID: "6", VM_RUNNERS: `${runners(10, 8)} 6`, FAKE_GH: before })).toEqual([hosted, ovis, ovis, ciLabels]);
    });

    it("takes no shared runner off for a job queued for the CI-only label", () => {
      // fifteen online, nine idle (none CI-only), six shared jobs running since before the heartbeat, three jobs queued
      // for the CI-only label: the nine shared stay free, so a pull request's seven browser jobs leave the reserve there
      const queuedCi = actions({ in_progress: { 1: running(6, vmLabels) }, queued: { 2: waiting(3, 30, ciLabels) } });
      expect(moved({ ...first, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(15, 9)} 0`, FAKE_GH: queuedCi })).toEqual([vmLabels, ovis, ovis, hosted]);
      // three queued for the shared label instead: six are left there, too few
      const queuedShared = actions({ in_progress: { 1: running(6, vmLabels) }, queued: { 2: waiting(3, 30, vmLabels) } });
      expect(moved({ ...first, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(15, 9)} 0`, FAKE_GH: queuedShared })).toEqual([hosted, ovis, ovis, vmLabels]);
    });

    it("closes each VM kind on its own queue alone", () => {
      const ci = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // a shared job waits 200 s (two shared runners busy): the seven CI-only runners still take the queue's browser jobs
      const sharedWaits = actions({ in_progress: { 1: running(2, vmLabels) }, queued: { 2: waiting(1, 200, vmLabels) } });
      expect(moved({ ...ci, VM_RUNNERS: `${runners(9, 7)} 7`, FAKE_GH: sharedWaits })).toEqual([ciLabels, ovis, ovis, hosted]);
      // a CI-only job waits 200 s: the CI-only runners are closed, the nine shared take the browser jobs
      // (eight CI-only idle less the one queued leave seven, enough but for the wait)
      const ciWaits = actions({ in_progress: { 1: running(2, ciLabels) }, queued: { 2: waiting(1, 200, ciLabels) } });
      expect(moved({ ...ci, VM_RUNNERS: `${runners(19, 17)} 8`, FAKE_GH: ciWaits })).toEqual([vmLabels, ovis, ovis, hosted]);
      const ciShort = actions({ in_progress: { 1: running(2, ciLabels) }, queued: { 2: waiting(1, 30, ciLabels) } });
      // a short CI-only wait closes nothing: the browser jobs take the CI-only runners, the live contract the shared ones
      expect(moved({ ...ci, VM_RUNNERS: `${runners(19, 17)} 8`, FAKE_GH: ciShort })).toEqual([ciLabels, ovis, ovis, vmLabels]);
    });

    it("reads every run's jobs while the CI-only runners may take a batch, though the pool and the shared VMs wait long", () => {
      const ci = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels) };
      // run 1: a pool job and a shared VM job have waited 300 s (past both limits, where the scan used to stop); run 2: a CI-only job started after the heartbeat counted
      // seven idle there. Six are left: the browser jobs go hosted, the live contract to the CI-only label. Run 2
      // missed, the seven would take the browser jobs.
      const late = actions({ in_progress: { 1: running(2, vmLabels), 2: running(1, ciLabels, 10) }, queued: { 1: [...waiting(1, 300), ...waiting(1, 300, vmLabels)] } });
      const lateEnv = { ...ci, VM_RUNNERS: `${runners(10, 9)} 7`, FAKE_GH: late };
      const [linux, , , hc] = moved(lateEnv,
        "herdr-core live contract: self-hosted [\"self-hosted\",\"ovis-vm-ci\"] (CI_VM_FIRST, 8 VM runners free after this run's browser jobs, 6 CI-only and 0 shared)");
      expect([linux, hc]).toEqual([hosted, ciLabels]);
    });

    it("keeps the common route when a job has waited on a different pool", () => {
      const linuxLabels = ["self-hosted", "ovis-linux"];
      const common = { ...first, VM_CI_LABELS: JSON.stringify(ciLabels), LINUX_COMMON_LABELS: JSON.stringify(linuxLabels) };
      // two shared and no CI-only free, a pool job waiting 300 s: the browser jobs, the live contract and the pool's jobs
      // would all go hosted; with the common label they all wait for any Linux runner
      const busy = actions({ queued: { 2: waiting(1, 300) } });
      expect(moved({ ...first, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 2)} 0`, FAKE_GH: busy })).toEqual([hosted, hosted, hosted, hosted]);
      expect(moved({ ...common, VM_RUNNERS: `${runners(10, 2)} 0`, FAKE_GH: busy })).toEqual([linuxLabels, linuxLabels, linuxLabels, linuxLabels]);
      // the preferred runners still come first: a merge queue run's batch on the free CI-only VMs, a pull request's on the
      // shared ones under the reserve
      expect(moved({ ...common, ...queueFirst, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) })).toEqual([ciLabels, linuxLabels, linuxLabels, linuxLabels]);
      expect(moved({ ...common, VM_RUNNERS: `${runners(11, 11)} 2`, FAKE_GH: actions({}) })).toEqual([vmLabels, linuxLabels, linuxLabels, linuxLabels]);
      // nothing known about the VMs (no heartbeat): the common label all the same
      const noBeat = { ...common } as Record<string, string>;
      delete noBeat["VM_RUNNERS"];
      expect(moved({ ...noBeat, FAKE_GH: actions({}) })).toEqual([linuxLabels, linuxLabels, linuxLabels, linuxLabels]);
    });

    it("routes the VMs first under their reserve with CI_LINUX_COMMON_LABELS, whatever CI_VM_FIRST says", () => {
      const linuxLabels = ["self-hosted", "ovis-linux"];
      const noFirst = { ...pr, VM_CI_LABELS: JSON.stringify(ciLabels), LINUX_COMMON_LABELS: JSON.stringify(linuxLabels) };
      // ten shared free: both fit. With four, only the live contract fits, so the browser jobs take the common label.
      expect(moved({ ...noFirst, VM_RUNNERS: `${runners(10, 10)} 0`, FAKE_GH: actions({}) })).toEqual([vmLabels, linuxLabels, linuxLabels, vmLabels]);
      expect(moved({ ...noFirst, VM_RUNNERS: `${runners(10, 4)} 0`, FAKE_GH: actions({ in_progress: { 1: running(6) } }) })).toEqual([linuxLabels, linuxLabels, linuxLabels, vmLabels]);
    });

    it("counts jobs queued for, or started on, the common label against the CI-only runners", () => {
      const linuxLabels = ["self-hosted", "ovis-linux"];
      const queue = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels), LINUX_COMMON_LABELS: JSON.stringify(linuxLabels) };
      // seven CI-only idle: a queue run's browser jobs take them; with one common job queued six are left, too few, so
      // they wait on the common label, where they may take those six too: the live contract waits there as well
      expect(moved({ ...queue, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) })).toEqual([ciLabels, linuxLabels, linuxLabels, linuxLabels]);
      expect(moved({ ...queue, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({ queued: { 2: waiting(1, 30, linuxLabels) } }) })).toEqual([linuxLabels, linuxLabels, linuxLabels, linuxLabels]);
      // one started on it since the heartbeat counts the same
      expect(moved({ ...queue, VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({ in_progress: { 1: running(1, linuxLabels, 10) } }) })).toEqual([linuxLabels, linuxLabels, linuxLabels, linuxLabels]);
      // twelve CI-only idle less one common queued: eleven, the browser jobs fit, and the live contract takes
      // one of the four left
      expect(moved({ ...queue, VM_RUNNERS: `${runners(14, 13)} 12`, FAKE_GH: actions({ queued: { 2: waiting(1, 30, linuxLabels) } }) })).toEqual([ciLabels, linuxLabels, linuxLabels, ciLabels]);
    });

    it("sends Hook kill tests to a CI-only VM with CI_HOOK_VM_LABELS while one is free, before the run's other jobs count, else hosted", () => {
      const linuxLabels = ["self-hosted", "ovis-linux"];
      const queue = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels), LINUX_COMMON_LABELS: JSON.stringify(linuxLabels) };
      const hook = (env: Record<string, string>) => allOutputs(env).hook;
      expect(allOutputs({ ...queue, HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(14, 13)} 12`, FAKE_GH: actions({}) },
        "Hook kill tests: self-hosted").hook).toEqual(ciLabels);
      // without the opt-in, or with another label set, hosted as before
      expect(hook({ ...queue, VM_RUNNERS: `${runners(14, 13)} 12`, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      for (const other of ['["self-hosted","ovis-linux"]', '["self-hosted","ovis-vm"]', '["self-hosted"]', "true"]) {
        expect(hook({ ...queue, HOOK_LABELS: other, VM_RUNNERS: `${runners(14, 13)} 12`, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      }
      // one CI-only idle and none shared: the hook job takes it first; the browser jobs, which any Linux runner may take,
      // go to the common label
      expect(allOutputs({ ...queue, HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 7)} 1`, FAKE_GH: actions({}) }))
        .toMatchObject({ hook: ciLabels, linux: linuxLabels });
      // the runner it took is no longer counted: with seven CI-only idle the browser jobs' batch no longer fits them
      expect(allOutputs({ ...queue, VM_RUNNERS: `${runners(10, 7)} 7`, FAKE_GH: actions({}) }).linux).toEqual(ciLabels);
      expect(allOutputs({ ...queue, HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 7)} 7`, FAKE_GH: actions({}) }).linux).toEqual(linuxLabels);
      // none CI-only idle: hosted
      expect(hook({ ...queue, HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 7)} 0`, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      // without CI_VM_CI_LABELS the scan still reads on for the hook job: run 1's pool and shared VM jobs have waited past
      // both limits (where the scan could stop), run 2's CI-only job 200 s, which closes the CI-only runners: hosted
      const lateCi = actions({ in_progress: { 1: running(2, vmLabels), 2: running(1, ciLabels) }, queued: { 1: [...waiting(1, 300), ...waiting(1, 300, vmLabels)], 2: waiting(1, 200, ciLabels) } });
      const noCi = { ...queueFirst, LINUX_COMMON_LABELS: JSON.stringify(linuxLabels), HOOK_LABELS: JSON.stringify(ciLabels) };
      expect(hook({ ...noCi, VM_RUNNERS: `${runners(14, 10)} 8`, FAKE_GH: lateCi })).toBe("ubuntu-24.04");
      // the same with run 2's CI-only job just queued: the hook job takes one
      const lateShort = actions({ in_progress: { 1: running(2, vmLabels), 2: running(1, ciLabels) }, queued: { 1: [...waiting(1, 300), ...waiting(1, 300, vmLabels)], 2: waiting(1, 30, ciLabels) } });
      expect(hook({ ...noCi, VM_RUNNERS: `${runners(14, 10)} 8`, FAKE_GH: lateShort })).toEqual(ciLabels);
      // a push to main or a fork never asks
      expect(hook({ EVENT_NAME: "push", REF: "refs/heads/main", HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(14, 13)} 12` })).toBe("ubuntu-24.04");
      expect(hook({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", HOOK_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(14, 13)} 12` })).toBe("ubuntu-24.04");
    });

    it("takes no preferred label set for Fast checks or Integration tests with the common label: they wait on it", () => {
      const linuxLabels = '["self-hosted","ovis-linux"]';
      // a pool job has waited 300 s: no preferred VM or reserved label set is taken; they wait on the common label, whose
      // VMs give the Codex app server cases the scrollback they test for (tmux-terminal.contract.test.ts)
      const busy = actions({ queued: { 2: waiting(1, 300) } });
      for (const preferred of [linuxLabels, '["self-hosted","ovis-vm-ci"]', '["self-hosted","self-hosted-ovis-main"]', '["self-hosted","self-hosted-ovis-dedicated"]']) {
        const { fast, integration } = allOutputs({ ...first, LINUX_COMMON_LABELS: linuxLabels, FAST_LABELS: preferred, INTEGRATION_LABELS: preferred, FAKE_GH: busy });
        expect([preferred, fast, integration]).toEqual([preferred, JSON.parse(linuxLabels), JSON.parse(linuxLabels)]);
      }
    });

    it("sends a run whose jobs cannot be read to CI_LINUX_COMMON_LABELS, not GitHub-hosted", () => {
      const linuxLabels = ["self-hosted", "ovis-linux"];
      const refused = actions({ in_progress: { 1: running(1) } });
      writeFileSync(join(refused, "refuse-jobs-1"), "");
      expect(moved({ ...first, LINUX_COMMON_LABELS: JSON.stringify(linuxLabels), FAKE_GH: refused })).toEqual([linuxLabels, linuxLabels, linuxLabels, linuxLabels]);
    });

    it("takes CI_LINUX_COMMON_LABELS only as exactly the two labels, and never for a fork, a push or a manual run", () => {
      const busy = actions({ queued: { 2: waiting(1, 300) } });
      for (const labels of ['["OVIS-LINUX","Self-Hosted"]']) expect(moved({ ...first, LINUX_COMMON_LABELS: labels, VM_RUNNERS: runners(10, 2), FAKE_GH: busy })[0]).toEqual(["self-hosted", "ovis-linux"]);
      for (const labels of ['["self-hosted","ovis-linux","x"]', '["ovis-linux"]', '["self-hosted","self-hosted-ovis"]', "not json", ""]) {
        expect(moved({ ...first, LINUX_COMMON_LABELS: labels, VM_RUNNERS: runners(10, 2), FAKE_GH: busy })).toEqual([hosted, hosted, hosted, hosted]);
      }
      const set = { LINUX_COMMON_LABELS: '["self-hosted","ovis-linux"]', FAKE_GH: busy };
      expect(routed({ ...vm, EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", ...set })).toBe("ubuntu-24.04");
      expect(routed({ ...vm, EVENT_NAME: "workflow_dispatch", ...set })).toBe("ubuntu-24.04");
      expect(routed({ ...vm, EVENT_NAME: "push", REF: "refs/heads/main", ...set })).toEqual(["self-hosted", "self-hosted-ovis"]);
      // a push keeps Fast checks' and Integration tests' preferred labels and the live contract's route as without it
      const dedicated = '["self-hosted","self-hosted-ovis-dedicated"]';
      const pushEnv = { ...vm, EVENT_NAME: "push", REF: "refs/heads/main", FAST_LABELS: dedicated, INTEGRATION_LABELS: dedicated, FAKE_GH: actions({}) };
      const without = allOutputs(pushEnv);
      expect(allOutputs({ ...pushEnv, LINUX_COMMON_LABELS: '["self-hosted","ovis-linux"]' })).toEqual(without);
      expect([without.fast, without.integration]).toEqual([JSON.parse(dedicated), JSON.parse(dedicated)]);
      // so does a pull request or an opted-in merge queue run that CI_SELF_HOSTED_LABELS routes, off the common route
      for (const event of [{ EVENT_NAME: "pull_request", HEAD_REPO: repo }, { EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc", QUEUE_SELF_HOSTED: "true" }]) {
        const configured = { ...vm, ...event, CONFIGURED_LABELS: '["self-hosted","self-hosted-ovis"]', FAST_LABELS: dedicated, INTEGRATION_LABELS: dedicated, FAKE_GH: actions({}) };
        expect(allOutputs({ ...configured, LINUX_COMMON_LABELS: '["self-hosted","ovis-linux"]' })).toEqual(allOutputs(configured));
      }
      expect(routed({ ...vm, EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc", ...set })).toBe("ubuntu-24.04");
    });

    it("takes a malformed fourth count as none without CI_VM_CI_LABELS, so it stops nothing", () => {
      expect(moved({ ...first, VM_RUNNERS: `${runners(10, 10)} junk`, FAKE_GH: actions({}) })).toEqual([vmLabels, ovis, ovis, vmLabels]);
    });

    it("takes CI_VM_CI_LABELS in any case or order", () => {
      expect(moved({ ...queueFirst, VM_CI_LABELS: '["OVIS-VM-CI","Self-Hosted"]', VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) })).toEqual([ciLabels, ovis, ovis, hosted]);
    });

    it("takes no CI_VM_CI_LABELS without a label beyond the pool's and the VM runners'", () => {
      for (const labels of [["self-hosted", "ovis-vm"], ["self-hosted", "self-hosted-ovis"], ["SELF-HOSTED", "OVIS-VM", "Linux"], ["self-hosted", "ovis-vm", "typo"], ["self-hosted", "ovis-vm-ci", "typo"], ["self-hosted", "ovis-vm-ci", "self-hosted-ovis"], ["self-hosted", "ovis-vm-ci", "ovis-vm"], ["self-hosted", "ovis-vm-ci", "ovis-vm-ci"], ["ovis-vm-ci"], "not json"]) {
        // a merge queue run would take the seven CI-only runners; without the label it finds one shared
        const env = { ...queueFirst, VM_CI_LABELS: typeof labels === "string" ? labels : JSON.stringify(labels), VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: actions({}) };
        expect(moved(env)).toEqual([hosted, ovis, ovis, hosted]);
      }
    });

    it("counts the jobs queued for the CI-only label as VM jobs", () => {
      const queued = actions({ queued: { 2: waiting(2, 30, ciLabels) } });
      // eight free less two queued: six; the CI-only seven less two are five, too few for the seven browser jobs (the
      // seven alone would take them), and the one shared is the reserve
      const ciQueued = { ...queueFirst, VM_CI_LABELS: JSON.stringify(ciLabels), VM_RUNNERS: `${runners(10, 8)} 7`, FAKE_GH: queued };
      expect(moved(ciQueued, "CI_VM_FIRST: 6 VM runners free for 7 jobs and 2 kept free; CI_VM_RUNNERS ",
        "0 VM jobs running, 2 queued")).toEqual([hosted, ovis, ovis, ciLabels]);
      // with CI_VM_CI_LABELS unset since and no fourth count, the jobs still queued there count too: nine free less two
      // leave seven, too few for the seven browser jobs with two kept (the nine alone would take them), enough for the
      // live contract
      expect(moved({ ...first, VM_RUNNERS: runners(10, 9), FAKE_GH: queued },
        "CI_VM_FIRST: 7 VM runners free for 7 jobs and 2 kept free; CI_VM_RUNNERS ")).toEqual([hosted, ovis, ovis, vmLabels]);
    });

    it("sends nothing there without a fresh, whole CI_VM_RUNNERS", () => {
      for (const value of [undefined, "", "soon", `${now - 30} 10`, `${now - 30} ten 10`, `${runners(10, 10)} four`, runners(10, 10, 400), runners(10, 10, -200)]) {
        // a malformed fourth count is refused only where it is read: with CI_VM_CI_LABELS
        const env = { ...first, VM_CI_LABELS: '["self-hosted","ovis-vm-ci"]', FAKE_GH: actions({}) } as Record<string, string>;
        if (value === undefined) delete env["VM_RUNNERS"];
        else env["VM_RUNNERS"] = value;
        expect(moved(env, "CI_VM_FIRST: unknown VM runners free")).toEqual([hosted, ovis, ovis, hosted]);
      }
    });

    it("counts a live run that the lists filtered by status leave out, from the newest runs unfiltered", () => {
      // a merge queue run whose six VM jobs run, missing from status=in_progress (seen live) but in the newest runs
      const lagging = actions({ in_progress: { 3: running(6, vmLabels) } });
      writeFileSync(join(lagging, "recent.json"), readFileSync(join(lagging, "in_progress.json"), "utf8").replace(/"updated_at"/g, '"status":"in_progress","updated_at"'));
      writeFileSync(join(lagging, "in_progress.json"), JSON.stringify({ workflow_runs: [] }));
      // six counted: four free, so only the live contract fits
      expect(moved({ ...first, FAKE_GH: lagging })).toEqual([hosted, ovis, ovis, vmLabels]);
      // a run in both is read once, and a finished run of the newest page is not read
      const both = actions({ in_progress: { 3: running(1, vmLabels) } });
      writeFileSync(join(both, "recent.json"), JSON.stringify({ workflow_runs: [{ id: 3, status: "in_progress", updated_at: ago(30) }, { id: 4, status: "completed", updated_at: ago(30) }] }));
      expect(moved({ ...first, FAKE_GH: both })).toEqual([vmLabels, ovis, ovis, hosted]);
      const calls = readFileSync(join(both, "calls"), "utf8");
      expect(calls.match(/\/runs\/3\/jobs/g)).toHaveLength(1);
      expect(calls).not.toContain("/runs/4/jobs");
      expect(calls).toContain("api repos/ovis-sh/ovis/actions/runs?per_page=100\n");
    });

    it("reads the newest runs page as it reads the lists: asked again after a server error, GitHub-hosted when refused", () => {
      const flaky = actions({});
      writeFileSync(join(flaky, "recent.json"), JSON.stringify({ workflow_runs: [] }));
      writeFileSync(join(flaky, "fail-recent"), "");
      // ten free: seven browser jobs and the live contract fit
      expect(moved({ ...first, FAKE_GH: flaky })).toEqual([vmLabels, ovis, ovis, vmLabels]);
      const refused = actions({});
      writeFileSync(join(refused, "refuse-recent"), "");
      expect(moved({ ...first, FAKE_GH: refused })).toEqual([hosted, hosted, hosted, hosted]);
    });

    it("sends the browser jobs GitHub-hosted, never to the pool, when too few VM runners are free, rather than queue them there", () => {
      // the pool quiet or busy: the pool's host keeps Fast checks and Integration tests only
      for (const pool of [0, 6]) {
        expect(moved({ ...first, FAKE_GH: inFlight(8, 0, pool) },
          "Browser regression: ubuntu-24.04 (CI_VM_FIRST: 2 VM runners free for 7 jobs and 2 kept free;")).toEqual([hosted, ovis, ovis, hosted]);
      }
      // six VM runners free: too few for the browser jobs, enough for the live contract
      const busy = actions({ in_progress: { 1: [...running(6), ...running(4, vmLabels)] }, queued: { 2: waiting(1, 300) } });
      expect(moved({ ...first, FAKE_GH: busy })).toEqual([hosted, hosted, hosted, vmLabels]);
      expect(moved({ ...pr, FAKE_GH: busy })).toEqual([vmLabels, hosted, hosted, hosted]);
    });

    it("sends what the VMs cannot take to CI_OVERFLOW_SELF_HOSTED_LABELS before GitHub-hosted, while its own queue is short", () => {
      const last = ["self-hosted", "self-hosted-ovis-last"];
      const over = { ...first, OVERFLOW_LABELS: JSON.stringify(last) };
      // two VM runners free: the browser jobs and the live contract go to the last tier, not GitHub-hosted
      expect(moved({ ...over, FAKE_GH: inFlight(8, 0) },
        `Browser regression: self-hosted ${JSON.stringify(last)} (CI_OVERFLOW_SELF_HOSTED_LABELS, the last self-hosted tier: 2 VM runners free for 7 jobs and 2 kept free; its longest wait 0s)`)).toEqual([last, ovis, ovis, last]);
      // seven free: the browser jobs to the last tier, the live contract still to the VMs first
      expect(moved({ ...over, FAKE_GH: inFlight(2, 1) })).toEqual([last, ovis, ovis, vmLabels]);
      // nine free: the browser jobs to the VMs, the live contract (too few left for it) to the last tier
      expect(moved({ ...over, FAKE_GH: inFlight(1, 0) })).toEqual([vmLabels, ovis, ovis, last]);
      // one of its jobs running and one waiting 90 s: still open
      const open = actions({ in_progress: { 1: [...running(8, vmLabels), ...running(1, last)] }, queued: { 2: waiting(1, 90, last) } });
      expect(moved({ ...over, FAKE_GH: open })).toEqual([last, ovis, ovis, last]);
      // a job of its waited past two minutes, or 90 s with none of its running: GitHub-hosted as before
      const closed: [Parameters<typeof actions>[0], RegExp][] = [
        [{ in_progress: { 1: [...running(8, vmLabels), ...running(1, last)] }, queued: { 2: waiting(1, 150, last) } }, /last tier: a job of CI_OVERFLOW_SELF_HOSTED_LABELS has waited 15\ds\)/],
        [{ in_progress: { 1: running(8, vmLabels) }, queued: { 2: waiting(1, 90, last) } }, /last tier: a job of CI_OVERFLOW_SELF_HOSTED_LABELS has waited 9\ds and none of theirs is running\)/],
      ];
      for (const [state, why] of closed) {
        expect(moved({ ...over, FAKE_GH: actions(state) }, why)).toEqual([hosted, ovis, ovis, hosted]);
      }
      // a fork, hosted_only and a push to main never go there, and the variable unset changes nothing
      for (const env of [{ ...over, HEAD_REPO: "someone/fork" }, { ...over, HOSTED_ONLY: "true" }, { ...over, EVENT_NAME: "push", REF: "refs/heads/main" }]) {
        const { hc } = allOutputs({ ...env, FAKE_GH: inFlight(8, 0) });
        expect(hc).toBe(hosted);
      }
      expect(moved({ ...first, FAKE_GH: inFlight(8, 0) })).toEqual([hosted, ovis, ovis, hosted]);
    });

    it("takes no CI_OVERFLOW_SELF_HOSTED_LABELS without a label of its own, in any case or order: never the shared pool, never the VM runners' labels", () => {
      for (const own of [ovis, ["self-hosted-ovis", "self-hosted"], ["Self-Hosted", "SELF-HOSTED-OVIS", "linux", "x64"], vmLabels, ["self-hosted", "OVIS-VM", "self-hosted-ovis-last"], ["self-hosted", "ovis-vm-ci"], ["self-hosted", "OVIS-VM-CI", "self-hosted-ovis-last"]]) {
        // two VM runners free: the browser jobs and the live contract would take the tier
        expect(moved({ ...first, OVERFLOW_LABELS: JSON.stringify(own), FAKE_GH: inFlight(8, 0) })).toEqual([hosted, ovis, ovis, hosted]);
        // without CI_VM_FIRST the live contract would take it
        expect(allOutputs({ ...pr, OVERFLOW_LABELS: JSON.stringify(own), FAKE_GH: actions({}) }).hc).toBe(hosted);
      }
      // the VM runners' own label stays refused while CI_VM_LABELS is unset: their runners still carry it
      expect(moved({ ...first, VM_LABELS: "", OVERFLOW_LABELS: JSON.stringify(vmLabels), FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, hosted]);
    });

    it("reads no further for CI_OVERFLOW_SELF_HOSTED_LABELS on a push to main, which never takes it", () => {
      // the first run settles the Linux route (a pool job waited 300 s) and the Windows one (a job of winvm's label queued)
      const settled = actions({ queued: { 1: [...waiting(1, 300), ...waiting(1, 30, ["self-hosted", "self-hosted-ovis-win"])] }, in_progress: { 2: running(1) } });
      const env = { EVENT_NAME: "push", REF: "refs/heads/main", WINVM_READY: String(now - 5), OVERFLOW_LABELS: JSON.stringify(["self-hosted", "self-hosted-ovis-last"]) };
      expect(allOutputs({ ...env, FAKE_GH: settled }, "job(s) of winvm's label already queued or running").windows).toBe("windows-latest");
      expect(readFileSync(join(settled, "calls"), "utf8")).not.toContain("/runs/2/jobs");
    });

    it("sends nothing there while their heartbeat is not fresh, their queue is long or none of them runs: the browser jobs go GitHub-hosted, not to the pool", () => {
      for (const env of [{ VM_SEEN: "" }, { VM_SEEN: String(now - 400) }, { VM_LABELS: "" }]) {
        expect(moved({ ...first, ...env, FAKE_GH: actions({}) })).toEqual([hosted, ovis, ovis, hosted]);
      }
      expect(moved({ ...first, FAKE_GH: actions({ in_progress: { 1: running(1, vmLabels) }, queued: { 2: waiting(1, 150, vmLabels) } }) })).toEqual([hosted, ovis, ovis, hosted]);
      expect(moved({ ...first, FAKE_GH: actions({ queued: { 2: waiting(1, 90, vmLabels) } }) })).toEqual([hosted, ovis, ovis, hosted]);
    });

    const states: [string, () => Parameters<typeof actions>[0]][] = [
      ["a quiet pool", () => ({})],
      ["six pool jobs running", () => ({ in_progress: { 1: running(6) } })],
      ["a pool job waiting", () => ({ in_progress: { 1: running(1) }, queued: { 2: waiting(1, 90) } })],
      ["VM jobs running", () => ({ in_progress: { 1: [...running(6), ...running(3, vmLabels)] } })],
    ];
    for (const [name, makeState] of states) {
      it(`changes nothing unless the variable is exactly "true": ${name}`, () => {
        const state = makeState();
        const without = route({ ...pr, FAKE_GH: actions(state) }).stdout;
        expect(without).toContain('\nhc="ubuntu-24.04"\n');
        for (const value of ["", "false", "TRUE", " true"]) expect(route({ ...pr, VM_FIRST: value, FAKE_GH: actions(state) }).stdout).toBe(without);
      });
    }

    it("takes an opted-in merge queue run as a pull request, and never a fork's run, a push, a manual run or a queue run without the opt-in", () => {
      const queue = { ...vm, VM_FIRST: "true", EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc" };
      expect(moved({ ...queue, QUEUE_SELF_HOSTED: "true", FAKE_GH: actions({}) })).toEqual([vmLabels, ovis, ovis, vmLabels]);
      expect(moved({ ...queue, FAKE_GH: actions({}) })).toEqual([hosted, hosted, hosted, hosted]);
      expect(moved({ ...first, HEAD_REPO: "someone/fork", FAKE_GH: actions({}) })).toEqual([hosted, hosted, hosted, hosted]);
      expect(moved({ ...first, HOSTED_ONLY: "true", FAKE_GH: actions({}) })).toEqual([hosted, hosted, hosted, hosted]);
      expect(moved({ ...vm, VM_FIRST: "true", EVENT_NAME: "push", REF: "refs/heads/topic", FAKE_GH: actions({}) })).toEqual([ovis, ovis, ovis, hosted]);
      expect(moved({ ...vm, VM_FIRST: "true", EVENT_NAME: "workflow_dispatch", FAKE_GH: actions({}) })).toEqual([hosted, hosted, hosted, hosted]);
    });
  });

  describe("Fast checks", () => {
    const vm = '["self-hosted","ovis-vm"]';
    const pc = '["self-hosted","self-hosted-ovis"]';

    it("of a manual run that names ovis-vm stay with the rest", () => {
      expect(outputs({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: vm, FAST_LABELS: pc })).toEqual({ linux: ["self-hosted", "ovis-vm"], fast: ["self-hosted", "ovis-vm"] });
    });

    it("follow the Linux jobs when CI_FAST_SELF_HOSTED_LABELS is unset", () => {
      expect(outputs({ EVENT_NAME: "push", CONFIGURED_LABELS: vm })).toEqual({ linux: ["self-hosted", "ovis-vm"], fast: ["self-hosted", "ovis-vm"] });
    });

    it("take CI_FAST_SELF_HOSTED_LABELS when the Linux jobs go to the VM runners", () => {
      expect(outputs({ EVENT_NAME: "pull_request", HEAD_REPO: repo, CONFIGURED_LABELS: vm, FAST_LABELS: pc }))
        .toEqual({ linux: ["self-hosted", "ovis-vm"], fast: ["self-hosted", "self-hosted-ovis"] });
    });

    it("ignore CI_FAST_SELF_HOSTED_LABELS when the Linux jobs go hosted", () => {
      expect(outputs({ EVENT_NAME: "push", CONFIGURED_LABELS: '"ubuntu-24.04"', FAST_LABELS: pc })).toEqual({ linux: "ubuntu-24.04", fast: "ubuntu-24.04" });
      expect(outputs({ EVENT_NAME: "workflow_dispatch", FAST_LABELS: pc })).toEqual({ linux: "ubuntu-24.04", fast: "ubuntu-24.04" });
    });

    it("of a fork pull request stay hosted whatever CI_FAST_SELF_HOSTED_LABELS says", () => {
      expect(outputs({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: vm, FAST_LABELS: pc }))
        .toEqual({ linux: "ubuntu-24.04", fast: "ubuntu-24.04" });
    });

    it("follow the Linux jobs when CI_FAST_SELF_HOSTED_LABELS is not a label list with self-hosted", () => {
      for (const bad of ['"ubuntu-24.04"', '["self-hosted-ovis"]', "[]", "not json"]) {
        expect(outputs({ EVENT_NAME: "push", CONFIGURED_LABELS: vm, FAST_LABELS: bad }).fast).toEqual(["self-hosted", "ovis-vm"]);
      }
    });
  });

  it("keeps a fork pull request hosted without the variable", () => {
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork" })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork" })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "pull_request" })).toBe("ubuntu-24.04");
  });

  it("keeps a fork pull request on the GitHub-hosted image", () => {
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: labels })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: labels })).toBe("ubuntu-24.04");
  });

  it("lets the dispatch input override the variable", () => {
    expect(routed({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: '["self-hosted","other"]', CONFIGURED_LABELS: labels }))
      .toEqual(["self-hosted", "other"]);
    expect(routed({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: labels })).toEqual(JSON.parse(labels));
  });

  it("keeps a fork pull request hosted even with requested labels", () => {
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", REQUESTED_LABELS: labels, CONFIGURED_LABELS: labels }))
      .toBe("ubuntu-24.04");
  });

  it("routes a push to main to CI_MAIN_SELF_HOSTED_LABELS over CI_SELF_HOSTED_LABELS", () => {
    const main = '["self-hosted","self-hosted-ovis-main"]';
    const push = { EVENT_NAME: "push", REF: "refs/heads/main" };
    expect(routed({ ...push, MAIN_LABELS: main })).toEqual(["self-hosted", "self-hosted-ovis-main"]);
    expect(routed({ ...push, MAIN_LABELS: main, CONFIGURED_LABELS: labels })).toEqual(["self-hosted", "self-hosted-ovis-main"]);
    expect(routed({ ...push, MAIN_LABELS: '"ubuntu-24.04"' })).toBe("ubuntu-24.04");
    expect(routed({ ...push, MAIN_LABELS: '"ubuntu-24.04"', CONFIGURED_LABELS: labels })).toBe("ubuntu-24.04");
    expect(routed(push)).toEqual(["self-hosted", "self-hosted-ovis"]);
    expect(routed({ ...push, MAIN_LABELS: " " })).toEqual(["self-hosted", "self-hosted-ovis"]);
    expect(routed({ ...push, MAIN_LABELS: " ", CONFIGURED_LABELS: labels })).toEqual(JSON.parse(labels));
  });

  it("keeps every run but a push to main off main's runners", () => {
    const main = '["self-hosted","self-hosted-ovis-main"]';
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: repo, REF: "refs/pull/1/merge", MAIN_LABELS: main })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: repo, MAIN_LABELS: main, CONFIGURED_LABELS: labels })).toEqual(JSON.parse(labels));
    expect(routed({ EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", MAIN_LABELS: main })).toBe("ubuntu-24.04");
    for (const ref of ["refs/heads/other", "refs/tags/v1.0.0", ""]) {
      expect(routed({ EVENT_NAME: "push", REF: ref, MAIN_LABELS: main })).toEqual(["self-hosted", "self-hosted-ovis"]);
    }
    expect(routed({ EVENT_NAME: "workflow_dispatch", REF: "refs/heads/main", MAIN_LABELS: main })).toBe("ubuntu-24.04");
    expect(routed({ EVENT_NAME: "workflow_dispatch", REF: "refs/heads/main", MAIN_LABELS: main, REQUESTED_LABELS: labels })).toEqual(JSON.parse(labels));
  });

  it("keeps main hosted too when CI_SELF_HOSTED_LABELS names the GitHub-hosted image", () => {
    expect(routed({ EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', CONFIGURED_LABELS: '"ubuntu-24.04"' }))
      .toBe("ubuntu-24.04");
  });

  it("refuses a CI_MAIN_SELF_HOSTED_LABELS that is not self-hosted labels or the hosted image", () => {
    for (const value of ['["self-hosted",', '["self-hosted-ovis-main"]', '"self-hosted"', "[]"]) {
      const result = route({ EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: value });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("::error::repository variable CI_MAIN_SELF_HOSTED_LABELS");
    }
  });

  it("refuses malformed JSON", () => {
    const result = route({ EVENT_NAME: "push", CONFIGURED_LABELS: '["self-hosted",' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("::error::");
  });

  it("refuses labels without self-hosted", () => {
    for (const value of ['["linux","x64"]', '"self-hosted"', '[]', '["self-hosted", 1]']) {
      const result = route({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: value });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("::error::");
    }
  });

  describe("the fastest machine's own labels for Fast checks and Integration tests", () => {
    const p620 = ["self-hosted", "self-hosted-ovis-p620"];
    const preferred = { FAST_LABELS: JSON.stringify(p620), INTEGRATION_LABELS: JSON.stringify(p620) };
    const pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo, ...preferred };
    const push = { EVENT_NAME: "push", REF: "refs/heads/topic", ...preferred };
    const both = (env: Record<string, string>) => { const { fast, integration } = allOutputs(env); return { fast, integration }; };

    it("go to those labels while the Linux jobs take the self-hosted runners and theirs wait little", () => {
      expect(allOutputs({ ...pr, FAKE_GH: actions({}) },
        "Integration tests: self-hosted [\"self-hosted\",\"self-hosted-ovis-p620\"] (from repository variable CI_INTEGRATION_SELF_HOSTED_LABELS, longest wait 0s)"))
        .toMatchObject({ linux: ovis, fast: p620, integration: p620, hc: p620 });
      expect(both({ ...push, FAKE_GH: actions({ in_progress: { 1: running(1, p620) }, queued: { 2: waiting(1, 100, p620) } }) })).toEqual({ fast: p620, integration: p620 });
      const one = allOutputs({ EVENT_NAME: "push", INTEGRATION_LABELS: JSON.stringify(p620), FAKE_GH: actions({}) });
      expect({ fast: one.fast, integration: one.integration }).toEqual({ fast: ovis, integration: p620 });
    });

    it("fall back to the Linux jobs' runners once a job of theirs has waited two minutes, or none of theirs runs", () => {
      const busy = actions({ in_progress: { 1: running(1, p620) }, queued: { 2: waiting(1, 150, p620) } });
      expect(allOutputs({ ...pr, FAKE_GH: busy },
        /Fast checks: self-hosted \["self-hosted","self-hosted-ovis"\] \(a job of CI_FAST_SELF_HOSTED_LABELS has waited 15\ds/,
        `herdr-core live contract: "ubuntu-24.04" (not the fastest machines' labels, and never the shared pool)`,
      )).toMatchObject({ fast: ovis, integration: ovis, hc: "ubuntu-24.04" });
      expect(allOutputs({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(1, 90, p620) } }) }, "none of theirs is running"))
        .toMatchObject({ fast: ovis, integration: ovis });
      // a stale "in progress" record is no runner
      expect(both({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(1, p620, 2 * 3600) }, queued: { 2: waiting(1, 90, p620) } }) })).toEqual({ fast: ovis, integration: ovis });
      // the pool's other jobs do not count against them
      expect(both({ ...push, FAKE_GH: actions({ queued: { 1: waiting(3, 200) } }) })).toEqual({ fast: p620, integration: p620 });
    });

    it("take herdr-core live contract too, and once they fall back, the VM runners or GitHub-hosted, never the pool", () => {
      const busy = () => actions({ in_progress: { 1: running(1, p620) }, queued: { 2: waiting(1, 150, p620) } });
      // their runners all busy with nothing queued yet: Integration tests still go there, the live contract does not
      const full = actions({ in_progress: { 1: running(7, p620) } });
      expect(allOutputs({ ...pr, FAKE_GH: full },
        "herdr-core live contract: the fastest machines' labels are in use (0 queued, 7 running)"))
        .toMatchObject({ integration: p620, hc: "ubuntu-24.04" });
      // a job of theirs queued a moment ago (no wait yet) or with no time keeps it off them too, while Integration tests go
      for (const queuedJob of [waiting(1, 0, p620), waiting(1, 0, p620).map((job) => ({ ...job, created_at: undefined }))]) {
        expect(allOutputs({ ...pr, FAKE_GH: actions({ queued: { 1: queuedJob } }) })).toMatchObject({ integration: p620, hc: "ubuntu-24.04" });
      }
      // a fork, hosted_only and main's reserved runners never send it there
      for (const env of [
        { ...pr, HEAD_REPO: "someone/fork" },
        { ...pr, HOSTED_ONLY: "true" },
        { EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', ...preferred },
      ]) expect(allOutputs({ ...env, FAKE_GH: actions({}) }).hc).toBe("ubuntu-24.04");
      // twelve free VM runners: the seven browser jobs and the live contract leave four
      const vmLabels = ["self-hosted", "ovis-vm"];
      const now = Math.floor(Date.now() / 1000);
      const vm = { VM_LABELS: JSON.stringify(vmLabels), VM_SEEN: String(now - 30), VM_RUNNERS: `${now - 30} 12 12`, ROUTE_NOW: String(now), VM_FIRST: "true" };
      expect(allOutputs({ ...pr, ...vm, FAKE_GH: actions({}) }).hc).toEqual(p620);
      expect(allOutputs({ ...pr, ...vm, FAKE_GH: busy() }).hc).toEqual(vmLabels);
      // only running there, with the VMs free: the live contract goes to the VMs
      expect(allOutputs({ ...pr, ...vm, FAKE_GH: actions({ in_progress: { 1: running(1, p620) } }) }).hc).toEqual(vmLabels);
    });

    it("read past the run that settles the Linux route, while they are still open", () => {
      const state = actions({ queued: { 1: waiting(1, 300), 2: waiting(1, 150, p620) } });
      expect(both({ ...push, FAKE_GH: state })).toEqual({ fast: ovis, integration: ovis });
      expect(readFileSync(join(state, "calls"), "utf8")).toContain("/runs/2/jobs");
    });

    it("read the Actions API once with every route", () => {
      const state = actions({ in_progress: { 1: running(2) }, queued: { 2: waiting(1, 30, p620) } });
      const now = Math.floor(Date.now() / 1000);
      route({ ...pr, FAKE_GH: state, RUST_SELF_HOSTED: "true", RUST_SEEN: String(now), WINVM_READY: String(now - 5) });
      const calls = readFileSync(join(state, "calls"), "utf8").trim().split("\n");
      for (const read of ["status=in_progress", "status=queued", "/runs/1/jobs", "/runs/2/jobs"]) expect(calls.filter((call) => call.includes(read))).toHaveLength(1);
    });

    it("stay on the Linux jobs' runners when the jobs cannot be read", () => {
      const result = route({ ...push, FAKE_GH: tempDir() });
      expect(result.status).toBe(0);
      expect(result.stdout.split("\n").slice(0, 4)).toEqual(['linux=["self-hosted","self-hosted-ovis"]', 'fast=["self-hosted","self-hosted-ovis"]', 'rust="ubuntu-24.04"', 'integration=["self-hosted","self-hosted-ovis"]']);
      expect(result.stderr).toContain("::warning::could not read the self-hosted runners' jobs; Fast checks follow the Linux jobs");
    });

    it("never take a fork, hosted_only, a hosted Linux route or another event there, and ask the API nothing for them", () => {
      for (const env of [
        { ...pr, HEAD_REPO: "someone/fork" },
        { ...pr, HOSTED_ONLY: "true" },
        { ...push, CONFIGURED_LABELS: '"ubuntu-24.04"' },
        { ...pr, EVENT_NAME: "workflow_dispatch" },
        { ...pr, EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork" },
      ]) {
        const state = actions({});
        expect(both({ ...env, FAKE_GH: state })).toEqual({ fast: "ubuntu-24.04", integration: "ubuntu-24.04" });
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });

    it("leave main's reserved runners and the VM runners alone, and read no API for them", () => {
      for (const env of [
        { EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', FAST_LABELS: JSON.stringify(ovis) },
        { EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', ...preferred },
        { EVENT_NAME: "pull_request", HEAD_REPO: repo, CONFIGURED_LABELS: '["self-hosted","ovis-vm"]', INTEGRATION_LABELS: JSON.stringify(p620) },
      ]) {
        const state = actions({});
        const { linux, fast, integration } = allOutputs({ ...env, FAKE_GH: state });
        expect({ fast, integration }).toEqual({ fast: linux, integration: linux });
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });

    it("count a job that asks for the machine's own label alone", () => {
      expect(both({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(1, 180, ["self-hosted-ovis-p620"]) } }) })).toEqual({ fast: ovis, integration: ovis });
    });

    it("do not take a pool job for the machine's own when the labels also name the pool's", () => {
      const mixed = JSON.stringify([...ovis, "self-hosted-ovis-p620"]);
      const env = { ...pr, FAST_LABELS: mixed, INTEGRATION_LABELS: mixed };
      expect(both({ ...env, FAKE_GH: actions({ in_progress: { 1: running(1) }, queued: { 2: waiting(1, 90, JSON.parse(mixed)) } }) })).toEqual({ fast: ovis, integration: ovis });
    });

    it("change nothing while unset, empty or naming the Linux jobs' own labels, and read no API then", () => {
      for (const value of [undefined, "", " ", JSON.stringify(ovis)]) {
        const state = actions({ queued: { 1: waiting(1, 150, p620) } });
        const env: Record<string, string> = { EVENT_NAME: "push", FAKE_GH: state };
        if (value !== undefined) Object.assign(env, { FAST_LABELS: value, INTEGRATION_LABELS: value });
        expect(both(env)).toEqual({ fast: ovis, integration: ovis });
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });

    it("follow the Linux jobs, with a warning, when the variable is not a label list with self-hosted", () => {
      for (const bad of ['"ubuntu-24.04"', '["self-hosted-ovis-p620"]', "[]", "not json", '["self-hosted","p620"]\n["self-hosted","other"]']) {
        const result = route({ EVENT_NAME: "push", INTEGRATION_LABELS: bad, FAKE_GH: actions({}) });
        expect(result.stdout.split("\n")[3]).toBe('integration=["self-hosted","self-hosted-ovis"]');
        expect(result.stderr).toContain("::warning::repository variable CI_INTEGRATION_SELF_HOSTED_LABELS must be a JSON array");
      }
    });
  });

  describe("hosted_only (pages.yml's call of ci.yml)", () => {
    const vm = '["self-hosted","ovis-vm"]';
    // one answer of the API for every route of a scenario, which the Rust PTY host's route reads on a push too
    const scenarios = (): Record<string, string>[] => [
      { EVENT_NAME: "push", FAKE_GH: actions({}) },
      { EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', FAKE_GH: actions({}) },
      { EVENT_NAME: "push", REF: "refs/heads/topic", LINUX_LABELS: vm, FAST_LABELS: '["self-hosted","self-hosted-ovis"]', FAKE_GH: actions({}) },
      { EVENT_NAME: "push", CONFIGURED_LABELS: '"ubuntu-24.04"' },
      { EVENT_NAME: "push", FAKE_GH: actions({ queued: { 1: waiting(1, 90, ["self-hosted", "self-hosted-ovis-rust"]) } }) },
      { EVENT_NAME: "pull_request", HEAD_REPO: repo, FAKE_GH: actions({}) },
      { EVENT_NAME: "pull_request", HEAD_REPO: repo, FAKE_GH: actions({ queued: { 1: waiting(1, 300) } }) },
      { EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: labels },
      { EVENT_NAME: "workflow_dispatch" },
      { EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: labels },
      { EVENT_NAME: "workflow_dispatch", CONFIGURED_LABELS: labels },
    ];

    it("changes nothing when it is unset or false", () => {
      for (const env of scenarios()) {
        const before = route(env);
        const withoutWaitTimes = (stderr: string) => stderr.replace(/\d+s\b/g, "<n>s");
        for (const value of ["", "false"]) {
          const after = route({ ...env, HOSTED_ONLY: value });
          expect({ env, value, status: after.status, stdout: after.stdout, stderr: withoutWaitTimes(after.stderr) }).toEqual({ env, value, status: before.status, stdout: before.stdout, stderr: withoutWaitTimes(before.stderr) });
        }
      }
    });

    it("keeps Linux, Fast checks and Rust hosted even with self-hosted runners available", () => {
      for (const env of scenarios()) {
        const out = allOutputs({ ...env, HOSTED_ONLY: "true", RUST_SELF_HOSTED: "true", RUST_SEEN: String(Math.floor(Date.now() / 1000)) });
        expect(out).toMatchObject({ linux: "ubuntu-24.04", fast: "ubuntu-24.04", rust: "ubuntu-24.04" });
      }
      expect(outputs({ EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: '"self-hosted"', HOSTED_ONLY: "true" })).toEqual({ linux: "ubuntu-24.04", fast: "ubuntu-24.04" });
    });
  });

  describe("Native Windows install", () => {
    const winvm = ["self-hosted", "self-hosted-ovis-win"];
    const readyAgo = (seconds: number): string => String(Math.floor(Date.now() / 1000) - seconds);
    const windows = (env: Record<string, string>, ...reasons: (string | RegExp)[]): unknown => allOutputs({ FAKE_GH: env.FAKE_GH ?? actions({}), ...env }, ...reasons).windows;
    const pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo };
    // a merge queue run that opted in: the one winvm is kept for
    const mq = { EVENT_NAME: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-0123abc", QUEUE_WINVM: "true" };

    it("goes to winvm while its runner said within three minutes that it waits for a job", () => {
      for (const env of [mq, { EVENT_NAME: "push", REF: "refs/heads/main" }, { EVENT_NAME: "push", REF: "refs/heads/topic" }]) {
        expect(windows({ ...env, WINVM_READY: readyAgo(5) }, /Windows: self-hosted .*said it was waiting \ds ago/)).toEqual(winvm);
        expect(windows({ ...env, WINVM_READY: readyAgo(170) })).toEqual(winvm);
      }
    });

    it("takes windows-latest when the mark is missing, 0, stale, from the future or not a time", () => {
      for (const ready of ["", " ", readyAgo(200), readyAgo(86_400), readyAgo(-120), "soon", "1e9", "-5", "12345678901234"]) {
        expect(windows({ ...mq, WINVM_READY: ready })).toBe("windows-latest");
      }
      expect(windows({ ...mq, WINVM_READY: "0" }, "Windows: windows-latest (winvm's runner is not waiting for a job (CI_WINVM_READY 0))")).toBe("windows-latest");
    });

    it("takes windows-latest while a job of winvm's label is queued or running, or the jobs cannot be read", () => {
      const ready = readyAgo(5);
      expect(windows({ ...mq, WINVM_READY: ready, FAKE_GH: actions({ queued: { 1: waiting(1, 10, winvm) } }) })).toBe("windows-latest");
      expect(windows({ ...mq, WINVM_READY: ready, FAKE_GH: actions({ in_progress: { 1: running(1, winvm) } }) })).toBe("windows-latest");
      const result = route({ ...mq, WINVM_READY: ready, FAKE_GH: actions({ in_progress: { 1: [...running(1, winvm), ...waiting(1, 10, winvm)] } }) });
      expect(result.stderr).toContain("Windows: windows-latest (2 job(s) of winvm's label already queued or running)");
      expect(windows({ ...mq, WINVM_READY: ready, FAKE_GH: tempDir() })).toBe("windows-latest");
      // a record "in progress" for more than an hour, another runner's jobs and a finished winvm job leave it free
      const free = [...running(1, winvm, 2 * 3600), ...running(2), ...waiting(1, 10, ["self-hosted", "self-hosted-ovis-mac"]), { status: "completed", labels: winvm, created_at: ago(600), started_at: ago(500) }];
      expect(windows({ ...mq, WINVM_READY: ready, FAKE_GH: actions({ in_progress: { 1: free } }) })).toEqual(winvm);
    });

    it("keeps every pull request, a queue run without the opt-in, another event and hosted_only on windows-latest whatever the mark says", () => {
      const ready = readyAgo(5);
      for (const env of [
        { ...pr, PR_DRAFT: "false" },
        { EVENT_NAME: "merge_group", REF: mq.REF },
        // the Linux jobs' opt-in alone does not send the queue's Windows install to winvm
        { EVENT_NAME: "merge_group", REF: mq.REF, QUEUE_SELF_HOSTED: "true" },
        { ...mq, QUEUE_WINVM: "yes" },
        { ...mq, HOSTED_ONLY: "true" },
        { EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork" },
        { EVENT_NAME: "pull_request" },
        { EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork" },
        { EVENT_NAME: "pull_request_target", HEAD_REPO: repo },
        { EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: labels },
        { EVENT_NAME: "workflow_run" },
        { EVENT_NAME: "" },
        { ...pr, HOSTED_ONLY: "true" },
        { EVENT_NAME: "push", REF: "refs/heads/main", HOSTED_ONLY: "true" },
      ]) {
        expect(windows({ ...env, WINVM_READY: ready })).toBe("windows-latest");
      }
      expect(windows({ ...pr, WINVM_READY: ready }, "Windows: windows-latest (a pull request: winvm is kept for the merge queue)")).toBe("windows-latest");
    });

    it("reads the Actions API once for the Linux, Rust and Windows routes", () => {
      const state = actions({ in_progress: { 1: running(2) }, queued: { 2: waiting(1, 30, ["self-hosted", "self-hosted-ovis-rust"]) } });
      const now = Math.floor(Date.now() / 1000);
      expect(allOutputs({ ...mq, QUEUE_SELF_HOSTED: "true", FAKE_GH: state, WINVM_READY: readyAgo(5), RUST_SELF_HOSTED: "true", RUST_SEEN: String(now) }))
        .toEqual({ linux: ovis, fast: ovis, rust: ["self-hosted", "self-hosted-ovis-rust"], integration: ovis, hc: "ubuntu-24.04", hook: "ubuntu-24.04", windows: winvm });
      const calls = readFileSync(join(state, "calls"), "utf8").trim().split("\n");
      for (const read of ["status=in_progress", "status=queued", "/runs/1/jobs", "/runs/2/jobs"]) {
        expect(calls.filter((call) => call.includes(read))).toHaveLength(1);
      }
    });

    it("reads past the run that sends the Linux jobs hosted until it knows whether winvm is taken", () => {
      const state = actions({ queued: { 1: waiting(1, 300), 2: waiting(1, 10, winvm) } });
      expect(allOutputs({ ...mq, FAKE_GH: state, WINVM_READY: readyAgo(5) })).toMatchObject({ linux: "ubuntu-24.04", windows: "windows-latest" });
      expect(readFileSync(join(state, "calls"), "utf8")).toContain("/runs/2/jobs");
      const free = actions({ queued: { 1: [...waiting(1, 300), ...waiting(1, 10, winvm)], 2: waiting(1, 10) } });
      expect(allOutputs({ ...mq, FAKE_GH: free, WINVM_READY: readyAgo(5) })).toMatchObject({ linux: "ubuntu-24.04", windows: "windows-latest" });
      expect(readFileSync(join(free, "calls"), "utf8")).not.toContain("/runs/2/jobs");
    });

    it("checks winvm's mark again after the jobs were read, which may take minutes", () => {
      // a date that moves 100 s on each call: winvm's mark is 100 s old before the read and older after it
      const clock = tempDir();
      const base = Math.floor(Date.now() / 1000);
      writeFileSync(join(clock, "date"), `#!/bin/sh\nn=$(cat "$FAKE_CLOCK/n" 2>/dev/null || echo 0)\necho $((n + 1)) > "$FAKE_CLOCK/n"\necho $((${base} + n * 100))\n`);
      chmodSync(join(clock, "date"), 0o755);
      const result = route({ ...mq, FAKE_GH: actions({}), WINVM_READY: String(base - 100), PATH: `${clock}:${bin}:${process.env.PATH ?? ""}`, FAKE_CLOCK: clock });
      expect(result.stdout.split("\n")[6]).toBe('windows="windows-latest"');
      expect(result.stderr).toMatch(/Windows: windows-latest \(winvm's runner last said it was waiting [2-9]00s ago\)/);
    });

    it("takes windows-latest when the jobs' answer cannot be kept in its temporary file", () => {
      const result = spawnSync("bash", ["-c", `trap '' XFSZ; ulimit -f 0; exec bash "$0"`, script], {
        encoding: "utf8",
        timeout: 5_000,
        env: { PATH: `${bin}:${process.env.PATH ?? ""}`, REPOSITORY: repo, EVENT_NAME: "push", REF: "refs/heads/main", WINVM_READY: readyAgo(5), FAKE_GH: actions({ queued: { 1: waiting(1, 10, winvm) } }) },
      });
      expect(result.status).toBe(0);
      expect(result.stdout.split("\n")[6]).toBe('windows="windows-latest"');
    });

    it("is not kept off winvm by a job of another runner whose times are missing", () => {
      const odd: Job[] = [{ status: "queued", labels: ["self-hosted", "self-hosted-ovis-mac"], created_at: null as unknown as string }];
      expect(windows({ EVENT_NAME: "push", REF: "refs/heads/main", WINVM_READY: readyAgo(5), FAKE_GH: actions({ queued: { 1: odd } }) })).toEqual(winvm);
      const busy: Job[] = [{ status: "in_progress", labels: winvm, created_at: ago(30), started_at: null as unknown as string }];
      expect(windows({ ...mq, WINVM_READY: readyAgo(5), FAKE_GH: actions({ in_progress: { 1: busy } }) })).toBe("windows-latest");
    });

    it("does not follow the Linux jobs' route", () => {
      expect(allOutputs({ ...mq, FAKE_GH: actions({ queued: { 1: waiting(1, 300) } }), WINVM_READY: readyAgo(5) })).toEqual({ linux: "ubuntu-24.04", fast: "ubuntu-24.04", rust: "ubuntu-24.04", integration: "ubuntu-24.04", hc: "ubuntu-24.04", hook: "ubuntu-24.04", windows: winvm });
      expect(allOutputs({ EVENT_NAME: "push", CONFIGURED_LABELS: labels })).toEqual({ linux: JSON.parse(labels), fast: JSON.parse(labels), rust: "ubuntu-24.04", integration: JSON.parse(labels), hc: "ubuntu-24.04", hook: "ubuntu-24.04", windows: "windows-latest" });
    });
  });

  describe("the Rust PTY host", () => {
    const ours = ["self-hosted", "self-hosted-ovis-rust"];
    // the heartbeat rust-heartbeat.sh writes: a Rust runner was seen online `ago` seconds before ROUTE_NOW
    const now = 2_000_000_000;
    const seen = (ago: number) => ({ ROUTE_NOW: String(now), RUST_SEEN: String(now - ago) });
    const pr = { EVENT_NAME: "pull_request", HEAD_REPO: repo, RUST_SELF_HOSTED: "true", ...seen(30) };
    const push = { EVENT_NAME: "push", REF: "refs/heads/main", RUST_SELF_HOSTED: "true", ...seen(30) };

    it("goes to the Rust runners for a same-repository pull request and a push while none of its jobs has waited a minute", () => {
      expect(rust({ ...pr, FAKE_GH: actions({}) })).toEqual(ours);
      expect(rust({ ...push, FAKE_GH: actions({}) })).toEqual(ours);
      expect(rust({ ...push, MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', FAKE_GH: actions({ queued: { 1: waiting(1, 30, ours) } }) })).toEqual(ours);
    });

    it("goes hosted once a job of the Rust runners has waited more than a minute, whoever else waits", () => {
      const result = route({ ...pr, FAKE_GH: actions({ in_progress: { 1: running(1, ours) }, queued: { 2: waiting(1, 90, ours) } }) });
      expect(result.stdout.split("\n")[2]).toBe('rust="ubuntu-24.04"');
      expect(result.stderr).toMatch(/a job has waited 9\ds for the Rust runners/);
      expect(rust({ ...push, FAKE_GH: actions({ queued: { 1: waiting(1, 90, ["Self-Hosted", "self-hosted-ovis-rust"]) } }) })).toBe("ubuntu-24.04");
      expect(rust({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(3, 600) } }) })).toEqual(ours);
      expect(rust({ ...pr, FAKE_GH: actions({ queued: { 1: waiting(1, 90_000, ours) } }) })).toEqual(ours);
    });

    it("goes hosted, before it queues and without asking the API, while no Rust runner has been seen online for five minutes", () => {
      for (const [heartbeat, why] of [
        [{ ROUTE_NOW: String(now) }, /heartbeat CI_RUST_RUNNER_SEEN is unset or not a number/],
        [{ ROUTE_NOW: String(now), RUST_SEEN: "" }, /unset or not a number/],
        [{ ROUTE_NOW: String(now), RUST_SEEN: "soon" }, /unset or not a number/],
        [seen(301), /no Rust runner seen online for 301s/],
        [seen(86_400), /no Rust runner seen online for 86400s/],
        [seen(-121), /heartbeat is 121s ahead of this clock/],
        [{ ROUTE_NOW: String(now), RUST_SEEN: "999999999999" }, /ahead of this clock/],
      ] as const) {
        for (const base of [{ EVENT_NAME: "pull_request", HEAD_REPO: repo, RUST_SELF_HOSTED: "true" }, { EVENT_NAME: "push", REF: "refs/heads/main", RUST_SELF_HOSTED: "true" }]) {
          const state = actions({});
          const result = route({ ...base, ...heartbeat, FAKE_GH: state });
          expect(result.status).toBe(0);
          expect(result.stdout.split("\n")[2]).toBe('rust="ubuntu-24.04"');
          expect(result.stderr).toMatch(why);
          if (base.EVENT_NAME === "push") expect(existsSync(join(state, "calls"))).toBe(false);
        }
      }
      expect(rust({ ...pr, ...seen(300), FAKE_GH: actions({}) })).toEqual(ours);
      expect(rust({ ...pr, ...seen(-120), FAKE_GH: actions({}) })).toEqual(ours);
      expect(rust({ ...pr, ROUTE_NOW: String(now), RUST_SEEN: `00${now - 30}`, FAKE_GH: actions({}) })).toEqual(ours);
    });

    it("reads the Actions API once for both routes", () => {
      const state = actions({ in_progress: { 1: running(2) }, queued: { 2: waiting(1, 30, ours) } });
      expect(rust({ ...pr, FAKE_GH: state })).toEqual(ours);
      const calls = readFileSync(join(state, "calls"), "utf8").trim().split("\n");
      expect(calls.filter((call) => call.includes("/runs/2/jobs"))).toHaveLength(1);
      expect(calls.filter((call) => call.includes("status=queued"))).toHaveLength(1);
    });

    it("stays hosted when the jobs cannot be read", () => {
      const result = route(push);
      expect(result.status).toBe(0);
      expect(result.stdout.split("\n")[2]).toBe('rust="ubuntu-24.04"');
      expect(result.stderr).toContain("::warning::could not read the self-hosted runners' jobs; the Rust PTY host uses ubuntu-24.04");
    });

    it("keeps a fork, a manual run and every run of a hosted CI_SELF_HOSTED_LABELS hosted, without asking the API", () => {
      for (const env of [
        { EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork" },
        { EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork", RUST_SELF_HOSTED: "true" },
        { EVENT_NAME: "workflow_dispatch" },
        { EVENT_NAME: "workflow_dispatch", REQUESTED_LABELS: labels },
        { ...pr, CONFIGURED_LABELS: ' "ubuntu-24.04" ' },
        { ...push, CONFIGURED_LABELS: '"ubuntu-24.04"' },
      ]) {
        const state = actions({});
        expect(rust({ ...env, FAKE_GH: state })).toBe("ubuntu-24.04");
        expect(existsSync(join(state, "calls"))).toBe(false);
      }
    });

    it("stays hosted, as before the Rust runners existed, unless CI_RUST_SELF_HOSTED is \"true\", and reads no API then", () => {
      for (const optIn of [undefined, "", "false"]) {
        for (const base of [pr, push]) {
          const state = actions({});
          const env: Record<string, string> = { ...base, FAKE_GH: state };
          if (optIn === undefined) delete env["RUST_SELF_HOSTED"];
          else env["RUST_SELF_HOSTED"] = optIn;
          expect(rust(env)).toBe("ubuntu-24.04");
          if (base === push) expect(existsSync(join(state, "calls"))).toBe(false);
        }
      }
    });

    it("reads no more of the Actions API than the Linux route needs while not opted in", () => {
      const state = (): string => actions({ queued: { 1: waiting(1, 300), 2: waiting(1, 30) } });
      const reads = (env: Record<string, string>): string[] => {
        const fake = state();
        route({ ...env, FAKE_GH: fake });
        return readFileSync(join(fake, "calls"), "utf8").trim().split("\n").filter((call) => call.includes("/jobs"));
      };
      const off: Record<string, string> = { ...pr };
      delete off["RUST_SELF_HOSTED"];
      expect(reads(off).some((call) => call.includes("/runs/2/jobs"))).toBe(false);
      expect(reads(pr).some((call) => call.includes("/runs/2/jobs"))).toBe(true);
    });

    it("routes as before when no temporary file can be made", () => {
      const result = route({ EVENT_NAME: "push", TMPDIR: "/nonexistent/for-this-test" });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('linux=["self-hosted","self-hosted-ovis"]\nfast=["self-hosted","self-hosted-ovis"]\nrust="ubuntu-24.04"\nintegration=["self-hosted","self-hosted-ovis"]\nhc="ubuntu-24.04"\nhook="ubuntu-24.04"\nwindows="windows-latest"\n');
    });

    it("refuses any other CI_RUST_SELF_HOSTED, and never lets it pass the rules that keep the job hosted", () => {
      for (const value of ["yes", "TRUE", "1", " true", '"true"']) {
        const result = route({ ...pr, RUST_SELF_HOSTED: value, FAKE_GH: actions({}) });
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("::error::repository variable CI_RUST_SELF_HOSTED");
      }
      for (const env of [{ ...push, CONFIGURED_LABELS: '"ubuntu-24.04"' }, { EVENT_NAME: "workflow_dispatch", RUST_SELF_HOSTED: "true" }, { ...pr, HOSTED_ONLY: "true" }]) {
        expect(rust({ ...env, FAKE_GH: actions({}) })).toBe("ubuntu-24.04");
      }
    });

    it("is not moved by the Linux jobs' variables", () => {
      const vm = '["self-hosted","ovis-vm"]';
      expect(rust({ ...pr, CONFIGURED_LABELS: vm, LINUX_LABELS: vm, FAKE_GH: actions({}) })).toEqual(ours);
      expect(rust({ ...push, MAIN_LABELS: '"ubuntu-24.04"', FAKE_GH: actions({}) })).toEqual(ours);
    });
  });

  describe("GitHub's machines first (HOSTED_LIMIT)", () => {
    const common = ["self-hosted", "ovis-linux"];
    const ubuntu = "ubuntu-24.04";
    const pull = {
      EVENT_NAME: "pull_request", HEAD_REPO: repo, GITHUB_RUN_ID: "500", HOSTED_LIMIT: "45", LINUX_COMMON_LABELS: JSON.stringify(common),
      INTEGRATION_LABELS: '["self-hosted","self-hosted-ovis-p620"]', FAST_LABELS: '["self-hosted","self-hosted-ovis-p620"]',
      RUST_SELF_HOSTED: "true", RUST_SEEN: String(Math.floor(Date.now() / 1000)),
    };
    const queue = { ...pull, EVENT_NAME: "merge_group", HEAD_REPO: "", QUEUE_SELF_HOSTED: "true" };
    const github = { linux: ubuntu, fast: ubuntu, rust: ubuntu, integration: ubuntu, hc: ubuntu, hook: ubuntu, windows: "windows-latest" };
    const ours = { ...github, linux: common, fast: common, rust: ["self-hosted", "self-hosted-ovis-rust"], integration: common, hc: common };
    const detecting = (labels = [ubuntu]): Job[] => [{ ...running(1, labels, 10)[0]!, name: "Detect changes" }];

    it("keeps every job of a run on GitHub's machines while they fit under the limit, and else takes ours", () => {
      for (const event of [pull, queue]) {
        expect(allOutputs({ ...event, FAKE_GH: actions({}) }, "21 with this run's, limit 45")).toEqual(github);
        expect(allOutputs({ ...event, FAKE_GH: actions({ in_progress: { 1: running(20, [ubuntu]) }, queued: { 2: waiting(4, 30, [ubuntu]) } }) })).toEqual(github);
        expect(allOutputs({ ...event, FAKE_GH: actions({ in_progress: { 1: running(20, [ubuntu]) }, queued: { 2: waiting(5, 30, [ubuntu]) } }) }, "over the limit 45")).toEqual(ours);
      }
    }, 30_000);

    it("counts GitHub's Windows and macOS machines, and nothing that holds none of them", () => {
      const held = [...running(20, [ubuntu]), ...running(2, ["windows-latest"]), ...waiting(3, 30, ["macos-15"])];
      const free: Job[] = [
        ...running(12, common), ...waiting(3, 30, common), ...running(4, [ubuntu], 7 * 3600), ...waiting(4, 90_000, [ubuntu]),
        ...running(4, [ubuntu]).map((job) => ({ ...job, status: "completed" })), ...running(4, []),
      ];
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 1: [...held, ...free] } }) })).toEqual(ours);
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 1: [...held.slice(1), ...free] } }) })).toEqual(github);
    });

    it("counts a hosted job until GitHub's own six hours, and one of our runners' for an hour as before", () => {
      const full = (minutes: number, updatedAgo = 30) => actions({ in_progress: { 1: [...running(24, [ubuntu]), ...running(1, ["macos-15"], minutes * 60)] } }, updatedAgo);
      expect(allOutputs({ ...pull, FAKE_GH: full(75) }, "46 hosted jobs with this run's")).toEqual(ours);
      expect(allOutputs({ ...pull, FAKE_GH: full(355) }, "46 hosted jobs with this run's")).toEqual(ours);
      expect(allOutputs({ ...pull, FAKE_GH: full(7 * 60) }, "45 with this run's")).toEqual(github);
      // a run is updated when its jobs are made, not when they start: a day in the queue and then six hours
      expect(allOutputs({ ...pull, FAKE_GH: full(75, 29 * 3600) }, "46 hosted jobs with this run's")).toEqual(ours);
      expect(allOutputs({ ...pull, FAKE_GH: full(75, 31 * 3600) }, "21 with this run's")).toEqual(github);
      const own = { ...pull, LINUX_COMMON_LABELS: "", INTEGRATION_LABELS: "", FAST_LABELS: "" };
      const pool = (minutes: number) => actions({ in_progress: { 1: running(60, [ubuntu]), 2: running(1, ovis, minutes * 60) }, queued: { 3: waiting(1, 90) } });
      expect(allOutputs({ ...own, FAKE_GH: pool(59) }, "1 running").linux).toEqual(ovis);
      expect(allOutputs({ ...own, FAKE_GH: pool(75) }, "no self-hosted job is running").linux).toBe(ubuntu);
    });

    it("counts the jobs an earlier run is about to queue, so runs that start together do not all fit", () => {
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 498: detecting(), 500: detecting() } }) }, "1 earlier runs")).toEqual(github);
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 498: detecting(common), 499: detecting(common), 500: detecting() } }) }, "2 earlier runs")).toEqual(ours);
      // a later run counts this one, not the other way round
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 500: detecting(), 501: detecting(), 502: detecting(), 503: detecting() } }) })).toEqual(github);
      const done = [...detecting().map((job) => ({ ...job, status: "completed" })), ...running(1, common)];
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 497: done, 498: done, 499: done } }) })).toEqual(github);
    });

    it("stays on GitHub's machines over the limit once eight jobs wait for ours too", () => {
      const full = (count: number) => actions({ in_progress: { 1: running(50, [ubuntu]) }, queued: { 2: waiting(count, 20, common) } });
      expect(allOutputs({ ...pull, FAKE_GH: full(8) }, "8 jobs wait for our runners too")).toEqual(github);
      expect(allOutputs({ ...pull, FAKE_GH: full(7) })).toEqual(ours);
    });

    it("reserves a whole run for one whose jobs are not made yet, so three runs in their first seconds do not all fit", () => {
      const together = () => actions({ in_progress: { 498: [], 499: [] }, queued: { 500: [] } });
      expect(allOutputs({ ...pull, GITHUB_RUN_ID: "498", FAKE_GH: together() }, "21 with this run's, limit 45")).toEqual(github);
      expect(allOutputs({ ...pull, GITHUB_RUN_ID: "499", FAKE_GH: together() }, "42 with this run's, limit 45")).toEqual(github);
      expect(allOutputs({ ...pull, GITHUB_RUN_ID: "500", FAKE_GH: together() }, "63 hosted jobs with this run's", "over the limit 45")).toEqual(ours);
    });

    it("reserves a whole run for one whose Detect changes just ended, or whose answer is cut, older or not", () => {
      const ended = detecting().map((job) => ({ ...job, status: "completed" }));
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 499: ended } }) }, "42 with this run's")).toEqual(github);
      expect(allOutputs({ ...pull, FAKE_GH: actions({ in_progress: { 499: ended, 501: ended } }) }, "63 hosted jobs with this run's")).toEqual(ours);
      const cut = (listed: Job[], total_count: number) => {
        const state = actions({ in_progress: { 1: running(4, [ubuntu]), 501: [] } });
        writeFileSync(join(state, "jobs-501.json"), JSON.stringify({ total_count, jobs: listed }));
        return state;
      };
      expect(allOutputs({ ...pull, FAKE_GH: cut(running(3, [ubuntu]), 3) }, "28 with this run's")).toEqual(github);
      expect(allOutputs({ ...pull, FAKE_GH: cut(running(3, [ubuntu]), 21) }, "46 hosted jobs with this run's")).toEqual(ours);
      expect(allOutputs({ ...pull, FAKE_GH: cut([], 21) }, "46 hosted jobs with this run's")).toEqual(ours);
    });

    it("is off without a limit", () => {
      for (const HOSTED_LIMIT of ["", "0", "forty", "-1"]) expect(allOutputs({ ...pull, HOSTED_LIMIT, FAKE_GH: actions({}) })).toEqual(ours);
      // and reads no more jobs than the old rules need
      const state = actions({ queued: { 1: waiting(1, 300), 2: waiting(1, 30) } });
      expect(allOutputs({ ...pull, HOSTED_LIMIT: "0", LINUX_COMMON_LABELS: "", RUST_SELF_HOSTED: "", INTEGRATION_LABELS: "", FAST_LABELS: "", FAKE_GH: state })).toEqual(github);
      expect(readFileSync(join(state, "calls"), "utf8")).not.toContain("/runs/2/jobs");
    });

    describe("when the jobs cannot be counted", () => {
      const now = Math.floor(Date.now() / 1000);
      const bare = { LINUX_COMMON_LABELS: "", RUNNER_ENVIRONMENT: "github-hosted", RUST_SEEN: "" };
      const pool = { ...github, linux: ovis, fast: ovis, integration: ovis, hc: ovis };
      const unread = (how: "refuse" | "down", what = "jobs-1") => {
        const state = actions({ in_progress: { 1: running(2, [ubuntu]) } });
        writeFileSync(join(state, `${how}-${what}`), "");
        return state;
      };

      it("takes our runners, with or without CI_LINUX_COMMON_LABELS, and never reads it as room on GitHub's machines", () => {
        for (const event of [pull, queue]) {
          for (const FAKE_GH of [unread("refuse"), unread("down"), unread("down", "in_progress"), unread("down", "recent")]) {
            expect(allOutputs({ ...event, FAKE_GH }, "::warning::")).toEqual({ ...ours, rust: ubuntu });
            // this step runs on one of them, or their heartbeat is fresh
            expect(allOutputs({ ...event, ...bare, RUNNER_ENVIRONMENT: "self-hosted", FAKE_GH }, "::warning::", "unknown")).toEqual(pool);
            expect(allOutputs({ ...event, ...bare, RUST_SEEN: String(now - 60), FAKE_GH }, "::warning::", "unknown")).toEqual(pool);
          }
        }
      }, 30_000);

      it("takes GitHub's only when none of ours is known to be up: a job without a runner would wait for a day", () => {
        for (const seen of ["", "soon", String(now - 400), String(now + 400)]) {
          expect(allOutputs({ ...pull, ...bare, RUST_SEEN: seen, FAKE_GH: unread("refuse") }, "none of ours is known to be up")).toEqual(github);
        }
        // a step on a runner with other labels says nothing of the pool's
        const light = { ...bare, RUNNER_ENVIRONMENT: "self-hosted", FAKE_GH: unread("refuse") };
        expect(allOutputs({ ...pull, ...light, LIGHT_LABELS: '["self-hosted","ovis-vm-ci"]' })).toEqual(github);
        expect(allOutputs({ ...pull, ...light, LIGHT_LABELS: JSON.stringify(ovis) })).toEqual(pool);
        // a fork's never comes here, and without a limit the old rule stays
        expect(allOutputs({ ...pull, ...light, HEAD_REPO: "someone/fork" })).toEqual(github);
        expect(allOutputs({ ...pull, ...light, HOSTED_LIMIT: "" })).toEqual(github);
      }, 30_000);

      it("asks three times with a pause between, then stops", () => {
        const down = unread("down");
        allOutputs({ ...pull, FAKE_GH: down });
        expect(readFileSync(join(down, "calls"), "utf8").match(/runs\/1\/jobs/g)).toHaveLength(3);
        expect(readFileSync(join(down, "slept"), "utf8")).toBe("2\n4\n");
        const once = unread("down", "none");
        writeFileSync(join(once, "fail-jobs-1"), "");
        expect(allOutputs({ ...pull, FAKE_GH: once }, "23 with this run's")).toEqual(github);
        expect(readFileSync(join(once, "slept"), "utf8")).toBe("2\n");
      });
    });

    it("never sends a fork's pull request to our runners, and leaves main's pushes and a queue that is not opted in alone", () => {
      const over = actions({ in_progress: { 1: running(60, [ubuntu]) } });
      for (const FAKE_GH of [over, actions({})]) {
        expect(allOutputs({ ...pull, HEAD_REPO: "someone/fork", FAKE_GH })).toEqual(github);
        expect(allOutputs({ ...queue, QUEUE_SELF_HOSTED: "", FAKE_GH })).toEqual(github);
        expect(allOutputs({ ...pull, EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: JSON.stringify(common), FAKE_GH }).linux).toEqual(common);
        expect(allOutputs({ ...pull, CONFIGURED_LABELS: '"ubuntu-24.04"', FAKE_GH })).toEqual(github);
      }
    });

    it("gets the limit from ci.yml: 45, or CI_HOSTED_LIMIT, in ci.yml's own runs only", () => {
      const ci = Bun.YAML.parse(readFileSync(fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)), "utf8")) as { jobs: Record<string, { steps: { id?: string; env?: Record<string, string> }[] }> };
      const expression = ci.jobs["changes"]!.steps.find(({ id }) => id === "route")!.env!["HOSTED_LIMIT"]!;
      expect(ci.jobs["changes"]!.steps.find(({ id }) => id === "route")!.env!["LIGHT_LABELS"]).toBe("${{ vars.CI_LIGHT_LABELS }}");
      const limit = (workflow: string, vars: Record<string, string>) => evaluateValue(expression, { github: { workflow }, vars });
      expect(limit("CI", {})).toBe("45");
      expect(limit("CI", { CI_HOSTED_LIMIT: "0" })).toBe("0");
      expect(limit("CI", { CI_HOSTED_LIMIT: "55" })).toBe("55");
      expect(limit("Relay deploy", { CI_HOSTED_LIMIT: "55" })).toBe("");
    });
  });

  describe("Browser regression (other scripts)'s parts", () => {
    type CiJob = { "runs-on"?: string; outputs?: Record<string, string>; strategy?: { matrix?: { shard?: string } } };
    const ci = Bun.YAML.parse(readFileSync(fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)), "utf8")) as { jobs: Record<string, CiJob> };
    const shard = ci.jobs["browser-other"]!.strategy!.matrix!.shard!;
    const branches = [...shard.matchAll(/contains\(needs\.changes\.outputs\.linux, '([^']+)'\) && '(\[[\d,]*\])'/g)].map((match) => ({ label: match[1]!, parts: match[2]! }));
    const otherwise = /\|\| '(\[[\d,]*\])'\) \}\}$/.exec(shard)![1]!;
    /** The parts ci.yml's matrix gives for the `linux=` output the route printed (contains() compares strings, ignoring case). */
    const parts = (env: Record<string, string>): number[] => {
      const linux = route(env).stdout.split("\n")[0]!.slice("linux=".length).toLowerCase();
      return JSON.parse(branches.find(({ label }) => linux.includes(label.toLowerCase()))?.parts ?? otherwise) as number[];
    };

    it("reads the whole matrix expression", () => {
      expect(`\${{ fromJSON(${branches.map(({ label, parts }) => `contains(needs.changes.outputs.linux, '${label}') && '${parts}' || `).join("")}'${otherwise}') }}`).toBe(shard);
    });

    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const common = ["self-hosted", "ovis-linux"];
    const sameRepo = { EVENT_NAME: "pull_request", HEAD_REPO: repo, LINUX_COMMON_LABELS: JSON.stringify(common) };
    const ubuntu = "ubuntu-24.04";
    const split = (env: Record<string, string>) => {
      const result = route(env);
      expect(result.status, result.stderr).toBe(0);
      const routeOutputs = Object.fromEntries(result.stdout.trim().split("\n").map((s) => s.split("=")));
      const values = Object.fromEntries(Object.entries(ci.jobs["changes"]!.outputs!).map(([key, expression]) =>
        [key, evaluateValue(expression, { steps: { route: { outputs: routeOutputs } } })]));
      const runner = (job: string, part = 1) => evaluateValue(ci.jobs[job]!["runs-on"]!, {
        inputs: { hosted_only: env["HOSTED_ONLY"] === "true" }, needs: { changes: { outputs: values } }, matrix: { shard: part },
      });
      return {
        fast: runner("fast"), integration: runner("integration"), main: runner("browser-main"),
        browser: (evaluateValue(shard, { needs: { changes: { outputs: values } } }) as number[]).map((part) => runner("browser-other", part)),
      };
    };

    it("moves Fast checks and four of nine browser parts when eight shared jobs have waited two minutes", () => {
      const busy = actions({ in_progress: { 1: waiting(4, 180, common) }, queued: { 2: waiting(4, 180, ["OVIS-LINUX", "SELF-HOSTED"]) } });
      for (const event of [sameRepo, { ...sameRepo, EVENT_NAME: "merge_group", QUEUE_SELF_HOSTED: "true" }]) {
        expect(split({ ...event, FAKE_GH: busy })).toEqual({
          fast: ubuntu, integration: common, main: common, browser: [...Array(4).fill(ubuntu), ...Array(5).fill(common)],
        });
      }
    });

    it("leaves short queues, stale jobs, other labels, hosted congestion and unreadable queues on the common route", () => {
      const refused = actions({ queued: { 1: waiting(8, 180, common), 2: [] } });
      writeFileSync(join(refused, "refuse-jobs-2"), "");
      for (const state of [
        actions({ queued: { 1: [...waiting(7, 180, common), ...waiting(20, 30, common), ...waiting(1, 90000, common), ...waiting(1, 180)] } }),
        actions({ queued: { 1: waiting(12, 180, common), 2: waiting(1, 180, [ubuntu]) } }),
        refused,
      ]) {
        expect(split({ ...sameRepo, FAKE_GH: state })).toEqual({ fast: common, integration: common, main: common, browser: Array(9).fill(common) });
      }
    });

    it("preserves explicit routes, hosted-only calls, forks and preferred VMs during congestion", () => {
      const busy = { ...sameRepo, FAKE_GH: actions({ queued: { 1: waiting(20, 180, common) } }) };
      const hosted = { fast: ubuntu, integration: ubuntu, main: ubuntu, browser: Array(9).fill(ubuntu) };
      expect(split({ ...busy, HEAD_REPO: "someone/fork" })).toEqual(hosted);
      expect(split({ ...busy, HOSTED_ONLY: "true" })).toEqual(hosted);
      expect(split({ ...busy, EVENT_NAME: "merge_group", QUEUE_SELF_HOSTED: "false" })).toEqual(hosted);
      expect(split({ ...busy, EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: JSON.stringify(common) }))
        .toEqual({ fast: common, integration: common, main: common, browser: Array(9).fill(common) });
      const vm = ["self-hosted", "ovis-vm"];
      const now = Math.floor(Date.now() / 1000);
      expect(split({ ...busy, VM_LABELS: JSON.stringify(vm), VM_RUNNERS: `${now} 10 10 0`, VM_SEEN: String(now) }))
        .toEqual({ fast: common, integration: common, main: vm, browser: Array(6).fill(vm) });
    });

    it("are the nine hosted parts for a fork pull request, whatever the variables say", () => {
      const vm = '["self-hosted","ovis-vm"]';
      for (const env of [
        { EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork" },
        { EVENT_NAME: "pull_request", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: labels, REQUESTED_LABELS: labels, LINUX_LABELS: vm, FAST_LABELS: vm },
        { EVENT_NAME: "pull_request_target", HEAD_REPO: "someone/fork", CONFIGURED_LABELS: labels },
      ]) {
        expect(parts(env)).toEqual(nine);
      }
    });

    it("are three on the self-hosted PC, six on the VM runners, and nine on GitHub's machines and the Linux runners' common pool", () => {
      expect(parts({ EVENT_NAME: "pull_request", HEAD_REPO: repo, FAKE_GH: actions({}) })).toEqual([1, 2, 3]);
      expect(parts({ EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]' })).toEqual([1, 2, 3]);
      expect(parts({ EVENT_NAME: "pull_request", HEAD_REPO: repo, FAKE_GH: actions({ queued: { 1: waiting(1, 300) } }) })).toEqual(nine);
      expect(parts({ EVENT_NAME: "push", REF: "refs/heads/topic", LINUX_LABELS: '["self-hosted","ovis-vm"]' })).toEqual([1, 2, 3, 4, 5, 6]);
      const vmSeen = String(Math.floor(Date.now() / 1000));
      const busy = actions({ in_progress: { 1: running(6) } });
      expect(parts({ EVENT_NAME: "pull_request", HEAD_REPO: repo, VM_LABELS: '["self-hosted","ovis-vm"]', VM_SEEN: vmSeen, FAKE_GH: busy })).toEqual([1, 2, 3, 4, 5, 6]);
      expect(parts({ EVENT_NAME: "push", REF: "refs/heads/main", MAIN_LABELS: '["self-hosted","self-hosted-ovis-main"]', HOSTED_ONLY: "true" })).toEqual(nine);
      expect(parts({ EVENT_NAME: "pull_request", HEAD_REPO: repo, VM_FIRST: "true", VM_LABELS: '["self-hosted","ovis-vm"]', LINUX_COMMON_LABELS: '["self-hosted","ovis-linux"]', FAKE_GH: actions({ queued: { 1: waiting(1, 300) } }) })).toEqual(nine);
    });
  });
});
