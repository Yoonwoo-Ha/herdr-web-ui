import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

it("lists its own commands, and with a dollar sign the skills that are on", async () => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), before = process.env["CODEX_HOME"];
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const top = (name: string): string => `---\nname: ${name}\ndescription: About ${name}\n---\nDo it.\n`;
  write("home/config.toml", `[plugins."web@market"]\nenabled = true\n[plugins."off@market"]\nenabled = false\n[[skills.config]]\npath = ${JSON.stringify(join(root, "home/skills/hidden/SKILL.md"))}\nenabled = false\n`);
  write("home/skills/hidden/SKILL.md", top("hidden"));
  write("home/skills/team/deploy/SKILL.md", top("ship-it"));
  write("home/plugins/cache/market/web/1.0/skills/open/SKILL.md", top("open"));
  write("home/plugins/cache/market/off/1.0/skills/shut/SKILL.md", top("shut"));
  write("shop/.git/HEAD", "");
  write("shop/.agents/skills/price/SKILL.md", top("price"));
  // of a set linked in from its own repository, below another skill, and one that is a link itself
  write("sets/.codex-plugin/plugin.json", `{ "name": "sets" }`);
  write("sets/skills/plan/SKILL.md", top("plan-it"));
  symlinkSync(join(root, "sets/skills"), join(root, "shop/.agents/skills/linked"), "junction");
  write("shop/.agents/skills/price/tax/SKILL.md", top("tax"));
  write("shop/.agents/skills/alias/README.md", "");
  if (process.platform !== "win32") symlinkSync(join(root, "sets/skills/plan/SKILL.md"), join(root, "shop/.agents/skills/alias/SKILL.md"));
  process.env["CODEX_HOME"] = join(root, "home");
  try {
    const all = await commands(join(root, "shop", "src"), []), skill = (name: string, own = name) => ({ name, about: `About ${own}`, sign: "$", inside: true });
    expect(all.filter(({ name }) => /hidden|ship-it|deploy|open$|shut|price|plan-it|tax/.test(name))).toEqual([skill("price"), skill("sets:plan-it", "plan-it"), skill("ship-it"), skill("tax"), skill("web:open", "open")] as never);
    expect(all).toContainEqual({ name: "compact", about: expect.any(String) });
  } finally {
    if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
    rmSync(root, { recursive: true });
  }
});
