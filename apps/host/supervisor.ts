import { legacyLaunch } from "./platform/adopt-legacy-env.ts";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import { readUpdateIpcRequest } from "../../packages/protocol/update.ts";
import { restoreRuntime } from "./herdr-core/runtime-file.ts";
import { defaultStateDir, HANDOVER_EXIT, sameDir, updateStateDir } from "./platform/update-state.ts";
import { herdrMayListen, herdrSocketPath } from "./herdr/client.ts";
import { COMPILED, entryCommand, ROOT } from "./platform/entries.ts";
import { installedBinaryAt, pluginBinaryOf } from "./services/updates/updater.ts";
import { acquireOwnerDirectory } from "./platform/owner-guard.ts";
import { profileFolderRefusal } from "./platform/profile-marker.ts";
import { stateFolderRefusal } from "./platform/state-folder.ts";
import { FAILED_START, ShownFailure, stoppedAt } from "./platform/shown-failure.ts";
import { readStartRefusal } from "./platform/start-refusal.ts";
import { updateChannel, Updater, type Release } from "./services/updates/updater.ts";
import { boundedStop, installMissingRustHost } from "./services/updates/rust-host-install.ts";

/**
 * The checkout of a herdr plugin's launcher from before the rename, when that launcher started this very release (#6546):
 * it names its checkout by its old SOURCE_ROOT setting (legacy-env.ts) and runs the release current.json names under
 * its own spelling of the state dir. Taken only where that spelling is the state dir checked here; any other start (a
 * launcher from after the rename, that launcher's rescue of the previous release, a stale old setting) runs from this
 * release as before.
 */
function legacyCheckout(appStateDir: string, port: number): { root: string; stateDir: string } | null {
  if (legacyLaunch === null || !sameDir(legacyLaunch.stateDir, appStateDir)) return null;
  const root = resolve(legacyLaunch.root);
  try {
    const saved = JSON.parse(readFileSync(join(updateStateDir(root, port, legacyLaunch.stateDir), "current.json"), "utf8")) as { directory?: unknown };
    return typeof saved.directory === "string" && sameDir(saved.directory, ROOT) ? { root, stateDir: legacyLaunch.stateDir } : null;
  } catch { return null; }
}

/** A bridge still running when its startup health check gave up: slow to answer (a busy host), not seen to fail (#6980). */
class SlowStart extends ShownFailure {}
/** how long the last words of a bridge that ended may still be on their way */
const LAST_WORDS_MS = 1_000;

