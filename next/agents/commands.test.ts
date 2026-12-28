import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Command } from "./agent.ts";
import { files, json, skills } from "./commands.ts";
import { records as claudes } from "./claude/records.ts";
import { records as codexes } from "./codex/records.ts";
import { commands as grok } from "./grok/commands.ts";
import { commands as omo } from "./omo/commands.ts";
import { commands as omp } from "./omp/commands.ts";
import { commands as pi } from "./pi/commands.ts";
import { records as pis } from "./pi/records.ts";

it("reads what lies in a folder of skills, and is held up by nothing there", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "commands-"))), write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  try {
    write("skills/a/SKILL.md", "---\nname: ship\ndescription: Ships\n---\n");
    write("skills/team/b/SKILL.md", "---\ndescription: Deep\n---\n");
    write("skills/off/SKILL.md", "---\nname: off\ndescription: Off\n---\n");
    // no word about itself, a broken top, and only words
    write("skills/c/SKILL.md", "---\nname: c\n---\n");
    write("skills/d/SKILL.md", "---\nname: [\n---\n");
    write("skills/e/SKILL.md", "Hello");
    symlinkSync(join(root, "skills"), join(root, "skills/round"));
    symlinkSync(join(root, "skills/off"), join(root, "skills/again"));
    expect((await skills(join(root, "skills"), { deep: 3, named: true, off: new Set([join(root, "skills/off")]) })).map(({ name }) => name).sort()).toEqual(["b", "ship"]);
    expect((await skills(join(root, "skills"), { named: true, told: false })).map(({ name }) => name)).toContain("c");
    write("commands/git/commit.md", "Commit");
    // on a Mac the whole disk has /home, a network volume, and macOS asks whoever sits there whether that may be read
    symlinkSync(process.platform === "darwin" ? "/usr" : "/", join(root, "commands/all"));
    const from = performance.now();
    expect((await files(join(root, "commands"))).map(({ name }) => name)).toContain("git:commit");
    expect(performance.now() - from).toBeLessThan(5_000);
    if (process.platform !== "win32") {
      expect(Bun.spawnSync(["mkfifo", join(root, "settings.json")]).exitCode).toBe(0);
      expect(await json(join(root, "settings.json"))).toEqual({});
    }
    expect(await json(join(root, "none.json"))).toEqual({});
  } finally { rmSync(root, { recursive: true }); }
}, 10_000);

const about = "About it", own = (name: string): Command => ({ name, about }), inside = (name: string): Command => ({ ...own(name), inside: true });
// omp looks in the person's own folders as well: these are names that nobody has there
it.each([
  ["Pi", "PI_CODING_AGENT_DIR", "prompts", pi, [own("skill:ovis-probe"), own("write-up-of-ovis")]],
  ["OmO", "PI_CODING_AGENT_DIR", null, omo, [own("skill:ovis-probe")]],
  ["omp", "PI_CODING_AGENT_DIR", "commands", omp, [inside("skill:ovis-probe"), own("write-up-of-ovis")]],
  ["Grok", "GROK_HOME", "commands", grok, [own("ovis-probe"), own("write-up-of-ovis")]],
] as const)("calls a skill of %s and a file of commands as that program does, and none with a dollar sign", async (_, key, written, commands, expected) => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), before = process.env[key], top = (name: string): string => `---\nname: ${name}\ndescription: ${about}\n---\nDo it.\n`;
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  write("home/skills/ovis-probe/SKILL.md", top("ovis-probe"));
  if (written) write(`home/${written}/write-up-of-ovis.md`, top("write-up-of-ovis"));
  write("shop/.git/HEAD", "");
  process.env[key] = join(root, "home");
  try {
    const all: Command[] = await commands(join(root, "shop"));
    expect(all.filter(({ about: said }) => said === about)).toEqual([...expected]);
    expect(all.filter(({ sign }) => sign !== undefined)).toEqual([]);
  } finally {
    if (before === undefined) delete process.env[key]; else process.env[key] = before;
    rmSync(root, { recursive: true });
  }
});

it("keeps what a skill tells its agent alone out of the chat", async () => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), at = "2026-12-28T00:00:00.000Z", secret = "Only the agent reads this", input = (text: string) => ({ timestamp: at, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  const lines = {
    claude: [{ type: "user", uuid: "1", timestamp: at, message: { role: "user", content: "tidy up" } }, { type: "user", uuid: "2", timestamp: at, isMeta: true, message: { role: "user", content: [{ type: "text", text: secret }] } }],
    codex: [input("tidy up"), input(`<skill>\n<name>tidy</name>\n${secret}\n</skill>`)],
    pi: [{ type: "message", id: "1", parentId: null, timestamp: at, message: { role: "user", content: `<skill name="tidy" location="/x/SKILL.md">\n${secret}\n</skill>\n\nup` } }],
  };
  try {
    for (const [name, records, expected] of [["claude", claudes, "tidy up"], ["codex", codexes, "tidy up"], ["pi", pis, "/skill:tidy up"]] as const) {
      const file = join(root, `${name}.jsonl`);
      writeFileSync(file, lines[name].map((line) => `${JSON.stringify(line)}\n`).join(""));
      expect((await records.read(file))!.entries.flatMap((entry) => "text" in entry ? [entry.text] : []), name).toEqual([expected]);
    }
  } finally { rmSync(root, { recursive: true }); }
});
