import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

const kept = { HOME: process.env["HOME"], USERPROFILE: process.env["USERPROFILE"], XDG_CONFIG_HOME: process.env["XDG_CONFIG_HOME"] };
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "devin-commands-"));
  mkdirSync(join(root, "shop", ".git"), { recursive: true });
  mkdirSync(join(root, "shop", "door"));
  Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), XDG_CONFIG_HOME: join(root, "home", ".config") });
});
afterEach(() => {
  for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(root, { recursive: true });
});
const put = (path: string, text = "---\nname: other\ndescription: Tidies\n---\nbody\n"): void => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const skill = (path: string, more = ""): void => put(`${path}/SKILL.md`, `---\nname: ${path.split("/").at(-1)}\ndescription: Tidies\n${more}---\nbody\n`);
const names = async (): Promise<string[]> => { const none = new Set((await commands(join(root, "nowhere"))).map(({ name }) => name)); return (await commands(join(root, "shop", "door"))).map(({ name }) => name).filter((name) => !none.has(name)); };

it("lists the skills right in each folder it knows, up to the top of the project, as Devin 3000.18.13 did", async () => {
  for (const path of ["shop/.devin", "shop/.cognition", "shop/.agents", "shop/.codex", "shop/.github", "shop/.windsurf", "shop/.cursor", "shop/door/.devin"]) put(`${path}/skills/in-${path.replace(/[/.]+/g, "-")}/SKILL.md`);
  // only one of Claude's goes by the name in it
  put("shop/.claude/skills/folder/SKILL.md");
  put("shop/.devin/skills/group/deeper/SKILL.md");
  put("shop/.claude/commands/file.md");
  skill("shop/.devin/skills/model-only", "triggers: [model]\n");
  skill("shop/.devin/skills/not-called", "user-invocable: false\n");
  skill("shop/.devin/skills/called", "triggers: [user]\n");
  put("shop/.devin/skills/plain/SKILL.md", "No word about itself");
  expect(await names()).toEqual(["called", "in-shop-agents", "in-shop-codex", "in-shop-cognition", "in-shop-cursor", "in-shop-devin", "in-shop-door-devin", "in-shop-github", "in-shop-windsurf", "other", "plain"]);
});

it("puts whose it is before a name that several have, and leaves out what is turned off", async () => {
  for (const path of ["home/.agents/skills/both", "home/.claude/skills/both", "shop/.devin/skills/both", "home/.claude/skills/alone", "home/.agents/skills/linked", "home/.config/devin/skills/first", "home/.agents/skills/first", "home/.agents/skills/twice", "shop/.agents/skills/twice"]) skill(path);
  symlinkSync(join(root, "home/.agents/skills/linked"), join(root, "home/.claude/skills/linked"));
  const listed = async (): Promise<string[]> => (await commands(join(root, "shop"))).map(({ name }) => name).filter((name) => /both|alone|linked|first|twice/.test(name));
  expect(await listed()).toEqual(["agents:both", "alone", "claude:both", "devin:both", "first", "linked"]);
  put("shop/.devin/config.json", '{ "read_config_from": { "claude": false } }');
  expect(await listed()).toEqual(["agents:both", "devin:both", "first", "linked"]);
});
