import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Command } from "../agent.ts";
import { beside, surroundings } from "../homes.fixture.ts";

const PROJECT = "OPENCODE_DISABLE_PROJECT_CONFIG", CLAUDE = "OPENCODE_DISABLE_CLAUDE_CODE", ITS = "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", CONFIG = "OPENCODE_CONFIG_DIR", XDG = "XDG_CONFIG_HOME", NAMES = [PROJECT, CLAUDE, ITS, "OPENCODE_DISABLE_EXTERNAL_SKILLS", CONFIG, XDG];
const root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-skills-"))), ours = surroundings(["PATH", "HOME", ...NAMES]);
const put = (file: string, text: string, mode?: number): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, { mode }); };
/** In the second and the last of them it began to read more heads. The program that tells its version here is a script. */
const VERSIONS = ["2.0.32", "2.2.7", "2.6.7", "2.7.0"], bin = (version: string): string => join(root, `bin-${version}`), others = process.env["PATH"];
beforeAll(() => {
  for (const version of VERSIONS) put(join(bin(version), "opencode"), `#!/bin/sh\necho ${version}\n`, 0o755);
  // more than are looked at below one folder
  mkdirSync(join(root, "packages"));
  for (let at = 0; at <= 5_000; at++) writeFileSync(join(root, "packages", `${at}.js`), "");
});
afterAll(() => { ours.done(); rmSync(root, { recursive: true }); });

/** The folders in which its second version looks for skills, of a person whose agent works in `work/shop`, by what that was given: as its own source has them (packages/core/src/config). */
const PLACES: Record<string, (was: (name: string) => boolean) => boolean> = {
  ".config/opencode/skills": (was) => !was(CONFIG) && !was(XDG), ".config/opencode/skill": (was) => !was(CONFIG) && !was(XDG), "elsewhere/opencode/skills": (was) => was(XDG) && !was(CONFIG), "moved/skills": (was) => was(CONFIG),
  ".claude/skills": (was) => !was(CLAUDE) && !was(ITS), ".agents/skills": () => true,
  "work/shop/.opencode/skills": (was) => !was(PROJECT), "work/shop/.opencode/skill": (was) => !was(PROJECT), "work/shop/.claude/skills": (was) => !was(PROJECT) && !was(CLAUDE) && !was(ITS), "work/shop/.agents/skills": (was) => !was(PROJECT),
  // over its repository too
  "work/.opencode/skills": (was) => !was(PROJECT), "work/.agents/skills": (was) => !was(PROJECT),
  // as somebody wrote them into its settings: seen from where it works, and from home
  "work/shop/more": (was) => !was(PROJECT), "mine": (was) => !was(PROJECT),
  "work/shop/skills": () => false, ".opencode-old/skills": () => false,
};
/** How a skill lies in such a folder, and whether it is one, as its source has it since 2.1.0. */
const SHAPES: Record<string, { file: (name: string) => string; isOne: boolean }> = {
  "a folder": { file: (name) => `${name}/SKILL.md`, isOne: true }, "a folder in others": { file: (name) => `team/web/${name}/SKILL.md`, isOne: true }, "a file": { file: (name) => `${name}.md`, isOne: true },
  "a file in a folder": { file: (name) => `team/${name}.md`, isOne: false }, "one of a package": { file: (name) => `team/venv/of/${name}/SKILL.md`, isOne: false }, "a folder without one": { file: (name) => `${name}/README.md`, isOne: false },
};
const name = fc.oneof(fc.constantFrom("effect", "Write_Tests", "배포", "two words", "at@home"), fc.stringMatching(/^[a-z\d]{1,9}(?:[-_.][a-z\d]{1,9}){0,2}$/)).map((name) => `zz-${name}`);
/** What stands at the top of one, from which version on that is read, and what the skill says about itself then: as its own reader has it (packages/core/src/config/markdown.ts), which was asked. One that it cannot read is none. */
const HEADS: Record<string, { top: string; since: string | null; about?: string }> = {
  "another name": { top: "---\nname: another\ndescription: Written here\n---\n", since: "2.0.0", about: "Written here" }, "no name": { top: "---\ndescription: Written here\n---\n", since: "2.0.0", about: "Written here" }, "no head": { top: "Only words\n", since: "2.0.0" }, "an empty head": { top: "---\n---\n", since: "2.0.0" },
  "a colon": { top: "---\ndescription: Use when: somebody asks\n---\n", since: "2.0.0", about: "Use when: somebody asks" }, "a tag": { top: "---\ndescription: [Beta] Written here\n---\n", since: "2.2.7", about: "[Beta] Written here" }, "a tag and a colon": { top: "---\ndescription: [Beta] Use when: asked\n---\n", since: "2.0.0", about: "[Beta] Use when: asked" },
  "not for a slash": { top: "---\ndescription: Written here\nuser-invocable: false\ndisable-slash-command: true\n---\n", since: "2.0.0", about: "Written here" },
  "a backtick": { top: "---\ndescription: `git diff` in words\n---\n", since: "2.7.0", about: "`git diff` in words" }, "two hints": { top: "---\ndescription: Written here\nargument-hint: [pr] [extra]\n---\n", since: "2.7.0", about: "Written here" },
  "a quote and a colon": { top: '---\ndescription: "Fast" review: of the code\n---\n', since: "2.0.0", about: "Fast" },
  "a quote": { top: '---\ndescription: "Fast" review of the code\n---\n', since: null }, "a number": { top: "---\nname: 3\n---\n", since: null }, "a list": { top: "---\ndescription: [one, two]\n---\n", since: null }, "no word about it": { top: "---\ndescription:\n---\n", since: null }, "an empty file": { top: "", since: null },
};
const skills = fc.uniqueArray(fc.record({ name, at: fc.constantFrom(...Object.keys(PLACES)), shape: fc.constantFrom(...Object.keys(SHAPES)), head: fc.constantFrom(...Object.keys(HEADS)) }), { selector: ({ name }) => name.toLowerCase(), maxLength: 8 });
/** One in each of those folders, and one with each of those heads. */
const everywhere = Object.keys(PLACES).map((at, i) => ({ name: `zz-of-${i}`, at, shape: "a folder", head: "no head" })), headed = Object.keys(HEADS).map((head, i) => ({ name: `zz-of-${i}`, at: ".claude/skills", shape: i % 2 === 0 ? "a folder" : "a file", head }));