export async function runSupervisor(source?: string) {
  let root = resolve(source ?? ROOT);
  const port = Number(process.env["PORT"] || DEFAULT_PORT);
  const host = process.env["HOST"] ?? "127.0.0.1";
  const probeHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") ? `[${host}]` : host;
  const origin = `http://${probeHost}:${port}`;
  const supervisor = { root, port, directory: ROOT };
  // a folder a machine profile marked is its own: nothing of this launch happens there, the legacy move included
  // (apps/host/platform/profile-marker.ts)
  const marked = profileFolderRefusal(resolve(defaultStateDir(process.env, supervisor)));
  if (marked !== null) {
    console.error(marked);
    process.exit(1);
  }
  // the server's own check of the folder, on its spelling before anything resolves it, before this supervisor writes
  // anything there (its update folder and lock)
  const given = defaultStateDir(process.env, supervisor);
  const refused = stateFolderRefusal(given, process.env);
  if (refused !== null) {
    console.error(refused);
    process.exit(1);
  }
  const appStateDir = resolve(given);
  const socketPath = resolve(herdrSocketPath());
  // under a launcher from before the rename the checkout is the source, and the releases stay under that launcher's
  // spelling of this same state dir, where it finds the next one; its checkout is never run as a bridge (#6546)
  const legacy = source === undefined ? legacyCheckout(appStateDir, port) : null;
  if (legacy !== null) root = legacy.root;
  const bridgeHome = legacy === null ? root : resolve(ROOT);
  const stateDir = updateStateDir(root, port, legacy?.stateDir ?? appStateDir);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // An update's supervisor that the TypeScript launcher of a checkout from before the Rust launcher started (this
  // version's own managed.ts says OVIS_TS_LAUNCHER): that checkout's start and stop are its version's until herdr
  // moves it, so this release's Rust launcher takes over here (apps/cli/plugin.ts launcherHandover) and this chain exits.
  const ownLauncher = process.env["OVIS_TS_LAUNCHER"] === "1";
  delete process.env["OVIS_TS_LAUNCHER"];
  if (typeof process.send === "function" && process.env["OVIS_LAUNCHER"] === "1" && !ownLauncher && resolve(ROOT) !== root) {
    const handover = Bun.spawn([...entryCommand("plugin"), "launcher-handover", String(process.ppid)], {
      cwd: root, windowsHide: true, stdin: "ignore", stdout: "inherit", stderr: "inherit",
    });
    if (await handover.exited === 0) {
      // the old managed.ts exits with this once it was told the supervisor is ready; told otherwise it starts another
      await new Promise<void>((done) => process.send!({ type: "supervisor-ready" }, undefined, undefined, () => done()));
      process.exit(0);
    }
  }
  // A crash or a forced Windows shutdown skips lock cleanup, and the old PID may belong to
  // someone else by now: the lock records the owner's birth, so only a provably gone owner is replaced.
  const lock = acquireOwnerDirectory(join(stateDir, "supervisor.lock"), {
    running: "A managed server is already running for this checkout and port.",
    starting: "Another server is starting. Try again.",
  });
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let active: Release | null = null;
  let switching = true, stopping = false;
  let replacedSwitch: string | null = null;
  // The bridge answers before its first health check has passed here. An install taken in that
  // gap stopped the bridge under the check, and the start failed: commands wait for the start.
  const started = Promise.withResolvers<void>();
  const publish = () => {
    if (updater.status.phase === "error") console.error(`Update failed: ${updater.failureDetail ?? updater.status.error}`);
    // revision_bound_install: this supervisor reads `update-install-revision` and installs only the revision it names
    try { child?.send({ type: "update-status", status: { ...updater.status, revision_bound_install: true }, notes: updater.notes, installed: updater.installed }); } catch {}
  };
  async function stopChild() {
    const prior = child;
    child = null;
    if (!prior || prior.exitCode !== null) return;
    prior.kill("SIGTERM");
    const timer = setTimeout(() => prior.kill("SIGKILL"), 6000);
    await prior.exited;
    clearTimeout(timer);
  }
  /**
   * A herdr TUI that is stopped is no failed start: Settings offers it, and the user starts herdr
   * later.
   */
  async function launch(release: Release | null) {
    if (stopping) throw new Error("Server is stopping");
    const bootId = crypto.randomUUID();
    let refusal: string | null = null;
    const silent = Promise.withResolvers<void>();
    const settings = { OVIS_MANAGED: "1", OVIS_RUNTIME_SWITCH: "1", OVIS_BOOT_ID: bootId, OVIS_STATE_DIR: appStateDir, OVIS_REVISION: release?.revision ?? "" };
    // The selected release can be older than this supervisor. Both layouts expose this installed entry.
    const candidate = Bun.spawn(entryCommand("serve", "."), {
      cwd: release && release.directory !== root ? release.directory : bridgeHome, windowsHide: true, stdin: "ignore", stdout: "inherit", stderr: "inherit",
      env: { ...process.env, ...settings, HERDR_SOCKET: socketPath },
      onDisconnect: () => silent.resolve(),
      ipc(message) {
        refusal ??= readStartRefusal(message);
        if (message?.type === "update-status-request") publish();
        if (message?.type === "runtime-restart" && typeof message.id === "string") {
          const id: string = message.id;
          void started.promise.then(() => {
            if (child === candidate) void restartForRuntime(id);
            else {
              if (switching) replacedSwitch = id;
              console.log("A runtime switch came from a bridge already replaced; the bridge now running started on the saved choice.");
            }
          });
        }
        // an unbound `install` (an older bridge's) is refused: an install names the revision offered
        const request = readUpdateIpcRequest(message);
        if (request) {
          if (request.command === "cancel") updater.cancel(request.install_id);
          else void started.promise.then(() => updater.request(request.command, true, request.command === "install" ? request.expected_revision : undefined, request.command === "install" ? request.install_id : undefined));
        }
      },
      onExit(proc, code) {
        if (child === proc && !switching && !stopping) {
          console.error(`Bridge exited unexpectedly (${code}).`);
          void shutdown(1);
        }
      },
    });
    child = candidate;
    const deadline = Date.now() + 20_000;
    const ours = (body: { web_ui?: { boot_id?: string } }) => body.web_ui?.boot_id === bootId;
    while (Date.now() < deadline && !stopping && candidate.exitCode === null && candidate.signalCode === null) {
      try {
        const bridge = await fetch(`${origin}/api/health?scope=bridge`, { signal: AbortSignal.timeout(1000) });
        const own = await bridge.json() as { web_ui?: { boot_id?: string }; runtime?: string };
        // a bridge from before its own answer carried the boot id (an older checkout a release falls back
        // to): the whole health answer is the only check it can pass, as it always was
        const older = bridge.ok && own.web_ui === undefined;
        if (older || bridge.ok && ours(own)) {
          let ready = !older && (own.runtime === undefined || own.runtime === "herdr") && !await herdrMayListen(socketPath);
          if (!ready) {
            const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) });
            ready = response.ok && ours(await response.json() as { web_ui?: { boot_id?: string } });
          }
          if (ready) {
            try { candidate.send({ type: "bridge-accepted" }); } catch {}
            publish();
            return;
          }
        }
      } catch { /* wait for this exact bridge, never mistake another port owner for it */ }
      await Bun.sleep(100);
    }
    // read before the stop ends it; a bridge a signal ended has no exit code, and is no slow one
    const running = candidate.exitCode === null && candidate.signalCode === null;
    await stopChild();
    if (!running) await Promise.race([silent.promise, Bun.sleep(LAST_WORDS_MS)]);
    const message = refusal ?? FAILED_START;
    throw running ? new SlowStart(message) : new ShownFailure(message);
  }
  let lane: Promise<unknown> = Promise.resolve();
  function exclusive<T>(change: () => Promise<T>): Promise<T> {
    const run = lane.then(change, change);
    lane = run.catch(() => {});
    return run;
  }
  function checkBridge() {
    if (!stopping && (child === null || child.exitCode !== null)) {
      console.error(child === null ? "No bridge is running after a failed change." : `Bridge exited unexpectedly (${child.exitCode}).`);
      void shutdown(1);
    }
  }
  function restartForRuntime(id: string) {
    return exclusive(async () => {
      if (stopping) { console.error("Not switching the runtime: Ovis is stopping."); return; }
      switching = true;
      try {
        await stopChild();
        try { await launch(active); }
        catch (error) {
          if (stopping || !restoreRuntime(appStateDir, port, id)) throw error;
          console.error(`The bridge failed to start on the chosen runtime (${error instanceof Error ? error.message : error}); going back to the previous one.`);
          await stopChild();
          await launch(active);
        }
      } catch (error) {
        console.error(error);
        await shutdown(1);
      } finally { switching = false; checkBridge(); }
    });
  }
  const pluginRoot = process.env["HERDR_PLUGIN_ROOT"];
  const launched = typeof process.send === "function";
  const updater = new Updater({ root, stateDir, autoUpdate: process.env["OVIS_AUTO_UPDATE"] === "1", publish,
    channel: () => updateChannel(process.env, appStateDir),
    pluginCheckout: pluginRoot !== undefined && resolve(pluginRoot) === root,
    // the herdr plugin's launcher runs this compiled server from its checkout's .ovis/server: herdr updates it
    pluginBinary: pluginBinaryOf(process.env["OVIS_PLUGIN_CHECKOUT"], COMPILED),
    installedBinary: installedBinaryAt(root, COMPILED),
    // under a launcher from before the rename this release runs whatever the checkout's state (#6546)
    runningRelease: legacy === null ? undefined : resolve(ROOT),
    notice: process.env["OVIS_SUPERVISOR_FALLBACK"]
      ? "The updated supervisor failed to start, so the previous one is running this version. The next update tries again."
      : undefined,
    async afterInstall() {
      if (!launched || stopping) return;
      console.log("Update installed; handing over to the new supervisor.");
      await shutdown(HANDOVER_EXIT);
    },
    activate(next, commit) {
      return exclusive(async () => {
        switching = true;
        replacedSwitch = null;
        try {
          await stopChild();
          try { await launch(next); commit(); }
          catch (error) {
            await stopChild();
            if (replacedSwitch !== null && restoreRuntime(appStateDir, port, replacedSwitch)) console.error("Going back to the runtime from before the switch made during the update.");
            await launch(active);
            const shown = error instanceof ShownFailure ? error.shown : stoppedAt("restart");
            throw new ShownFailure(`${error instanceof Error ? error.message : error} Previous version restored.`, `${shown} Previous version restored.`);
          }
          active = next;
        } finally { replacedSwitch = null; switching = false; checkBridge(); }
      });
    },
  });
  const rustHostInstall = new AbortController();
  let rustHostTry: { directory: string; done: Promise<void> } | null = null;
  async function shutdown(code: number) {
    if (stopping) return;
    stopping = true; updater.stop(); rustHostInstall.abort();
    // waited for, so that one of the try's group that ignores SIGTERM is still killed past the grace,
    // which an exit now would have dropped with it; past RUST_HOST_STOP_MS this lets go all the same,
    // and a process of the try may still run
    await Promise.all([stopChild(), rustHostTry && boundedStop(rustHostTry.done, rustHostTry.directory)]);
    lock.release();
    process.exit(code);
  }
  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  try {
    active = await updater.initialize();
    try { await launch(active); }
    catch (error) {
      // a launcher from before the rename cannot run its checkout's bridge: it rescues with the previous release, which
      // finds current.json as it was; a stop is no failure of the release
      if (stopping || !active || active.directory === root || legacy !== null) throw error;
      // only a bridge that ended during its start forgets the release; one still running was slow (herdr restoring its
      // panes on a busy host), so the checkout runs this time and the next start tries the release again (#6980)
      const slow = error instanceof SlowStart;
      console.error(slow ? "Saved release did not answer in time; starting the source checkout for this run only." : "Saved release failed; starting the source checkout.", error);
      if (!slow) rmSync(join(stateDir, "current.json"), { force: true });
      active = await updater.initialize(!slow);
      await launch(active);
    }
    switching = false;
    started.resolve();
    updater.start();
    if (active && active.directory !== root && !stopping) {
      const done = installMissingRustHost(active.directory, rustHostInstall.signal);
      if (done !== null) rustHostTry = { directory: active.directory, done };
    }
    process.send?.({ type: "supervisor-ready" });
    console.log(`Managed updates: ${updater.status.auto_update ? "automatic install" : "automatic checks, install from Settings"}`);
  } catch (error) {
    console.error(error);
    await shutdown(1);
  }
}

if (import.meta.main) await runSupervisor(process.env["OVIS_SOURCE_ROOT"] || ROOT);
