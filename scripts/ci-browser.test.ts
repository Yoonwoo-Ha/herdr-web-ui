import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What the lane runs, in its order. */
const laneScripts = (): string[] => [...readFileSync(join(import.meta.dir, "ci-browser.sh"), "utf8").matchAll(/^run_script (scripts\/[\w.-]+\.ts)\s*$/gm)].map((match) => match[1]!);

const stub = `
bun() {
  case "$1" in
    scripts/no-heavy-here.ts) return 0;;
    scripts/*)
      [ "\${CHROME_PATH:-}" = /stub/chrome ] || return 91
      printf 'PASS stubbed browser step\\nFAIL stubbed browser marker\\nSERVER listening on http://127.0.0.1:3000\\nSTEP=%s EVIDENCE=%s\\n' "$1" "\${UI_EVIDENCE_DIR:-}";;
  esac
  if [ "$1" = "\${LEAVES:-}" ]; then sleep 10 & return 0; fi
  if [ "$1" = "\${FAIL_SCRIPT:-}" ]; then
    if [ -n "\${FAIL_ONCE:-}" ] && [ -e "$TMPDIR/failed" ]; then return 0; fi
    : > "$TMPDIR/failed"; return 7
  fi
}
export -f bun
sudo() { return 0; }
bash() {
  if [ "$#" -eq 1 ] && [ "$1" = scripts/ci-chromium.sh ]; then
    printf '/stub/chrome\\n'
  else
    command bash "$@"
  fi
}
source "$1"
`;

/**
 * A hang guard, not a speed check: the stubbed lane still forks a few processes for every browser
 * script, and took up to 5 s on a host at load 100 of 128 cores, where a 5 s limit killed it (#2110).
 * Each lane test gets the guard and room to report what the lane printed. The guard ends the lane and
 * every process under it (ending only its bash leaves the script's pipeline running), then stops
 * reading and fails with what was printed: it never waits for the output to close, which a process
 * the lane left behind can hold open. The lane stays in the test's own process group, which
 * scripts/ci-tests.ts ends when the file finishes or the run is interrupted, so such a process goes
 * with it.
 */
const LANE_HANG_MS = 60_000;
const LANE_TEST_MS = LANE_HANG_MS + 10_000;
const inheritedEnv = () => Object.fromEntries(
  ["HOME", "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"].flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []),
);

async function endTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await Bun.spawn(["taskkill", "/pid", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }).exited;
    return;
  }
  const table = await new Response(Bun.spawn(["ps", "-A", "-o", "pid=,ppid="], { stdout: "pipe", stderr: "ignore" }).stdout).text();
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [own, parent] = line.trim().split(/\s+/).map(Number);
    if (own && parent !== undefined) children.set(parent, [...(children.get(parent) ?? []), own]);
  }
  const tree: number[] = [];
  for (const pending = [pid]; pending.length > 0;) {
    const next = pending.pop()!;
    tree.push(next);
    pending.push(...(children.get(next) ?? []));
  }
  for (const member of tree) try { process.kill(member, "SIGKILL"); } catch {}
}

