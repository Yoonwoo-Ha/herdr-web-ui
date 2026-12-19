import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { AgentSkillsResponse } from "../../packages/protocol/agent-skills.ts";
import { buildVersion } from "../host/services/updates/app-revision.ts";

const ROOT = resolve(import.meta.dir, "../..");
let home: string;

/** `ovis skill ...` as a terminal runs it, in a home and settings of its own. */
function ovisSkill(args: string[], extra: Record<string, string> = {}): { code: number | null; out: string; err: string } {
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "", HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"),
    OVIS_STATE_DIR: join(home, "state"), HERDR_PLUGIN_CONFIG_DIR: join(home, "plugin-config"), ...extra,
  };
  const run = Bun.spawnSync(["bun", "apps/cli/plugin.ts", "skill", ...args], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
}
const status = (): AgentSkillsResponse => JSON.parse(ovisSkill(["status", "--json"]).out) as AgentSkillsResponse;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ovis-skill-cli-"));
  mkdirSync(join(home, ".claude"));
  mkdirSync(join(home, "state"), { mode: 0o700 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("ovis skill", () => {
  it("installs this Ovis's skills, leaves the person's edit, removes the rest and keeps them removed", () => {
    expect(status().skills.flatMap((skill) => skill.copies.map((copy) => copy.state))).toEqual(["missing", "missing", "missing", "missing"]);

    expect(ovisSkill(["install"]).code).toBe(0);
    const installed = status();
    expect(installed.app_version).toBe(buildVersion());
    expect(installed.skills.flatMap((skill) => skill.copies.map((copy) => copy.version))).toEqual(Array(4).fill(buildVersion()));

    const mine = join(home, ".claude", "skills", "ovis-setup", "SKILL.md");
    writeFileSync(mine, `${readFileSync(mine, "utf8")}\nmine\n`);
    expect(ovisSkill(["remove"]).code).toBe(0);
    expect(existsSync(join(home, ".agents"))).toBe(false);
    expect(readFileSync(mine, "utf8")).toEndWith("\nmine\n");
    const removed = status();
    expect(removed.removed).toBe(true);
    expect(removed.skills.flatMap((skill) => skill.copies.map((copy) => copy.state))).toEqual(["missing", "missing", "missing", "customized"]);
  });

  it("refuses a word it does not know, and changes nothing", () => {
    const refused = ovisSkill(["replace"]);
    expect(refused.code).toBe(2);
    expect(existsSync(join(home, ".agents"))).toBe(false);
  });

  it("changes nothing in the machine profile, which installs no skills either", () => {
    for (const action of ["install", "remove"]) {
      const refused = ovisSkill([action], { OVIS_PREVIEW: "fleet", OVIS_PROFILE: "machine" });
      expect(refused.code).toBe(1);
    }
    expect(existsSync(join(home, ".agents"))).toBe(false);
    expect(existsSync(join(home, ".config", "ovis"))).toBe(false);
  });

  it("puts Claude Code's copy where the Ovis settings file names its folder, as the server does", () => {
    const claude = join(home, "claude-config");
    mkdirSync(claude);
    mkdirSync(join(home, "plugin-config"));
    writeFileSync(join(home, "plugin-config", "env"), `CLAUDE_CONFIG_DIR=${claude}\n`);
    expect(ovisSkill(["install"]).code).toBe(0);
    expect(existsSync(join(claude, "skills", "ovis-workspace", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".claude", "skills"))).toBe(false);
  });
});
