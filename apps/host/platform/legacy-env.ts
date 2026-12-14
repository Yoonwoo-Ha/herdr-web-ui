/**
 * The settings Ovis read under another name before it took its name (`HERDR_WEB_*`), moved once to the `OVIS_*` names the
 * code reads now. Ovis's own settings files are rewritten in place (renameLegacySettings, apps/cli/plugin-settings.ts); one
 * set anywhere else (a shell, a service unit) is taken for the run that finds it and dropped from the environment, so
 * nothing that run starts (a terminal, an agent) is handed it. The token is the one that matters most: an install that
 * set it only under the old name would otherwise start with no token at all.
 *
 * Until this move, every `HERDR_WEB_*` name was read as its `OVIS_*` one, so the list is every setting a user may have
 * set: the ones from before the rename, and each one the guide documents that was added after it. Names only a launcher
 * or supervisor sets for its own child are not here: the one a launcher from before the rename sets is read by
 * legacyLauncherStart.
 */
import { homedir } from "node:os";
import { join } from "node:path";

const LEGACY_PREFIX = "HERDR_WEB_";
const SETTINGS = [
  "TOKEN", "TAILSCALE_SERVE_ONLY", "TAILSCALE_OWNER", "TAILSCALE_HTTPS_PORT", "STATE_DIR", "AUTO_UPDATE", "UPDATE_CHANNEL",
  "TELEMETRY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "APP_NAME", "PUSH_SUBJECT", "PASTE_DIR", "MEDIA_ROOTS", "CSP",
  "FRAME_ANCESTORS", "NO_OPEN", "HERDR_BIN", "RUNTIME", "HC_BIN", "LAN_HTTPS_PORT", "LAN_HTTPS_HOST", "LAN_HTTPS_CERT",
  "LAN_HTTPS_KEY", "RELAY_URL", "RELAY_APP_URL", "RELAY_STAGING", "ACCOUNT_SERVICE_URL",
];

/** old name to the name it goes by now */
export const RENAMED: Readonly<Record<string, string>> = Object.fromEntries([
  ...SETTINGS.map((name) => [`${LEGACY_PREFIX}${name}`, `OVIS_${name}`]),
  [`${LEGACY_PREFIX}UI_REF`, "OVIS_REF"],
]);

/**
 * Moves each old name set in `env` to its new name unless that one is set already (the new one wins), and drops the old
 * name either way. Returns the old names whose value it moved.
 */
export function adoptLegacyEnv(env: Record<string, string | undefined>): string[] {
  const moved: string[] = [];
  for (const [legacy, name] of Object.entries(RENAMED)) {
    const value = env[legacy];
    if (value === undefined) continue;
    delete env[legacy];
    if (env[name] !== undefined) continue;
    env[name] = value;
    moved.push(legacy);
  }
  return moved;
}

/**
 * A herdr plugin checkout's launcher from before the rename (0.4.x's server/managed.ts) still starts the active release's
 * server/supervisor.ts after each update. It names its checkout by the old prefix's SOURCE_ROOT, never OVIS_SOURCE_ROOT
 * or OVIS_LAUNCHER, and takes a release only when current.json records it under the state dir by its own spelling
 * (the old prefix's STATE_DIR, else the old name, often the link the state dir's move left). Read before adoptLegacyEnv
 * moves that STATE_DIR; null for any other start (#6546).
 */
export function legacyLauncherStart(env: Record<string, string | undefined>): { root: string; stateDir: string } | null {
  const root = env[`${LEGACY_PREFIX}SOURCE_ROOT`];
  if (env["OVIS_LAUNCHER"] !== undefined || !root) return null;
  return { root, stateDir: env[`${LEGACY_PREFIX}STATE_DIR`] || join(env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "herdr-web-ui") };
}

/** One line per moved name; never the value, which may be the token. */
export function logRenamed(moved: readonly string[]): void {
  for (const legacy of moved) console.error(`renamed ${legacy} to ${RENAMED[legacy]}`);
}
