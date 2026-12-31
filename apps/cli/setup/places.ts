/**
 * Where Ovis stands on a PC. The installers (install.sh, install.ps1) put it at these places, and the desktop app sets it
 * up at the very same ones (setup.ts): a PC has one Ovis, whichever way it came, and each way finds what another one put
 * there. Nothing here needs Bun, as the app's main process reads it too.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

export type Env = Readonly<Record<string, string | undefined>>;

export interface Places {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** `releases/`, and `bin`, the release that runs */
  readonly ovis: string;
  /** the settings file `env`, which its commands and its start read, and what the server keeps */
  readonly settings: string;
  /** what a start records: the server's pid and its log */
  readonly state: string;
}

/** The folder under its Ovis name, or under the name before the rename while only that one exists. */
export function ownFolder(parent: string): string {
  const former = join(parent, "herdr-web-ui"), now = join(parent, "ovis");
  return existsSync(now) || !existsSync(former) ? now : former;
}

export function placesOf(env: Env = process.env, platform: NodeJS.Platform = process.platform, home: string = (platform === "win32" ? env["USERPROFILE"] : env["HOME"]) || homedir()): Places {
  return {
    platform, home,
    ovis: platform === "win32" ? join(env["LOCALAPPDATA"] || join(home, "AppData", "Local"), "ovis") : join(home, ".local", "share", "ovis"),
    settings: ownFolder(join(home, ".config")),
    state: ownFolder(join(home, ".local", "state")),
  };
}

export const serverIn = ({ ovis, platform }: Places): string => join(ovis, "bin", platform === "win32" ? "ovis-server.exe" : "ovis-server");

/** The install says so of itself (install.sh, install.ps1): without it Ovis is a plugin of herdr. */
const RUNTIME_MARK = "runtime";
export const runtimeMark = ({ ovis }: Places): string => join(ovis, RUNTIME_MARK);
/** The desktop app put this Ovis here: it keeps it as new as itself, and takes it off again where it is removed. */
export const appMark = ({ ovis }: Places): string => join(ovis, "by-app");

export interface Installed {
  readonly server: string;
  readonly version: string | null;
  /** on herdr-core, with settings and state of its own; otherwise herdr starts it as its plugin */
  readonly onCore: boolean;
  readonly byApp: boolean;
}

const line = (file: string): string => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };

/** The release that is installed here, by any of the ways, or null. */
export function installedIn(places: Places): Installed | null {
  const server = serverIn(places);
  if (!existsSync(server)) return null;
  let version: string | null = null;
  try {
    const said = (JSON.parse(readFileSync(join(places.ovis, "bin", "ovis-server.json"), "utf8")) as { version?: unknown }).version;
    if (typeof said === "string") version = said;
  } catch { /* one that cannot say its version still runs */ }
  return { server, version, onCore: line(runtimeMark(places)) === "herdr-core", byApp: existsSync(appMark(places)) };
}

/** What the settings file says of `name`, or nothing. */
export function settingOf({ settings }: Places, name: string): string | undefined {
  const said = line(join(settings, "env")).split("\n").filter((one) => one.startsWith(`${name}=`)).at(-1);
  return said?.slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2") || undefined;
}
/** Where the Ovis that is installed keeps its settings, its account and its devices. */
export const stateOf = (places: Places): string => settingOf(places, "OVIS_STATE_DIR") ?? places.settings;

const whole = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };
/**
 * Whether this is the home folder of whoever is signed in, and none that a trial has borrowed (`HOME=…`). What starts Ovis at
 * sign-in has one name for each user, wherever its Ovis stands: one set up elsewhere would take the place of their own.
 */
export const isOwnHome = ({ home }: Places): boolean => { try { return whole(home) === whole(userInfo().homedir); } catch { return false; } };

/** What the commands of an install on herdr-core are told, as its service and the `ovis` command tell them; one that herdr runs finds its folders itself. */
export const commandEnv = (places: Places, onCore: boolean): Record<string, string> =>
  onCore ? { HERDR_PLUGIN_CONFIG_DIR: places.settings, HERDR_PLUGIN_STATE_DIR: places.state } : {};

/** What `ovis status` says in its first line, for every release so far: `running http://127.0.0.1:7317 (pid 4242)` or `down http://…`. */
export function readStatus(output: string): { readonly running: boolean; readonly url: string } | null {
  const [, state, url] = /^(running|down) (https?:\/\/[^\s]+)/m.exec(output) ?? [];
  return state === undefined || url === undefined ? null : { running: state === "running", url };
}

/** -1, 0 or 1; null where one of them is no `X.Y.Z`. A beta comes before its release. */
export function compareReleases(a: string | null, b: string | null): number | null {
  const [one, other] = [a, b].map((text) => /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(text ?? "")?.slice(1).map((part) => part === undefined ? Infinity : Number(part)));
  if (!one || !other) return null;
  for (const [i, part] of one.entries()) if (part !== other[i]) return part < other[i]! ? -1 : 1;
  return 0;
}
