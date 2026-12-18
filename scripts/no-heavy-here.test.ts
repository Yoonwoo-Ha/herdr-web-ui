import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { heavyRefusal, markerPaths } from "./no-heavy-here.ts";

const HOME = "/home/someone";
const MARKER = join(HOME, ".config/ovis-dev/no-heavy-here");

describe("heavyRefusal", () => {
  it("refuses on a PC with the marker, naming the marker and the command to use instead", () => {
    expect(heavyRefusal("bun test", {}, HOME, (path) => path === MARKER)).toBe(
      `bun test does not run on this PC (${MARKER}): run it on a VM from your worktree with \`dori heavy <label> -- <command>\``,
    );
  });

  it("lets GitHub Actions run, so the PC's CI runner containers keep working", () => {
    expect(heavyRefusal("bun test", { GITHUB_ACTIONS: "true" }, HOME, () => true)).toBeNull();
  });

  it("lets a PC without the marker run, as every VM and contributor PC is", () => {
    expect(heavyRefusal("bun test", {}, HOME, () => false)).toBeNull();
  });

  it("reads the marker under the account's home, whatever HOME or XDG_CONFIG_HOME a runner set", () => {
    expect(markerPaths({ HOME: "/tmp/elsewhere", XDG_CONFIG_HOME: "/tmp/cfg" }, HOME)).toEqual([MARKER]);
  });

  it("asks GitHub Actions first, before looking up any home", () => {
    expect(heavyRefusal("bun test", { GITHUB_ACTIONS: "true" }, undefined, () => { throw new Error("looked"); })).toBeNull();
  });

  it("still honours OVIS_NO_HEAVY_MARKER when the system knows no home", () => {
    expect(heavyRefusal("bun test", { OVIS_NO_HEAVY_MARKER: "/tmp/m" }, null, (path) => path === "/tmp/m")).not.toBeNull();
  });

  it("OVIS_NO_HEAVY_MARKER adds a marker and never lifts the home one", () => {
    expect(markerPaths({ OVIS_NO_HEAVY_MARKER: "/tmp/m" }, HOME)).toEqual([MARKER, "/tmp/m"]);
    expect(heavyRefusal("bun test", { OVIS_NO_HEAVY_MARKER: "/nowhere" }, HOME, (path) => path === MARKER)).not.toBeNull();
  });
});

describe("the refusal on a marked PC", () => {
  // Children run with a planted marker and without GITHUB_ACTIONS; the probe below is what the child bun test would run.
  const run = (argv: string[], extra: Record<string, string | undefined>) => {
    const dir = mkdtempSync(join(tmpdir(), "no-heavy-"));
    try {
      const marker = join(dir, "no-heavy-here");
      writeFileSync(marker, "");
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries({ ...process.env, HERDR_TEST_MODE: "unit", OVIS_NO_HEAVY_MARKER: marker, GITHUB_ACTIONS: undefined, ...extra })) {
        if (value !== undefined) env[key] = value;
      }
      // A real deadline: a refusal answers at once, so a child still running after 60s means the guard let it through.
      const child = Bun.spawnSync(argv, { cwd: join(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe", timeout: 60_000, killSignal: "SIGKILL" });
      // the marker the guard names: the account's own one first when it exists (a runner that has one), else this one
      const named = markerPaths({ OVIS_NO_HEAVY_MARKER: marker }).find((path) => existsSync(path)) ?? marker;
      return { code: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString(), marker: named };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("stops bun test in its preload, before any test runs", () => {
    const result = run([process.execPath, "test", "scripts/no-heavy-here.test.ts", "-t", "preload probe"], {});
    expect(result.code).toBe(2);
    expect(result.err).toContain(`bun test does not run on this PC (${result.marker}): run it on a VM`);
    expect(result.out + result.err).not.toContain("preload probe ran");
  });

  it("lets bun test run under GitHub Actions even with the marker", () => {
    const result = run([process.execPath, "test", "scripts/no-heavy-here.test.ts", "-t", "preload probe"], { GITHUB_ACTIONS: "true" });
    expect(result.code).toBe(0);
  });

  it("stops bun run check before it does anything", () => {
    const result = run([process.execPath, "scripts/check.ts", "no-such-mode"], {});
    expect(result.code).toBe(2);
    expect(result.err.trim()).toBe(`bun run check does not run on this PC (${result.marker}): run it on a VM from your worktree with \`dori heavy <label> -- <command>\``);
  });

  for (const [what, argv] of [
    ["bun scripts/ci-tests.ts unit", [process.execPath, "scripts/ci-tests.ts", "unit"]],
    ["bun scripts/ci-browser-parallel.ts", [process.execPath, "scripts/ci-browser-parallel.ts"]],
    ["bun scripts/browser-checks.ts --run", [process.execPath, "scripts/browser-checks.ts", "--run", "apps/web/src/lib/terminalDraft.ts"]],
    ["this Ovis test script", [process.execPath, "scripts/ui-regression.ts"]],
    ["scripts/ci-browser.sh", ["bash", "scripts/ci-browser.sh"]],
    ["bun run test:ui", [process.execPath, "run", "test:ui"]],
    ["bun run test:send", [process.execPath, "run", "test:send"]],
  ] as const) {
    it(`stops ${what} before it builds or starts anything`, () => {
      const result = run([...argv], {});
      expect(result.code).toBe(2);
      expect(result.err).toContain(`${what} does not run on this PC (${result.marker}): run it on a VM`);
    });
  }

  it("suggests a command that refuses first, before any shell build", () => {
    const result = run([process.execPath, "scripts/browser-checks.ts", "apps/web/src/lib/terminalDraft.ts"], {});
    const suggested = result.out.split("(or pass --run):\n")[1]?.trim().split("\n")[0] ?? "";
    expect(suggested).toStartWith("bun scripts/no-heavy-here.ts 'bun scripts/browser-checks.ts' && ");
  });

  it("preload probe", () => {
    console.log("preload probe ran");
  });
});
