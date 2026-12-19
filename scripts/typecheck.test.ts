import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUN_CHECK, TYPECHECK_PROJECTS } from "./declarations.ts";
import { repo } from "./source-scan.ts";

/** Every source and JSON file the typecheck reads, including tests that reach across roots. */
const COPIED = /\.(?:[cm]?[jt]sx?|json)$/;

type Plant = { project: string; file: string; source: string; error: string };
type Diagnostic = { project: string; file: string; line: number; error: string };

const usesDom = { source: "export const plantedDom = () => document.title;", error: "TS2584" };
const callsBun = { source: "export const plantedBun = () => Bun.version;", error: "TS2868" };
const setsUndefined = { source: "export const plantedOptional: { optional?: string } = { optional: undefined };", error: "TS2375" };

const PLANTS: readonly Plant[] = [
  { project: "packages/hc/tsconfig.bun.json", file: "packages/hc/record.ts", ...usesDom },
  { project: "packages/account/tsconfig.web.json", file: "packages/account/service-wire.ts", ...callsBun },
  { project: "packages/mux/tsconfig.web.json", file: "packages/mux/relay-offer.ts", ...callsBun },
  { project: "packages/mux/tsconfig.bun.json", file: "packages/mux/relay-mux.ts", ...usesDom },
  { project: "packages/protocol/tsconfig.web.json", file: "packages/protocol/pane-tokens.ts", ...callsBun },
  { project: "packages/protocol/tsconfig.bun.json", file: "packages/protocol/runtime-api.ts", ...usesDom },
  { project: "packages/ghostty-wasm/tsconfig.web.json", file: "packages/ghostty-wasm/pool.ts", ...callsBun },
  { project: "packages/ghostty-wasm/tsconfig.bun.json", file: "packages/ghostty-wasm/rows.ts", ...usesDom },
  { project: "packages/fap-link/tsconfig.web.json", file: "packages/fap-link/link.ts", ...callsBun },
  { project: "packages/fap-link/tsconfig.bun.json", file: "packages/fap-link/socket.ts", ...usesDom },
  { project: "packages/fap-link/tsconfig.bun.json", file: "packages/fap-link/link.test.ts", ...setsUndefined },
  { project: "packages/crypto/tsconfig.web.json", file: "packages/crypto/relay-pair-sas.ts", ...callsBun },
  { project: "packages/crypto/tsconfig.bun.json", file: "packages/crypto/relay-server-proof.ts", ...usesDom },
  { project: "apps/telemetry/tsconfig.json", file: "apps/telemetry/worker.ts", ...callsBun },
  { project: "apps/telemetry/tsconfig.json", file: "apps/telemetry/worker.ts", ...usesDom },
  { project: "apps/push-relay/tsconfig.json", file: "apps/push-relay/worker.ts", ...callsBun },
  { project: "apps/push-relay/tsconfig.json", file: "apps/push-relay/worker.ts", ...usesDom },
  { project: "apps/relay/tsconfig.worker.json", file: "apps/relay/worker.ts", ...callsBun },
  { project: "apps/relay/tsconfig.worker.json", file: "apps/relay/worker.ts", ...usesDom },
  { project: "apps/tui/tsconfig.json", file: "apps/tui/model/focus.ts", ...setsUndefined },
  { project: "apps/cli/tsconfig.json", file: "apps/cli/plugin-state.ts", ...setsUndefined },
  { project: "apps/relay/tsconfig.bun.json", file: "apps/relay/bun.ts", ...usesDom },
  { project: "tsconfig.server.json", file: "apps/host/index.ts", ...usesDom },
  { project: "tsconfig.server.json", file: "apps/host/index.ts", ...setsUndefined },
  { project: "apps/web/tsconfig.web.json", file: "apps/web/src/main.tsx", ...callsBun },
  { project: "apps/web/tsconfig.web.json", file: "apps/web/src/main.tsx", ...setsUndefined },
  { project: "apps/tui/tsconfig.json", file: "apps/web/src/lib/status.ts", ...usesDom },
];

// These projects run with `bun check -p` alongside tsconfig.build.json, which must still pass.
const CHECKED_PLANTS: readonly Plant[] = [
  { project: "tsconfig.json", file: "apps/host/account/account-devices.test.ts", ...setsUndefined },
  { project: "tsconfig.tools.json", file: "scripts/browser-page.ts", ...setsUndefined },
  { project: "formal/tsconfig.json", file: "formal/herdr-lifetime.tla.ts", ...setsUndefined },
];

