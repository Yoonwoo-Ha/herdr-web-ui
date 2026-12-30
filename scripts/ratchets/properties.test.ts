import { describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../packages/protocol/property.test-helpers.ts";
import { BUILD } from "../build-cache.ts";
import { HOME, repo } from "../source-scan.ts";
import { atBase, gitIn, ratchetBase } from "./count-moves.ts";
import written from "./properties.json";
import { fixesIn, gone, heldBy, idle, left, PROPERTIES, type PropertyRecord, propertyTests, subjects, testNames, textsAt, walkNames, WALKS, walks } from "./properties.ts";

const record: PropertyRecord = written;
const RULE = "A fixed bug keeps its property for good (CONTRIBUTING.md, \"What a change needs\").";

describe("the properties of fixed bugs", () => {
  const read = (files: readonly string[]) => files.map((file) => [file, readFileSync(join(repo, file), "utf8")] as const), tests = propertyTests(), texts = read(tests), walked = read(walks());

  it("stay, whatever is written anew", () => {
    const base = ratchetBase();
    if (base === null) return;
    expect(gone(heldBy(texts), heldBy(textsAt(base)), record.over), `${RULE} Bring it along to where the code went, with the fix in its name. Where what it was about is gone, say so under "over" in ${PROPERTIES}.`).toEqual([]);
  });

  it("may come in the place of a walk that says what is drawn, and otherwise that stays as well", () => {
    const base = ratchetBase();
    if (base === null) return;
    const now = new Map([...heldBy(walked, walkNames), ...heldBy(texts)]);
    expect(gone(now, heldBy(textsAt(base, WALKS), walkNames), record.over, "walk"), `${RULE} A walk of the built screens holds it here, or a property in its place, with the fix in the name.`).toEqual([]);
  });

  it("are judged by the page that is built", () => {
    expect(record.screens, `${PROPERTIES} names the pages that ship: whoever moves one moves its entry, and all properties are judged by it.`).toContain(`${BUILD[2]}/index.html`);
  });

  it("test what the screens use", () => {
    expect(idle(tests, record), `${RULE} It holds nothing while it tests code that no screen loads: write it for the code that took its place. For code that answers the page under /api, give the address in ${PROPERTIES}.`).toEqual([]);
  });

  it("stand for the screens, and not for earlier clients alone", () => {
    const base = ratchetBase(), before = base === null ? null : atBase(base, PROPERTIES);
    if (before === null) return;
    expect(left(record, JSON.parse(before) as PropertyRecord), `${RULE} The list of ${PROPERTIES} may only shrink here: the screens need a property of their own.`).toEqual([]);
  });

  it("name the pull requests of the fix, and no place for a number", () => {
    const names = [...texts.flatMap(([file, text]) => testNames(file, text).map((name) => [file, name])), ...walked.flatMap(([file, text]) => walkNames(file, text).map((name) => [file, name]))];
    expect(names.filter(([, name]) => /(?:\(|, )#(?!\d)/.test(name!))).toEqual([]);
    for (const fix of Object.keys(record.over)) expect([...fixesIn([`(${fix})`])]).toEqual([fix]);
  });
});

describe("how the properties are read", () => {
  const fix = fc.oneof(fc.integer({ min: 1, max: 99_999 }).map((n) => `#${n}`), fc.stringMatching(/^[\da-f]{7,40}$/).map((sha) => `commit ${sha}`));
  const RUNS = ["test(", "it(", 'it.skipIf(process.platform === "win32")(', "test.if(true)(", "it.skipIf(false).each([1])(", "test.each([1, 2])("], RESTS = ["test.skip(", "it.todo(", "it.skip.each([1])(", "it.skipIf(true)(", "test.todoIf(true)(", "test.if(false)(", "it.skipIf(true).each([1, 2])("];
  const line = fc.record({ fixes: fc.uniqueArray(fix, { minLength: 1, maxLength: 3 }), way: fc.constantFrom(...RUNS, ...RESTS, "comment", "text", "unlisted", "table"), quote: fc.constantFrom('"', "'", "`"), more: fc.boolean() });

  it("takes a fix from the names of tests that run, and from nothing else", () => {
    fc.assert(fc.property(fc.array(line, { maxLength: 6 }), fc.constantFrom("", ".skip", ".skipIf(true)", ".skipIf(false)", ".if(false)"), (lines, off) => {
      const code = lines.map(({ fixes, way, quote, more }) => {
        const name = `${quote}keeps its word (${fixes.join(", ")})${more ? ", late as well" : ""}${quote}`;
        return way === "comment" ? `// test(${name}, () => {});` : way === "text" ? `const words = ${name};` : way === "unlisted" ? `it(${quote}as in ${fixes[0]}, here${quote}, () => {});` : way === "table" ? `test.each([${name}])("reads %s", () => {});` : `${way}${name}, () => {});`;
      }).join("\n");
      const expected = new Set(lines.flatMap(({ fixes, way }) => RUNS.includes(way) ? fixes : []));
      expect(fixesIn(testNames("a.property.test.ts", code))).toEqual(expected);
      expect(fixesIn(testNames("a.property.test.ts", `describe${off}("all", () => {\n${code}\n});`))).toEqual(off === "" || off === ".skipIf(false)" ? expected : new Set());
    }));
  });

  it("takes the walks that a file gives out by the name that each has, however it is written, and nothing else", () => {
    const GIVEN = ["{ walk: finds }", "{ ...DESK, async walk({ page }) { await page.reload(); } }", "{ size: { width: 320 }, walk }"], entry = fc.record({ fixes: fc.uniqueArray(fix, { minLength: 1, maxLength: 3 }), way: fc.constantFrom(...GIVEN, "comment", "no walk", "inside"), quote: fc.constantFrom('"', "'", "`") });
    const list = fc.record({ of: fc.constantFrom("export const LIST_WAYS: Ways = {", "export const WAYS: Ways = {", "const LIST_WAYS: Ways = {", "export const SIZES = {", "export const ROOM_WAYS: Ways = Object.fromEntries(LANGUAGES.flatMap((language) => ["), entries: fc.array(entry, { maxLength: 4 }) });
    fc.assert(fc.property(fc.array(list, { maxLength: 3 }), (lists) => {
      const code = lists.map(({ of, entries }) => `${of}\n${entries.map(({ fixes, way, quote }) => {
        const name = `${quote}the row stands still (${fixes.join(", ")})${quote}`, isRow = of.endsWith("["), put = (value: string): string => isRow ? `[${name}, ${value}],` : `${quote === "`" ? `[${name}]` : name}: ${value},`;
        return way === "comment" ? `// ${put("{ walk: finds }")}` : way === "no walk" ? put("{ width: 320 }") : way === "inside" ? put(`{ async walk() { see("as in ${fixes[0]}, (${fixes[0]})"); } }`) : put(way);
      }).join("\n")}\n${of.endsWith("[") ? "]))" : "}"};`).join("\n");
      const expected = lists.flatMap(({ of, entries }) => /^export const (?:\w+_)?WAYS/.test(of) ? entries.flatMap(({ fixes, way }) => way === "comment" || way === "no walk" ? [] : fixes) : []);
      expect(fixesIn(walkNames("ways.a.ts", code))).toEqual(new Set(expected));
    }));
  });

  it("reads the files of a commit whole, however long they are, and says so where git cannot show one", () => withTempDir("properties-", (root) => {
    const git = (...args: string[]): string => gitIn(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args).stdout.trim(), file = "apps/web/ways/ways.ts";
    const text = `export const WAYS: Ways = {\n${"  // what somebody wrote beside it\n".repeat(80_000)}  "the row stands still (#3704)": { walk: finds },\n};\n`;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    git("init", "-q");
    writeFileSync(join(root, file), text);
    git("add", "-A");
    git("commit", "-q", "-m", "a long list");
    writeFileSync(join(root, file), text.replace(" (#3704)", ""));
    const now = heldBy([[file, readFileSync(join(root, file), "utf8")]], walkNames);
    expect(gone(now, heldBy(textsAt("HEAD", WALKS, root), walkNames), {}, "walk")).toEqual([`#3704: its walk stood in ${file}`]);
    const object = git("rev-parse", `HEAD:${file}`);
    rmSync(join(root, ".git/objects", object.slice(0, 2), object.slice(2)), { force: true });
    expect(() => textsAt("HEAD", WALKS, root)).toThrow("git could not ");
  }));

  it("finds each fix that lost its last property, and no other", () => {
    const files = fc.array(fc.uniqueArray(fc.integer({ min: 1, max: 9 }), { maxLength: 4 }), { maxLength: 4 });
    const texts = (all: readonly number[][]) => heldBy(all.map((fixes, at) => [`${at}.property.test.ts`, fixes.map((n) => `it("rule (#${n})", () => {});`).join("\n")] as const));
    fc.assert(fc.property(files, files, fc.uniqueArray(fc.integer({ min: 1, max: 9 }), { maxLength: 2 }), (before, now, over) => {
      const lost = new Set(before.flat().filter((n) => !now.flat().includes(n) && !over.includes(n)));
      const told = gone(texts(now), texts(before), Object.fromEntries(over.map((n) => [`#${n}`, "gone with its agent"])));
      expect(new Set(told.map((line) => Number(/^#(\d+): /.exec(line)![1])))).toEqual(lost);
      expect(told).toHaveLength(lost.size);
    }), { numRuns: 60 });
  });

  it("calls a property idle exactly where no imports lead from a screen to what it tests, by way of a fixture too", () => withTempDir("properties-", (root) => {
    const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
    const COUNT = 6, module = (n: number): string => `packages/m${n}.ts`, screens = [module(0)];
    let run = 0;
    fc.assert(fc.property(fc.array(fc.tuple(fc.nat(COUNT - 1), fc.nat(COUNT - 1)), { maxLength: 8 }), fc.integer({ min: 0, max: COUNT - 1 }), fc.boolean(), (edges, about, fixture) => {
      const at = `run${run++}`, inside = join(root, at);
      for (let n = 0; n < COUNT; n += 1) write(`${at}/${module(n)}`, [...edges.filter(([from]) => from === n).map(([, to]) => `import "./m${to}.ts";`), "export const x = 1;"].join("\n"));
      write(`${at}/packages/m.fixture.ts`, `export { x } from "./m${about}.ts";`);
      write(`${at}/packages/m.property.test.ts`, `import { x } from "./${fixture ? "m.fixture" : `m${about}`}.ts";\nconsole.log(x);`);
      const reached = new Set([0]);
      for (let grew = true; grew;) { grew = false; for (const [from, to] of edges) if (reached.has(from) && !reached.has(to)) { reached.add(to); grew = true; } }
      expect(subjects("packages/m.property.test.ts", inside)).toEqual([module(about)]);
      expect(idle(["packages/m.property.test.ts"], { screens, others: {}, over: {} }, inside).length).toBe(reached.has(about) ? 0 : 1);
      expect(idle(["packages/m.property.test.ts"], { screens, others: { "packages/m.property.test.ts": null }, over: {} }, inside).length).toBe(reached.has(about) ? 1 : 0);
    }), { numRuns: 40 });
  }));

  it("takes an address only while the page asks it and the code answers there", () => withTempDir("properties-", (root) => {
    const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
    const { host } = HOME, test = `${host}/a.property.test.ts`, told = (address: string | null): string[] => idle([test], { screens: ["apps/web/client/index.html", `${host}/next.ts`], others: { [test]: address }, over: {} }, root);
    write("apps/web/client/index.html", '<div id="root"></div>\n<script type="module" src="./main.tsx"></script>');
    write("apps/web/client/main.tsx", 'void fetch("/api/list"); void fetch(`/api/names/${1}`);');
    write(`${host}/next.ts`, "export const next = 1;");
    write(`${host}/a.ts`, "export const a = 1;");
    write(test, 'import { a } from "./a.ts";\nconsole.log(a);');
    write(`${host}/routes/list.ts`, 'import { a } from "../a.ts";\nexport const answer = (path: string) => path === "/api/list" && a;');
    write(`${host}/routes/names.ts`, 'export const answer = (path: string) => path.startsWith("/api/names/");');
    write(`${host}/index.ts`, 'import "./routes/list.ts";\nimport "./routes/names.ts";');
    expect(told("/api/list")).toEqual([]);
    expect(told(null)).toEqual([]);
    expect(told("/api/lis")).toEqual([`${test}: the page asks /api/lis no more`]);
    expect(told("/api/names")).toEqual([`${test}: /api/names is not answered by ${host}/a.ts`]);
    // the server loads the route no more, and then the page only speaks of having asked
    write(`${host}/index.ts`, 'import "./routes/names.ts";');
    expect(told("/api/list")).toEqual([`${test}: /api/list is not answered by ${host}/a.ts`]);
    write("apps/web/client/main.tsx", '// void fetch("/api/list");\n/* fetch("/api/list") */ export {};');
    expect(told("/api/list")).toEqual([`${test}: the page asks /api/list no more`]);
  }));

  it("lets the list of what no page asks only shrink, and takes in what a page asks", () => {
    const entry = fc.option(fc.constantFrom("/api/a", "/api/b"), { nil: null }), others = fc.dictionary(fc.constantFrom("a", "b", "c", "d"), entry);
    fc.assert(fc.property(others, others, (now, before) => {
      const more = Object.keys(now).filter((file) => now[file] === null && !(Object.hasOwn(before, file) && before[file] === null));
      expect(left({ ...record, others: now }, { ...record, others: before })).toEqual(more);
    }));
  });
});