async function lane(fail = "", kept = false, ci = "", more: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hwc-browser-test-"));
  try {
    const child = Bun.spawn(["bash", "-c", stub, "stub", join(import.meta.dir, "ci-browser.sh")], {
      cwd: dir,
      env: { ...inheritedEnv(), CI: ci, CHECK_DIR: kept ? dir : "", UI_EVIDENCE_DIR: "", FAIL_SCRIPT: fail, TMPDIR: dir, ...more },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const readers = [child.stdout.getReader(), child.stderr.getReader()];
    const printed = ["", ""];
    const drained = Promise.all(readers.map(async (reader, index) => {
      const decoder = new TextDecoder();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) printed[index] += decoder.decode(chunk.value, { stream: true });
    }));
    const ended = Promise.withResolvers<void>();
    let hung = false;
    const guard = setTimeout(() => {
      hung = true;
      // only a lane whose bash still runs: once it has exited, its pid may name another process
      const running = child.exitCode === null && child.signalCode === null;
      void (running ? endTree(child.pid) : Promise.resolve()).finally(() => {
        for (const reader of readers) reader.cancel().catch(() => {});
        ended.resolve();
      });
    }, LANE_HANG_MS);
    await Promise.race([Promise.all([drained, child.exited]), ended.promise]).finally(() => clearTimeout(guard));
    const [text, error] = printed as [string, string];
    if (hung) throw new Error(`the stubbed lane's output did not end within ${LANE_HANG_MS / 1000} s; what it printed:\n${text}`);
    const code = await child.exited;
    expect(error).toBe("");
    return { text, code, evidence: existsSync(join(dir, kept ? "" : ".ci", "browser-evidence")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const rows = (text: string) => [...text.matchAll(/^(scripts\/\S+)\s+(\d+)\s+(\d+)$/gm)].map((row) => ({
  script: row[1], seconds: Number(row[2]), code: Number(row[3]),
}));

describe("browser lane", () => {
  it("summarizes passing and failing scripts and stops at the original exit code", async () => {
    const scripts = laneScripts(), at = scripts.indexOf("scripts/relay-client-skew-regression.ts");
    expect(at).toBeGreaterThan(0);
    const { text, code } = await lane(scripts[at]);
    expect(code).toBe(7);
    expect(rows(text)).toEqual(scripts.slice(0, at + 1).map((script, index) => ({ script, seconds: expect.any(Number), code: index === at ? 7 : 0 })));
    expect(text).not.toContain(`STEP=${scripts[at + 1]}`);
    expect(text).toMatch(/^TIMING scripts\/relay-client-skew-regression\.ts seconds=\d+ exit=7$/m);
    expect(text).toMatch(/^scripts\/relay-client-skew-regression\.ts\s+\d+\s+7$/m);
    expect(text).toMatch(/^\[\d{4}-\d\d-\d\dT[^\]]+\] SERVER listening on http:\/\/127\.0\.0\.1:3000$/m);
    expect(text).toMatch(/^PASS stubbed browser step$/m);
    expect(text).toMatch(/^FAIL stubbed browser marker$/m);
    expect(text).toMatch(/^Browser lane total: seconds=\d+ exit=7$/m);
  }, LANE_TEST_MS);

  it("runs a script that failed once more in the merge queue alone, and says so where it passes then", async () => {
    const script = laneScripts()[0]!, queue = { GITHUB_EVENT_NAME: "merge_group" };
    const flaky = await lane(script, false, "", { ...queue, FAIL_ONCE: "1" });
    expect(flaky.code).toBe(0);
    expect(rows(flaky.text).map(({ script: name, code }) => [name, code])).toEqual([[script, 7], [script, 0], ...laneScripts().slice(1).map((name) => [name, 0])]);
    expect(flaky.text).toContain(`::warning title=Flaky browser script::${script} failed, then passed on its second run`);
    const broken = await lane(script, false, "", queue);
    expect([broken.code, rows(broken.text).map(({ code }) => code)]).toEqual([7, [7, 7]]);
    const elsewhere = await lane(script, false, "", { GITHUB_EVENT_NAME: "pull_request", FAIL_ONCE: "1" });
    expect([elsewhere.code, rows(elsewhere.text).length]).toEqual([7, 1]);
  }, 3 * LANE_TEST_MS);

  it("fails under its name a script that is done and leaves something which holds its output, and does not run it again", async () => {
    const script = laneScripts()[1]!;
    const { text, code } = await lane("", false, "", { LEAVES: script, BROWSER_SCRIPT_TIMEOUT_SECONDS: "4", GITHUB_EVENT_NAME: "merge_group" });
    expect(code).toBe(124);
    expect(rows(text).map(({ script: name, code: ended }) => [name, ended])).toEqual([[laneScripts()[0]!, 0], [script, 124]]);
    expect(text).toContain(`TIMEOUT ${script} did not end within 4 s`);
  }, LANE_TEST_MS);

  it("summarizes every script and exits zero on success without enabling local evidence", async () => {
    const { text, code, evidence } = await lane();
    expect(code).toBe(0);
    expect(rows(text).map((row) => row.script)).toEqual(laneScripts());
    expect(rows(text).every((row) => row.code === 0 && row.seconds >= 0)).toBe(true);
    expect(evidence).toBe(false);
    expect(text).not.toMatch(/EVIDENCE=.+/);
    expect(text).toMatch(/^\[\d{4}-\d\d-\d\dT[^\]]+\] SERVER listening on http:\/\/127\.0\.0\.1:3000$/m);
    expect(text).toMatch(/^PASS stubbed browser step$/m);
    expect(text).toMatch(/^FAIL stubbed browser marker$/m);
  }, LANE_TEST_MS);

  it("keeps only cheap existing screenshots when CHECK_DIR is set", async () => {
    const { text, code, evidence } = await lane("", true);
    expect(code).toBe(0);
    expect(evidence).toBe(true);
    for (const script of ["relay-client-skew-regression.ts", "new-screens-regression.ts"]) {
      expect(text).toMatch(new RegExp(`^\\[[^\\]]+\\] STEP=scripts/${script} EVIDENCE=.+/browser-evidence$`, "m"));
    }
  }, LANE_TEST_MS);

  it("creates evidence under .ci when CI has no CHECK_DIR", async () => {
    const { text, code, evidence } = await lane("", false, "1");
    expect(code).toBe(0);
    expect(evidence).toBe(true);
    expect(text).toMatch(/^\[[^\]]+\] STEP=scripts\/relay-client-skew-regression\.ts EVIDENCE=.ci\/browser-evidence$/m);
    expect(text).toMatch(/^Browser lane total: seconds=\d+ exit=0$/m);
  }, LANE_TEST_MS);
});

const MANUAL_BROWSER_SCRIPTS = [
  "scripts/android-ime-regression.ts", // an Android emulator over ADB
  "scripts/windows-terminal-browser-qa.ts", // native Windows: .github/workflows/windows-terminal-qa.yml
];

function laneReach(lane: string[]): Set<string> {
  const reached = new Set<string>();
  const ran = new Set<string>();
  const pending = lane.map((script) => ({ script, runs: true }));
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { script, runs } = next;
    const path = join(import.meta.dir, "..", script);
    if ((runs ? ran : reached).has(script) || !existsSync(path)) continue;
    reached.add(script);
    if (runs) ran.add(script);
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']\.\/([\w.-]+\.tsx?)["']/g)) {
      pending.push({ script: `scripts/${match[1]}`, runs: false });
    }
    if (!runs) continue;
    for (const match of source.matchAll(/spawn(?:Sync)?\(\s*\[[^\]]*?import\.meta\.dir,\s*["']([\w.-]+\.tsx?)["']/g)) {
      pending.push({ script: `scripts/${match[1]}`, runs: true });
    }
  }
  return reached;
}

describe("browser lane assignment", () => {
  const lane = laneScripts();
  const onDisk = readdirSync(import.meta.dir).filter((name) => /-(regression|browser-qa)\.ts$/.test(name)).map((name) => `scripts/${name}`);

  it("runs each script once, and only scripts that exist", () => {
    expect(new Set(lane).size).toBe(lane.length);
    expect(lane.filter((script) => !existsSync(join(import.meta.dir, "..", script)))).toEqual([]);
  });

  it("runs every browser script on disk, directly or through a script it runs, unless it is manual", () => {
    const reached = laneReach(lane);
    expect(onDisk.filter((script) => !reached.has(script) && !MANUAL_BROWSER_SCRIPTS.includes(script))).toEqual([]);
  });

  // With no CHECK_DIR or CI, the lane hands every script an empty UI_EVIDENCE_DIR. `??` keeps that empty path, so the script
  // writes into the checkout or fails to create it (#1554).
  it("takes an empty evidence folder as unset in every script the lane runs", () => {
    const keepsEmpty = /(?:UI|CHECK_BROWSER)_EVIDENCE_DIR["']?\]?\s*\?\?/;
    expect([...laneReach(lane)].filter((script) => keepsEmpty.test(readFileSync(join(import.meta.dir, "..", script), "utf8")))).toEqual([]);
  });

  it("keeps the manual list to scripts that exist and that CI does not run", () => {
    const reached = laneReach(lane);
    expect(MANUAL_BROWSER_SCRIPTS.filter((script) => !onDisk.includes(script) || reached.has(script))).toEqual([]);
  });
});
