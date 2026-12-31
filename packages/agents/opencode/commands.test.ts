import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands, completes } from "./commands.ts";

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
    for (const [name, left] of [[OFF[0]!, ["customize-opencode", "own"]], [OFF[1]!, ["customize-opencode", "own", "shared"]], [OFF[2]!, ["customize-opencode", "own", "shared"]]] as const) expect([name, await names({ [name]: "1" })]).toEqual([name, [...left]]);
    expect(await names({ [OFF[0]!]: "0" })).toEqual(["customize-opencode", "of-claude", "own", "shared"]);
    expect(await names({ OPENCODE_CONFIG_DIR: join(home, "moved") })).toEqual(["customize-opencode", "elsewhere", "of-claude", "shared"]);
    if (process.platform === "linux") {
      const runs = Bun.spawn(["sleep", "60"], { env: { PATH: before["PATH"], [OFF[0]!]: "true" } });
      // the shell that started it so has nothing of that in its own surroundings
      const shell = Bun.spawn(["sleep", "60"], { env: { PATH: before["PATH"] } }), others = async (argv: string[]): Promise<boolean> => (await commands(join(home, "shop"), [{ pid: shell.pid, argv: ["sh", "-c", "OPENCODE_DISABLE_EXTERNAL_SKILLS=true opencode"] }, { pid: runs.pid, argv }])).some(({ name }) => name === "of-claude" || name === "shared");
      // nothing of what a program was given is told until it stands
      const stands = async ({ pid }: { pid: number }): Promise<void> => { while (!(await Bun.file(`/proc/${pid}/environ`).text()).includes("PATH=")) await Bun.sleep(1); };
      try { await Promise.all([runs, shell].map(stands)); await offered(); expect([await others(["opencode"]), await others(["node", "/usr/bin/opencode"]), await others(["another"])]).toEqual([false, false, true]); } finally { for (const one of [runs, shell]) { one.kill(); await one.exited; } }
    }
    // it does `rename` at once, and only writes down what others have added, but for one that is called as its own; of another PC nothing of that is here
    put("shop/.opencode/command/compact.md", "Do it"); put("shop/.opencode/command/ship.md", "Do it");
    await offered();
    const written = async (isElsewhere: boolean): Promise<string[]> => (await Promise.all(["init", "own", "ship", "rename", "cd", "compact", "nobodys"].map(async (name) => await completes(name, { folder: join(home, "shop"), processes: [] }, isElsewhere) ? [name] : []))).flat();
    expect([await written(false), await written(true)]).toEqual([["init", "own", "ship"], ["init"]]);
    // the person's own of that name goes before
    skill(".config/opencode/skills/customize-opencode");
    expect((await offered()).find(({ name }) => name === "customize-opencode")!.about).toBe("Written here");
  } finally {
    for (const name of NAMES) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    rmSync(home, { recursive: true });
  }
}, 20_000);
