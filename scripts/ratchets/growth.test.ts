import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";
import { HOME } from "../source-scan.ts";
import * as measure from "./measure.ts";
import { gitIn } from "./count-moves.ts";
import { lineReport, longAdditions, netLines } from "./net-lines.ts";
import { raised, tooLong } from "./sizes.ts";
import { withHeadroom } from "./tighten.ts";

const { host, web, scripts, shared, native } = HOME;

describe("growth measurements", () => {
  it("measures UTF-8 bytes and physical lines including tests and CRLF", () => withTempDir("sizes-", (root) => {
    const src = `${scripts}/example.ts`, test = `${scripts}/example.test.ts`;
    mkdirSync(join(root, scripts));
    writeFileSync(join(root, src), "aé\r\nx\r\n");
    writeFileSync(join(root, test), "a\nb");
    const sizes = measure.fileLengths(["scripts"], root);
    expect(sizes.lengths.get(test)).toBe(2);
    expect(sizes.bytes.get(test)).toBe(3);
    expect(sizes.lengths.get(src)).toBe(2);
    expect(sizes.bytes.get(src)).toBe(8);
  }));

  it("reads native code and native tests", () => withTempDir("sizes-", (root) => {
    mkdirSync(join(root, native, "Tests"), { recursive: true });
    writeFileSync(join(root, native, "Main.java"), "class Main {}");
    writeFileSync(join(root, native, "Tests", "MainTests.swift"), "test\n");
    const sizes = measure.fileLengths(["native"], root);
    expect(sizes.bytes.get(`${native}/Main.java`)).toBe(13);
    expect(sizes.bytes.get(`${native}/Tests/MainTests.swift`)).toBe(5);
  }));

  it("recognizes escaped agent IDs in comparisons, case labels and membership arrays without a plain ID in the file", () => {
    const sites = (code: string) => measure.agentNameSites(`${host}/feature.ts`, code).map(({ agent }) => agent);
    expect(sites(String.raw`id === "co\u0064ex"`)).toEqual(["codex"]);
    expect(sites(String.raw`switch (id) { case "cl\x61ude": break; }`)).toEqual(["claude"]);
    expect(sites(String.raw`["\u{70}i"].includes(id)`)).toEqual(["pi"]);
  });

  it("counts agent IDs wrapped in non-null and angle-bracket assertions", () => {
    const code = '"codex"! === kind || <string>"claude" !== kind || (<string[]>["pi"])!.includes(kind)';
    expect(measure.agentNameSites(`${host}/feature.ts`, code).map(({ agent }) => agent)).toEqual(["codex", "claude", "pi"]);
  });

  it("counts each catalog ID in membership arrays and sets, including stored sets, only outside its own folder", () => {
    const code = [
      '(["codex", "claude", "unknown"] as const).includes(agent);',
      'new Set(["pi"]).has(agent);',
      'const selected = new Set<string>(["omo", "omp"]);',
      'if (selected.has(agent)) act();',
      'const unrelated = ["gemini"]; log("pi");',
      '// ["codex"].includes(agent)',
      'const example = \'new Set(["codex"])\';',
    ].join("\n");
    expect(measure.agentNameSites(`${web}/view.ts`, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["codex", 1], ["claude", 1], ["pi", 2], ["omo", 3], ["omp", 3],
    ]);
    expect(measure.agentNameSites(`${host}/agents/codex/own.ts`, code).map(({ agent }) => agent)).toEqual(["claude", "pi", "omo", "omp"]);
    expect(measure.agentNameSites(`${host}/feature.test.ts`, code)).toEqual([]);
  });

  it("counts a local membership array once, even when several includes calls or a Set use it", () => {
    const code = [
      'const selected = ["pi", "omo"] as const;',
      'const extra = ["claude"];',
      'const labels = ["codex"];',
      'function accepts(agent: string) { return selected.includes(agent) || new Set(extra).has(agent); }',
      'function other(labels: string[]) { return labels.includes("other"); }',
      'if ((selected as readonly string[]).includes(agent)) open();',
    ].join("\n");
    expect(measure.agentNameSites(`${web}/view.ts`, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["pi", 1], ["omo", 1], ["claude", 2],
    ]);
  });

  it("matches edited, split, re-indented and renamed checks while rejecting copies and new checks", () => {
    const file = `${host}/core/a.ts`, moved = `${host}/core/b.ts`;
    const base = measure.agentNameSites(file, 'if (agent === "codex") run();');
    const edited = measure.agentNameSites(file, 'if (agent === "codex") runAgain();');
    const split = measure.agentNameSites(moved, 'if (agent === "codex") run();');
    const reindented = measure.agentNameSites(moved, '  if (agent === "codex") run();');
    expect(measure.newAgentSites(edited, base, new Map())).toEqual([]);
    expect(measure.newAgentSites(split, base, new Map())).toEqual([]);
    expect(measure.newAgentSites(reindented, base, new Map())).toEqual([]);
    expect(measure.newAgentSites(split, base, new Map([[moved, file]]))).toEqual([]);
    expect(measure.newAgentSites([...base, ...split], base, new Map())).toHaveLength(1);
    expect(measure.newAgentSites([...split, ...measure.agentNameSites(moved, 'if (agent === "claude") run();')], base, new Map())).toHaveLength(1);
    const owned = measure.agentNameSites(`${host}/agents/codex/own.ts`, 'if (agent === "codex") run();');
    expect(owned).toEqual([]);
    expect(measure.newAgentSites(base, owned, new Map())).toHaveLength(1);
  });

  it("counts literal comparisons in either order and case labels, ignoring comments, strings and unrelated values", () => {
    const file = `${web}/view.tsx`;
    const code = [
      'if (id === "codex" || \'claude\' != id) open();',
      'switch (id) { case `dsh-tui`: break; }',
      'if (id == /* comment */ ("prime-agent" as const) || "qwen" !== id) close();',
      '// id === "omo"',
      'const text = \'case "pi":\'; const re = /id === "pi"/;',
      'const label = "pi"; if (id === "other") close();',
    ].join("\n");
    expect(measure.agentNameSites(file, code).map(({ agent, line }) => [agent, line])).toEqual([
      ["codex", 1], ["claude", 1], ["dsh-tui", 2], ["prime-agent", 3], ["qwen", 3],
    ]);
  });

  it("allows only the named agent's own folder, the registry, the catalog and test code", () => {
    const agents = `${host}/agents`;
    const sites = (file: string) => measure.agentNameSites(file, 'id === "codex" || id === "dsh-tui" || id === "prime-agent"').map((site) => site.agent);
    expect(sites(`${agents}/codex/own.ts`)).toEqual(["dsh-tui", "prime-agent"]);
    expect(sites(`${agents}/dsh/own.ts`)).toEqual(["codex", "prime-agent"]);
    expect(sites(`${agents}/prime/own.ts`)).toEqual(["codex", "dsh-tui"]);
    expect(sites(`${agents}/common/util.ts`)).toHaveLength(3);
    expect(sites(`${agents}/agent-driver.ts`)).toEqual([]);
    expect(sites(`${shared}/agent-catalog.ts`)).toEqual([]);
    expect(sites(`${host}/feature.test.ts`)).toEqual([]);
  });
});

