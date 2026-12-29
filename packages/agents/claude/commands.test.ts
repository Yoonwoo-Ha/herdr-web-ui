import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

it("lists the skills and command files of the person, the project and the plugins that are on, beside its own", async () => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), before = process.env["CLAUDE_CONFIG_DIR"];
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const top = (about: string, more = ""): string => `---\ndescription: ${about}\n${more}---\nDo it.\n`;
  write("home/settings.json", JSON.stringify({ enabledPlugins: { "hud@market": true, "off@market": false }, skillOverrides: { hidden: "off" } }));
  write("home/plugins/installed_plugins.json", JSON.stringify({ plugins: { "hud@market": [{ installPath: join(root, "hud") }], "off@market": [{ installPath: join(root, "hud") }] } }));
  write("hud/commands/setup.md", top("Set it up"));
  write("home/skills/deploy/SKILL.md", top("Mine"));
  write("home/skills/hidden/SKILL.md", top("Hidden"));
  write("shop/.git/HEAD", "");
  write("shop/.claude/settings.local.json", JSON.stringify({ skillOverrides: { "not-here": "off" } }));
  write("shop/.claude/skills/not-here/SKILL.md", top("Turned off for this project"));
  write("shop/.claude/skills/deploy/SKILL.md", top("The shop's"));
  write("shop/.claude/skills/house-rules/SKILL.md", top("Not for people", "user-invocable: false\n"));
  write("shop/.claude/commands/git/commit.md", "No top, but a name");
  write(".claude/commands/above.md", top("Above the repository"));
  process.env["CLAUDE_CONFIG_DIR"] = join(root, "home");
  try {
    const all = await commands(join(root, "shop"), []);
    expect(all.filter(({ name }) => ["deploy", "hidden", "not-here", "house-rules", "git:commit", "above", "hud:setup", "off:setup"].includes(name))).toEqual([
      { name: "deploy", about: "Mine", inside: true }, { name: "git:commit", about: "", inside: true }, { name: "hud:setup", about: "Set it up", inside: true },
    ]);
    expect(all).toContainEqual({ name: "compact", about: expect.any(String) });
  } finally {
    if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before;
    rmSync(root, { recursive: true });
  }
});
