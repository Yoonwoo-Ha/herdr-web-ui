import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

/** A home and a project in it; `offered` are those that were written, by the name they are called with. */
async function withHome(walk: (at: { home: string; put: (file: string, text: string) => void; trust: (how?: string) => void; command: (at: string) => void; skill: (at: string) => void; offered: (...argv: string[]) => Promise<string[]> }) => Promise<void>): Promise<void> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gemini-commands-"))), names = ["HOME", "USERPROFILE", "GEMINI_CLI_HOME"], before = { ...process.env };
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); };
  mkdirSync(join(home, "shop/web"), { recursive: true });
  delete process.env["GEMINI_CLI_HOME"];
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  try {
    await walk({ home, put, trust: (how = "TRUST_FOLDER") => put(".gemini/trustedFolders.json", JSON.stringify({ [join(home, "shop")]: how })),
      command: (at) => put(`${at}.toml`, 'description = "Written here"\nprompt = "Do it"\n'), skill: (at) => put(`${at}/SKILL.md`, `---\nname: ${at.split("/").at(-1)}\ndescription: Written here\n---\n`),
      // no process has such a number
      offered: async (...argv) => (await commands(join(home, "shop"), [{ pid: 2 ** 30, argv: ["gemini", ...argv] }])).filter(({ about }) => about === "Written here").map(({ name }) => name).sort() });
  } finally {
    for (const name of names) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(home, { recursive: true });
  }
}

it("offers the command files of the person and, once the folder is trusted, those of the project", () => withHome(async ({ home, put, trust, command, offered }) => {
  command(".gemini/commands/git/commit"); command(".gemini/commands/weigh it"); command("shop/.gemini/commands/ship");
  put(".gemini/commands/broken.toml", "prompt = "); put(".gemini/commands/empty.toml", 'description = "Written here"\n'); put(".gemini/commands/note.md", "Written here");
  expect(await offered()).toEqual(["git:commit", "weigh_it"]);
  // once, for the one that was started so
  expect(await offered("--skip-trust")).toEqual(["git:commit", "ship", "weigh_it"]);
  trust();
  expect(await offered()).toEqual(["git:commit", "ship", "weigh_it"]);
  trust("DO_NOT_TRUST");
  expect(await offered()).toEqual(["git:commit", "weigh_it"]);
  // the nearest rule counts, and one for the parent is one for all in it
  put(".gemini/trustedFolders.json", JSON.stringify({ [home]: "DO_NOT_TRUST", [join(home, "shop/web")]: "TRUST_PARENT" }));
  expect(await offered()).toEqual(["git:commit", "ship", "weigh_it"]);
}));

it("tells two of one name apart by where they are from, and from what Gemini does itself by that name", () => withHome(async ({ trust, command, skill, offered }) => {
  trust();
  for (const at of [".gemini/commands/ship", "shop/.gemini/commands/ship", ".gemini/commands/chat", "shop/.gemini/commands/vim"]) command(at);
  // the skill of the project stands for that of the person
  skill(".gemini/skills/mend"); skill("shop/.gemini/skills/mend"); skill(".agents/skills/sail");
  expect(await offered()).toEqual(["mend", "sail", "user.chat", "user.ship", "workspace.ship", "workspace.vim"]);
}));

it("offers what an extension brings, its commands by its name only beside another one of theirs, but not where it is switched off or for a folder that nobody trusts", () => withHome(async ({ home, put, trust, command, skill, offered }) => {
  put(".gemini/extensions/tool/gemini-extension.json", '{"name":"tool"}'); command(".gemini/extensions/tool/commands/deploy"); skill(".gemini/extensions/tool/skills/mend");
  trust();
  expect(await offered()).toEqual(["deploy", "tool:mend"]);
  put(".gemini/extensions/extension-enablement.json", JSON.stringify({ tool: { overrides: [`!${home}/*`] } }));
  expect(await offered()).toEqual([]);
  put(".gemini/extensions/extension-enablement.json", JSON.stringify({ tool: { overrides: [`!${home}/*`, `${home}/shop/`] } }));
  expect(await offered()).toEqual(["deploy", "tool:mend"]);
  command(".gemini/commands/deploy");
  expect(await offered()).toEqual(["tool:deploy", "tool:mend", "user.deploy"]);
  // its commands need that trust, its skills do not
  trust("DO_NOT_TRUST");
  expect(await offered()).toEqual(["deploy", "tool:mend"]);
}));

it("offers no skill that the settings switch off", () => withHome(async ({ put, trust, skill, offered }) => {
  trust(); skill(".gemini/skills/mend"); skill(".gemini/skills/sail");
  put(".gemini/settings.json", '{ "skills": { "disabled": ["Mend"] } }');
  expect(await offered()).toEqual(["sail"]);
  put("shop/.gemini/settings.json", '{ "skills": { "enabled": false } }');
  expect(await offered()).toEqual([]);
}));

it("offers nothing twice, and always its own", () => withHome(async ({ command }) => {
  command(".gemini/commands/clear");
  const names = (await commands("/nowhere")).map(({ name }) => name);
  expect(names).toEqual([...new Set(names)]);
  expect(names).toContain("clear");
  expect(names).toContain("user.clear");
}));