describe("size ceilings", () => {
  const source = `${host}/file.ts`;
  const record = {
    limit: 1500, roles: ["host"], files: {},
    bytes: { limit: 65536, files: { [source]: 70000 } },
  };

  for (const [what, rule, path, limit, old] of [
    ["source bytes", record.bytes, source, 65536, 70000],
  ] as const) {
    it(`rejects new and growing offenders for ${what}, permits unchanged and shrinking files`, () => {
      const fresh = path.replace(host, web);
      const offenders = (file: string, value: number) => tooLong(new Map([[file, value]]), rule, what);
      expect(offenders(fresh, limit)).toEqual([]);
      expect(offenders(fresh, limit + 1)).toHaveLength(1);
      expect(offenders(path, old + 1)).toHaveLength(1);
      expect(offenders(path, old)).toEqual([]);
      expect(offenders(path, old - 1)).toEqual([]);
    });
  }

  it("does not impose a byte ceiling on tests after a source rename", () => {
    const base = { ...record, files: {}, bytes: { ...record.bytes, files: { [source]: 70000 } } };
    const renamed = (files: Record<string, number>) => ({ ...base, bytes: { ...base.bytes, files } });
    expect(raised(renamed({}), base, new Map())).toEqual([]);
    expect(tooLong(new Map([[`${host}/suite.test.ts`, 70001]]), record.bytes, "bytes")).toEqual([]);
  });

  it("introduces test and byte entries once, then protects every limit and entry against raises and copies", () => {
    const legacy = { limit: 1500, roles: ["host"], files: {} };
    expect(raised(record, legacy, new Map())).toEqual([]);
    expect(raised({ ...record, files: { [source]: 1700 } }, legacy, new Map())).toHaveLength(1);
    const inflated = {
      ...record, files: { [source]: 1701 },
      bytes: { ...record.bytes, files: { [source]: 150001 } },
    };
    expect(raised(inflated, record, new Map())).toHaveLength(2);
    const to = `${host}/next.ts`;
    const moved = { ...record, bytes: { ...record.bytes, files: { [to]: 70000 } } };
    expect(raised(moved, record, new Map([[to, source]]))).toEqual([]);
    expect(raised({ ...record, bytes: { ...record.bytes, files: { ...record.bytes.files, [to]: 70000 } } }, record, new Map([[to, source]])))
      .toEqual([expect.stringContaining("both take")]);
  });

  it("keeps two independent edits below the same recorded byte ceiling in either merge order", () => {
    const entry = 70000, ceiling = withHeadroom(entry);
    const merged = (first: number, second: number) => first + second;
    for (const order of [[1000, 1500], [1500, 1000]]) {
      for (const delta of order) expect(tooLong(new Map([[source, entry + delta]]), { limit: 65536, files: { [source]: ceiling } }, "bytes")).toEqual([]);
      const result = merged(entry, order[0]! + order[1]!);
      expect(result).toBe(72500);
      expect(tooLong(new Map([[source, result]]), { limit: 65536, files: { [source]: ceiling } }, "bytes")).toEqual([]);
    }
  });
});

