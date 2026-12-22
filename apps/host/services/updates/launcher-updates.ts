/**
 * The updater of a server the Rust launcher started (crates/ovis-launcher): the same Updater
 * apps/host/supervisor.ts runs, run here in the server so that nothing beside the launcher stays resident.
 * It speaks to the update API as the supervisor's IPC does (apps/host/services/updates/update-api.ts SupervisorChannel). An
 * install hands the release it built to the launcher (`activate`), which starts it, records it in
 * current.json once it answers, and otherwise starts this release again, told why (OVIS_UPDATE_NOTICE)
 * with the revision in failed.json. This server is stopped either way, so nothing after the hand-over runs here.
 * A compiled server install.sh installed updates the same way from the releases it downloads (apps/host/services/updates/binary-updates.ts),
 * where its launcher points the install's link in place of current.json.
 */
import { readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_PORT } from "../../../../packages/protocol/protocol.ts";
import { readUpdateIpcRequest } from "../../../../packages/protocol/update.ts";
import { installedBinaryUpdates } from "./binary-updates.ts";
import { COMPILED, ROOT } from "../../platform/entries.ts";
import { stoppedAt } from "../../platform/shown-failure.ts";
import { installMissingRustHost } from "./rust-host-install.ts";
import type { SupervisorChannel } from "./update-api.ts";
import { defaultStateDir, updateStateDir } from "../../platform/update-state.ts";
import { installedBinaryAt, pluginBinaryOf, updateChannel, Updater, type Release } from "./updater.ts";

type Env = Record<string, string | undefined>;
/** current.json as an update under the launcher records it: the release, and the one that ran before it, which stays */
type Recorded = Release & { previous_directory?: string };

/** the first launcher protocol whose notices name no path (crates/ovis-launcher PROTOCOL) */
const SHOWN_NOTICE_PROTOCOL = 3;
/** all an earlier launcher says of an update taken back that names none */
const EARLIER_NOTICE = /^The (?:new bridge failed its startup health check|update stopped \d+ times within \d+ minutes of starting)\. Previous version restored\.$/;

/** Why the launcher took an update back (OVIS_UPDATE_NOTICE), in words for every device (shown-failure.ts): its own log has the rest. */
export function launcherNotice(env: Env): string | undefined {
  const notice = env["OVIS_UPDATE_NOTICE"] || undefined;
  if (notice === undefined || Number(env["OVIS_LAUNCHER_PROTOCOL"]) >= SHOWN_NOTICE_PROTOCOL || EARLIER_NOTICE.test(notice)) return notice;
  return `${stoppedAt("restart")} Previous version restored.`;
}

/** Asks the launcher to run `release`: settles only when it refuses, since a launcher that takes it stops this server. */
export function handOver(release: Recorded): Promise<void> {
  return new Promise((_resolve, reject) => {
    const refused = (message: unknown) => {
      const told = message as { type?: unknown; error?: unknown } | null;
      if (told?.type !== "activate-refused") return;
      process.off("message", refused);
      reject(new Error(`The launcher did not start the update: ${String(told.error)}`));
    };
    process.on("message", refused);
    if (!process.send?.({ type: "activate", release })) {
      process.off("message", refused);
      reject(new Error("The launcher is gone, so the update was not started."));
    }
  });
}

/**
 * Removes the releases this updater built that are neither the one running nor the one that ran before it (kept, as the
 * supervisor's updater keeps it): one an update failed to start, and older ones.
 */
export function dropOtherReleases(stateDir: string, keep: (string | undefined)[]): void {
  // compared by real path: macOS's /tmp is /private/tmp, and the folder a process runs in is reported by the latter
  const real = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };
  const kept = new Set<string>();
  for (const path of keep) { const found = path === undefined ? null : real(path); if (found !== null) kept.add(found); }
  try {
    for (const entry of readdirSync(stateDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("release-")) continue;
      const directory = join(stateDir, entry.name);
      const found = real(directory);
      if (found !== null && !kept.has(found)) rmSync(directory, { recursive: true, force: true });
    }
  } catch (error) { console.error("Old update folders were not removed:", error); }
}

