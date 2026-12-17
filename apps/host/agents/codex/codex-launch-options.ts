import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YOLO = new Set(["--yolo", "--dangerously-bypass-approvals-and-sandbox"]);

/**
 * local patch 26: what a Codex command line asks for, when it is one a resume can carry whole: an optional
 * `resume <thread>` and `--yolo`. Anything else (a sandbox, an approval policy, `-c`, `--add-dir`, a profile, a remote,
 * a prompt) is null: Codex 0.178 keeps its own report back for those as a plain resume cannot rebuild them
 * (tui/src/startup_orchestration.rs), and neither does Ovis.
 */
export function codexLaunchOptions(argv: readonly string[]): { yolo: boolean; thread: string | null } | null {
  let yolo = false;
  let thread: string | null = null;
  for (let index = 1; index < argv.length; index++) {
    const word = argv[index]!;
    if (YOLO.has(word)) { yolo = true; continue; }
    if (word === "resume" && index === 1) {
      const next = argv[index + 1];
      if (next === undefined || !UUID.test(next)) return null;
      thread = next.toLowerCase();
      index++;
      continue;
    }
    return null;
  }
  return { yolo, thread };
}

/**
 * local patch 26: whether `home` is Codex's default store (`~/.codex`). Codex turns its own report off for any other
 * (a restored shell may lose a command-local CODEX_HOME, tui/src/app/terminal_resume.rs `uses_default_home`).
 */
export function isDefaultCodexHome(home: string, user = homedir()): boolean {
  const fallback = join(user, ".codex");
  if (home === fallback) return true;
  try { return realpathSync(home) === realpathSync(fallback); } catch { return false; }
}

let listedHomes: () => readonly string[] = () => [];

/**
 * local patch 26: where the CODEX_HOMEs Ovis may report a resume for are listed (index.ts: `codex-team-homes.json` in
 * its state folder, `{ "homes": ["/home/me/.codex-team"] }`). None listed: no team Codex is resumed on its own.
 */
export function useTeamHomes(read: () => readonly string[]): void { listedHomes = read; }

/** The listed homes, read from `path`: a missing or unreadable file lists none. */
export function teamHomesFile(path: string): () => readonly string[] {
  return () => {
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      const homes = (value as { homes?: unknown } | null)?.homes;
      return Array.isArray(homes) ? homes.filter((home): home is string => typeof home === "string" && isAbsolute(home)) : [];
    } catch { return []; }
  };
}

export function listedTeamHomes(): readonly string[] { return listedHomes(); }

const real = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };
const inside = (path: string, folder: string): boolean => { const rest = relative(folder, path); return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest)); };

function gitRoot(folder: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * local patch 26: why Ovis may not resume a team Codex by itself, or null when it may. Only a home listed for it, and
 * only where what Codex 0.178 checks before its own report (tui/src/startup_orchestration.rs, app/terminal_resume.rs)
 * can be read and holds: no profile, permission profile or full-disk sandbox in the home's config.toml, no provider
 * whose key comes from the environment, the executable outside the folder, its repository and any writable root, and no
 * exec server named in the shell's environment. What cannot be read is a reason: a person resumes that one instead.
 */
export function teamAutoResumeRefusal(home: string, executable: string, cwd: string, shellEnviron: readonly string[] | null, listed = listedHomes()): string | null {
  const own = real(home);
  if (own === null || !listed.some((entry) => real(entry) === own)) return "home_not_listed";
  if (shellEnviron === null) return "environment_unreadable";
  if (shellEnviron.some((entry) => entry.startsWith("CODEX_EXEC_SERVER_URL="))) return "exec_server";
  let config: Record<string, unknown>;
  try {
    const path = join(own, "config.toml");
    config = existsSync(path) ? Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown> : {};
  } catch { return "config_unreadable"; }
  if (config["profile"] !== undefined || config["default_permissions"] !== undefined || config["permissions"] !== undefined) return "config_profile";
  if (config["sandbox_mode"] === "danger-full-access") return "full_disk_access";
  const provider = typeof config["model_provider"] === "string" ? (config["model_providers"] as Record<string, Record<string, unknown>> | undefined)?.[config["model_provider"]] : undefined;
  if (provider?.["env_key"] !== undefined) return "provider_env_key";
  const program = real(executable);
  const folder = real(cwd);
  if (program === null || folder === null) return "path_unreadable";
  const roots = (config["sandbox_workspace_write"] as { writable_roots?: unknown } | undefined)?.writable_roots;
  const writable = [folder, gitRoot(folder), ...(Array.isArray(roots) ? roots.filter((root): root is string => typeof root === "string").map(real) : [])];
  if (writable.some((root) => root !== null && inside(program, root))) return "executable_writable";
  return null;
}
