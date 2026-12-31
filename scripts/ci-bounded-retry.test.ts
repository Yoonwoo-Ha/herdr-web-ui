import { afterEach, beforeEach, expect, it as runs } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// GitHub's Linux machines alone run it: another system has no apt, and may have neither bash nor `timeout`
const it = runs.skipIf(process.platform !== "linux");

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bounded-retry-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** Runs `install` through the script, with a dpkg that does `dpkg`; each notes its call in `calls`. What apt reads is in the folder too, and never this PC's own. */
function retry(install: string, dpkg: string): { code: number | null; calls: string[] } {
  for (const [name, body] of [["install", install], ["dpkg", dpkg]] as const) writeFileSync(join(dir, name), `#!/bin/sh\ncd '${dir}'\necho "${name} $*" >> calls\n${body}\n`, { mode: 0o755 });
  const { exitCode } = Bun.spawnSync(["bash", join(import.meta.dir, "ci-bounded-retry.sh"), "1", "install"], { env: { ...process.env, CI_APT_DIR: dir, PATH: `${dir}:${process.env["PATH"]}` }, stdout: "ignore", stderr: "ignore" });
  return { code: exitCode, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((call) => call.trim()) };
}
const DPKG = "dpkg --force-confdef --force-confold --configure -a";

it("finishes what an attempt that was ended left half installed, before it tries again", () => {
  // as apt does: it refuses for as long as dpkg was interrupted
  expect(retry("[ -e interrupted ] && exit 100\n[ -e tried ] && exit 0\ntouch tried interrupted\nsleep 30", "rm -f interrupted")).toEqual({ code: 0, calls: ["install", DPKG, "install"] });
});

it("tries again also where dpkg cannot finish it, and says so in the end", () => {
  writeFileSync(join(dir, "apt-mirrors.txt"), "http://slow.example/ubuntu/\n");
  expect(retry("cat apt-mirrors.txt >> asked; exit 100", "exit 1")).toEqual({ code: 1, calls: ["install", DPKG, "install", DPKG, "install"] });
  expect(readFileSync(join(dir, "asked"), "utf8").trim().split("\n")).toEqual(["http://slow.example/ubuntu/", "http://archive.ubuntu.com/ubuntu/", "https://mirrors.edge.kernel.org/ubuntu/"]);
});

it("leaves dpkg alone where the first attempt does it", () => {
  expect(retry("exit 0", "exit 1")).toEqual({ code: 0, calls: ["install"] });
});

/** What a step installs outside of the script, which limits its own command alone: up to the next one, or what `sh -c` is given. */
const unbounded = (step: string): string[] => step.replaceAll(/\bci-bounded-retry\.sh \d+ (?:sh -c '[^']*'|(?:\\\n|[^\n&|;])*)/g, "").split("\n").filter((line) => /\b(?:apt-get|install-deps)\b/.test(line));

runs("gives every install that a pull request or the merge queue waits for a limit", () => {
  expect(unbounded("sudo apt-get update && sudo bash scripts/ci-bounded-retry.sh 120 apt-get install -y tmux")).toHaveLength(1);
  expect(unbounded("sudo bash scripts/ci-bounded-retry.sh 120 apt-get update; sudo apt-get install -y tmux")).toHaveLength(1);
  expect(unbounded("sudo bash scripts/ci-bounded-retry.sh 120 sh -c 'apt-get update &&\n  apt-get install -y tmux'\nsudo bash scripts/ci-bounded-retry.sh 120 \\\n  apt-get install -y jq")).toEqual([]);
  const workflows = join(import.meta.dir, "../.github/workflows");
  const waitedFor = readdirSync(workflows).flatMap((name) => {
    const { on, jobs } = Bun.YAML.parse(readFileSync(join(workflows, name), "utf8")) as { on: string | string[] | Record<string, unknown>; jobs: Record<string, { steps?: { run?: string }[] }> };
    const when = typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on);
    return when.some((one) => ["pull_request", "merge_group", "workflow_call"].includes(one)) ? [{ name, steps: Object.values(jobs).flatMap(({ steps = [] }) => steps.flatMap(({ run }) => run ?? [])) }] : [];
  });
  expect(waitedFor.map(({ name }) => name)).toContain("ci.yml");
  expect(waitedFor.flatMap(({ name, steps }) => steps.flatMap(unbounded).map((line) => `${name}: ${line.trim()}`))).toEqual([]);
});
