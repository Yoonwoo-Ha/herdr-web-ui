import { describe, expect, it } from "bun:test";
import * as ts from "typescript/ast";
import { testFiles } from "../ci-test-timings.ts";
import { read, repo } from "../source-scan.ts";
import { parseSourceFile } from "../ts-api.ts";

/**
 * .coderabbit.yaml gives reviewers prose rules per path. Each sentence of them is either held by named tests or marked
 * review-only with the reason no check can hold it, in .github/review-rules.json, so a prose rule never stands in for a
 * check unannounced. A sentence ends at a ".", "!" or "?" followed by whitespace, whatever starts the next one. A rule
 * only part of which a check holds is split: one entry per part, each naming its `part`.
 */
const CONFIG = ".coderabbit.yaml";
const MAP = ".github/review-rules.json";

type Rule = { path: string; rule: string };
type Entry = Rule & { part?: unknown; check?: unknown; "review-only"?: unknown };

function ruleSentences(yaml: string): Rule[] {
  const config = Bun.YAML.parse(yaml) as { reviews?: { path_instructions?: { path: string; instructions?: string | null }[] } };
  return (config.reviews?.path_instructions ?? []).flatMap(({ path, instructions }) =>
    (instructions ?? "").replace(/\s+/g, " ").trim().split(/(?<=[.!?]) /).map((rule) => ({ path, rule })));
}

function inventoryProblems(rules: Rule[]): string[] {
  if (rules.length === 0) return [`${CONFIG} has no rule in reviews.path_instructions: a map of nothing would pass without checking anything.`];
  const seen = new Set<string>();
  return rules.flatMap(({ path, rule }) => {
    const key = JSON.stringify([path, rule]);
    const twice = seen.has(key);
    seen.add(key);
    if (rule === "") return [`${path}: its instructions in ${CONFIG} are empty: write its rules, or drop the block.`];
    if (twice) return [`${path}: "${rule}" is written twice in ${CONFIG}: keep one.`];
    if (!/[.!?]$/.test(rule)) return [`${path}: "${rule}" in ${CONFIG} does not end a sentence: end each rule with ".", "!" or "?".`];
    return [];
  });
}

/**
 * Why a call to `it`, `test` or `describe` registers nothing that runs (`it.skip`, `describe.todo`, `test.skipIf(c)`,
 * `it.each([])`...), or "" when it runs. `empty` tells whether an `.each` table holds no row.
 */
function testCall(callee: ts.Expression, empty: (table: ts.Expression | undefined) => boolean): { kind: string; disabled: string } | undefined {
  const modifiers: string[] = [];
  let node: ts.Expression = callee;
  let rowless = false;
  for (;;) {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "each" && empty(node.arguments[0])) rowless = true;
      node = node.expression;
    }
    else if (ts.isPropertyAccessExpression(node)) { modifiers.unshift(node.name.text); node = node.expression; }
    else break;
  }
  if (!ts.isIdentifier(node) || !["it", "test", "describe"].includes(node.text)) return undefined;
  const off = modifiers.filter((name) => name !== "each");
  return { kind: node.text, disabled: off.length ? `${node.text}.${off.join(".")}` : rowless ? `${node.text}.each over an empty table, which registers nothing` : "" };
}

/**
 * The tests of `source` that bun registers by a fixed name, each by its describe names then its own joined by " > ",
 * mapped to "" when it runs, else to what disables it. Only calls bun reaches when it loads the file count: those at the
 * top level and in the body of a describe, not in a helper, nor after a return or throw that may end the describe's body
 * first; a name built at run time is none. An `.each` table is empty when it is `[]`, or a const of this file declared
 * once as `[]` and read nowhere but as an `.each` table, so nothing can fill it.
 */
