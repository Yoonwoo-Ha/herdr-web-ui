/**
 * The settings Ovis read under another name before it took its name (`HERDR_WEB_*`), moved once to the `OVIS_*` names the
 * code reads now. Ovis's own settings files are rewritten in place (renameLegacySettings, scripts/plugin-settings.ts); one
 * set anywhere else (a shell, a service unit) is taken for the run that finds it and dropped from the environment, so
 * nothing that run starts (a terminal, an agent) is handed it. The token is the one that matters most: an install that
 * set it only under the old name would otherwise start with no token at all.
 *
 * Until this move, every `HERDR_WEB_*` name was read as its `OVIS_*` one, so the list is every setting a user may have
 * set: the ones from before the rename, and each one the guide documents that was added after it. Names only a launcher
 * or supervisor sets for its own child are not here: a launcher from before the rename is not run by this release.
 */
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

/** One line per moved name; never the value, which may be the token. */
export function logRenamed(moved: readonly string[]): void {
  for (const legacy of moved) console.error(`renamed ${legacy} to ${RENAMED[legacy]}`);
}