it.skipIf(process.platform === "win32")("offers behind an @ each skill that the OpenCode 2 of a pane finds in its folders and can read, and none that it cannot, by the name that its own list has for it, whatever moved those and whatever the server was given (#1489, #1441, #8942)", async () => {
  // which version there is, it asks once
  const { commands, hasRow } = await import("./commands.ts?second" as string) as typeof import("./commands.ts");
  let made = 0;
  await fc.assert(fc.asyncProperty(skills, fc.subarray(NAMES), fc.subarray(NAMES), fc.constantFrom(...VERSIONS), fc.boolean(), async (skills, given, server, version, isOld) => {
    const home = join(root, `home${made++}`), shop = join(home, "work/shop"), PATH = `${bin(version)}:${others}`, told = (names: readonly string[]): Record<string, string> => ({ HOME: home, ...Object.fromEntries(names.map((name) => [name, name === CONFIG ? join(home, "moved") : name === XDG ? join(home, "elsewhere") : "1"])) });
    mkdirSync(join(shop, ".git"), { recursive: true });
    put(join(shop, "opencode.json"), JSON.stringify({ skills: isOld ? { paths: ["./more", "~/mine"], urls: ["https://example.com/skills"] } : ["./more", "~/mine", "https://example.com/skills"], command: { "zz-command": { description: "Written here" } } }));
    for (const { name, at, shape, head } of skills) put(join(home, at, SHAPES[shape]!.file(name)), HEADS[head]!.top);
    // where somebody keeps packages beside their skills
    mkdirSync(join(home, ".claude/skills"), { recursive: true });
    symlinkSync(join(root, "packages"), join(home, ".claude/skills/node_modules"));
    const menu = async (given: readonly string[], processes: Parameters<typeof commands>[1] = []): Promise<Command[]> => { ours.give({ PATH, ...told(given) }); return await commands(shop, processes); };
    // elsewhere nobody sees for certain what a program was given, and the server's own count
    const all = process.platform !== "linux" ? await menu(given) : await beside(told(given), async (pid) => await menu(server, [{ pid, argv: ["opencode"] }]));
    // whoever runs this has skills over this folder perhaps
    const offered = all.filter(({ name }) => name.startsWith("zz-") && name !== "zz-command"), was = (name: string): boolean => given.includes(name);
    // its list closes at a blank, and begins anew at an @
    const found = skills.filter(({ name, at, shape, head }) => { const { since } = HEADS[head]!; return PLACES[at]!(was) && SHAPES[shape]!.isOne && since !== null && Bun.semver.order(version, since) >= 0 && !/[\s@]/.test(name); });
    expect(offered).toEqual(found.map(({ name, head }) => ({ name, about: HEADS[head]!.about ?? "", sign: "@" as const, inside: true as const })).sort((a, b) => a.name.localeCompare(b.name)));
    // and none of them is a command: of `/zz-effect` nobody here knows
    ours.give({ PATH, ...told(given) });
    expect(await Promise.all(found.map(async ({ name }) => await hasRow(name, { folder: shop, processes: [] }, false)))).toEqual(found.map(() => null));
  }), { numRuns: 60, examples: [
    [[{ name: "zz-effect", at: ".claude/skills", shape: "a folder", head: "another name" }, { name: "zz-3d", at: "work/.opencode/skills", shape: "a file", head: "no head" }], [], [], "2.7.0", false],
    [[{ name: "zz-below", at: ".claude/skills", shape: "a folder in others", head: "no head" }], [], [], "2.7.0", false],
    [everywhere, [], [], "2.7.0", true], [everywhere, [XDG], [], "2.0.32", false], [everywhere, [], [XDG], "2.7.0", false], [everywhere, [CONFIG, XDG], [], "2.7.0", false], [everywhere, [PROJECT, CLAUDE, CONFIG], [XDG, ITS], "2.7.0", false],
    ...VERSIONS.map((version): [typeof headed, string[], string[], string, boolean] => [headed, [], [], version, false]),
  ] });
}, 30_000);