function testNames(source: string, fileName: string): Map<string, string[]> {
  const names = new Map<string, string[]>();
  const file = parseSourceFile(fileName, source);
  const bare = (node: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node;
  const noRows = (node: ts.Expression | undefined): boolean => {
    const table = node && bare(node);
    return table !== undefined && ts.isArrayLiteralExpression(table) && table.elements.length === 0;
  };
  const asTable = (node: ts.Node): boolean =>
    ts.isCallExpression(node.parent) && node.parent.arguments[0] === node && ts.isPropertyAccessExpression(node.parent.expression) && node.parent.expression.name.text === "each";
  const emptyConsts = new Map<string, boolean>();
  const scan = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      emptyConsts.set(name, !emptyConsts.has(name) && (node.parent.flags & ts.NodeFlags.Const) !== 0 && noRows(node.initializer));
    } else if (ts.isIdentifier(node) && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node) && !asTable(node)) {
      emptyConsts.set(node.text, false);
    }
    node.forEachChild(scan);
  };
  scan(file);
  const empty = (table: ts.Expression | undefined): boolean => noRows(table) || (table !== undefined && ts.isIdentifier(table) && emptyConsts.get(table.text) === true);
  const statements = (body: ts.Node | undefined): readonly ts.Statement[] =>
    body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) && ts.isBlock(body.body) ? body.body.statements : [];
  const exits = (node: ts.Node): boolean =>
    ts.isReturnStatement(node) || ts.isThrowStatement(node) || (!ts.isFunctionLike(node) && !ts.isClassLikeDeclaration(node) && node.forEachChild((child) => exits(child) || undefined) === true);
  const visit = (list: readonly ts.Statement[], under: string[], before: string): void => {
    let disabled = before;
    for (const statement of list) {
      if (!disabled && exits(statement)) {
        disabled = `a return or throw before it in ${under.length ? `"${under.join(" > ")}"` : "the file"}`;
        continue;
      }
      if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
      const call = statement.expression;
      const found = testCall(call.expression, empty);
      const first = call.arguments[0];
      if (!found || !first || !(ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) continue;
      const off = disabled || found.disabled;
      if (found.kind === "describe") visit(statements(call.arguments[1]), [...under, first.text], off);
      else {
        const name = [...under, first.text].join(" > ");
        names.set(name, [...(names.get(name) ?? []), off]);
      }
    }
  };
  visit(file.statements, [], "");
  return names;
}

function mapProblems(rules: Rule[], entries: Entry[], tests: (file: string) => Map<string, string[]> | undefined): string[] {
  const key = ({ path, rule }: Rule): string => JSON.stringify([path, rule]);
  const said = new Set(rules.map(key));
  const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  const problems = inventoryProblems(rules);
  const byRule = new Map<string, Entry[]>();
  for (const entry of entries) byRule.set(key(entry), [...(byRule.get(key(entry)) ?? []), entry]);
  for (const list of byRule.values()) {
    const where = `${list[0]!.path}: "${list[0]!.rule}"`;
    if (list.length === 1) {
      if (list[0]!.part !== undefined) problems.push(`${where} names a part, but no entry holds the rest of the rule: drop part, or add an entry for each other part.`);
    } else if (!list.every((entry) => filled(entry.part))) {
      problems.push(`${where} has ${list.length} entries in ${MAP}: keep one, or split the rule with one entry per part, each naming its part.`);
    } else if (new Set(list.map((entry) => (entry.part as string).trim())).size < list.length) {
      problems.push(`${where} names one part in two entries: name each part once.`);
    }
  }
  for (const rule of rules) {
    if (rule.rule !== "" && !entries.some((entry) => key(entry) === key(rule))) {
      problems.push(`${rule.path}: "${rule.rule}" is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`);
    }
  }
  for (const entry of entries) {
    const where = `${entry.path}: "${entry.rule}"${filled(entry.part) ? ` (${entry.part})` : ""}`;
    if (!said.has(key(entry))) problems.push(`${where} is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`);
    const extra = Object.keys(entry).filter((name) => !["path", "rule", "part", "check", "review-only"].includes(name));
    if (extra.length) problems.push(`${where} has ${extra.join(", ")}, which ${MAP} does not read: an entry holds path, rule, an optional part, and a check or a review-only reason.`);
    const check = entry.check;
    const reason = entry["review-only"];
    if (check !== undefined && reason !== undefined) {
      problems.push(`${where} has both a check and a review-only reason: keep the check if it holds the rule, else the reason.`);
      continue;
    }
    if (reason !== undefined) {
      if (!filled(reason)) problems.push(`${where} is review-only with no reason: say in one line why no check can hold it.`);
      continue;
    }
    const checks = typeof check === "string" ? [check] : check;
    if (!Array.isArray(checks) || checks.length === 0 || !checks.every(filled)) {
      problems.push(`${where} needs a check ("<test file> > <test name>", or a list of them that together hold every part of the rule) that fails when the rule is broken, or a review-only reason.`);
      continue;
    }
    for (const one of checks) {
      const [file, ...name] = one.split(" > ");
      const full = name.join(" > ");
      if (name.length === 0) {
        problems.push(`${where}: its check "${one}" names no test: write "<test file> > <test name>", with every describe name before the test's own.`);
        continue;
      }
      const names = tests(file!);
      const found = names?.get(full);
      if (names === undefined) problems.push(`${where}: its check names ${file}, which is no test file the runner finds: name a *.test.ts or *.test.tsx file from the repository root.`);
      else if (found === undefined) problems.push(`${where}: its check names "${full}", which ${file} registers no test called: name a test as its it or test call writes it, after every describe name, joined by " > ".`);
      else if (found.length > 1) problems.push(`${where}: its check names "${full}", which ${file} registers ${found.length} times: name one test.`);
      else if (found[0] !== "") problems.push(`${where}: its check names "${full}", which ${file} disables (${found[0]}): a test that does not run holds nothing; map a test that runs, or run this one.`);
    }
  }
  return problems;
}

