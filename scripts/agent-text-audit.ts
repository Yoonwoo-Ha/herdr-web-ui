// bun scripts/agent-text-audit.ts [revision]  —  JSON inventory of that tree or the current checkout.
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

export function kindOf(path: string) {
  if (/^\.coderabbit\.ya?ml$/.test(path) || path === ".github/review-rules.json") return "review";
  if (/(^|\/)(?:AGENTS(?:\.override)?\.md|CLAUDE(?:\.local)?\.md|GEMINI\.md|\.cursorrules|\.windsurfrules|\.github\/copilot-instructions\.md)$/.test(path)
    || /(^|\/)(?:\.(?:claude|cursor|windsurf)\/rules|\.clinerules|\.rules|\.github\/instructions)\//.test(path)
    || /(^|\/)(?:\.cursor\/BUGBOT|\.gemini\/styleguide|\.greptile\/rules)\.md$/.test(path)) return "instructions";
  if (/\.mdc$/i.test(path)) return "rule";
  if (/^skills\/|(^|\/)\.[^/]+\/skills\//.test(path)) {
    if (!/\.(?:md|mdx|txt|rst)$/i.test(path)) return "skill-asset";
    return path.startsWith("skills/") ? "distributed-skill" : "project-skill";
  }
  if (/(^|\/)SKILL\.md$/i.test(path)) return "project-skill";
  if (/\.(?:markdown|md|mdx|rst)$|(?:^|\/)llms(?:-full)?\.txt$/i.test(path)) return "document";
  return undefined;
}

export type Entry = { path: string; kind: NonNullable<ReturnType<typeof kindOf>>; bytes: number };

type Guidelines = { enabled?: boolean; filePatterns?: (string | { files: string | string[] })[] };
type CodeRabbit = {
  tone_instructions?: string;
  reviews?: { path_instructions?: { path: string; instructions: string }[]; behavior?: { code_guidelines?: Guidelines } };
  knowledge_base?: { code_guidelines?: Guidelines };
};

/** Potential automatic context. The experiment measures actual reads separately. */
export function contextBytes(paths: readonly string[], read: (path: string) => string): Map<string, number> {
  const sizes = new Map<string, number>();
  function add(source: string, text: string | undefined) {
    if (text?.trim()) sizes.set(source, (sizes.get(source) ?? 0) + Buffer.byteLength(text));
  }
  for (const path of paths) {
    const kind = kindOf(path);
    if (kind === "instructions" || (kind === "project-skill" && /(^|\/)\.(?:agents|claude|codex|cursor|gemini|github)\/skills\/[^/]+\/SKILL\.md$/.test(path))) {
      add(path, read(path));
    }
    if (!/^\.coderabbit\.ya?ml$/.test(path)) continue;
    const config = Bun.YAML.parse(read(path)) as CodeRabbit | null;
    add(`${path}#tone`, config?.tone_instructions);
    for (const rule of config?.reviews?.path_instructions ?? []) add(`${path}#${rule.path}`, rule.instructions);
    const guidelines = config?.reviews?.behavior?.code_guidelines ?? config?.knowledge_base?.code_guidelines;
    if (guidelines?.enabled === false) continue;
    const patterns = (guidelines?.filePatterns ?? []).flatMap((entry) => typeof entry === "string" ? entry : entry.files);
    const globs = patterns.map((pattern) => new Bun.Glob(pattern));
    for (const candidate of paths) {
      if (/(^|\/)(?:AGENT|REVIEW)\.md$/.test(candidate) || globs.some((glob) => glob.match(candidate))) {
        add(`${path}#${candidate}`, read(candidate));
      }
    }
  }
  return sizes;
}

function records(cwd: string, ...args: string[]): string[] {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw result.error ?? new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

export function checkoutPaths(cwd = root): string[] {
  return records(cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
}

export function inventory(revision?: string, cwd = root): Entry[] {
  const files = revision === undefined ? checkoutPaths(cwd) : records(cwd, "ls-tree", "-rlz", "--end-of-options", revision);
  const rows: Entry[] = [];
  for (const record of files) {
    const tab = revision === undefined ? -1 : record.indexOf("\t");
    const path = record.slice(tab + 1);
    const kind = kindOf(path);
    if (!kind) continue;
    const bytes = tab === -1
      ? lstatSync(join(cwd, path), { throwIfNoEntry: false })?.size
      : Number(record.slice(0, tab).split(/\s+/).at(-1));
    if (bytes !== undefined && Number.isFinite(bytes)) rows.push({ path, kind, bytes });
  }
  return rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

if (import.meta.main) console.log(JSON.stringify(inventory(process.argv[2]), null, 2));
