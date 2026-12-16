/**
 * Asking the running server: its door (the TCP port, or a machine profile's owner socket), its health answers, and what
 * a command says when it does not run.
 */
import { stateDirRefusal } from "../host/services/machines/machine-profile.ts";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { APP_STATE_DIR, CONFIG_FILES, desktopPort, fileVars, GIVEN_STATE_DIR, machineProfile, origin } from "./plugin-context.ts";

const RECORD_MAX_BYTES = 4096;

/**
 * How the record is opened, as apps/host/platform/profile-marker.ts opens the profile's marker: never through a link, never waiting
 * (opening a FIFO for reading would wait for a writer), and never as this process's terminal.
 */
const RECORD_OPEN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);

/**
 * The profile's record at `path`, opened once and asked of that descriptor only: a regular file of at most
 * RECORD_MAX_BYTES, read to its end and never more than one byte past that. null for anything else.
 */
export function profileRecord(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, RECORD_OPEN);
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.size > RECORD_MAX_BYTES) return null;
    const bytes = Buffer.alloc(RECORD_MAX_BYTES + 1);
    let length = 0;
    for (let read = 1; read > 0 && length < bytes.length; length += read) read = readSync(fd, bytes, length, bytes.length - length, length);
    if (length > RECORD_MAX_BYTES) return null;
    return JSON.parse(bytes.toString("utf8", 0, length));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The profile records its owner's unix socket in its state folder (`serve.lock/http.json`, with `door: 1`) and answers only liveness on its TCP
 * port, so the requests to the server go to that socket, addressed as `http://localhost`, the one Host and Origin it takes
 * there. The plugin takes the socket only when the state folder passes the profile's own check (apps/host/services/machines/machine-profile.ts
 * stateDirRefusal), the record names `serve.sock` in the folder's real path, as the profile names it, and `serve.sock`
 * is a socket this account owns and no group or other may write to, not a link. Otherwise null, also when the record is
 * missing, unreadable, larger than RECORD_MAX_BYTES, not a regular file, names no door or another socket, or the folder
 * is absent: the server then counts as not running (appHealth), and no request goes to it.
 */
function ownerDoor(): string | null {
  if (!machineProfile) return null;
  try {
    const dir = realpathSync(APP_STATE_DIR);
    if (stateDirRefusal(dir) !== null) return null;
    const record = profileRecord(join(dir, "serve.lock", "http.json")) as { door?: unknown; socket?: unknown } | null;
    const own = join(dir, "serve.sock");
    if (typeof record !== "object" || record === null || record.door !== 1 || record.socket !== own) return null;
    const socket = lstatSync(own);
    return socket.isSocket() && socket.uid === process.getuid?.() && (socket.mode & 0o022) === 0 ? own : null;
  } catch { return null; }
}

/**
 * The way out when a machine profile is not found because the plugin's settings file sets OVIS_STATE_DIR over the one
 * the command was run with (the file wins, as INSTALL.md documents): the command looked for the owner socket in another
 * folder (#4210). Empty in any other case: also where the file's folder has an owner socket that did not answer.
 */
export function stateDirWayOut(): string {
  const given = GIVEN_STATE_DIR;
  if (!machineProfile || given === "" || serverDoor() !== null || sameDir(given, APP_STATE_DIR)) return "";
  // the last file that sets it is the one that wins
  const setting = CONFIG_FILES.filter((_, index) => "OVIS_STATE_DIR" in fileVars[index]!);
  const file = setting[setting.length - 1];
  if (file === undefined) return "";
  return `${file} sets OVIS_STATE_DIR to ${APP_STATE_DIR}, which wins over ${given}. Run it with that profile's HERDR_PLUGIN_CONFIG_DIR, or set the same OVIS_STATE_DIR in the file.\n`;
}

function sameDir(one: string, other: string): boolean {
  try {
    return realpathSync(one) === realpathSync(other);
  } catch {
    return resolve(one) === resolve(other);
  }
}

export function notRunning(): number {
  process.stderr.write(`Ovis is not running at ${origin}; start it first\n${stateDirWayOut()}`);
  return 1;
}

/**
 * The door of this command: the one its first passing health check went to (appHealth), kept for every later request
 * of the command, so a command never moves from one door to the other.
 */
let commandDoor: string | null | undefined;

export const serverDoor = (): string | null => commandDoor === undefined ? ownerDoor() : commandDoor;

export const serverOrigin = (): string => serverDoor() === null ? origin : "http://localhost";

/**
 * A request on a machine profile's owner socket (`door`), as given but with no `authorization` header: the profile
 * takes its owner on that socket itself, and the plugin sends no token there.
 */
export function ownerFetch(door: string, input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  request.headers.delete("authorization");
  return fetch(request, { unix: door });
}

export function serverFetch(path: string, init: RequestInit = {}, door = serverDoor()): Promise<Response> {
  if (door !== null) return ownerFetch(door, `http://localhost${path}`, init);
  // A desktop command has a verified loopback target; neither a proxy nor a redirect can answer for it.
  const options = desktopPort === null ? init : { ...init, proxy: false, redirect: "error" as const };
  return fetch(`${origin}${path}`, options);
}

