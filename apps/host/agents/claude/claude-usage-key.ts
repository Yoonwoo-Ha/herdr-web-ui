import { statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readModelCatalogText } from "../common/model-catalog.ts";

/** An account id as Claude Code writes one, a UUID: a pane's answer carries it, so an email, a path or a token never passes for one */
const ACCOUNT_ID = /^[\w-]{1,64}$/;

/** As the usage report reads it (MAX_READ_BYTES): a larger one names no account there either */
const MAX_CONFIG_BYTES = 1024 * 1024;

const KEPT_MAX = 64;

/** What each config file last said, by its stamp; `key` as signedInKey answers it */
const signedInKeys = new Map<string, { stamp: string; key: string | undefined }>();

/**
 * The key of the usage report's row (`claude:<accountUuid>`) for the account one `.claude.json` names; "" where it names
 * none, null where there is no file, undefined where it cannot be told. Read again only when the file changes, also one
 * that is no JSON or too large; a read that failed is tried again.
 */
function signedInKey(config: string): string | null | undefined {
  let stat;
  try { stat = statSync(config); } catch (error) {
    signedInKeys.delete(config);
    const code = (error as { code?: unknown }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
  // ctime and inode too: a file copied or moved into place can keep the old size and mtime
  const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}:${stat.size}`;
  const known = signedInKeys.get(config);
  if (known?.stamp === stamp) return known.key;
  const source = readModelCatalogText(config, MAX_CONFIG_BYTES);
  if (source === null && stat.size <= MAX_CONFIG_BYTES) return undefined;
  const key = source === null ? undefined : keyIn(source);
  signedInKeys.delete(config);
  signedInKeys.set(config, { stamp, key });
  if (signedInKeys.size > KEPT_MAX) signedInKeys.delete(signedInKeys.keys().next().value!);
  return key;
}

function keyIn(source: string): string | undefined {
  let config: { oauthAccount?: { accountUuid?: unknown } | null } | null;
  try { config = JSON.parse(source) as typeof config; } catch { return undefined; }
  const id = config?.oauthAccount?.accountUuid;
  return typeof id === "string" && ACCOUNT_ID.test(id.trim()) ? `claude:${id.trim()}` : "";
}

/**
 * The usage-report key of the account a Claude Code config directory is signed in as, or null. A default `~/.claude` keeps
 * its `.claude.json` in the home around it, any other directory in itself. CLAUDE_CONFIG_DIR can also name `~/.claude`,
 * and Claude then reads the file inside. The directory does not say which way Claude was started, so where both files are
 * there, both must name the same account: one signed out inside takes no account from the file around it.
 */
export function claudeUsageKey(configDir: string): string | null {
  const own = signedInKey(join(configDir, ".claude.json"));
  const name = basename(resolve(configDir));
  if ((process.platform === "win32" ? name.toLowerCase() : name) !== ".claude") return own || null;
  const around = signedInKey(join(dirname(resolve(configDir)), ".claude.json"));
  if (own === null || around === null) return own || around || null;
  return own === around && own ? own : null;
}
