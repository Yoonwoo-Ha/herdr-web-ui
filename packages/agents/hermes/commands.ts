import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import type { Command, Running } from "../agent.ts";
import { listed, own, skills, yaml } from "../commands.ts";
import { homesOf } from "./homes.ts";

const OWN = {
  approvals: "Set what it asks for before it acts", bg: "Run a prompt in a session of its own", branch: "Branch the conversation", btw: "Ask something aside while it works", clear: "Start a new conversation", compress: "Summarize the conversation to free context",
  context: "Show what fills the context", cron: "Manage what runs at a time", diff: "Show what changed in Git", export: "Export a profile", fast: "Turn fast mode on or off", goal: "Set the lasting goal", heartbeat: "Say something again and again when it rests",
  help: "Show its commands", init: "Write an AGENTS.md for this project", insights: "Show how it is used", kanban: "Show the board of tasks", learn: "Make a skill of something", loop: "Run a prompt again and again", memory: "Look through its memory",
  moa: "Ask several models at once", new: "Start a new conversation", personality: "Choose how it speaks", plan: "Write a plan and do nothing yet", profile: "Show its profile", queue: "Keep a prompt for the next turn", reasoning: "Set how much it thinks",
  refine: "Learn from this conversation", reload: "Read its settings anew", "reload-skills": "Look for skills anew", resume: "Go on with an earlier conversation", retry: "Send the last message again", review: "Have another agent review the work",
  rollback: "Go back to an earlier state of the files", save: "Export the conversation", status: "Show how the session stands", steer: "Say something to it while it works", stop: "Stop what runs in the background", title: "Name the conversation", tools: "Turn its tools on or off",
  usage: "Show what was used", version: "Show its version", worktree: "Manage worktrees", yolo: "Turn off that it asks first",
};

/** Written in small letters with a line between the words. */
const plain = (name: string): string => name.toLowerCase().replace(/[ _]/g, "-").replace(/[^\p{L}\p{N}-]/gu, "").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
export async function commands(folder = process.cwd(), processes: Running["processes"] = [], record?: string): Promise<Command[]> {
  // its conversation stands in the folder that it runs with, whatever profile somebody has chosen since
  const home = record ? dirname(record.slice(0, record.lastIndexOf("#"))) : (await homesOf({ processes }))[0]!, config = await yaml(join(home, "config.yaml")), settings = Object(config["skills"]);
  const values = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.filter((one): one is string => typeof one === "string").map((one) => one.trim()).filter(Boolean);
    if (typeof value !== "string") return [];
    const text = value.trim();
    if (text.startsWith("[")) try { return values(Bun.YAML.parse(text)); } catch { return text ? [text] : []; }
    return text ? [text] : [];
  };
  const disabled = new Set(values(settings.disabled)), userHome = process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] ?? home;
  const expand = (path: string): string => resolve(home, path.replace(/^~(?=\/|$)/, userHome).replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (token, braced, bare) => process.env[braced ?? bare ?? ""] ?? token));
  const roots = [join(home, "skills")];
  if (settings.project_discovery !== false) { let project = resolve(folder); while (!existsSync(join(project, ".git")) && dirname(project) !== project) project = dirname(project); const canonicalProject = await realpath(project).catch(() => project); for (const root of values(settings.trusted_project_dirs)) if (await realpath(expand(root)).catch(() => resolve(expand(root))) === canonicalProject) roots.unshift(join(project, ".hermes", "skills"), join(project, ".agents", "skills")); }
  if (typeof settings.create_dir === "string") roots.push(expand(settings.create_dir));
  roots.push(...values(settings.external_dirs).map(expand));
  const walk = async (root: string): Promise<Command[]> => {
    let room = 5000; const seen = new Set<string>(), visit = async (folder: string): Promise<Command[]> => {
      if (room-- <= 0) return [];
      const place = await realpath(folder).catch(() => null); if (!place || seen.has(place)) return []; seen.add(place);
      const own = await skills(folder, { deep: 1, named: true, told: false }), children = await readdir(folder, { withFileTypes: true }).catch(() => []);
      return [...own, ...(await Promise.all(children.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => visit(join(folder, entry.name))))).flat()];
    }; return visit(root);
  };
  const chosen = new Map<string, { tier: number; command: Command } | null>();
  for (const [tier, root] of [...new Set(roots)].entries()) for (const skill of await walk(root)) {
    const name = plain(skill.name); if (disabled.has(skill.name) || !name) continue;
    const before = chosen.get(name);
    if (before === null) continue;
    if (!before || tier < before.tier) chosen.set(name, { tier, command: { ...skill, name } });
    else if (tier === before.tier && before.command.about !== skill.about) chosen.set(name, null);
  }
  const found = [...chosen.values()].flatMap((entry) => entry?.command ? [entry.command] : []);
  const bundlesDir = join(home, "skill-bundles"), bundleFiles = (await readdir(bundlesDir).catch(() => [])).filter((name) => /\.ya?ml$/.test(name)).sort((a, b) => Number(a.endsWith(".yml")) - Number(b.endsWith(".yml")) || a.localeCompare(b)), bundles = (await Promise.all(bundleFiles.map(async (name) => { const bundle = await yaml(join(bundlesDir, name)), members = Array.isArray(bundle.skills) ? bundle.skills.filter((one: unknown): one is string => typeof one === "string" && one.trim().length > 0) : [], title = typeof bundle.name === "string" ? bundle.name : name.replace(/\.ya?ml$/, ""); return members.length && plain(title) ? [{ name: plain(title), about: typeof bundle.description === "string" ? bundle.description : `Load ${members.length} skills as a bundle` }] : []; }))).flat();
  const quickValue = config.quick_commands, quick = quickValue && typeof quickValue === "object" && !Array.isArray(quickValue) ? own(Object.fromEntries(Object.entries(quickValue).map(([name, value]) => [name, typeof value === "object" && value && "description" in value ? String(value.description) : `Run /${name}`]))) : [];
  return listed(own(OWN), quick, bundles, found);
}
