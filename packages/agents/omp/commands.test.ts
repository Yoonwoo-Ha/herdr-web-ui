import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

const NAMES = ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "CLAUDE_CONFIG_DIR", "OMP_PROFILE", "PI_PROFILE", "PI_CONFIG_DIR"], AGENT = ".omp/agent", WEB = "shop/apps/web";
/** A home and a project two folders deep; `offered`: what was written there, by the name it is called with. */
async function withHome(walk: (at: { home: string; put: (file: string, text: string) => void; skill: (at: string, about?: string, more?: string) => void; settings: (text: string, of?: string) => void; offered: (env?: Record<string, string>) => Promise<string[]> }) => Promise<void>): Promise<void> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "omp-commands-"))), before = { ...process.env };
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); };
  const surroundings = (env: Record<string, string>): void => { for (const name of NAMES) delete process.env[name]; Object.assign(process.env, { HOME: home, USERPROFILE: home }, env); };
  mkdirSync(join(home, "shop/.git"), { recursive: true }); mkdirSync(join(home, WEB), { recursive: true });
  try {
    await walk({ home, put, skill: (at, about = "Written here", more = "") => put(`${at}/SKILL.md`, `---\ndescription: ${about}\n${more}---\nDo it.\n`), settings: (text, of = AGENT) => put(`${of}/config.yml`, text),
      offered: async (env = {}) => { surroundings(env); return (await commands(join(home, WEB))).filter(({ about }) => /^Written/.test(about)).map(({ name }) => name).sort(); } });
  } finally {
    for (const name of NAMES) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(home, { recursive: true });
  }
}
const skills = (...names: string[]): string[] => names.map((name) => `skill:${name}`).sort();

it("offers nothing that the settings turn off", () => withHome(async ({ put, skill, settings, offered }) => {
  for (const at of [`${AGENT}/skills/own`, `${AGENT}/skills/old-one`, ".claude/skills/of-claude", ".codex/skills/of-codex", ".agents/skills/shared", `${WEB}/.omp/skills/near`]) skill(at);
  skill(`${AGENT}/skills/resting`, undefined, "enabled: false\n");
  put(".claude/commands/say.md", "---\ndescription: Written here\n---\n");
  const all = [...skills("own", "old-one", "of-claude", "of-codex", "shared", "near"), "say"].sort(), without = (...names: string[]): string[] => all.filter((one) => !names.includes(one.replace("skill:", "")));
  expect(await offered()).toEqual(all);
  for (const [text, left] of [
    ["skills: {ignoredSkills: ['old-*']}", without("old-one")], ["disabledExtensions: ['skill:own']", without("own")], ["skills: {includeSkills: ['of-*']}", [...skills("of-claude", "of-codex"), "say"].sort()],
    ["skills: {enabled: false}", ["say"]], ["skills: {enableSkillCommands: false}", ["say"]], ["skills: {enableClaudeUser: false, enablePiUser: false}", without("of-claude", "own", "old-one")],
    ["disabledProviders: [claude]", without("of-claude", "say")], ["commands: {enableClaudeUser: false}", without("say")], ["skills: {enableClaudeUser: false}\nenabledProviders: [claude]", all], ["skills: [broken", all],
  ] as const) { settings(text); expect([text, await offered()]).toEqual([text, [...left]]); }
  // those of the project go before the person's
  settings("disabledProviders: [claude]"); settings("disabledProviders: []", `${WEB}/.omp`);
  expect(await offered()).toEqual(all);
}));

it("looks in the folders of the profile it runs with, in those it was moved to, and in those that somebody names", () => withHome(async ({ home, skill, settings, offered }) => {
  for (const at of [`${AGENT}/skills/usual`, ".omp/profiles/work/agent/skills/at-work", "moved/skills/moved", "more/added", "claude/skills/of-claude"]) skill(at);
  expect(await offered()).toEqual(skills("usual"));
  expect(await offered({ OMP_PROFILE: "work" })).toEqual(skills("at-work"));
  expect(await offered({ OMP_PROFILE: "../../elsewhere" })).toEqual(skills("usual"));
  // of its own folder omp takes the name as it stands
  expect(await offered({ PI_CODING_AGENT_DIR: join(home, "moved"), CLAUDE_CONFIG_DIR: "~/claude" })).toEqual(skills("moved", "of-claude"));
  settings("skills: {customDirectories: ['~/more']}");
  expect(await offered()).toEqual(skills("added", "usual"));
  settings("profile: work");
  expect(await offered()).toEqual(skills("at-work"));
}));

it("tells two skills of one name apart, and offers one that lies there twice once", () => withHome(async ({ home, skill, offered }) => {
  skill(`${WEB}/.omp/skills/ship`); skill(`${AGENT}/skills/ship`); skill(".claude/skills/ship", "Written otherwise"); skill(`${AGENT}/managed-skills/ship`, "Written by itself"); skill(`${AGENT}/managed-skills/learned`);
  mkdirSync(join(home, ".agents")); symlinkSync(join(home, ".claude/skills"), join(home, ".agents/skills"), "junction");
  expect(await offered()).toEqual(skills("claude/ship", "learned", "ship"));
}));

