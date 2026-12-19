import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** pi's own rule (config.js getAgentDir, utils/paths.js normalizePath): PI_CODING_AGENT_DIR with `~` and file: URLs expanded, else ~/.pi/agent. */
function piAgentDir(env: Record<string, string | undefined>, home: string): string {
  const dir = env["PI_CODING_AGENT_DIR"];
  if (!dir) return join(home, ".pi", "agent");
  if (dir === "~") return home;
  if (dir.startsWith("~/")) return join(home, dir.slice(2));
  return resolve(/^file:\/\//.test(dir) ? fileURLToPath(dir) : dir);
}

export interface PiKeyFacts {
  /** the host's `process.platform`, or "win32" for a pane on a Windows host */
  platform?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  /** home directory for `~` and default `~/.pi/agent` resolution */
  home?: string | undefined;
  /** the Pi pane's own agent directory (overrides `PI_CODING_AGENT_DIR` / default `~/.pi/agent`) */
  agentDir?: string | undefined;
  /** the text of /proc/version, read only on Linux to tell WSL */
  procVersion?: (() => string) | undefined;
  /** Pi's keybindings.json text; undefined when there is none */
  keybindings?: ((agentDir: string) => string | undefined) | undefined;
}

const VALID_MODIFIERS = new Set(["ctrl", "alt", "shift"]);
const VALID_NAMED_KEYS = new Set([
  "enter", "tab", "space", "backspace", "delete", "insert", "escape", "esc",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
]);
const VALID_CHAR_KEY = /^[a-z0-9`\\[\],=\-.';/]$/;

/** Validates a canonical herdr `pane.send_keys` key name so unsupported Pi bindings fall back safely. */
function isValidHerdrKey(key: string): boolean {
  const parts = key.split("+");
  if (parts.some((part) => part.length === 0)) return false;
  const base = parts.pop()!;
  const mods = new Set<string>();
  for (const mod of parts) {
    if (!VALID_MODIFIERS.has(mod) || mods.has(mod)) return false;
    mods.add(mod);
  }
  if (VALID_NAMED_KEYS.has(base)) return true;
  return mods.size > 0 && VALID_CHAR_KEY.test(base);
}

function readKeybindings(dir: string): string | undefined {
  try { return readFileSync(join(dir, "keybindings.json"), "utf8"); } catch { return undefined; }
}

function pickFollowUpKey(raw: string): string | undefined {
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const bound = record["app.message.followUp"] ?? record["followUp"];
  const list = Array.isArray(bound) ? bound : typeof bound === "string" ? [bound] : [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (isValidHerdrKey(trimmed)) return trimmed;
  }
  return undefined;
}

let cachedProcVersionWsl: boolean | undefined;

/**
 * Pi binds "queue a follow-up message" to Alt+Enter, but to Ctrl+Q on Windows and WSL (Windows Terminal takes Alt+Enter),
 * and `keybindings.json` in its agent directory overrides either. Alt+Enter on WSL is not a Pi key at all: the text typed
 * stays in the box unsent.
 */
export function piFollowUpKey(windowsHost = false, facts: PiKeyFacts = {}): string {
  const platform = facts.platform ?? process.platform, env = facts.env ?? process.env;
  // A remote Windows pane bridged from a Linux/macOS host must not read the local host's keybindings.json.
  if (!(windowsHost && platform !== "win32")) {
    try {
      const agentDir = facts.agentDir ?? piAgentDir(env, facts.home ?? (env.HOME || homedir()));
      const raw = (facts.keybindings ?? readKeybindings)(agentDir);
      if (raw !== undefined) {
        const key = pickFollowUpKey(raw);
        if (key !== undefined) return key;
      }
    } catch { /* unreadable settings: Pi's defaults */ }
  }
  return windowsHost || platform === "win32" || isWsl(platform, env, facts.procVersion) ? "ctrl+q" : "alt+enter";
}

function isWsl(platform: string, env: Record<string, string | undefined>, procVersion?: () => string): boolean {
  if (platform !== "linux") return false;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.WSLENV) return true;
  if (procVersion !== undefined) {
    try { return /microsoft|wsl/iu.test(procVersion()); } catch { return false; }
  }
  if (cachedProcVersionWsl === undefined) {
    try { cachedProcVersionWsl = /microsoft|wsl/iu.test(readFileSync("/proc/version", "utf8")); }
    catch { cachedProcVersionWsl = false; }
  }
  return cachedProcVersionWsl;
}
