import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentCommandContext, AgentCommandSource } from "./index.ts";
import { ancestorsToRepoRoot, createWalkBudget, isDirectory, plainObject, readFrontmatter, readJsoncObject, stringList, walkSkills } from "./walk.ts";
import type { SlashCommand } from "../../../packages/protocol/protocol.ts";

const descriptions: Record<string, string> = {
  help: "Show help and available commands",
  clear: "Clear conversation history",
  rewind: "Rewind conversation to an earlier turn",
  compress: "Compress session context",
  settings: "Show current settings",
  bug: "Report a bug or provide feedback",
  exit: "Exit Gemini CLI",
  init: "Initialize project settings",
  memory: "Show or edit project memory",
};

const builtins = Object.keys(descriptions);

function enabled(overrides: unknown, cwd: string): boolean {
  const path = "/" + resolve(cwd).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "") + "/";
  let active = true;
  for (const rule of stringList(overrides)) {
    const target = rule.replace(/^!/, "");
    if (target.endsWith("*") ? path.startsWith(target.slice(0, -1)) : target === path) active = !rule.startsWith("!");
  }
  return active;
}

export const source: AgentCommandSource = {
  builtins,
  descriptions,
  pin: "gemini-cli-0.71.1",
  discover({ home, cwd }: AgentCommandContext): SlashCommand[] {
    const commands: SlashCommand[] = [];
    const budget = createWalkBudget();
    const seen = new Set(builtins);
    const project = cwd ? ancestorsToRepoRoot(cwd, home) : [];
    const disabled = new Set<string>();
    for (const directory of [home, ...project]) {
      const settings = readJsoncObject(join(directory, ".gemini", "settings.json"), true);
      for (const name of stringList(plainObject(settings.skills).disabled)) disabled.add(name.toLowerCase());
    }

    // Gemini resolves collisions by skill name before qualifying the surviving extension commands.
    function scan(root: string, origin: "project" | "user" | "plugin", extension?: string): void {
      if (!isDirectory(root) || budget.reads <= 0) return;
      const add = (fields: Readonly<Record<string, unknown>> | null) => {
        if (typeof fields?.name !== "string" || typeof fields.description !== "string") return;
        const name = fields.name.trim().replace(/[:\\/<>*?"|]/g, "-").replace(/\s+/g, "-");
        const description = fields.description.trim();
        if (!name || !description || seen.has(name) || disabled.has(name.toLowerCase())) return;
        seen.add(name);
        commands.push({
          name: extension ? `${extension}:${name}` : name,
          description: extension ? `[${extension}] ${description}` : description,
          source: "skill", origin,
        });
      };
      add(readFrontmatter(join(root, "SKILL.md"), budget));
      try {
        for (const skill of walkSkills(root, { depth: "one", looseMarkdown: "none", ignoreFiles: false, requireDescription: true, budget })) add(skill.fields);
      } catch { /* A skill directory may disappear during discovery. */ }
    }

    for (const directory of project) {
      scan(join(directory, ".agents", "skills"), "project");
      scan(join(directory, ".gemini", "skills"), "project");
    }
    scan(join(home, ".agents", "skills"), "user");
    scan(join(home, ".gemini", "skills"), "user");
    const extensions = join(home, ".gemini", "extensions");
    const config = readJsoncObject(join(extensions, "extension-enablement.json"), true);
    try {
      for (const entry of readdirSync(extensions, { withFileTypes: true })) {
        if (budget.entries-- <= 0 || budget.reads <= 0) break;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (!enabled(plainObject(config[entry.name]).overrides, cwd ?? home)) continue;
        scan(join(extensions, entry.name, "skills"), "plugin", entry.name);
      }
    } catch { /* Extensions are optional. */ }
    return commands;
  },
};
