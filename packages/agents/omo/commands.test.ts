import { expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { itself } from "../homes.fixture.ts";
import { commands } from "./commands.ts";

/** A home with OmO in it both ways it is installed, and a project two folders deep. */
async function withHome(walk: (at: { root: string; home: string; folder: string; write: (file: string, text: string) => void; offered: (argv: string[], pid?: number, at?: string) => Promise<string[]> }) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omo-commands-"))), home = join(root, "home"), folder = join(home, "shop", "apps", "web"), before = { ...process.env };
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const skill = (at: string, about = "Comes with it"): void => write(`${at}/SKILL.md`, `---\ndescription: ${about}\n---\n`);
  mkdirSync(folder, { recursive: true });
  write("new/5.1.195/omo", "");
  write("lib/omo-ai/bin/cli.js", "");
  for (const name of ["git", "github", "frontend"]) { skill(`new/5.1.195/plugin/skills/${name}`); skill(`lib/omo-ai/plugin/skills/${name}`); }
  skill("home/.omo/agent/skills/mine", "Mine");
  skill("home/.omo/agent/skills/git", "My own way");
  delete process.env["PI_CODING_AGENT_DIR"];
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  // no process has such a number
  const offered = async (argv: string[], pid = 2 ** 30, at = folder): Promise<string[]> => (await commands(at, [{ pid, argv }])).filter(({ about }) => /^(?:Comes with it|Mine|My own way)$/.test(about)).map(({ name, about }) => about === "My own way" ? `${name} (mine)` : name);
  try { await walk({ root, home, folder, write, offered }); } finally {
    for (const name of ["PI_CODING_AGENT_DIR", "HOME", "USERPROFILE", "PATH"]) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(root, { recursive: true });
  }
}
const ALL = ["skill:frontend", "skill:git (mine)", "skill:github", "skill:mine"], OWN = ["skill:git (mine)", "skill:mine"];

it("offers the skills that come with it, however it was installed, and the person's own before those", () => withHome(async ({ root, write, offered }) => {
  expect(await offered([join(root, "new/5.1.195/omo"), "--resume"])).toEqual(ALL);
  expect(await offered(["node", join(root, "lib/omo-ai/bin/cli.js")])).toEqual(ALL);
  expect(await offered(["bun", "--extension", join(root, "lib/omo-ai/plugin")])).toEqual(ALL);
  mkdirSync(join(root, "bin"));
  symlinkSync(join(root, "lib/omo-ai/bin/cli.js"), join(root, "bin/omo"));
  expect(await offered(["node", join(root, "bin/omo")])).toEqual(ALL);
  // where the person has none, a project that is called like it is not taken for it
  write("omo-shop/README.md", ""); write("plugin/skills/stranger/SKILL.md", "---\ndescription: Comes with it\n---\n");
  expect(await offered(["omo"], undefined, join(root, "omo-shop"))).toEqual(OWN);
  // begun by its name alone it is the one that the person has
  chmodSync(join(root, "lib/omo-ai/bin/cli.js"), 0o755);
  process.env["PATH"] = `${join(root, "bin")}${delimiter}${process.env["PATH"]}`;
  expect(await offered(["omo"])).toEqual(ALL);
  expect(await offered(["pi"])).toEqual(OWN);
}));

it("leaves out those that the person, a project above the folder or the profile turned off, and none of the person's own", () => withHome(async ({ root, home, write, offered }) => {
  const program = join(root, "new/5.1.195/omo"), off = async (file: string, settings: object, pid?: number): Promise<string[]> => { write(file, `// by hand\n${JSON.stringify(settings)}`); const left = await offered([program], pid); rmSync(join(root, file)); return ALL.filter((name) => !left.includes(name)); };
  expect(await off("home/.omo/omo.jsonc", { disabled_skills: ["github", "git", "mine"] })).toEqual(["skill:github"]);
  expect(await off("home/.omo/omo.json", { "[native]": { disabled_skills: ["github"] }, "[senpi]": { disabled_skills: ["frontend"] } })).toEqual(["skill:frontend", "skill:github"]);
  expect(await off("home/shop/.omo/omo.json", { disabled_skills: ["frontend"] })).toEqual(["skill:frontend"]);
  // a link that leads nowhere is no settings
  symlinkSync(join(root, "gone.jsonc"), join(home, ".omo", "omo.jsonc"));
  expect(await off("home/.omo/omo.json", { disabled_skills: ["github"] })).toEqual(["skill:github"]);
  rmSync(join(home, ".omo", "omo.jsonc"));
  const profile = { profiles: { work: { disabled_skills: ["github"] } } };
  expect(await off("home/.omo/omo.json", profile)).toEqual([]);
  if (process.platform === "linux") {
    const runs = Bun.spawn(["sleep", "60"], { env: { PATH: process.env["PATH"], OMO_PROFILE: "work" } });
    try { expect(await off("home/.omo/omo.json", profile, itself(runs).pid)).toEqual(["skill:github"]); } finally { runs.kill(); await runs.exited; }
  }
  // a project may not lead it elsewhere
  write("elsewhere/omo.json", JSON.stringify({ disabled_skills: ["github"] }));
  rmSync(join(home, "shop", ".omo"), { recursive: true });
  symlinkSync(join(root, "elsewhere"), join(home, "shop", ".omo"));
  expect(await offered([program])).toEqual(ALL);
  // nor does what lies above the person's folder count, also where a link led into that
  write(".omo/omo.json", JSON.stringify({ disabled_skills: ["github"] }));
  symlinkSync(home, join(root, "way-in"));
  expect(await offered([program], undefined, join(root, "way-in", "shop", "apps", "web"))).toEqual(ALL);
}));

it.skipIf(process.platform === "win32")("waits for no file that never answers", () => withHome(async ({ root, home, offered }) => {
  mkdirSync(join(home, "shop", ".omo")); mkdirSync(join(root, "new/5.1.195/plugin/skills/stuck"));
  for (const pipe of [join(home, ".omo", "omo.jsonc"), join(home, "shop", ".omo", "omo.json"), join(root, "new/5.1.195/plugin/skills/stuck/SKILL.md")]) expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
  expect(await offered([join(root, "new/5.1.195/omo")])).toEqual(ALL);
}), 5_000);
