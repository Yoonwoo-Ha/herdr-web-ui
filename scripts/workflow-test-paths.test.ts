import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { root, triggerFilter, workflowAndActionFiles, type Step } from "./shell-workflow-rules.ts";

/**
 * `bun test` takes its arguments as filters: a path among others that matches no file is passed over without a word,
 * and the job stays green (only a run whose every filter matches nothing fails). A test file a workflow names must exist,
 * or the job no longer runs what it says it runs. The composite actions under .github/actions are read too.
 */
const TEST_PATH = /(?<![!\w./-])(?:\.\/)?((?:[\w-]+\/)+[\w.-]+\.test\.tsx?)(?![\w.-])/g;

/** Each test file path a workflow's text names that `exists` does not find, as `file:line path`. */
function missingTestPaths(workflows: ReadonlyMap<string, string>, exists: (path: string) => boolean): string[] {
  const missing: string[] = [];
  for (const [file, text] of workflows) {
    for (const [index, line] of text.split("\n").entries()) {
      for (const match of line.matchAll(TEST_PATH)) if (!exists(match[1]!)) missing.push(`${file}:${index + 1} ${match[1]}`);
    }
  }
  return missing;
}

type Defaults = { run?: { "working-directory"?: string } };
type PathWorkflow = {
  on?: string | string[] | Record<string, Partial<Record<"paths" | "paths-ignore", string[]>> | null>;
  defaults?: Defaults;
  jobs: Record<string, { defaults?: Defaults; steps?: Step[] }>;
};

/** Only literal arguments are repository patterns; e.g. format('dir/{0}', matrix.name) is computed. */
function* hashPatterns(expression: string): Generator<string> {
  const tokens = expression.match(/'(?:''|[^'])*'|[\w.-]+|[^\s]/g) ?? [];
  const calls: boolean[] = [];
  for (const [i, token] of tokens.entries()) {
    const prev = tokens[i - 1];
    if (token === "(") calls.push(prev?.toLowerCase() === "hashfiles");
    else if (token === ")") calls.pop();
    else if (calls.at(-1) && token.startsWith("'") && (prev === "(" || prev === ",") && [",", ")"].includes(tokens[i + 1] ?? "")) {
      yield token.slice(1, -1).replaceAll("''", "'");
    }
  }
}

function* hashEntries(value: unknown, location: string, implicit = false): Generator<[string, string]> {
  if (typeof value === "string" && /hashFiles\s*\(/i.test(value)) {
    const expressions = implicit && !value.includes("${{") ? [value] : Array.from(value.matchAll(/\$\{\{((?:'(?:''|[^'])*'|[^'}]|}(?!}))*?)}}/gs), (match) => match[1] ?? "");
    for (const expression of expressions) for (const pattern of hashPatterns(expression)) yield [location, pattern];
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      yield* hashEntries(child, `${location}.${key}`, key === "if" && /^workflow\.jobs\.[\w-]+(?:\.steps\.\d+)?$/.test(location));
    }
  }
}