const plant = (root: string, { project, file, source, error }: Plant): Diagnostic => {
  const path = join(root, file);
  const line = readFileSync(path, "utf8").split("\n").length + 1;
  appendFileSync(path, `\n${source}\n`);
  return { project, file, line, error };
};

const LIMIT = 180_000;

// a bare typecheck: the PC row rule is left to `bun run check` (scripts/typecheck.ts), whatever the caller's environment
const { OVIS_PC_ROW_RULE: _rule, ...inherited } = process.env;
const run = (cwd: string, args: readonly string[]) => {
  const result = spawnSync(process.execPath, [...args], { cwd, env: inherited, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // how the process ended: a process that could not start, or that a signal ended, did not answer, whatever it printed first
  const exit = { error: result.error?.message, signal: result.signal ?? null, status: result.status };
  return { status: result.status, exit, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
};
const runAsync = async (cwd: string, args: readonly string[]) => {
  const proc = Bun.spawn([process.execPath, ...args], { cwd, env: inherited, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { status, exit: { error: undefined, signal: proc.signalCode ?? null, status }, stdout, output: `${stdout}${stderr}` };
};

/**
 * Copies the sources git tracks in the checkout at `from` into `to` and returns them. Only tracked ones: an untracked
 * file can be another test's fixture, made and removed in the checkout while this copy runs (#6401's Fast checks), and
 * a new file joins once it is added.
 */
const copySources = (from: string, to: string): string[] => {
  const tracked = spawnSync("git", ["ls-files", "-z", "--cached"], { cwd: from, encoding: "utf8" }).stdout.split("\0").filter((file) => COPIED.test(file));
  for (const file of tracked) {
    mkdirSync(join(to, dirname(file)), { recursive: true });
    copyFileSync(join(from, file), join(to, file));
  }
  return tracked;
};

/**
 * Runs a test on a copy of the checkout of its own, so no test sees another's plant or build state. The copy holds
 * sources only: no .tsbuild/ or vendor dist/ comes along, so its first check starts from scratch.
 */
const onCopy = (check: (root: string) => void | Promise<void>) => async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-typecheck-plants-"));
  try {
    expect(copySources(repo, root).length).toBeGreaterThan(1000);
    symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
    await check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** The projects tsconfig.build.json lists: a reference to a directory is its tsconfig.json. */
const buildTargets = (root: string): string[] =>
  (JSON.parse(readFileSync(join(root, "tsconfig.build.json"), "utf8")) as { references: { path: string }[] }).references
    .map(({ path }) => path.replace(/^\.\//, "")).map((path) => path.endsWith(".json") ? path : `${path}/tsconfig.json`).sort();

const diagnostic = (project: string, text: string): Diagnostic => {
  const match = /^(\S.*)\((\d+),\d+\): error (TS\d+):/.exec(text);
  if (!match) throw new Error(`Unattributed compiler error: ${text}`);
  return { project, file: match[1]!, line: Number(match[2]), error: match[3]! };
};

const parseErrors = (project: string, output: string): Diagnostic[] =>
  output.split("\n").filter((line) => /\berror TS\d+:/.test(line)).map((line) => diagnostic(project, line));

const byLocation = (a: Diagnostic, b: Diagnostic) =>
  a.project.localeCompare(b.project) || a.file.localeCompare(b.file) || a.line - b.line || a.error.localeCompare(b.error);

const CHECK_ARGS = BUN_CHECK.slice(1);

/**
 * Checks `tsconfig.build.json` as a whole (`bun check -b --force`) and each of its projects individually
 * (`bun check -p <project> --force`) so every error is attributed to the exact environment project that rejected it
 * and both modes agree on the complete error set.
 */
const buildErrors = async (root: string, status: 0 | 1): Promise<Diagnostic[]> => {
  const whole = await runAsync(root, [...CHECK_ARGS, "-b", "tsconfig.build.json", "--force", "--no-pretty", "--all"]);
  expect(whole.exit, whole.output).toEqual({ error: undefined, signal: null, status });
  const wholeSet = parseErrors("tsconfig.build.json", whole.stdout).map(({ file, line, error }) => `${file}:${line}:${error}`).sort();

  const targets = buildTargets(root);
  const perProject = await Promise.all(targets.map(async (project) => {
    const result = await runAsync(root, [...CHECK_ARGS, "-p", project, "--force", "--no-pretty", "--all"]);
    expect([0, 1], `${project}: ${result.output}`).toContain(result.status);
    return parseErrors(project, result.stdout);
  }));
  const errors = perProject.flat().sort(byLocation);
  expect(errors.map(({ file, line, error }) => `${file}:${line}:${error}`).sort(), whole.output).toEqual(wholeSet);
  return errors;
};

it("copies only the files git tracks, so a directory another test makes and removes in the checkout meanwhile is never listed", () => {
  const from = mkdtempSync(join(tmpdir(), "ovis-typecheck-source-"));
  const to = mkdtempSync(join(tmpdir(), "ovis-typecheck-copy-"));
  try {
    writeFileSync(join(from, "kept.ts"), "export {};\n");
    mkdirSync(join(from, ".pc-word-stray"));
    writeFileSync(join(from, ".pc-word-stray", "Screen.tsx"), "export {};\n");
    expect(spawnSync("git", ["init", "-q"], { cwd: from }).status).toBe(0);
    expect(spawnSync("git", ["add", "kept.ts"], { cwd: from }).status).toBe(0);
    expect(copySources(from, to)).toEqual(["kept.ts"]);
    expect(readdirSync(to, { recursive: true })).toEqual(["kept.ts"]);
  } finally {
    rmSync(from, { recursive: true, force: true });
    rmSync(to, { recursive: true, force: true });
  }
});

describe("bun run typecheck's environments", () => {
  it("pass bun run typecheck on a copy with nothing planted, keeping the vendor's dist/ to cache files only", onCopy((root) => {
    const clean = run(root, [join(root, "scripts", "typecheck.ts")]);
    // a bare typecheck leaves the PC row rule to `bun run check` and says so on stdout (scripts/typecheck.ts)
    expect([clean.status, clean.stdout], "bun run typecheck passes on the copy before anything is planted").toEqual([0, "PC-row rule: run by bun run check\n"]);
    const vendorOut = join(root, "packages", "crypto", "vendor", "paseo-e2ee", "dist");
    const nonCache = existsSync(vendorOut)
      ? readdirSync(vendorOut, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !/\.d\.ts(?:\.map)?$|\.tsbuildinfo$/.test(entry.name)).map((entry) => entry.name)
      : [];
    expect(nonCache, "the vendor's dist/ holds declarations or tsbuildinfo only: the build cache (scripts/build-cache.ts) is bypassed for anything else").toEqual([]);
  }), LIMIT);

  it("check every project from scratch on a copy with nothing planted", onCopy(async (root) => {
    expect(await buildErrors(root, 0)).toEqual([]);
  }), LIMIT);

  it("reject each planted line only in its target environment", onCopy(async (root) => {
    const expected = PLANTS.map((probe) => plant(root, probe));
    expect(await buildErrors(root, 1)).toEqual(expected.sort(byLocation));
  }), LIMIT);

  it("reject a browser import of a package file that needs Node", onCopy(async (root) => {
    const file = "packages/protocol/user-home.ts";
    const imported = plant(root, {
      project: "apps/web/tsconfig.web.json", file: "apps/web/src/main.tsx",
      source: `import "../../../${file}";`, error: "TS6307",
    });
    // The import can also cross rootDir (TS6059) and expose Node-only names inside the imported file.
    const secondary = (issue: Diagnostic) => issue.project === imported.project && (
      issue.file === file || (issue.file === imported.file && issue.line === imported.line && issue.error === "TS6059")
    );
    expect((await buildErrors(root, 1)).filter((issue) => !secondary(issue))).toEqual([imported]);
  }), LIMIT);

  for (const probe of CHECKED_PLANTS) {
    it(`fail only ${probe.project} when ${probe.file} sets an optional property to undefined`, onCopy(async (root) => {
      const expected = plant(root, probe);
      expect(await buildErrors(root, 0)).toEqual([]);
      const errors: Diagnostic[] = [];
      for (const [project] of TYPECHECK_PROJECTS) {
        const { exit, stdout, output } = await runAsync(root, [...CHECK_ARGS, "-p", project, "--force", "--no-pretty", "--all"]);
        expect(exit, output).toEqual({ error: undefined, signal: null, status: project === expected.project ? 1 : 0 });
        errors.push(...parseErrors(project, stdout));
      }
      expect(errors).toEqual([expected]);
    }), LIMIT);
  }
});
