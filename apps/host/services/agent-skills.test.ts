import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { AGENT_SKILL_NAMES, installAgentSkills, removeAgentSkills, renderAgentSkill, agentSkillsStatus, type AgentSkillPlaces } from "./agent-skills.ts";
import * as exchange from "../platform/exchange-files.ts";

let root: string;
let places: AgentSkillPlaces;
const at = (version: string): AgentSkillPlaces => ({ ...places, version });
const home = () => join(root, "home");
const agentsCopy = (name: string) => join(home(), ".agents", "skills", name, "SKILL.md");
const claudeCopy = (name: string) => join(home(), ".claude", "skills", name, "SKILL.md");
const stampOf = (text: string): string | null => text.match(/^metadata:\n {2}version: "([^"]+)"$/m)?.[1] ?? null;
const copies = (status: ReturnType<typeof agentSkillsStatus>) => status.skills.flatMap((skill) => skill.copies.map((copy) => ({ name: skill.name, ...copy })));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-agent-skills-"));
  // Claude Code is installed: its config folder is there
  mkdirSync(join(root, "home", ".claude"), { recursive: true });
  places = { home: home(), env: {}, version: "0.5.17" };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("installAgentSkills", () => {
  it("installs every bundled skill where Claude Code and the ~/.agents readers look, stamped with this app's version", () => {
    const status = installAgentSkills(places, { automatic: true });
    for (const name of AGENT_SKILL_NAMES) {
      for (const file of [agentsCopy(name), claudeCopy(name)]) {
        const text = readFileSync(file, "utf8");
        expect(stampOf(text)).toBe("0.5.17");
        expect(text).toBe(renderAgentSkill(name, "0.5.17"));
      }
    }
    expect(copies(status).map(({ state, version }) => ({ state, version }))).toEqual(copies(status).map(() => ({ state: "installed", version: "0.5.17" })));
    expect(status.app_version).toBe("0.5.17");
    expect(status.outdated).toBe(false);
  });

  it("keeps Antigravity skills in an existing config, including the worker's reporting instructions", () => {
    const config = join(home(), ".gemini", "config");
    installAgentSkills(places, { automatic: true });
    expect(existsSync(config)).toBe(false);
    mkdirSync(config, { recursive: true });
    const result = installAgentSkills(places, { automatic: true });
    expect(copies(result).filter(copy => copy.place === "agy")).toHaveLength(AGENT_SKILL_NAMES.length);
    const file = join(config, "skills", "ovis-workspace", "SKILL.md");
    expect(readFileSync(file, "utf8")).toContain("tasks.report");
    removeAgentSkills(places);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(config)).toBe(true);
  });

  it("follows CLAUDE_CONFIG_DIR for Claude Code's copy", () => {
    const config = join(root, "claude-config");
    mkdirSync(config);
    installAgentSkills({ ...places, env: { CLAUDE_CONFIG_DIR: config } }, { automatic: true });
    expect(existsSync(join(config, "skills", "ovis-workspace", "SKILL.md"))).toBe(true);
    expect(existsSync(claudeCopy("ovis-workspace"))).toBe(false);
  });

  it("makes no Claude Code folder where Claude Code is not installed", () => {
    rmSync(join(home(), ".claude"), { recursive: true });
    const status = installAgentSkills(places, { automatic: true });
    expect(existsSync(join(home(), ".claude"))).toBe(false);
    expect(copies(status).map((copy) => copy.place)).toEqual(["agents", "agents"]);
    expect(existsSync(agentsCopy("ovis-setup"))).toBe(true);
  });

  it("updates its own copy when the app's version changes", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    expect(stampOf(readFileSync(agentsCopy("ovis-workspace"), "utf8"))).toBe("0.5.16");
    expect(agentSkillsStatus(places).outdated).toBe(true);
    const status = installAgentSkills(at("0.5.17"), { automatic: true });
    for (const name of AGENT_SKILL_NAMES) {
      expect(readFileSync(agentsCopy(name), "utf8")).toBe(renderAgentSkill(name, "0.5.17"));
      expect(readFileSync(claudeCopy(name), "utf8")).toBe(renderAgentSkill(name, "0.5.17"));
    }
    expect(copies(status).every((copy) => copy.state === "installed" && copy.version === "0.5.17")).toBe(true);
  });

  it("refreshes only stale managed bytes at the same version across the three harness locations", () => {
    mkdirSync(join(home(), ".gemini", "config"), { recursive: true });
    const installed = installAgentSkills(places, { automatic: true });
    const files = copies(installed).filter(copy => copy.name === "ovis-workspace");
    expect(files).toHaveLength(3);
    const expected = renderAgentSkill("ovis-workspace", places.version);
    const previous = expected.replaceAll("tasks.background", "old-action");
    expect(previous).not.toBe(expected);
    const previousHash = createHash("sha256").update(previous).digest("hex");
    for (const { path } of files) {
      writeFileSync(path, previous);
      writeFileSync(join(dirname(path), ".ovis-skill.json"), JSON.stringify({ version: places.version, sha256: previousHash, replaces: null }));
    }
    const current = lstatSync(agentsCopy("ovis-setup")).ino;
    expect(agentSkillsStatus(places).outdated).toBe(true);
    expect(installAgentSkills(places, { automatic: true }).outdated).toBe(false);
    for (const { path } of files) {
      expect(readFileSync(path, "utf8")).toBe(expected);
      expect(JSON.parse(readFileSync(join(dirname(path), ".ovis-skill.json"), "utf8")).replaces).toBe(previousHash);
    }
    expect(lstatSync(agentsCopy("ovis-setup")).ino).toBe(current);
    const inode = lstatSync(agentsCopy("ovis-workspace")).ino;
    installAgentSkills(places, { automatic: false });
    expect(lstatSync(agentsCopy("ovis-workspace")).ino).toBe(inode);
    const edited = previous + "\nMy changes\n";
    writeFileSync(claudeCopy("ovis-workspace"), edited);
    expect(agentSkillsStatus(places).outdated).toBe(false);
    installAgentSkills(places, { automatic: false });
    expect(readFileSync(claudeCopy("ovis-workspace"), "utf8")).toBe(edited);
  });

  it("leaves a newer interrupted update for its own installer to finish", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    const file = agentsCopy("ovis-workspace");
    const old = readFileSync(file, "utf8");
    installAgentSkills(at("0.5.18"), { automatic: true });
    writeFileSync(file, old);
    expect(installAgentSkills(places, { automatic: true }).outdated).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(old);
    expect(installAgentSkills(at("0.5.18"), { automatic: true }).outdated).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.18"));
  });

  it("does not let another preview restore an earlier bundle under the same version", () => {
    installAgentSkills(places, { automatic: true });
    const path = agentsCopy("ovis-workspace");
    const hash = (text: string) => createHash("sha256").update(text).digest("hex");
    const installed = readFileSync(path, "utf8");
    const next = installed + "\nLater preview\n";
    writeFileSync(path, next);
    const marker = join(dirname(path), ".ovis-skill.json");
    for (const past of [{ replaces: hash(installed) }, { replaces: hash("other"), superseded: [hash(installed)] }]) {
      writeFileSync(marker, JSON.stringify({ version: places.version, sha256: hash(next), ...past }));
      expect(agentSkillsStatus(places).outdated).toBe(false);
      installAgentSkills(places, { automatic: true });
      expect(readFileSync(path, "utf8")).toBe(next);
    }
  });

  it.skipIf(process.platform === "win32")("preserves concurrent editor saves at publication, including a second save", () => {
    installAgentSkills(places, { automatic: true });
    const path = agentsCopy("ovis-workspace");
    const folder = dirname(path);
    const previous = "previous managed preview";
    const hash = createHash("sha256").update(previous).digest("hex");
    const swap = exchange.exchangeFiles;
    for (const twice of [false, true]) {
      writeFileSync(path, previous);
      writeFileSync(join(folder, ".ovis-skill.json"), JSON.stringify({ version: places.version, sha256: hash, replaces: null }));
      const race = spyOn(exchange, "exchangeFiles").mockImplementationOnce((left, right) => {
        writeFileSync(path, "first edit");
        swap(left, right);
        if (twice) writeFileSync(path, "second edit");
      });
      try {
        if (twice) expect(() => installAgentSkills(places, { automatic: true })).toThrow("Concurrent edit retained");
        else installAgentSkills(places, { automatic: true });
      } finally { race.mockRestore(); }
      expect(readFileSync(path, "utf8")).toBe(twice ? "second edit" : "first edit");
      expect(copies(agentSkillsStatus(places)).find(copy => copy.path === path)?.state).toBe("customized");
      const saved = readdirSync(folder).filter(entry => entry.endsWith(".bak"));
      expect(saved).toHaveLength(twice ? 1 : 0);
      if (twice) expect(readFileSync(join(folder, saved[0]!), "utf8")).toBe("first edit");
    }
  });

  it("never writes an older version over a newer copy another Ovis on this PC wrote, asked or not", () => {
    installAgentSkills(at("0.5.17"), { automatic: true });
    for (const automatic of [true, false]) {
      const older = installAgentSkills(at("0.5.16"), { automatic });
      expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
      expect(older.outdated).toBe(false);
      expect(copies(older).every((copy) => copy.state === "installed" && copy.version === "0.5.17")).toBe(true);
    }
    installAgentSkills(at("0.5.17-beta.3"), { automatic: true });
    expect(stampOf(readFileSync(claudeCopy("ovis-setup"), "utf8"))).toBe("0.5.17");
    installAgentSkills(at("0.5.18-beta.1"), { automatic: true });
    expect(stampOf(readFileSync(claudeCopy("ovis-setup"), "utf8"))).toBe("0.5.18-beta.1");
  });

  it("leaves a copy the person edited, and says it is customized", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    const edited = readFileSync(agentsCopy("ovis-workspace"), "utf8") + "\n- my own rule\n";
    writeFileSync(agentsCopy("ovis-workspace"), edited);
    const status = installAgentSkills(at("0.5.17"), { automatic: false });
    expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(edited);
    // the other copies are still Ovis's own, and updated
    expect(readFileSync(claudeCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
    expect(copies(status).find((copy) => copy.name === "ovis-workspace" && copy.place === "agents")).toMatchObject({ state: "customized", version: null });
    // nor is it removed
    removeAgentSkills(places);
    expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(edited);
  });

  it("leaves a copy the person wrote there before Ovis did, or linked there", () => {
    mkdirSync(join(home(), ".agents", "skills", "ovis-setup"), { recursive: true });
    writeFileSync(agentsCopy("ovis-setup"), "---\nname: ovis-setup\ndescription: mine\n---\n");
    const linkedFrom = join(root, "checkout", "skills", "ovis-workspace");
    mkdirSync(linkedFrom, { recursive: true });
    writeFileSync(join(linkedFrom, "SKILL.md"), "from my checkout\n");
    mkdirSync(join(home(), ".claude", "skills"), { recursive: true });
    symlinkSync(linkedFrom, join(home(), ".claude", "skills", "ovis-workspace"), "dir");

    const status = installAgentSkills(places, { automatic: true });
    expect(readFileSync(agentsCopy("ovis-setup"), "utf8")).toContain("description: mine");
    expect(lstatSync(join(home(), ".claude", "skills", "ovis-workspace")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(linkedFrom, "SKILL.md"), "utf8")).toBe("from my checkout\n");
    expect(copies(status).filter((copy) => copy.state === "customized").map(({ name, place }) => `${name}@${place}`).sort()).toEqual(["ovis-setup@agents", "ovis-workspace@claude"]);

    removeAgentSkills(places);
    expect(existsSync(join(linkedFrom, "SKILL.md"))).toBe(true);
    expect(readFileSync(agentsCopy("ovis-setup"), "utf8")).toContain("description: mine");
  });

  it("neither takes over nor removes a copy without Ovis's record, even one that is exactly the text it ships", () => {
    mkdirSync(join(home(), ".claude", "skills", "ovis-setup"), { recursive: true });
    const curled = renderAgentSkill("ovis-setup", null);
    writeFileSync(claudeCopy("ovis-setup"), curled);
    expect(copies(installAgentSkills(places, { automatic: true })).find((copy) => copy.name === "ovis-setup" && copy.place === "claude")?.state).toBe("customized");
    expect(readFileSync(claudeCopy("ovis-setup"), "utf8")).toBe(curled);
    removeAgentSkills(places);
    expect(readFileSync(claudeCopy("ovis-setup"), "utf8")).toBe(curled);
  });

  it("finishes a write that stopped between Ovis's record and the skill, rather than taking the copy for the person's", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    const folder = join(home(), ".agents", "skills", "ovis-workspace");
    const before = readFileSync(join(folder, "SKILL.md"), "utf8");
    // 0.5.17 wrote its record, and stopped before the skill itself
    installAgentSkills(at("0.5.17"), { automatic: true });
    const record = readFileSync(join(folder, ".ovis-skill.json"), "utf8");
    writeFileSync(join(folder, "SKILL.md"), before);
    expect(copies(agentSkillsStatus(places)).find((copy) => copy.name === "ovis-workspace" && copy.place === "agents")?.state).toBe("installed");
    expect(record).toContain("0.5.17");
    installAgentSkills(at("0.5.17"), { automatic: true });
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
  });

  it("undoes a removal for what an asked install did write, though another copy could not be written", () => {
    installAgentSkills(places, { automatic: true });
    removeAgentSkills(places);
    // Claude Code's copy cannot be written: where Ovis keeps its record of it is a folder
    mkdirSync(join(home(), ".claude", "skills", "ovis-workspace", ".ovis-skill.json"), { recursive: true });
    expect(() => installAgentSkills(places, { automatic: false })).toThrow("could not be changed");
    expect(agentSkillsStatus(places).removed).toBe(false);
    expect(readFileSync(agentsCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
    // so the next start keeps what it wrote current
    expect(() => installAgentSkills(at("0.5.18"), { automatic: true })).toThrow("could not be changed");
    expect(stampOf(readFileSync(agentsCopy("ovis-workspace"), "utf8"))).toBe("0.5.18");
  });

  it("leaves a copy another Ovis of this PC is writing that moment to it, and takes one over from an Ovis that is gone", () => {
    installAgentSkills(at("0.5.16"), { automatic: true });
    const lock = join(home(), ".agents", "skills", "ovis-setup", ".ovis-skill.lock");
    writeFileSync(lock, `${process.ppid}\n`);
    installAgentSkills(at("0.5.17"), { automatic: true });
    expect(stampOf(readFileSync(agentsCopy("ovis-setup"), "utf8"))).toBe("0.5.16");
    expect(stampOf(readFileSync(agentsCopy("ovis-workspace"), "utf8"))).toBe("0.5.17");
    expect(readFileSync(lock, "utf8")).toBe(`${process.ppid}\n`);

    const gone = Bun.spawnSync(["true"]).pid;
    writeFileSync(lock, `${gone}\n`);
    installAgentSkills(at("0.5.17"), { automatic: true });
    expect(stampOf(readFileSync(agentsCopy("ovis-setup"), "utf8"))).toBe("0.5.17");
    expect(existsSync(lock)).toBe(false);
  });

  it("writes and removes nothing through a skills folder linked into a checkout, even inside the home", () => {
    const checkout = join(home(), "code", "ovis", "skills");
    mkdirSync(join(checkout, "ovis-workspace"), { recursive: true });
    const shipped = renderAgentSkill("ovis-workspace", "0.5.17");
    writeFileSync(join(checkout, "ovis-workspace", "SKILL.md"), shipped);
    writeFileSync(join(checkout, "ovis-workspace", ".ovis-skill.json"), JSON.stringify({ version: "0.5.16", sha256: "0".repeat(64), replaces: null }));
    mkdirSync(join(home(), ".agents"), { recursive: true });
    symlinkSync(checkout, join(home(), ".agents", "skills"), "dir");
    rmSync(join(home(), ".claude"), { recursive: true });
    mkdirSync(join(home(), "dotfiles", "claude"), { recursive: true });
    symlinkSync(join(home(), "dotfiles", "claude"), join(home(), ".claude"), "dir");

    const status = installAgentSkills(places, { automatic: false });
    expect(copies(status).map(({ place, state }) => `${place}:${state}`)).toEqual(["agents:customized", "claude:customized", "agents:customized", "claude:customized"]);
    expect(existsSync(join(checkout, "ovis-setup"))).toBe(false);
    expect(existsSync(join(home(), "dotfiles", "claude", "skills"))).toBe(false);
    removeAgentSkills(places);
    expect(readFileSync(join(checkout, "ovis-workspace", "SKILL.md"), "utf8")).toBe(shipped);
  });

  it("writes nothing through a skills folder linked to a place outside the home", () => {
    const outside = join(root, "dotfiles", "agents-skills");
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(home(), ".agents"), { recursive: true });
    symlinkSync(outside, join(home(), ".agents", "skills"), "dir");
    const status = installAgentSkills(places, { automatic: true });
    expect(existsSync(join(outside, "ovis-workspace"))).toBe(false);
    expect(copies(status).filter((copy) => copy.place === "agents").map((copy) => copy.state)).toEqual(["customized", "customized"]);
    expect(existsSync(claudeCopy("ovis-workspace"))).toBe(true);
  });
});

