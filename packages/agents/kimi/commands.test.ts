import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "kimi-commands-"))), home = join(root, "kimi"), shop = join(root, "shop"), plugin = join(root, "plugin");
afterAll(() => { rmSync(root, { recursive: true, force: true }); });
const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const skill = (folder: string, name: string): void => { put(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}\n---\nDo it.\n`); };

/** Its home is read from the environment, which other tests share. */
const asked = async (code: string): Promise<unknown> => JSON.parse(await new Response(Bun.spawn([process.execPath, "-e", code], { cwd: import.meta.dir, env: { ...process.env, HOME: root, USERPROFILE: root, KIMI_CODE_HOME: home }, stderr: "inherit" }).stdout).text());

it("names its own commands, and the skills and commands that it would find", async () => {
  mkdirSync(join(shop, ".git"), { recursive: true });
  mkdirSync(join(shop, "src"));
  skill(join(shop, ".kimi-code", "skills"), "weigh");
  skill(join(shop, ".agents", "skills"), "pack");
  skill(join(shop, ".agents", "skills"), "burn");
  skill(join(home, "skills"), "greet");
  skill(join(root, ".agents", "skills"), "sail");
  skill(join(root, "more"), "row");
  skill(join(plugin, "skills"), "tide");
  put(join(plugin, "commands", "moon.md"), "---\ndescription: About the moon\n---\nLook up.\n");
  put(join(plugin, "kimi.plugin.json"), JSON.stringify({ name: "sea", skills: "./skills", commands: ["./commands", "../shop"] }));
  put(join(home, "plugins", "installed.json"), JSON.stringify({ plugins: [{ id: "sea", root: plugin, enabled: true }, { id: "land", root: plugin, enabled: false }] }));
  put(join(home, "config.toml"), 'extra_skill_dirs = ["~/more"]\n[[skills.config]]\nname = "burn"\nenabled = false\n');
  const names = await asked(`import { commands } from "./commands.ts"; console.log(JSON.stringify((await commands(${JSON.stringify(join(shop, "src"))})).map(({ name }) => name)))`) as string[];
  expect(names).toContain("compact");
  expect(names.filter((name) => name.includes(":")).sort()).toEqual(["sea:moon", "skill:greet", "skill:pack", "skill:row", "skill:sail", "skill:sea:tide", "skill:weigh"]);
});