it("offers the skills and commands of the plugins that are on, by the folders these name, and none from outside of one", () => withHome(async ({ home, put, skill, settings, offered }) => {
  const command = "---\ndescription: Written here\n---\n", installed = (plugins: object): void => put(".claude/plugins/installed_plugins.json", JSON.stringify({ plugins }));
  settings("extensions: ['~/ext', '~/strict']");
  skill("ext/skills/of-ext"); put("ext/commands/run-ext.md", command);
  put("strict/plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "strict" }));
  skill("strict/skills/fits", undefined, "name: fits\n"); skill("strict/skills/odd", undefined, "name: odd\nextra: 1\n"); skill("outside/slips", undefined, "name: slips\n"); symlinkSync(join(home, "outside/slips"), join(home, "strict/skills/slips"), "junction");
  skill("cache/hud/skills/bought"); put("cache/hud/tools/check.md", command); put("outside/stray.md", command); put("cache/hud/.claude-plugin/plugin.json", JSON.stringify({ commands: ["./tools", "../../outside"] })); skill("cache/off/skills/turned-off");
  skill("strict/skills/heavy", undefined, "name: heavy\nmetadata:\n  size: 3\n");
  // two for any program: the one that was bought goes before
  skill("strict/skills/both", undefined, "name: both\n"); put("cache/any/plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "any" })); skill("cache/any/skills/both", "Written for any", "name: both\n");
  // of a project it is there in that project alone
  for (const of of ["here", "elsewhere"]) skill(`cache/${of}/skills/of-${of}`);
  installed({ "any@shop": [{ installPath: join(home, "cache/any") }], "here@shop": [{ installPath: join(home, "cache/here"), scope: "project", projectPath: join(home, "shop") }], "elsewhere@shop": [{ installPath: join(home, "cache/elsewhere"), scope: "project", projectPath: join(home, "other") }], "hud@shop": [{ installPath: join(home, "cache/hud") }, null], "off@shop": [{ installPath: join(home, "cache/off"), enabled: false }], odd: 1 });
  put(".omp/plugins/omp-plugins.lock.json", JSON.stringify({ plugins: { on: {}, off: { enabled: false } } }));
  for (const name of ["on", "off"]) { put(`.omp/plugins/node_modules/${name}/package.json`, JSON.stringify({ omp: {} })); skill(`.omp/plugins/node_modules/${name}/skills/pack-${name}`); }
  expect(await offered()).toEqual([...skills("both", "bought", "fits", "of-ext", "of-here", "pack-on", "strict/both"), "hud:check", "run-ext"].sort());
  put(".claude/settings.json", JSON.stringify({ enabledPlugins: { "hud@shop": false } }));
  expect(await offered()).toEqual([...skills("both", "fits", "of-ext", "of-here", "pack-on", "strict/both"), "run-ext"].sort());
}));

it("offers command files and prompts, but none that Git leaves alone or that is called like what omp does itself", () => withHome(async ({ home, put, offered }) => {
  put("outside/stray.md", "---\ndescription: Written here\n---\n"); mkdirSync(join(home, ".claude/commands"), { recursive: true }); symlinkSync(join(home, "outside"), join(home, ".claude/commands/out"), "junction");
  for (const file of [`${WEB}/.omp/commands/deploy.md`, `${WEB}/.omp/commands/mine.md`, `${WEB}/.omp/commands/kept.md`, ".claude/commands/team/check.md", `${AGENT}/prompts/model.md`, `${AGENT}/prompts/q.md`, `${AGENT}/prompts/deep/ask.md`, `${WEB}/.github/prompts/from-github.prompt.md`, `${WEB}/.github/prompts/note.md`]) put(file, "---\ndescription: Written here\n---\n");
  put(".codex/prompts/file.md", "---\nname: renamed\ndescription: Written: with a colon [in] it\n---\n");
  put("shop/.gitignore", "# mine\nmine.md\n/kept.md\n");
  expect(await offered()).toEqual(["ask", "check", "deploy", "from-github", "kept", "renamed", "team:check"]);
  // a folder below has rules of its own, for what is in it and not for one whose name begins alike
  for (const file of ["team/skip.md", "team-two/skip.md"]) put(`.claude/commands/${file}`, "---\ndescription: Written here\n---\n");
  put(".claude/commands/team/.gitignore", "skip.md\n");
  expect(await offered()).toEqual(["ask", "check", "deploy", "from-github", "kept", "renamed", "skip", "team-two:skip", "team:check"]);
  rmSync(join(home, ".claude/commands/team-two"), { recursive: true });
  put("shop/.gitignore", "apps/web/.omp/\n");
  expect(await offered()).toEqual(["ask", "check", "from-github", "renamed", "team:check"]);
}));

it.skipIf(process.platform === "win32")("waits for no file that never answers", () => withHome(async ({ home, skill, offered }) => {
  skill(`${AGENT}/skills/own`); for (const at of [`${WEB}/.omp/commands`, ".claude/plugins", `${AGENT}/skills/stuck`]) mkdirSync(join(home, at), { recursive: true });
  for (const pipe of [`${AGENT}/config.yml`, `${WEB}/.omp/commands/stuck.md`, ".claude/plugins/installed_plugins.json", `${AGENT}/skills/stuck/SKILL.md`, "shop/.gitignore"]) expect(Bun.spawnSync(["mkfifo", join(home, pipe)]).exitCode).toBe(0);
  expect(await offered()).toEqual(skills("own"));
}), 5_000);