const discovered = new Set(testFiles(repo));
const repositoryTests = (file: string): Map<string, string[]> | undefined => (discovered.has(file) ? testNames(read(file), file) : undefined);

it(`maps every rule sentence of ${CONFIG} to tests that run, or marks it review-only with a reason`, () => {
  expect(mapProblems(ruleSentences(read(CONFIG)), JSON.parse(read(MAP)) as Entry[], repositoryTests)).toEqual([]);
});

describe("planted", () => {
  const yaml = (blocks: Record<string, string>): string =>
    `reviews:\n  path_instructions:\n${Object.entries(blocks).map(([path, text]) => `    - path: '${path}'\n      instructions: >-\n        ${text}\n`).join("")}`;
  const WEB = "apps/web/src/**";
  const FILE = "apps/web/src/lib/x.test.ts";
  const SOURCE = [
    `it("refuses typing while closed", () => {});`,
    `describe("the pane", () => { describe.skipIf(false)("read-only", () => { it.each([1])("takes no keys", () => {}); }); it.each([1])("takes no input", () => {}); });`,
    `it.skip("is skipped", () => {});`,
    `it.todo("is to do");`,
    `test.skipIf(true)("is skipped on a condition", () => {});`,
    `describe.skip("held", () => { it("under a skipped describe", () => {}); });`,
    `function helper() { it("in a helper", () => {}); }`,
    `it("twice", () => {}); it("twice", () => {});`,
    `describe("on Linux", () => { it("before the exit", () => {}); if (process.platform !== "linux") return; it("after the exit", () => {}); describe("inside", () => { it("below the exit", () => {}); }); });`,
    `describe("thrown", () => { if (!globalThis.Bun) { throw new Error("no Bun"); } it("after the throw", () => {}); });`,
    `describe("helpers", () => { const done = () => { return 1; }; it("after a helper that returns", () => {}); });`,
    "const n = 2;",
    "test(`runs ${n} times`, () => {});",
    `it.each([])("over no rows", () => {});`,
    `const none: number[] = []; test.each(none)("over a const with no rows", () => {});`,
    `describe.each([] as number[])("no tables", () => { it("under an empty table", () => {}); });`,
    `const later: number[] = []; later.push(1); it.each(later)("over rows pushed later", () => {});`,
  ].join("\n");
  const tests = (file: string): Map<string, string[]> | undefined => (file === FILE ? testNames(SOURCE, file) : undefined);
  const config = yaml({ [WEB]: "Never queue input. Render with term.write. Keep panes read-only; ended ones too." });
  const held = (rule: string, check: string | string[] = `${FILE} > refuses typing while closed`): Entry => ({ path: WEB, rule, check });
  const good: Entry[] = [
    held("Never queue input."),
    { path: WEB, rule: "Render with term.write.", "review-only": "Only a browser shows how output was drawn." },
    held("Keep panes read-only; ended ones too.", [`${FILE} > the pane > takes no input`, `${FILE} > refuses typing while closed`]),
  ];
  const at = (check: string | string[]): Entry[] => [held("Never queue input.", check), ...good.slice(1)];

  it("splits a block into its sentences, past a dotted name and a semicolon", () => {
    expect(ruleSentences(config).map(({ rule }) => rule)).toEqual(["Never queue input.", "Render with term.write.", "Keep panes read-only; ended ones too."]);
    expect(mapProblems(ruleSentences(config), good, tests)).toEqual([]);
  });

  it("splits a sentence that starts with a flag from the one before it", () => {
    const flagged = yaml({ [WEB]: "Never queue input. --takeover only on a click. Render with term.write. Keep panes read-only; ended ones too." });
    expect(mapProblems(ruleSentences(flagged), good, tests)).toEqual([`${WEB}: "--takeover only on a click." is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`]);
  });

  it("fails an empty inventory, an empty block, a rule written twice, and a block that ends mid-sentence", () => {
    expect(mapProblems(ruleSentences("reviews:\n  path_instructions: []\n"), [], tests)).toEqual([`${CONFIG} has no rule in reviews.path_instructions: a map of nothing would pass without checking anything.`]);
    expect(mapProblems(ruleSentences("language: en-US\n"), [], tests)).toHaveLength(1);
    expect(mapProblems([{ path: WEB, rule: "" }], [], tests)).toEqual([`${WEB}: its instructions in ${CONFIG} are empty: write its rules, or drop the block.`]);
    const twice = yaml({ [WEB]: "Never queue input. Never queue input. Render with term.write. Keep panes read-only; ended ones too." });
    expect(mapProblems(ruleSentences(twice), good, tests)).toEqual([`${WEB}: "Never queue input." is written twice in ${CONFIG}: keep one.`]);
    const open = yaml({ [WEB]: "Never queue input. Render with term.write. Keep panes read-only; ended ones too. Preserve IME" });
    expect(mapProblems(ruleSentences(open), [...good, { path: WEB, rule: "Preserve IME", "review-only": "x" }], tests)).toEqual([`${WEB}: "Preserve IME" in ${CONFIG} does not end a sentence: end each rule with ".", "!" or "?".`]);
  });

  it("fails a rule reworded in the YAML, with both halves of the fix", () => {
    const reworded = yaml({ [WEB]: "Never buffer input. Render with term.write. Keep panes read-only; ended ones too." });
    expect(mapProblems(ruleSentences(reworded), good, tests)).toEqual([
      `${WEB}: "Never buffer input." is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`,
      `${WEB}: "Never queue input." is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`,
    ]);
  });

  it("fails a rule added to the YAML, or removed from it, until the map follows", () => {
    const added = yaml({ [WEB]: "Never queue input. Render with term.write. Keep panes read-only; ended ones too. Preserve IME input." });
    expect(mapProblems(ruleSentences(added), good, tests)).toEqual([`${WEB}: "Preserve IME input." is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`]);
    const removed = yaml({ [WEB]: "Never queue input. Render with term.write." });
    expect(mapProblems(ruleSentences(removed), good, tests)).toEqual([`${WEB}: "Keep panes read-only; ended ones too." is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`]);
  });

  it("reads a sentence under another path as another rule", () => {
    const moved = good.map((entry) => (entry.rule === "Never queue input." ? { ...entry, path: "apps/host/**" } : entry));
    expect(mapProblems(ruleSentences(config), moved, tests)).toHaveLength(2);
  });

  it("fails a check whose file the runner does not find, or whose test that file does not register by that whole name", () => {
    expect(mapProblems(ruleSentences(config), at("apps/web/src/lib/gone.test.ts > refuses typing while closed"), tests)).toEqual([
      `${WEB}: "Never queue input.": its check names apps/web/src/lib/gone.test.ts, which is no test file the runner finds: name a *.test.ts or *.test.tsx file from the repository root.`,
    ]);
    const missing = (name: string) => `${WEB}: "Never queue input.": its check names "${name}", which ${FILE} registers no test called: name a test as its it or test call writes it, after every describe name, joined by " > ".`;
    for (const name of ["refuses typing while open", "the pane", "takes no keys", "takes no input", "other > refuses typing while closed", "runs 2 times", "runs ${n} times", "in a helper"]) {
      expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([missing(name)]);
    }
    expect(mapProblems(ruleSentences(config), at(FILE), tests)).toEqual([
      `${WEB}: "Never queue input.": its check "${FILE}" names no test: write "<test file> > <test name>", with every describe name before the test's own.`,
    ]);
    expect(mapProblems(ruleSentences(config), at([`${FILE} > refuses typing while closed`, `${FILE} > twice`]), tests)).toEqual([
      `${WEB}: "Never queue input.": its check names "twice", which ${FILE} registers 2 times: name one test.`,
    ]);
  });

  it("fails a check that names a skipped, conditionally skipped or to-do test, or one under a skipped describe", () => {
    const off = (name: string, how: string) => `${WEB}: "Never queue input.": its check names "${name}", which ${FILE} disables (${how}): a test that does not run holds nothing; map a test that runs, or run this one.`;
    for (const [name, how] of [["is skipped", "it.skip"], ["is to do", "it.todo"], ["is skipped on a condition", "test.skipIf"], ["held > under a skipped describe", "describe.skip"], ["the pane > read-only > takes no keys", "describe.skipIf"]]) {
      expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([off(name!, how!)]);
    }
    expect(mapProblems(ruleSentences(config), at([`${FILE} > refuses typing while closed`, `${FILE} > is skipped`]), tests)).toEqual([off("is skipped", "it.skip")]);
  });

  it("fails a check that names a test after a return or throw in its describe, which may end the describe before it", () => {
    const off = (name: string, how: string) => `${WEB}: "Never queue input.": its check names "${name}", which ${FILE} disables (${how}): a test that does not run holds nothing; map a test that runs, or run this one.`;
    for (const [name, how] of [
      ["on Linux > after the exit", 'a return or throw before it in "on Linux"'],
      ["on Linux > inside > below the exit", 'a return or throw before it in "on Linux"'],
      ["thrown > after the throw", 'a return or throw before it in "thrown"'],
    ]) expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([off(name!, how!)]);
    for (const name of ["on Linux > before the exit", "helpers > after a helper that returns"]) expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([]);
  });

  it("fails a check that names a test whose each table is empty, which registers nothing, and takes one with rows", () => {
    const off = (name: string, how: string) => `${WEB}: "Never queue input.": its check names "${name}", which ${FILE} disables (${how}): a test that does not run holds nothing; map a test that runs, or run this one.`;
    for (const [name, how] of [
      ["over no rows", "it.each over an empty table, which registers nothing"],
      ["over a const with no rows", "test.each over an empty table, which registers nothing"],
      ["no tables > under an empty table", "describe.each over an empty table, which registers nothing"],
    ]) expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([off(name!, how!)]);
    for (const name of ["the pane > takes no input", "over rows pushed later"]) expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([]);
  });

  it("fails an entry with both a check and a reason, with neither, with an empty one, or with a key it does not read", () => {
    const one = (entry: Entry): string[] => mapProblems(ruleSentences(config), [entry, ...good.slice(1)], tests);
    const where = `${WEB}: "Never queue input."`;
    const none = `${where} needs a check ("<test file> > <test name>", or a list of them that together hold every part of the rule) that fails when the rule is broken, or a review-only reason.`;
    expect(one({ ...held("Never queue input."), "review-only": "both" })).toEqual([`${where} has both a check and a review-only reason: keep the check if it holds the rule, else the reason.`]);
    for (const check of [undefined, " ", [], [" "], 7]) expect(one({ path: WEB, rule: "Never queue input.", ...(check !== undefined && { check }) })).toEqual([none]);
    expect(one({ path: WEB, rule: "Never queue input.", "review-only": "" })).toEqual([`${where} is review-only with no reason: say in one line why no check can hold it.`]);
    expect(one({ ...held("Never queue input."), note: "x" } as Entry)).toEqual([`${where} has note, which ${MAP} does not read: an entry holds path, rule, an optional part, and a check or a review-only reason.`]);
  });

  it("fails a rule mapped twice", () => {
    expect(mapProblems(ruleSentences(config), [...good, good[0]!], tests)).toEqual([`${WEB}: "Never queue input." has 2 entries in ${MAP}: keep one, or split the rule with one entry per part, each naming its part.`]);
  });

  it("takes a rule split into named parts, a check for one and a reason for the other, and fails a split that names no part, the same part twice, or a lone part", () => {
    const rule = "Never queue input.";
    const split = (first: unknown, second: unknown): Entry[] => [
      { path: WEB, rule, ...(first !== undefined && { part: first }), check: `${FILE} > refuses typing while closed` },
      { path: WEB, rule, ...(second !== undefined && { part: second }), "review-only": "Only a browser shows it." },
      ...good.slice(1),
    ];
    expect(mapProblems(ruleSentences(config), split("typing while closed", "typing on a dead network"), tests)).toEqual([]);
    const where = `${WEB}: "${rule}"`;
    expect(mapProblems(ruleSentences(config), split("typing while closed", undefined), tests)).toEqual([`${where} has 2 entries in ${MAP}: keep one, or split the rule with one entry per part, each naming its part.`]);
    expect(mapProblems(ruleSentences(config), split("typing", " typing "), tests)).toEqual([`${where} names one part in two entries: name each part once.`]);
    expect(mapProblems(ruleSentences(config), [{ ...held(rule), part: "typing while closed" }, ...good.slice(1)], tests)).toEqual([`${where} names a part, but no entry holds the rest of the rule: drop part, or add an entry for each other part.`]);
  });
});