export interface AppHealth {
  readonly engineDown: string | null;
  readonly devices: AccountDevices | null;
  readonly tokenRequired: boolean;
  readonly strict: boolean;
  readonly relay: string | null;
  readonly herdrRuntime: string | null;
}

/**
 * For a machine profile it is asked on the owner socket only: with no socket the plugin may take (ownerDoor), it is
 * null and nothing is sent, since the profile answers its TCP port with liveness only. `devices`: the groups the
 * answer lists to its owner (accountDevicesOf); `tokenRequired`: the app let the request in only with its token.
 */
export async function appHealth(): Promise<AppHealth | null> {
  const door = serverDoor();
  if (machineProfile && door === null) return null;
  try {
    const response = await serverFetch("/api/health", { signal: AbortSignal.timeout(1500) }, door);
    if (!response.ok) return null;
    // the port may hold another program's 200 (a kept port that went stale): only the app's answer
    // counts, in the shape every release has sent (apps/host/index.ts)
    const body = await response.json() as { ok?: unknown; herdr?: unknown; auth?: unknown; machine_profile?: unknown; relay?: { phase?: unknown } | null };
    if (body.ok !== true || !appAuth(body.auth)) return null;
    const profile = door === null ? null : body.machine_profile as { runtime_down?: unknown; reason?: unknown } | null | undefined;
    const engine = typeof profile === "object" && profile !== null && typeof profile.runtime_down === "boolean" ? profile : null;
    if ((typeof body.herdr !== "object" || body.herdr === null) && engine === null) return null;
    const herdrRuntime = typeof (body.herdr as { runtime?: unknown } | null | undefined)?.runtime === "string"
      ? (body.herdr as { runtime: string }).runtime
      : null;
    commandDoor = door;
    return {
      engineDown: engine?.runtime_down === true ? (typeof engine.reason === "string" ? engine.reason : "") : null,
      devices: accountDevicesOf(body), tokenRequired: (body.auth as { reason?: unknown }).reason === "token_required",
      // the PC cannot read its own account state and lets only itself in: this command is then no owner to it either
      strict: (body.auth as { reason?: unknown }).reason === "strict",
      relay: typeof body.relay?.phase === "string" ? body.relay.phase : null,
      herdrRuntime,
    };
  } catch {
    return null;
  }
}

export async function health(): Promise<boolean> {
  return (await appHealth()) !== null;
}

/**
 * The app's bridge health at `at` (this command's origin unless named), asked with no token: null unless the answer is the
 * app's own. `init` adds to the request, as `ovis sdk` asks with no proxy and no redirect before a token goes to a host it found.
 */
export async function bridgeHealth(at = origin, init: RequestInit = {}): Promise<{ readonly runtime: string | null } | null> {
  try {
    const response = await fetch(`${at}/api/health?scope=bridge`, { ...init, signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    // another program's JSON can say ok too: only the app's own answer (apps/host/index.ts) counts
    const body = (await response.json()) as { ok?: unknown; auth?: unknown; bridge_protocol?: unknown; runtime?: unknown };
    if (body.ok !== true || !Number.isInteger(body.bridge_protocol) || !appAuth(body.auth)) return null;
    return { runtime: typeof body.runtime === "string" ? body.runtime : null };
  } catch {
    return null;
  }
}

export async function appOnPort(): Promise<boolean> {
  return (await bridgeHealth()) !== null;
}

/** The `auth` the app's health answers carry: whether a token is required and whether this request got in. */
function appAuth(auth: unknown): boolean {
  const fields = auth as { required?: unknown; authenticated?: unknown } | null | undefined;
  return typeof fields?.required === "boolean" && typeof fields.authenticated === "boolean";
}

export async function healthError(): Promise<string | null> {
  try {
    const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { ok?: unknown; error?: { message?: unknown } };
    if (response.ok && body.ok === true) return null;
    return typeof body.error?.message === "string" ? body.error.message : `its health check answered ${response.status}`;
  } catch {
    return "its health check did not answer";
  }
}

/** The devices an owner's health answer lists apart (apps/host/services/access/devices.ts accountGroups). */
interface AccountDevices { readonly unlinked: readonly ShownDevice[]; readonly own_word: readonly ShownDevice[] }

export interface ShownDevice { readonly id: string; readonly label: string }

/** The `account_devices` of a health answer, in the shape this command reads; null without one (an older server, or a caller that is not its owner). */
function accountDevicesOf(body: unknown): AccountDevices | null {
  const groups = (body as { account_devices?: unknown } | null)?.account_devices as Record<string, unknown> | null | undefined;
  const shown = (list: unknown): list is ShownDevice[] => Array.isArray(list)
    && list.every((device) => typeof device?.id === "string" && typeof device.label === "string");
  return typeof groups === "object" && groups !== null && shown(groups["unlinked"]) && shown(groups["own_word"])
    ? { unlinked: groups["unlinked"], own_word: groups["own_word"] } : null;
}
