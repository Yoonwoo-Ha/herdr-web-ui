import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

/** A home and a project two folders deep; `offered` are the skills that were written, by the name they are called with. */
async function withHome(walk: (at: { home: string; put: (file: string, text: string) => void; skill: (at: string) => void; offered: (pid?: number) => Promise<string[]> }) => Promise<void>): Promise<void> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "grok-commands-"))), before = { ...process.env }, names = ["HOME", "USERPROFILE", "GROK_HOME"];
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); };
  mkdirSync(join(home, "shop/.git"), { recursive: true }); mkdirSync(join(home, "shop/apps/web"), { recursive: true });
  delete process.env["GROK_HOME"];
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  try {
    await walk({ home, put, skill: (at) => put(`${at}/SKILL.md`, "---\ndescription: Written here\n---\n"),
      // no process has such a number
      offered: async (pid = 2 ** 30) => (await commands(join(home, "shop/apps/web"), [{ pid, argv: ["grok"] }])).filter(({ about }) => about === "Written here").map(({ name }) => name).sort() });
  } finally {
    for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(home, { recursive: true });
  }
}

it("offers no skill that somebody has it ignore, and those of the folders its settings name", () => withHome(async ({ home, put, skill, offered }) => {
  for (const at of [".grok/skills/shown", ".grok/skills/hidden", ".claude/skills/left/deep", "more/listed", "single", "outside/one"]) skill(at);
  put("notes/by-hand.md", "---\nname: noted\ndescription: Written here\n---\n"); put("notes/other.md", "---\nname: other\ndescription: Written here\n---\n");
  for (const kind of ["grok", "claude", "cursor"]) put(`.${kind}/commands/of-${kind}.md`, "---\ndescription: Written here\n---\n");
  expect(await offered()).toEqual(["deep", "hidden", "of-claude", "of-grok", "shown"]);
  put(".grok/config.toml", `[skills]\npaths = [${[join(home, "more"), "~/single/SKILL.md", "~/notes/by-hand.md", "outside", 3].map((one) => JSON.stringify(one)).join(", ")}]\nignore = [${JSON.stringify(join(home, ".grok", "skills", "hidden"))}, "~/.claude/skills/left"]\n`);
  expect(await offered()).toEqual(["listed", "noted", "of-claude", "of-grok", "shown", "single"]);
}));

it("offers the skills of plugins by the plugin they are of", () => withHome(async ({ home, put, skill, offered }) => {
  for (const at of [".grok/plugins/tool/skills/mend", "shop/.grok/plugins/near/skills/mend", "cache/hud/1/skills/setup"]) skill(at);
  put(".claude/plugins/installed_plugins.json", JSON.stringify({ plugins: { "hud@market": [{ installPath: join(home, "cache/hud/1") }, null, {}], odd: 1 } }));
  expect(await offered()).toEqual(["hud:setup", "near:mend", "tool:mend"]);
}));

it("tells skills of one name apart by where they are from, and from what Grok does itself by that name", () => withHome(async ({ skill, offered }) => {
  for (const at of [".grok/skills/ship", "shop/.grok/skills/ship", "shop/apps/web/.agents/skills/ship", ".grok/skills/docs", ".grok/bundled/skills/alone", ".grok/bundled/skills/ship"]) skill(at);
  expect(await offered()).toEqual(["alone", "local:ship", "repo:ship", "user:docs", "user:ship"]);
}));

it.skipIf(process.platform !== "linux")("leaves the folders of others alone where it was started so", () => withHome(async ({ skill, offered }) => {
  for (const at of [".grok/skills/own", ".claude/skills/of-claude", ".cursor/skills/of-cursor"]) skill(at);
  const runs = Bun.spawn(["sleep", "60"], { env: { PATH: process.env["PATH"], HOME: process.env["HOME"], GROK_CLAUDE_SKILLS_ENABLED: "false" } });
  try { expect(await offered(runs.pid)).toEqual(["of-cursor", "own"]); } finally { runs.kill(); await runs.exited; }
}));

it.skipIf(process.platform === "win32")("waits for no file that never answers", () => withHome(async ({ home, skill, offered }) => {
  skill(".grok/skills/shown"); mkdirSync(join(home, ".grok/plugins/stuck/skills/one"), { recursive: true }); mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  for (const pipe of [".grok/config.toml", ".claude/plugins/installed_plugins.json", ".grok/plugins/stuck/skills/one/SKILL.md"]) expect(Bun.spawnSync(["mkfifo", join(home, pipe)]).exitCode).toBe(0);
  expect(await offered()).toEqual(["shown"]);
}), 5_000);
