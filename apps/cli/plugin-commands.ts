/**
 * The commands that run the release Settings installed in their place when there is one (handOn): `link` and
 * `phone-setup`, with what `link` needs of this terminal.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSkillsResponse } from "../../packages/protocol/agent-skills.ts";
import { agentSkillsStatus, installAgentSkills, removeAgentSkills } from "../host/services/agent-skills.ts";
import { buildVersion } from "../host/services/updates/app-revision.ts";
import type { RemoteAccess } from "../../packages/protocol/protocol.ts";
import { activePluginScript } from "./plugin-runtime.ts";
import { discardTyped } from "../../scripts/libc.ts";
import { accountServiceOrigin, DEFAULT_ACCOUNT_SERVICE } from "../host/routes/static.ts";
import { APP_STATE_DIR, env, GIVEN_STATE_DIR, GIVEN_STATE_DIR_VARIABLE, machineProfile, origin, pluginFile, port, ROOT } from "./plugin-context.ts";
import { health, notRunning, ownerFetch, serverDoor, serverFetch } from "./plugin-server.ts";
import { link, pair, pairingParts, pairWithRelay, profileRelayOnly } from "./plugin-pair.ts";

/**
 * Runs the release Settings → Updates installed (its apps/cli/plugin.ts, `active`) with `args` in this terminal, and gives
 * back its exit code: the checkout survives in-app updates, and the release that runs has the command that fits its
 * server. A start or stop run from that release goes the other way, to its checkout's (releaseCheckout). A SIGINT, SIGTERM or SIGHUP sent to this process is passed on, and this process waits for the release, which
 * ends with it and takes back what it handed out (link's code). A Ctrl+C on the terminal they share reaches the release
 * itself too, so it gets that SIGINT twice: every release ends at the first or catches each (link). On Windows a SIGINT
 * is not passed on: there Bun ends a child outright for any signal it is sent, without the clean-up the release's own
 * Ctrl+C gives it, and a Ctrl+C reaches every process of the console anyway.
 * Listening starts before the release does, so a signal that comes while it starts no longer ends this process with the
 * release left running: Bun runs the listener from the event loop, after `child` is set. A release that could not be
 * started has nothing to pass one on to, and the listeners go on every way out.
 */
