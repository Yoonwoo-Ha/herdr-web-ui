import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { checkoutCommand } from "../apps/cli/worker-prompts.ts";
import { evaluate, namedCommands, playRun, sdkSurfaceProblems, type Evals } from "./skill-evals.ts";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const SKILL = [
  "# demo", "", "Read [the guide](../../GUIDE.md#start). Run `ovis status --json`; on Windows",
  "`& \"$env:LOCALAPPDATA\\ovis\\cmd\\ovis.cmd\" status --json`. Never pass `--takeover`.", "",
  "```bash", "curl -fsSL https://ovis.sh/install.sh | sh -s -- --add; echo \"done --not-a-flag\"", "```", "",
].join("\n");

const help = (text: string) => ["sh", "-c", `printf '%s\\n' '${text}'`];

function repo(evals: Omit<Evals, "skill">, skill = SKILL): string {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-test-"));
  scratch.push(root);
  mkdirSync(join(root, "skills/demo/evals"), { recursive: true });
  writeFileSync(join(root, "skills/demo/SKILL.md"), skill);
  writeFileSync(join(root, "GUIDE.md"), "# Guide\n");
  writeFileSync(join(root, "skills/demo/evals/evals.json"), JSON.stringify({ skill: "skills/demo/SKILL.md", ...evals }));
  return root;
}

const GOOD: Omit<Evals, "skill"> = {
  commands: [
    { name: "ovis status", help: help("Usage: ovis status [--json]"), expect: ["Usage: ovis status"] },
    { name: "install.sh", help: help("usage: install.sh [--add]") },
  ],
  system: ["sh"],
  files: ["GUIDE.md"],
  facts: [{ file: "GUIDE.md", contains: "# Guide" }],
};

const problems = async (evals: Omit<Evals, "skill">, skill = SKILL) =>
  (await evaluate("skills/demo/evals/evals.json", repo(evals, skill))).filter((result) => result.problem !== null);