describe("removeAgentSkills", () => {
  it("removes Ovis's copies for every Ovis on this PC, and a start of any of them installs nothing until the person installs again", () => {
    installAgentSkills(places, { automatic: true });
    const mine = join(home(), ".agents", "skills", "ovis-workspace", "notes.md");
    writeFileSync(mine, "a file of the person's beside the skill");
    const removed = removeAgentSkills(places);
    for (const name of AGENT_SKILL_NAMES) {
      expect(existsSync(agentsCopy(name))).toBe(false);
      expect(existsSync(claudeCopy(name))).toBe(false);
    }
    expect(existsSync(join(home(), ".claude", "skills", "ovis-setup"))).toBe(false);
    expect(readFileSync(mine, "utf8")).toBe("a file of the person's beside the skill");
    expect(removed.removed).toBe(true);
    expect(copies(removed).every((copy) => copy.state === "missing")).toBe(true);

    // another Ovis of this PC (the desktop app beside the herdr plugin, its own state folder), updated meanwhile
    const other = at("0.5.18");
    installAgentSkills(other, { automatic: true });
    expect(existsSync(claudeCopy("ovis-workspace"))).toBe(false);
    expect(agentSkillsStatus(other).removed).toBe(true);

    // an install the person asks for, in any of them, puts them back, and starts keep them current again
    expect(installAgentSkills(places, { automatic: false }).removed).toBe(false);
    expect(readFileSync(claudeCopy("ovis-workspace"), "utf8")).toBe(renderAgentSkill("ovis-workspace", "0.5.17"));
    installAgentSkills(other, { automatic: true });
    expect(stampOf(readFileSync(claudeCopy("ovis-workspace"), "utf8"))).toBe("0.5.18");
  });

  it("takes away the folders its install made, and none that were there before", () => {
    installAgentSkills(places, { automatic: true });
    expect(existsSync(join(home(), ".agents", "skills"))).toBe(true);
    removeAgentSkills(places);
    expect(existsSync(join(home(), ".agents"))).toBe(false);
    expect(existsSync(join(home(), ".claude", "skills"))).toBe(false);
    expect(existsSync(join(home(), ".claude"))).toBe(true);
  });

  it("records the removal before it touches a copy, so a start meanwhile installs none, though one copy could not be removed", () => {
    installAgentSkills(places, { automatic: true });
    // Claude Code's copy of ovis-setup cannot be taken away: where its lock goes is a folder
    mkdirSync(join(home(), ".claude", "skills", "ovis-setup", ".ovis-skill.lock"));
    expect(() => removeAgentSkills(places)).toThrow("could not be changed");
    expect(agentSkillsStatus(places).removed).toBe(true);
    installAgentSkills(at("0.5.18"), { automatic: true });
    expect(existsSync(agentsCopy("ovis-workspace"))).toBe(false);
  });

  it("takes away Ovis's record where the person deleted the skill beside it", () => {
    installAgentSkills(places, { automatic: true });
    rmSync(agentsCopy("ovis-setup"));
    removeAgentSkills(places);
    expect(existsSync(join(home(), ".agents", "skills", "ovis-setup"))).toBe(false);
  });
});

describe("renderAgentSkill", () => {
  it("points the skill's repository links at this version's tag, where no checkout sits beside the copy", () => {
    const text = renderAgentSkill("ovis-workspace", "0.5.17");
    expect(text).not.toContain("](../../");
    expect(text).toContain("](https://github.com/ovis-sh/ovis/blob/v0.5.17/docs/");
    expect(renderAgentSkill("ovis-workspace", "0.5.17-beta.2")).toContain("](https://github.com/ovis-sh/ovis/blob/beta/v0.5.17-beta.2/docs/");
  });
});