export async function handOn(active: string, args: readonly string[], rebind: Record<string, string> = {}, cwd = ROOT): Promise<number> {
  let child: Bun.Subprocess | undefined;
  const pass = (signal: NodeJS.Signals) => () => { child?.kill(signal); };
  const handlers = { SIGINT: process.platform === "win32" ? () => undefined : pass("SIGINT"), SIGTERM: pass("SIGTERM"), SIGHUP: pass("SIGHUP") } as const;
  for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
  try {
    // the merged environment as it is (the release may not find a settings file named by a relative path), and the folder
    // this command was run with apart, to name both where it finds no machine profile (stateDirWayOut)
    child = Bun.spawn([process.execPath, active, ...args], { cwd, windowsHide: true, env: { ...env, [GIVEN_STATE_DIR_VARIABLE]: GIVEN_STATE_DIR, ...rebind }, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return await child.exited;
  } finally {
    for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
  }
}

/**
 * `ovis login` opens its sign-in page itself where a person sits at this PC's desktop, as codex login does: never over
 * SSH, with --no-browser (codex's --device-auth), or when the output is not a terminal (a script, a test).
 */
function desktopBrowser(args: readonly string[]): ((url: string) => boolean) | null {
  if (args.includes("--no-browser") || args.includes("--device-auth") || process.stdout.isTTY !== true) return null;
  if ((process.env["SSH_CONNECTION"] ?? "") !== "" || (process.env["SSH_TTY"] ?? "") !== "") return null;
  const desktop = process.platform === "darwin" || (process.platform === "linux" && ((process.env["DISPLAY"] ?? "") !== "" || (process.env["WAYLAND_DISPLAY"] ?? "") !== ""));
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  if (!desktop || Bun.which(opener) === null) return null;
  return (url) => {
    spawn(opener, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    return true;
  };
}

/**
 * Ctrl+C, a supervisor's SIGTERM or the terminal closing (SIGHUP) stop a run that has something to undo on the way out
 * (`link` takes its code back and removes a device the code let in that nobody kept; `join` takes a listing nobody
 * added off the account's list). A signal can come twice (to the process group, and passed on by a checkout's link),
 * so every one is caught, and the clean-up gets ten seconds before the process ends anyway. An output that went away
 * (the terminal closed, a pipe's reader ended) fails the next write. A failed write nobody hears ends the process where
 * it stands, or leaves it running with nobody to read it: it is heard instead, and stops the run as its signal would.
 */
function stopOnSignals(): AbortSignal {
  const stop = new AbortController();
  const halt = (): void => {
    if (stop.signal.aborted) return;
    stop.abort();
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, halt);
  process.stdout.on("error", halt);
  return stop.signal;
}

/** A machine profile's owner calls go to its socket, the door health() passed on (serverDoor), with the origin it takes there. */
function ownerCalls(): { readonly origin: string; readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response> } {
  const door = serverDoor();
  return door === null ? { origin } : { origin: "http://localhost", fetch: (input, init) => ownerFetch(door, input, init) };
}

export async function linkCommand(args: readonly string[]): Promise<number> {
  const active = activePluginScript(ROOT, port, APP_STATE_DIR);
  // Always "link", whichever name it was run by: a release from before `add` and `login` knows only that one
  if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(pluginFile)) return await handOn(active, ["link", ...args]);
  const { link: linkPc, linkSettings } = await import("./plugin-link.ts");
  if (!(await health())) return notRunning();
  const headers: Record<string, string> = {};
  if ((env["OVIS_TOKEN"] ?? "") !== "") headers["authorization"] = `Bearer ${env["OVIS_TOKEN"]}`;
  const signal = stopOnSignals();
  const openBrowser = desktopBrowser(args);
  return linkPc(args, {
    ...(openBrowser === null ? {} : { openBrowser }),
    ...ownerCalls(), headers, signal,
    accountService: accountServiceOrigin(env["OVIS_ACCOUNT_SERVICE_URL"] ?? DEFAULT_ACCOUNT_SERVICE),
    ...linkSettings(env),
    out: (text) => process.stdout.write(text),
    lines: console[Symbol.asyncIterator](),
    // a pipe, a file or a closed stdin confirms nothing, whatever it carries and whenever (`yes | ovis add`)
    terminal: process.stdin.isTTY === true,
    discard: discardTyped,
    isTty: process.stdout.isTTY === true,
  });
}

export async function pairRelayCommand(): Promise<number> {
  const active = activePluginScript(ROOT, port, APP_STATE_DIR);
  if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(pluginFile)) return await handOn(active, ["pair", "--relay"]);
  if (machineProfile) {
    process.stderr.write(`${profileRelayOnly()}\n`);
    return 1;
  }
  // load packages before contacting the server so a broken checkout changes nothing
  const { linkSettings } = await import("./plugin-link-local.ts");
  if (!(await health())) return notRunning();
  const headers: Record<string, string> = {};
  if ((env["OVIS_TOKEN"] ?? "") !== "") headers["authorization"] = `Bearer ${env["OVIS_TOKEN"]}`;
  const signal = stopOnSignals();
  return pairWithRelay({
    ...ownerCalls(), headers, signal,
    accountService: null,
    ...linkSettings(env),
    out: (text) => process.stdout.write(text),
    lines: console[Symbol.asyncIterator](),
    terminal: process.stdin.isTTY === true,
    isTty: process.stdout.isTTY === true,
  });
}

function skillLines(status: AgentSkillsResponse): string {
  const lines = [`this ovis: ${status.app_version}`];
  for (const skill of status.skills) {
    lines.push(skill.name);
    for (const copy of skill.copies) {
      const state = copy.state === "installed" ? `installed ${copy.version ?? "(unstamped)"}` : copy.state === "customized" ? "customized (yours: Ovis leaves it as it is)" : "not installed";
      lines.push(`  ${copy.path}: ${state}`);
    }
  }
  if (status.removed) lines.push("removed: Ovis installs none until you run ovis skill install");
  return `${lines.join("\n")}\n`;
}

/**
 * `ovis skill`: the agent skills of the release that runs (handOn, as link does), so a copy it writes matches that ovis;
 * the same files and record as the server's Settings → Agents (apps/host/services/agent-skills.ts).
 */
export async function skillCommand(args: readonly string[]): Promise<number> {
  // as the server's start and /api/agent-skills: the machine profile keeps no agent skills
  if (machineProfile) {
    process.stderr.write("ovis skill: the machine profile keeps no agent skills, so nothing was read or changed\n");
    return 1;
  }
  const active = activePluginScript(ROOT, port, APP_STATE_DIR);
  if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(pluginFile)) return await handOn(active, ["skill", ...args]);
  const json = args.includes("--json");
  const words = args.filter((arg) => arg !== "--json");
  const action = words[0] ?? "status";
  if (words.length > 1 || (action !== "status" && action !== "install" && action !== "remove")) {
    process.stderr.write(`ovis skill: unexpected argument ${words.at(-1)}\nRun ovis skill --help for what it takes.\n`);
    return 2;
  }
  // the settings files merged in, as the server started from them reads CLAUDE_CONFIG_DIR and XDG_CONFIG_HOME
  const places = { home: homedir(), env, version: buildVersion() };
  let status: AgentSkillsResponse;
  try {
    status = action === "install" ? installAgentSkills(places, { automatic: false }) : action === "remove" ? removeAgentSkills(places) : agentSkillsStatus(places);
  } catch (error) {
    process.stderr.write(`ovis skill ${action}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  process.stdout.write(json ? `${JSON.stringify(status)}\n` : skillLines(status));
  return 0;
}

export async function browserCommand(args: readonly string[], path: string): Promise<number> {
  const active = activePluginScript(ROOT, port, APP_STATE_DIR);
  if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(pluginFile)) return await handOn(active, ["browser", ...args], {}, process.cwd());
  // Keep status and stop usable when an interrupted checkout has no dependencies.
  const { runBrowserCommand } = await import("./browser-command.ts");
  return runBrowserCommand(args, APP_STATE_DIR, { ...env, PATH: path });
}

export async function phoneSetup(): Promise<number> {
  const active = activePluginScript(ROOT, port, APP_STATE_DIR);
  if (active !== join(resolve(ROOT), "scripts", "plugin.ts") && resolve(active) !== resolve(pluginFile)) return await handOn(active, ["phone-setup"]);
  const parts = machineProfile ? null : await pairingParts();
  process.stdout.write(`Phone setup\n\n${parts === null ? profileRelayOnly() : `App on this PC: ${link(origin)}`}\n`);
  let code = 0;
  if (parts === null) code = 0;
  else if (!(await health())) {
    process.stdout.write("The app is not running. Run the Start Ovis action, then reopen Phone setup.\n");
    code = 1;
  } else {
    const headers: Record<string, string> = {};
    if (env["OVIS_TOKEN"]) headers["authorization"] = `Bearer ${env["OVIS_TOKEN"]}`;
    try {
      const response = await serverFetch("/api/access", { headers, signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`access request failed (${response.status})`);
      const access = await response.json() as RemoteAccess;
      if (!access.tailscale.serving_url) {
        if (access.tailscale.serve_command) process.stdout.write(`To make a phone address, run this on the PC, then reopen Phone setup:\n\n  ${access.tailscale.serve_command}\n\n`);
        else process.stdout.write("For a phone address, set up Tailscale on both devices, or use your own HTTPS proxy. Settings → Phone shows the connection options.\n\n");
      }
      code = await pair([], parts);
    } catch {
      process.stderr.write("Could not read phone setup. Check the app's token and connection, then reopen this pane.\n");
      code = 1;
    }
  }
  if (process.stdin.isTTY) {
    process.stdout.write("\nPress Enter to finish. Reopen Phone setup for a fresh pairing code.\n");
    await new Promise<void>((done) => { process.stdin.once("data", () => done()); process.stdin.resume(); });
    process.stdin.pause();
  }
  return code;
}
