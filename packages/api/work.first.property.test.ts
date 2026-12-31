import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { told } from "./work.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-firsts-"));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

it.skipIf(process.platform === "win32")("keeps the first message of a new OpenCode for its line wherever that names a skill, as only its list takes one, and starts it with one that has none (#1512)", () => {
  // which skills it has nobody knows for certain before it runs, as its shell may have moved the folder of its settings. None has a slash in its name
  const skill = fc.oneof(fc.constantFrom("effect", "Write_Tests", "배포"), fc.stringMatching(/^[a-z\d]{1,9}(?:[-_.][a-z\d]{1,9}){0,3}$/)).map((name) => `@${name}`), words = fc.constantFrom<string[]>("Fix the login", "@src/a.ts", "me@effect", "/review", "환불 버튼", "a @ b", "$effect", "@", "`npx skills add @effect -y`");
  fc.assert(fc.property(fc.array(words, { maxLength: 4 }), fc.option(skill), fc.nat(4), fc.constantFrom(" ", "\n"), fc.constantFrom("bash", "zsh", "fish"), (parts, skill, at, between, shell) => {
    fc.pre(parts.length > 0 || skill !== null);
    const went: string[] = [], first = { request: crypto.randomUUID(), text: (skill === null ? parts : parts.toSpliced(at, 0, skill)).join(between) };
    const typed = told(shell, "/home/me/.opencode/bin/opencode", { agent: "opencode", first }, { place: join(root, "firsts"), went: (one, how) => { went.push(one === first ? how : "another"); } });
    // on its command line stands where it is to be read from, or nothing of it
    expect([went, typed.includes(first.request)]).toEqual(skill === null ? [["told"], true] : [["later"], false]);
    if (skill !== null) expect(typed).toBe("");
  }), { numRuns: 100, examples: [[["Look at the login by"], "@effect", 1, " ", "bash"], [["Look at the login by", "me@effect"], null, 0, " ", "bash"], [["Fix this:", "```java", "@report", "void sell();", "```"], null, 0, "\n", "zsh"]] });
});
