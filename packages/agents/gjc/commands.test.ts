import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

const names = ["HOME", "USERPROFILE", "GJC_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR", "GJC_CONFIG_DIR", "PI_CONFIG_DIR"], before = names.map((name) => [name, process.env[name]] as const);
let home: string, inner: string;
const put = (path: string, text: string): void => { mkdirSync(dirname(join(home, path)), { recursive: true }); writeFileSync(join(home, path), text); };
const skill = (folder: string, name: string): void => put(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: Does ${name}\n---\nGo.\n`);
beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "gjc-")));
  for (const name of names) delete process.env[name];
  process.env["HOME"] = process.env["USERPROFILE"] = home;
  inner = join(home, "shop", "till");
  mkdirSync(join(home, "shop", ".git"), { recursive: true });
  skill("shop/.gjc/skills", "sell");
  skill("shop/till/.gjc/skills", "count");
  skill(".gjc/agent/skills", "bake");
  skill(".gjc/skills", "sweep");
  // gjc looks for these only where somebody has other programs' taken in
  skill(".agents/skills", "other");
  put("shop/.gjc/commands/above.md", "Not from here\n");
  put("shop/till/.gjc/commands/sum.md", "---\ndescription: Adds up\n---\nAdd\n");
  put(".gjc/agent/commands/git/commit.md", "---\ndescription: Commits\n---\nCommit\n");
});
afterAll(() => {
  for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(home, { recursive: true });
});
const found = async (settings: string): Promise<string[]> => { put(".gjc/agent/config.yml", settings); return (await commands(inner)).map(({ name }) => name).filter((name) => /^(?:skill:|git:|sum$|above$)/.test(name)); };
const FLOWS = ["skill:autoresearch", "skill:deep-interview", "skill:ralplan", "skill:ultragoal"];

it("offers the commands of the folder and the person's, and the skills up to the repository's", async () => {
  expect(await found("")).toEqual(["git:commit", "skill:autoresearch", "skill:bake", "skill:count", "skill:deep-interview", "skill:ralplan", "skill:sell", "skill:sweep", "skill:ultragoal", "sum"]);
});

it("keeps the skills that gjc brings along where the settings take out the others, and none where they have no commands", async () => {
  expect(await found("skills:\n  enabled: false\n")).toEqual(["git:commit", ...FLOWS, "sum"]);
  expect(await found("skills:\n  ignoredSkills: ['s*', 'ultra*']\n")).toEqual(["git:commit", "skill:autoresearch", "skill:bake", "skill:count", "skill:deep-interview", "skill:ralplan", "skill:ultragoal", "sum"]);
  expect(await found("skills:\n  enableSkillCommands: false\n")).toEqual(["git:commit", "sum"]);
});
