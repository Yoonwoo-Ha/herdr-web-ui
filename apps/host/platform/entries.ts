/**
 * The server's entry points by name. From source each is its own file that Bun runs; in the compiled
 * binary (scripts/build-server.ts) all of them are one file, `ovis-server <name>` (apps/cli/main.ts).
 */
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Each entry's file only: what runs it is in apps/cli/main.ts, so a module that starts an entry (the supervisor, which an
// update copies and runs by what it imports) does not import every entry's code with this table
export const ENTRIES = {
  // A source supervisor or launcher may start a different release. Both layouts expose this path.
  serve: "server/index.ts",
  managed: "apps/host/managed.ts",
  supervisor: "apps/host/supervisor.ts",
  "launch-plan": "apps/host/launch-plan.ts",
  remote: "apps/host/remote-entry.ts",
  machine: "apps/host/machine-entry.ts",
  plugin: "apps/cli/plugin.ts",
  askpass: "apps/host/ssh-askpass.ts",
  "windows-launch": "apps/host/windows-launch.ts",
  "approval-hook": "apps/host/approvals/relay.ts",
  "codex-shell": "apps/host/approvals/codex-shell.ts",
  "codex-view": "apps/host/approvals/codex-view.ts",
  tui: "apps/tui/main.ts",
  "core-free": "apps/host/herdr-core/core-free.ts",
} as const;

export type EntryName = keyof typeof ENTRIES;

/** Whether this process is the compiled binary: its modules then live in Bun's embedded file system. */
export const COMPILED = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(import.meta.path);

export function serverRoot(compiled = COMPILED): string {
  return compiled ? dirname(process.execPath) : join(import.meta.dir, "../../..");
}
export const ROOT = serverRoot();

/**
 * Where a thread starts, by its file at server/'s top. In the compiled binary every module's import.meta.url is the
 * one bundled file, and a thread's entry is bundled beside it (scripts/server-artifact.ts); from source it is the file.
 */
export function threadEntry(file: string, compiled = COMPILED): URL {
  return compiled ? new URL(file, import.meta.url) : pathToFileURL(join(import.meta.dir, "..", file));
}

export function assetsRoot(env: Record<string, string | undefined> = process.env, root = ROOT): string {
  return env["OVIS_ASSETS"] || root;
}
export const ASSETS = assetsRoot();

/**
 * The environment that makes process.execPath run as Bun itself (`-e`, a script file): the compiled
 * binary is Bun only with BUN_BE_BUN set; from source process.execPath already is Bun.
 */
export const BUN_ENV: Record<string, string> = COMPILED ? { BUN_BE_BUN: "1" } : {};

export function entryCommand(name: EntryName, root = ROOT, compiled = COMPILED): [string, string] {
  return [process.execPath, compiled ? name : join(root, ENTRIES[name])];
}

/** A relay started in a project must not load that project's .env or preloads. */
export function projectSafeCommand(name: EntryName, root = ROOT, compiled = COMPILED): string[] {
  const [bun, entry] = entryCommand(name, root, compiled);
  return compiled ? [bun, entry] : [bun, `--config=${join(root, "bunfig.toml")}`, "--no-env-file", entry];
}