export function launcherUpdates(env: Env = process.env): SupervisorChannel {
  const root = resolve(env["OVIS_SOURCE_ROOT"] || ROOT);
  const port = Number(env["PORT"] || DEFAULT_PORT);
  const appStateDir = resolve(defaultStateDir(env));
  const stateDir = updateStateDir(root, port, appStateDir);
  const listeners: ((message: unknown) => void)[] = [];
  const publish = () => {
    if (updater.status.phase === "error") console.error(`Update failed: ${updater.failureDetail ?? updater.status.error}`);
    const message = { type: "update-status", status: { ...updater.status, revision_bound_install: true }, notes: updater.notes, installed: updater.installed };
    for (const listener of listeners) listener(message);
  };
  const pluginRoot = env["HERDR_PLUGIN_ROOT"];
  const binary = installedBinaryUpdates(env);
  // the saved release the launcher found still starting at its deadline (crates/ovis-launcher run): this server runs
  // the checkout in its place for now, and current.json keeps that release for the next start (#6980)
  const kept = env["OVIS_KEPT_RELEASE"] || undefined;
  const updater = new Updater({ root, stateDir, autoUpdate: env["OVIS_AUTO_UPDATE"] === "1", publish,
    channel: () => updateChannel(env, appStateDir),
    pluginCheckout: pluginRoot !== undefined && resolve(pluginRoot) === root,
    pluginBinary: pluginBinaryOf(env["OVIS_PLUGIN_CHECKOUT"], COMPILED),
    installedBinary: binary === undefined && installedBinaryAt(root, COMPILED),
    binary,
    notice: launcherNotice(env),
    // an installed binary's release before the update stays as its installer keeps it (scripts/server-install.ts); a
    // kept release stays too, since the record a rollback puts back names it
    activate: (next) => {
      const previous = updater.release && updater.release.directory !== root ? updater.release.directory : kept;
      return handOver({ ...next, ...(binary === undefined && previous !== undefined ? { previous_directory: previous } : {}) });
    },
  });
  // the launcher accepts this server once its health check passed: an install before then would stop it under the check
  const accepted = Promise.withResolvers<void>();
  process.on("message", (message: unknown) => {
    if ((message as { type?: unknown } | null)?.type === "bridge-accepted") accepted.resolve();
  });
  const rustHost = new AbortController();
  // the server stops on each of these (apps/host/index.ts): the updater's commands run in groups of their own and would outlive it
  const stop = () => { if (rustHost.signal.aborted) return; updater.stop(); rustHost.abort(); };
  for (const event of ["SIGTERM", "SIGINT", "disconnect"] as const) process.once(event, stop);
  // read only once accepted: an update's current.json is written then (crates/ovis-launcher activate), and before it
  // this server would take the release it runs for an old one and remove it
  const ready = accepted.promise.then(() => updater.initialize(kept === undefined)).then((active) => {
    // the folder this server runs from is kept whatever current.json says now (the checkout may have moved since the plan)
    // and the release a launcher that took over from an older checkout runs from (apps/cli/plugin.ts launcherHandover):
    // its launch plan answers the launcher's restore-runtime; and a kept release, which the next start runs
    if (updater.status.managed) dropOtherReleases(stateDir, [resolve(process.cwd()), active?.directory, (active as Recorded | null)?.previous_directory, env["OVIS_LAUNCHER_RELEASE"], kept]);
    // started again after an update failed to start: the status says so as the supervisor's failed install did
    if (env["OVIS_UPDATE_NOTICE"]) { updater.status = { ...updater.status, phase: "error" }; publish(); }
    updater.start();
    if (active && active.directory !== root) void installMissingRustHost(active.directory, rustHost.signal);
    console.log(`Managed updates: ${updater.status.auto_update ? "automatic install" : "automatic checks, install from Settings"}`);
  }, (error: unknown) => console.error("The updater did not start:", error));
  return {
    send(message: unknown) {
      if ((message as { type?: unknown } | null)?.type === "update-status-request") { void ready.then(publish); return; }
      const request = readUpdateIpcRequest(message);
      if (!request) return;
      if (request.command === "cancel") updater.cancel(request.install_id);
      else void ready.then(() => updater.request(request.command, true, request.command === "install" ? request.expected_revision : undefined, request.command === "install" ? request.install_id : undefined));
    },
    onMessage(listener) { listeners.push(listener); },
  };
}
