import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalHub } from "../../approvals/hub.ts";
import * as herdr from "../../herdr/client.ts";
import { agentLaunch, useApprovalHub } from "../../panes/agent-launch.ts";
import { launchedAgents } from "../../panes/launched-agents.ts";
import { agyTrustArgs } from "./agy-trust.ts";

let root: string, home: string, main: string, tree: string;
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
};
const trust = (...folders: string[]) => writeFileSync(join(home, ".gemini/antigravity-cli/settings.json"), JSON.stringify({ trustedWorkspaces: folders }));
const trusting = (...folders: string[]) => ["--settings", JSON.stringify({ trustedWorkspaces: folders })];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-agy-trust-")));
  [home, main, tree] = [join(root, "home"), join(root, "main"), join(root, "tree")];
  mkdirSync(join(home, ".gemini/antigravity-cli"), { recursive: true });
  mkdirSync(main);
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "worktree", "add", "-q", tree);
  trust(main);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.skipIf(process.platform === "win32")("trusts a worktree of a repository whose main checkout is trusted, by each name of its folder", () => {
  expect(agyTrustArgs([], tree, home)).toEqual(trusting(tree));
  const link = join(root, "link");
  symlinkSync(tree, link);
  expect(agyTrustArgs(["--model", "m"], link, home)).toEqual(trusting(link, tree));
});

it.skipIf(process.platform === "win32")("leaves agy to ask about everything else", () => {
  mkdirSync(join(tree, "inner"));
  expect(agyTrustArgs([], join(tree, "inner"), home)).toBeNull();
  expect(agyTrustArgs([], main, home)).toBeNull();
  expect(agyTrustArgs([], root, home)).toBeNull();
  expect(agyTrustArgs([], join(root, "gone"), home)).toBeNull();
  for (const own of [["--settings", "{}"], ["--settings={}"], ["-settings", "s.json"]]) expect(agyTrustArgs(own, tree, home)).toBeNull();
  // a parent of the repository is not the repository
  trust(root);
  expect(agyTrustArgs([], tree, home)).toBeNull();
  writeFileSync(join(home, ".gemini/antigravity-cli/settings.json"), "{");
  expect(agyTrustArgs([], tree, home)).toBeNull();
});

it.skipIf(process.platform === "win32")("does not trust a folder that only claims to be a worktree of a trusted repository", () => {
  const forged = join(root, "download");
  mkdirSync(forged);
  cpSync(join(tree, ".git"), join(forged, ".git"));
  expect(agyTrustArgs([], forged, home)).toBeNull();
});

it.skipIf(process.platform === "win32")("starts agy with that trust from the version that takes it", async () => {
  const hub = new ApprovalHub(join(root, "h"), [], { relay: ["relay"] });
  const started: (readonly string[] | undefined)[] = [];
  const start = spyOn(herdr, "agentStart").mockImplementation(async (params) => { started.push(params.args); return {}; });
  const launch = async (version: string | null, cwd: string, platform = "linux") => {
    useApprovalHub(hub, async () => ({ version }));
    expect(await agentLaunch("agy-trust-pane", { kind: "agy", name: "agy-trust", args: ["--dangerously-skip-permissions"] }, undefined, undefined, { platform, home, cwd })).toEqual({ agent_started: true });
    return started.pop();
  };
  try {
    expect(await launch("1.6.6", tree)).toEqual([...trusting(tree), "--dangerously-skip-permissions"]);
    for (const [version, cwd, platform] of [["1.6.5", tree], [null, tree], ["1.6.6", main], ["1.6.6", tree, "win32"]] as const) {
      expect(await launch(version, cwd, platform)).toEqual(["--dangerously-skip-permissions"]);
    }
  } finally {
    start.mockRestore();
    useApprovalHub(null);
    hub.stop();
    launchedAgents.forget("agy-trust-pane");
  }
});