describe("skill evals", () => {
  test("reads the commands and flags from code spans and fenced blocks, one shell command at a time", () => {
    expect(namedCommands(SKILL)).toEqual(new Map([["install.sh", new Set(["--add"])], ["ovis status", new Set(["--json"])]]));
  });

  test("reads a fenced command wrapped onto the next line", () => {
    expect(namedCommands("```bash\ncurl -fsSL https://ovis.sh/install.sh | sh -s -- --add \\\n  --account <id>\n```\n"))
      .toEqual(new Map([["install.sh", new Set(["--add", "--account"])]]));
  });

  test("closes a fence only on the same character, at least as long as the one that opened it", () => {
    const skill = ["```bash", "ovis status --json", "````", "", "Then run `ovis add --account <id>`.", "", "~~~", "```", "ovis pair", "~~~~", ""].join("\n");
    expect(namedCommands(skill)).toEqual(new Map([["ovis status", new Set(["--json"])], ["ovis pair", new Set<string>()], ["ovis add", new Set(["--account"])]]));
  });

  test("reads every command of a line the shell splits, each with its own flags", () => {
    const skill = "Run `ovis status --json && ovis add --account acct`.\n\n```sh\novis pair --code x || ovis status; ovis add | ovis login --web\n```\n";
    expect(namedCommands(skill)).toEqual(new Map([
      ["ovis pair", new Set(["--code"])], ["ovis status", new Set(["--json"])], ["ovis add", new Set(["--account"])], ["ovis login", new Set(["--web"])],
    ]));
  });

  test("reads no flag in the JSON a call passes a tool, and each one beside it", () => {
    const skill = "```sh\novis sdk call x --input '{\"args\":[\"--model\",\"m\"]}' --read-only\n```\n";
    expect(namedCommands(skill)).toEqual(new Map([["ovis sdk", new Set(["--input", "--read-only"])]]));
  });

  test("checks commands in the offline guides as well as in the main skill", async () => {
    const dir = repo({ ...GOOD, guides: ["skills/demo/topic.md"] });
    writeFileSync(join(dir, "skills/demo/topic.md"), "Run `ovis status --missing`.");
    expect((await evaluate("skills/demo/evals/evals.json", dir)).some(result => result.problem?.includes("--missing"))).toBe(true);
  });

  test("resolves links in nested guides relative to the guide file", async () => {
    const topic = "skills/demo/references/topic.md";
    const dir = repo({ ...GOOD, guides: [topic] });
    mkdirSync(join(dir, "skills/demo/references"));
    writeFileSync(join(dir, topic), "Read [the guide](../../../GUIDE.md).");
    const check = async () => (await evaluate("skills/demo/evals/evals.json", dir)).filter(r => r.problem);
    expect(await check()).toEqual([]);
    writeFileSync(join(dir, topic), "Read [the guide](../../GUIDE.md).");
    expect(await check()).toEqual([{ name: "covers skills/GUIDE.md",
      problem: "skills/demo/references/topic.md links ../../GUIDE.md, which skills/demo/evals/evals.json has no file eval for" }]);
  });

  test("pass when every named command answers its help and every file and fact holds", async () => {
    expect(await problems(GOOD)).toEqual([]);
  });

  test("fail a command that is not there", async () => {
    const planted = { ...GOOD, commands: [{ name: "ovis status", help: ["ovis-skill-evals-no-such-command", "--help"] }, GOOD.commands[1]!] };
    const found = await problems(planted);
    expect(found.map((result) => result.name)).toEqual(["ovis status --help"]);
    expect(found[0]!.problem).toContain("`ovis-skill-evals-no-such-command --help` exited");
  });

  test("fail a help that does not name a flag the skill passes", async () => {
    const planted = { ...GOOD, commands: [{ name: "ovis status", help: help("Usage: ovis status") }, GOOD.commands[1]!] };
    expect(await problems(planted)).toEqual([{ name: "ovis status --help", problem: `\`${help("Usage: ovis status").join(" ")}\` does not say --json` }]);
  });

  test("fail a help whose only flags are longer ones that start with the flag the skill passes", async () => {
    const longer = help("Usage: ovis status [--jsons] [--json-lines] [--json_x]");
    const planted = { ...GOOD, commands: [{ name: "ovis status", help: longer }, GOOD.commands[1]!] };
    expect(await problems(planted)).toEqual([{ name: "ovis status --help", problem: `\`${longer.join(" ")}\` does not say --json` }]);
  });

  test("fail a skill that names no command and an evals file with no command eval", async () => {
    const bare = "# demo\n\nRead [the guide](../../GUIDE.md).\n";
    const empty = { ...GOOD, commands: [] };
    expect(await problems(empty, bare)).toEqual([
      { name: "names commands", problem: "skills/demo/SKILL.md names no ovis or install.sh command, so nothing of it is checked" },
      { name: "has command evals", problem: "skills/demo/evals/evals.json lists no command eval" },
    ]);
    expect((await problems(empty)).map((result) => result.name)).toEqual(["has command evals", "covers install.sh", "covers ovis status"]);
  });

  test("fail a file that is not there, and a link or a command with no eval", async () => {
    expect(await problems({ ...GOOD, files: ["GUIDE.md", "MISSING.md"] })).toEqual([{ name: "MISSING.md exists", problem: "MISSING.md does not exist" }]);
    expect(await problems({ ...GOOD, files: [] })).toEqual([
      { name: "covers GUIDE.md", problem: "skills/demo/SKILL.md links ../../GUIDE.md, which skills/demo/evals/evals.json has no file eval for" },
    ]);
    expect(await problems({ ...GOOD, commands: [GOOD.commands[1]!] })).toEqual([
      { name: "covers ovis status", problem: "skills/demo/SKILL.md names ovis status, which skills/demo/evals/evals.json has no command eval for" },
    ]);
  });

  test("fail a reference-style link with no file eval, in its full, collapsed and shortcut forms", async () => {
    for (const use of ["[the guide][Guide]", "[guide][]", "[guide]"]) {
      const skill = `${SKILL.replace("[the guide](../../GUIDE.md#start)", use)}\n[guide]: ../../GUIDE.md#start\n`;
      expect(await problems(GOOD, skill)).toEqual([]);
      expect(await problems({ ...GOOD, files: [] }, skill)).toEqual([
        { name: "covers GUIDE.md", problem: "skills/demo/SKILL.md links ../../GUIDE.md, which skills/demo/evals/evals.json has no file eval for" },
      ]);
    }
  });

  test("fail a fact that no longer holds and a system tool that is missing", async () => {
    expect(await problems({ ...GOOD, system: ["sh", "ovis-skill-evals-no-such-tool"], facts: [{ file: "GUIDE.md", contains: "# Gone" }] })).toEqual([
      { name: "ovis-skill-evals-no-such-tool on PATH", problem: "ovis-skill-evals-no-such-tool is not on PATH" },
      { name: "GUIDE.md says \"# Gone\"", problem: "GUIDE.md no longer says \"# Gone\"" },
    ]);
  });

  test("checks all distributed SDK command examples against the installed schemas", () => {
    const dir = join(import.meta.dir, "../skills/ovis-workspace");
    const files = readdirSync(join(dir, "references")).filter(name => name.endsWith(".md")).map(name => `skills/ovis-workspace/references/${name}`);
    const evals = JSON.parse(readFileSync(join(dir, "evals/evals.json"), "utf8")) as Evals;
    expect(evals.guides?.toSorted()).toEqual(files.sort());
    for (const path of [evals.skill, ...files]) {
      expect(sdkSurfaceProblems(readFileSync(join(import.meta.dir, "..", path), "utf8")), path).toEqual([]);
    }
  });

  test("checks missing and wrapped inputs with the CLI's field overrides and quoting", async () => {
    const fenced = (args: string) => ["```sh", `ovis sdk call ${args}`, "```"].join("\n");
    const list = "workspaces.worktrees_list";
    expect(sdkSurfaceProblems(`Use \`ovis sdk call ${list}\` to inspect them.`)).toEqual([]);
    expect(sdkSurfaceProblems(fenced(list))[0]).toContain("workspaceId");
    expect(sdkSurfaceProblems(fenced("machines.list"))).toEqual([]);
    expect(sdkSurfaceProblems(fenced(list + ' --workspace-id "work space"'))).toEqual([]);
    expect(sdkSurfaceProblems(fenced("tasks.read --input '{}' --id=T"))).toEqual([]);
    const wrapped = (json: string) => fenced("tasks.read \\\n    --input    '" + json + "'");
    expect(sdkSurfaceProblems(wrapped('{"id":"T"}'))).toEqual([]);
    expect(sdkSurfaceProblems(wrapped('{"paneId":"P"}'))[0]).toContain("tasks.read --input");
    expect(sdkSurfaceProblems(fenced("tasks.read --id 'unterminated"))[0]).toContain("unclosed quote");
    const evals = { commands: [{ name: "ovis sdk", help: help("Usage: ovis sdk call <toolName> [--key value]") }] };
    expect(await problems(evals, fenced(list + " --workspace-id W"))).toEqual([]);
  });

  test("rejects unknown names, malformed JSON and an argument belonging to a different tool", () => {
    expect(sdkSurfaceProblems("Run `ovis sdk guide missing`")).toEqual(["unknown guide missing"]);
    expect(sdkSurfaceProblems("Try `ovis sdk describe missing.tool` or `sessions.unknown`")).toEqual([
      "unknown SDK tool missing.tool", "unknown SDK tool sessions.unknown",
    ]);
    const command = (input: string) => sdkSurfaceProblems(`ovis sdk call tasks.read --input '${input}'`);
    expect(command('{"id":"T"}')).toEqual([]);
    expect(command('{"id":}')[0]).toContain("--input requires valid JSON");
    expect(command('{"paneId":"P"}')[0]).toContain("tasks.read --input");
    expect(command('{"id":"T","force":true}')[0]).toContain("tasks.read --input");
  });
});

