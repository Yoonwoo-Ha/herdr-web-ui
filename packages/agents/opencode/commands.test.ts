import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { itself } from "../homes.fixture.ts";
import { commands, hasRow } from "./commands.ts";

const OFF = ["OPENCODE_DISABLE_EXTERNAL_SKILLS", "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "OPENCODE_DISABLE_CLAUDE_CODE"], NAMES = ["HOME", "PATH", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", ...OFF];

// the program that tells its version here is a script
it.skipIf(process.platform === "win32")("offers what its first version brings along, and of others what it was started to read", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "opencode-commands-"))), before = { ...process.env };
  const put = (file: string, text: string, mode?: number): void => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text, { mode }); };
  const skill = (at: string, about = "Written here"): void => put(`${at}/SKILL.md`, `---\nname: ${at.split("/").at(-1)}\ndescription: ${about}\n---\n`);
  const offered = async (env: Record<string, string> = {}) => {
    for (const name of NAMES) delete process.env[name];
    Object.assign(process.env, { HOME: home, PATH: `${join(home, "bin")}:${before["PATH"]}` }, env);
    return (await commands(join(home, "shop"))).filter(({ name, about }) => name === "customize-opencode" || about === "Written here");
  };
  const names = async (env?: Record<string, string>): Promise<string[]> => (await offered(env)).map(({ name }) => name);
  put("bin/opencode", "#!/bin/sh\necho It says no version\n", 0o755);
  mkdirSync(join(home, "shop/.git"), { recursive: true });
  for (const at of [".config/opencode/skills/own", ".claude/skills/of-claude", ".agents/skills/shared", "moved/skills/elsewhere"]) skill(at);
  // it takes none without its name, with another one than its folder's, or with too much to say
  put(".claude/skills/nameless/SKILL.md", "---\ndescription: Written here\n---\n"); put(".claude/skills/mismatch/SKILL.md", "---\nname: other\ndescription: Written here\n---\n"); skill(".claude/skills/Upper");
  try {
    // nobody knows which version it is, and it is asked again
    expect(await names()).toEqual([]);
    put("bin/opencode", "#!/bin/sh\necho 1.18.4\n", 0o755);
    expect(await names()).toEqual(["customize-opencode", "of-claude", "own", "shared"]);
    // behind a `/`, and only where a message begins
    expect((await offered()).filter(({ sign, inside }) => sign ?? inside)).toEqual([]);
    for (const [name, left] of [[OFF[0]!, ["customize-opencode", "own"]], [OFF[1]!, ["customize-opencode", "own", "shared"]], [OFF[2]!, ["customize-opencode", "own", "shared"]]] as const) expect([name, await names({ [name]: "1" })]).toEqual([name, [...left]]);
    expect(await names({ [OFF[0]!]: "0" })).toEqual(["customize-opencode", "of-claude", "own", "shared"]);
    expect(await names({ OPENCODE_CONFIG_DIR: join(home, "moved") })).toEqual(["customize-opencode", "elsewhere", "of-claude", "shared"]);
    if (process.platform === "linux") {
      const runs = Bun.spawn(["sleep", "60"], { env: { PATH: before["PATH"], [OFF[0]!]: "true" } });
      // the shell that started it so has nothing of that in its own surroundings
      const shell = Bun.spawn(["sleep", "60"], { env: { PATH: before["PATH"] } }), others = async (argv: string[]): Promise<boolean> => (await commands(join(home, "shop"), [{ pid: shell.pid, argv: ["sh", "-c", "OPENCODE_DISABLE_EXTERNAL_SKILLS=true opencode"] }, { pid: runs.pid, argv }])).some(({ name }) => name === "of-claude" || name === "shared");
      try { for (const one of [runs, shell]) itself(one); await offered(); expect([await others(["opencode"]), await others(["node", "/usr/bin/opencode"]), await others(["another"])]).toEqual([false, false, true]); } finally { for (const one of [runs, shell]) { one.kill(); await one.exited; } }
    }
    // its list has a row for each but the skills, unless one is called as another command, and one of its own for one of them. Of `/nobodys` nobody knows, nor of any on another PC
    put("shop/.opencode/command/ship.md", "Do it"); put("shop/.opencode/command/shared.md", "Do it");
    const ASKED = ["init", "ship", "shared", "own", "of-claude", "customize-opencode", "nobodys"];
    const rows = async (isElsewhere = false): Promise<(string | null)[]> => await Promise.all(ASKED.map(async (name) => await hasRow(name, { folder: join(home, "shop"), processes: [] }, isElsewhere)));
    await offered();
    expect([await rows(), await rows(true)]).toEqual([["own", "added", "added", "none", "none", "none", null], ASKED.map(() => null)]);
    // one that is older brings no skill along, and the second version takes more of them, but none for a command: they stand behind an `@`
    for (const [version, all, has] of [["1.14.45", ["of-claude", "own"], ["own", "added", "added", "none", "none", null, null]], ["2.4.5", ["mismatch", "nameless", "of-claude", "own", "shared", "Upper"], ["own", "added", "added", null, null, null, null]]] as const) {
      put(`${version}/opencode`, `#!/bin/sh\necho ${version}\n`, 0o755);
      expect([version, await names({ PATH: `${join(home, version)}:${before["PATH"]}` }), await rows()]).toEqual([version, [...all], [...has]]);
    }
    rmSync(join(home, "shop/.opencode/command/shared.md"));
    // the person's own of that name goes before
    skill(".config/opencode/skills/customize-opencode");
    expect((await offered()).find(({ name }) => name === "customize-opencode")!.about).toBe("Written here");
  } finally {
    for (const name of NAMES) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(home, { recursive: true });
  }
}, 20_000);