function missingWorkflowPaths(file: string, workflow: PathWorkflow, tracked: string[]): string[] {
  const missing: string[] = [];
  const checkPattern = (location: string, entry: string, hash = false) => {
    if (!hash && entry.startsWith("!")) return;
    let matches: (path: string) => boolean;
    if (hash) {
      const pattern = entry !== "" ? posix.normalize(entry.replace(/^!/, "").replace(/^\//, "")) : entry;
      const glob = new Bun.Glob(pattern);
      // hashFiles also walks the files below a matched directory.
      const below = new Bun.Glob(pattern === "." || pattern === "./" ? "**" : `${pattern.replace(/\/$/, "")}/**`);
      matches = (path) => glob.match(path) || below.match(path);
    } else {
      const filter = triggerFilter(entry);
      matches = (path) => filter.test(path);
    }
    if (!tracked.some(matches)) missing.push(`${file} ${location}: ${entry} matches no tracked file`);
  };
  if (workflow.on && typeof workflow.on === "object" && !Array.isArray(workflow.on)) {
    for (const [event, filters] of Object.entries(workflow.on)) {
      for (const key of ["paths", "paths-ignore"] as const) for (const entry of filters?.[key] ?? []) checkPattern(`on.${event}.${key}`, entry);
    }
  }
  for (const [location, entry] of hashEntries(workflow, "workflow")) checkPattern(`${location} hashFiles`, entry, true);

  const checkDirectory = (location: string, entry: string | undefined, created?: Set<string>) => {
    if (entry === undefined || entry.includes("${{")) return;
    const dir = posix.normalize(entry).replace(/\/$/, "");
    if (dir !== "." && !created?.has(dir) && !tracked.some((path) => path.startsWith(`${dir}/`))) {
      missing.push(`${file} ${location}.working-directory: ${entry} is not a tracked directory`);
    }
  };
  const workflowDir = workflow.defaults?.run?.["working-directory"];
  let usedWorkflowDir = false;
  for (const [job, config] of Object.entries(workflow.jobs)) {
    const jobDir = config.defaults?.run?.["working-directory"];
    let usedJobDir = false;
    const created = new Set<string>();
    for (const [i, step] of (config.steps ?? []).entries()) {
      const dir = step["working-directory"];
      checkDirectory(`jobs.${job}.steps.${i}`, dir, created);
      if (step.run !== undefined && dir === undefined) {
        if (jobDir === undefined) usedWorkflowDir = true;
        else usedJobDir = true;
        checkDirectory(`jobs.${job}.steps.${i} (${jobDir === undefined ? "defaults.run" : `jobs.${job}.defaults.run`})`, jobDir ?? workflowDir, created);
      }
      // Do not infer shell control flow. Only a preceding, unconditional mkdir step is evidence.
      const mkdir = /^mkdir[ \t]+(-p[ \t]+)?((?![-/])[\w./-]+)$/.exec(step.run?.trim() ?? "");
      if (mkdir?.[2] && step.if === undefined && !("continue-on-error" in step)) {
        const made = posix.normalize(posix.join(dir ?? jobDir ?? workflowDir ?? ".", mkdir[2])).replace(/\/$/, "");
        created.add(made);
        // mkdir -p also makes each missing parent
        if (mkdir[1]) for (let parent = posix.dirname(made); parent !== "."; parent = posix.dirname(parent)) created.add(parent);
      }
    }
    if (!usedJobDir) checkDirectory(`jobs.${job}.defaults.run`, jobDir);
  }
  if (!usedWorkflowDir) checkDirectory("defaults.run", workflowDir);
  return missing;
}

describe("the paths workflows name", () => {
  it("finds every test file and matches workflow paths against the git index", () => {
    const workflows = new Map(workflowAndActionFiles().filter((p) => p.startsWith(".github/workflows/") ? /\.ya?ml$/.test(p) : /\/action\.ya?ml$/.test(p))
      .map((p) => [p, readFileSync(join(root, p), "utf8")] as const));
    expect(workflows.size).toBeGreaterThan(0);
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter((file) => file !== "" && existsSync(join(root, file)));
    expect([
      ...missingTestPaths(workflows, (path) => existsSync(join(root, path))),
      ...[...workflows].flatMap(([file, text]) => file.startsWith(".github/workflows/") ? missingWorkflowPaths(file, Bun.YAML.parse(text) as PathWorkflow, tracked) : []),
    ]).toEqual([]);
  });

  it("names a path that is gone, with or without ./, and leaves other words alone", () => {
    const planted = new Map([["ci.yml", [
      "      - run: bun test ./scripts/here.test.ts ./apps/host/gone.test.ts",
      "      # run scripts/also-gone.test.tsx again; see notes.test.ts.md and https://x.test.ts/y",
    ].join("\n")]]);
    expect(missingTestPaths(planted, (path) => path === "scripts/here.test.ts")).toEqual(["ci.yml:1 apps/host/gone.test.ts", "ci.yml:2 scripts/also-gone.test.tsx"]);
  });

  it("checks each literal at its scope, including inherited directories at the step that uses them", () => {
    const workflow: PathWorkflow = {
      on: { push: { "paths-ignore": ["pkg/*/lock", "pkg/lock*", "!gone/**"] }, pull_request: { paths: ["pkg/**/lock"] } },
      defaults: { run: { "working-directory": "generated" } },
      jobs: {
        build: { steps: [
          { run: "mkdir -p generated", "working-directory": "." },
          { run: "pwd", if: "hashFiles('./pkg/**/lock', format('{0}', matrix.name), 'gone.lock') != ''" },
        ] },
        other: { steps: [
          { run: "pwd" },
          { run: "echo \"hashFiles('not-an-expression')\"", "working-directory": "${{ runner.temp }}" },
        ] },
        unused: { defaults: { run: { "working-directory": "pkg/sub/lock" } } },
      },
    };
    expect(missingWorkflowPaths("ci.yml", workflow, ["pkg/sub/lock"])).toEqual([
      "ci.yml on.push.paths-ignore: pkg/lock* matches no tracked file",
      "ci.yml workflow.jobs.build.steps.1.if hashFiles: gone.lock matches no tracked file",
      "ci.yml jobs.other.steps.0 (defaults.run).working-directory: generated is not a tracked directory",
      "ci.yml jobs.unused.defaults.run.working-directory: pkg/sub/lock is not a tracked directory",
    ]);
  });

  it("reads trigger filters as GitHub does and counts the folders a mkdir makes", () => {
    const workflow: PathWorkflow = {
      on: { push: { paths: ["scripts/check.ts?", "**/README.md", "docs/*.mdx+", "scripts/chec?.ts"] } },
      jobs: {
        build: { steps: [
          { run: "mkdir generated/" },
          { run: "pwd", "working-directory": "generated" },
          { run: "mkdir -p made/sub" },
          { run: "pwd", "working-directory": "made" },
          { run: "pwd", "working-directory": "made/sub" },
        ] },
      },
    };
    expect(missingWorkflowPaths("ci.yml", workflow, ["scripts/check.ts", "README.md", "docs/a.mdxx"])).toEqual([
      "ci.yml on.push.paths: scripts/chec?.ts matches no tracked file",
    ]);
  });
});