describe("coordinated runs by the typed workspace policy", () => {
  const root = join(import.meta.dir, "..");
  const { scenarios } = (JSON.parse(readFileSync(join(root, "skills/ovis-workspace/evals/evals.json"), "utf8")) as Evals).runs!;

  test("come out as the scenarios say without parsing guide prose", () => {
    expect(scenarios.length).toBeGreaterThan(0);
    for (const run of scenarios) expect(playRun(run), run.name).toEqual(run.expect);
  });

  test("show with one command whether a worktree holds only code the person already works with", () => withTempDir("skill-trust-", (dir) => {
    const git = (cwd: string, ...args: string[]) => {
      const { exitCode, stderr } = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd });
      if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr.toString()}`);
    };
    const own = join(dir, "own"), commit = (name: string) => git(own, "commit", "--allow-empty", "-m", name);
    git(dir, "init", "-q", "-b", "main", own);
    commit("default branch");
    git(own, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(own, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    commit("own work");
    git(own, "checkout", "-q", "-b", "fork-pr", "origin/main");
    commit("a stranger's");
    git(own, "checkout", "-q", "main");
    const says = (base: string, name: string) => {
      const path = join(dir, name);
      git(own, "worktree", "add", "-q", "-b", name, path, base);
      const command = checkoutCommand.replace("WORKTREE_PATH", path).replace("COORDINATOR_PATH", own);
      const checkFrom = (cwd: string) => Bun.spawnSync(["sh", "-c", command], { cwd }).stdout.toString().trim();
      const trusted = checkFrom(own);
      expect(checkFrom(path)).toBe(trusted);
      return trusted;
    };
    expect([says("HEAD", "a"), says("origin/main", "b"), says("fork-pr", "c")]).toEqual(["same", "same", ""]);
    // a repository that does not know its default branch still knows its own commit
    git(own, "symbolic-ref", "-d", "refs/remotes/origin/HEAD");
    expect([says("HEAD", "d"), says("origin/main", "e")]).toEqual(["same", ""]);
  }));
});