describe("pull request net lines", () => {
  it("totals additions and deletions by area, with raw paths, binary changes and non-code files", () => {
    const diff = [
      `7\t2\t${host}/file.ts`, `1\t9\t${host}/gone.ts`, `5\t0\t${host}/suite.test.ts`, `4\t3\t${web}/a\tb.tsx`,
      `-\t-\t${web}/binary.ts`, `7\t0\t${host}/README.md`, `0\t2\t${native}/Tests/ViewTests.swift`, "",
    ].join("\0");
    expect(Object.fromEntries(netLines(diff))).toEqual({
      [host]: { source: -3, tests: 5 }, [web]: { source: 1, tests: 0 }, [native]: { source: 0, tests: -2 },
    });
  });

  it("distinguishes added lines from patch headers, deletions and unrelated files", () => {
    const long = "a".repeat(401);
    const patch = [
      "diff --git a/one b/one", `+++ b/${host}/one.ts`, "@@ -1 +1 @@", "-" + long, "+++" + long,
      "diff --git a/two b/two", `+++ b/${web}/two.test.tsx`, "@@ -0,0 +1,2 @@", "+" + long, "+" + "a".repeat(400) + "\r",
      "diff --git a/docs b/docs", "+++ b/README.md", "@@ -0,0 +1 @@", "+" + long,
    ].join("\n");
    expect(Object.fromEntries(longAdditions(patch))).toEqual({ [host]: 1, [web]: 1 });
  });

  const init = (root: string) => {
    const git = (...args: string[]) => {
      const result = gitIn(root, "-c", "user.name=check", "-c", "user.email=check@example.invalid", ...args);
      expect(result.status).toBe(0);
      return result.stdout.trim();
    };
    git("init", "-q");
    return git;
  };

  it("reports only added lines over 400 characters without blocking them", () => withTempDir("width-", (root) => {
    const git = init(root);
    mkdirSync(join(root, host), { recursive: true });
    const file = join(root, host, "a file.ts");
    const kept = "a".repeat(450) + "\n";
    writeFileSync(file, kept + "b".repeat(500) + "\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(file, kept + "😀".repeat(400) + "\n" + "c".repeat(401) + "\n" + "d".repeat(402));
    git("commit", "-qam", "change");
    const report = lineReport(base, root).replaceAll(/ +/g, " ");
    expect(report).toContain("Added >400");
    expect(report).toContain(`${host} +2 0 2`);
    expect(measure.fileLengths(["host"], root)).not.toHaveProperty("longestLine");
  }));

  it("charges a move to both areas and reports a missing base without failing", () => withTempDir("lines-", (root) => {
    const git = init(root);
    mkdirSync(join(root, host), { recursive: true });
    writeFileSync(join(root, host, "file.ts"), "one\n" + "x".repeat(401) + "\n");
    git("add", ".");
    git("commit", "-qm", "original");
    const base = git("rev-parse", "HEAD");
    mkdirSync(join(root, web), { recursive: true });
    git("mv", `${host}/file.ts`, `${web}/file.test.ts`);
    git("commit", "-qm", "move to tests");
    const report = lineReport(base, root).replaceAll(/ +/g, " ");
    expect(report).toContain(`${host} -2 0`);
    expect(report).toContain(`${web} 0 +2 0`);
    expect(lineReport("unavailable", root)).toContain("unavailable");
    expect(lineReport(undefined, root)).toContain("unavailable");
  }));
});
