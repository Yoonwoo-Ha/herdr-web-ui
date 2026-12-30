/**
 * Another PC's own Ovis reached over SSH (Add PC, by SSH). Over the connection (ssh-link.ts) this server finds the
 * port that Ovis registered there, starts it where a person asked for that, or installs it with the official installer
 * where they asked for that too, and pairs with it as with a PC added by its address: that PC lists this one as a
 * device, which it can revoke. From then on it is an address PC whose address is a socket on this PC (address-pc.ts).
 */
import { lastSaid, type SshLink, SshPcError } from "./ssh-link.ts";
import { AddressPcError, addressBootId, pairAddressPc } from "./address-pc.ts";
import { POSIX_REGISTRATIONS, refuseUnsafe } from "./registry-checks.ts";
import { readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";

/** How far a try may go: only look for an Ovis that runs, start one that is installed, or install one. */
export type SshPcAsk = "look" | "start" | "install";
/** Where that Ovis answers: `origin` on its own loopback, by way of `socket` here. `slot`: the herdr session it registered for, by which it is found again. */
export interface SshPcDoor { readonly origin: string; readonly socket: string; readonly boot: string; readonly slot: string }

const PATHS = `PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH`;
const BEGINS = "ovis-looks", FOUND = "ovis-found";
/**
 * The registrations as the phone apps read them (registry-checks.ts), a `LIVE` line for each whose process still runs, and
 * what would start an installed Ovis there. The check runs the system's own tools, as the one that registers does
 * (systemTools, bridge.ts): a Mac's PATH may put a GNU `stat` first, which reads its options otherwise. What the login shell's own files print stands before the first line, and the
 * last one says that the answer is whole.
 */
const FIND = `${PATHS}
echo; echo ${BEGINS}; uname -s
{ PATH=/usr/bin:/bin:/run/current-system/sw/bin; ${POSIX_REGISTRATIONS}
} | while IFS= read -r l; do printf '%s\\n' "$l"; case "$l" in 'BODY '*) p=$(printf '%s' "\${l##* }" | base64 -d 2>/dev/null | tr -d '\\n' | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p'); test -n "$p" && kill -0 "$p" 2>/dev/null && printf 'LIVE %s\\n' "\${l##* }";; esac; done
herdr status server --json 2>/dev/null </dev/null | grep -q '"running":true' && echo herdr=1
plugins=$(herdr plugin list 2>/dev/null </dev/null)
if printf '%s\\n' "$plugins" | grep -q 'devswha.ovis '; then echo launcher=plugin
elif printf '%s\\n' "$plugins" | grep -q 'devswha.herdr-web-ui '; then echo launcher=plugin-legacy
elif systemctl --user cat ovis.service >/dev/null 2>&1; then echo launcher=systemd
elif test -f "$HOME/Library/LaunchAgents/sh.ovis.server.plist"; then echo launcher=launchd; fi
echo ${FOUND}
`;

const HEADLESS_HERDR = "if command -v setsid >/dev/null 2>&1; then setsid nohup herdr server </dev/null >/dev/null 2>&1 & else nohup herdr server </dev/null >/dev/null 2>&1 & fi";
const STARTS: Readonly<Record<string, string>> = {
  "plugin": "herdr plugin action invoke devswha.ovis.start", "plugin-legacy": "herdr plugin action invoke devswha.herdr-web-ui.start",
  "systemd": "systemctl --user start ovis.service", "launchd": "launchctl kickstart gui/$(id -u)/sh.ovis.server",
};

export const INSTALL = "curl -fsSL https://ovis.sh/install.sh | sh";
const INSTALLED = "ovis-install-exit=";
const INSTALLS = `${PATHS}
script=$(mktemp) || exit 1; trap 'rm -f "$script"' EXIT
if curl -fsSL --max-time 120 https://ovis.sh/install.sh -o "$script" 2>&1 && head -n 1 "$script" | grep -q '^#!/bin/sh'; then OVIS_NO_OPEN=1 sh "$script" </dev/null 2>&1; echo "${INSTALLED}$?"
else echo 'The installer could not be downloaded from ovis.sh'; echo "${INSTALLED}1"; fi
`;

interface Found { own: { port: number; slot: string } | null; launcher: string | undefined; herdr: boolean }
interface Registration { port?: unknown; socket_path?: unknown; managed_remote?: unknown }

/**
 * What `FIND` printed. The Ovis that registered for `slot` (the herdr session it serves) comes first, then that of herdr's
 * default session; one that another PC's older Ovis started there for itself is none.
 */
export function foundThere(answer: string, slot?: string): Found {
  const all = answer.split(/\r?\n/), from = all.indexOf(BEGINS), lines = all.slice(from + 1), system = lines[0]?.trim();
  // no `sh` answers on Windows, and nothing there prints this
  if (from < 0 || system !== "Linux" && system !== "Darwin") throw new SshPcError("unsupported");
  if (!lines.includes(FOUND)) throw new SshPcError("unreachable", { said: lastSaid(lines.join("\n")) });
  try { refuseUnsafe(lines); } catch (error) { throw new SshPcError("unsafe", { said: (error as Error).message }); }
  const live = lines.filter((line) => line.startsWith("LIVE ")).flatMap((line): Registration[] => {
    try { return [JSON.parse(Buffer.from(line.slice(5), "base64").toString("utf8")) as Registration]; } catch { return []; }
  }).filter(({ port, managed_remote }) => Number.isInteger(port) && (port as number) > 0 && (port as number) <= 65_535 && managed_remote !== true);
  const own = live.find(({ socket_path }) => socket_path === slot) ?? live.find(({ socket_path }) => String(socket_path).endsWith("/herdr/herdr.sock")) ?? live[0];
  return { own: own ? { port: own.port as number, slot: String(own.socket_path) } : null, launcher: lines.find((line) => line.startsWith("launcher="))?.slice(9), herdr: lines.includes("herdr=1") };
}

const FIND_MS = 30_000, START_MS = 60_000, INSTALL_MS = 10 * 60_000;

/** The Ovis there: with `slot` the one that this PC was reached at before. `tell` hears what the installer prints. */
async function ovisThere(link: SshLink, ask: SshPcAsk, slot: string | undefined, tell: (text: string) => void): Promise<NonNullable<Found["own"]>> {
  const find = async (): Promise<Found> => foundThere(await link.run(FIND, FIND_MS), slot);
  let found = await find();
  if (!found.own && found.launcher === undefined) {
    // nothing there tells of an Ovis that somebody starts by hand while it does not run. One that has let this PC in is away then, and not missing
    if (slot !== undefined) throw new SshPcError("not_running");
    if (ask !== "install") throw new SshPcError("no_ovis", { command: INSTALL });
    const answer = await link.run(INSTALLS, INSTALL_MS, tell);
    if (!answer.includes(`${INSTALLED}0`)) throw new SshPcError("install", { said: lastSaid(answer.replace(/^ovis-install-exit=.*$/m, "")), command: INSTALL });
    found = await find();
  } else if (!found.own && ask === "look") throw new SshPcError("not_running");
  if (found.own) return found.own;
  const start = found.launcher && STARTS[found.launcher];
  // a plugin is started by a herdr that runs, which starts its plugins itself as it starts
  if (start) await link.run(`${PATHS}\n${found.launcher!.startsWith("plugin") && !found.herdr ? HEADLESS_HERDR : `${start} >/dev/null 2>&1 </dev/null`}\n`, FIND_MS);
  for (const until = performance.now() + START_MS; performance.now() < until;) {
    await Bun.sleep(1000);
    const { own } = await find();
    if (own) return own;
  }
  throw new SshPcError("not_started");
}

/** Signs in over `link` and leads a socket on this PC to the Ovis there: the one of `slot`, as long as that runs. */
export async function openSshPc(link: SshLink, ask: SshPcAsk, slot?: string, tell: (text: string) => void = () => {}): Promise<SshPcDoor> {
  await link.open();
  const { port, slot: found } = await ovisThere(link, ask, slot, tell), socket = await link.forward(port), origin = `http://127.0.0.1:${port}`;
  const boot = await addressBootId(origin, socket);
  if (boot === null) throw new SshPcError("no_forward");
  return { origin, socket, boot, slot: found };
}

/**
 * Pairs with it, and answers the device token it gave. Whoever signs in to that account may start a pairing there, as its
 * own `ovis pair` does; where a shared token is set only that command knows it, and it is asked instead.
 */
export async function pairSshPc(link: SshLink, { origin, socket }: SshPcDoor, label: string): Promise<string> {
  try {
    const started = await fetch(`${origin}/api/devices/pair/start`, {
      method: "POST", unix: socket, redirect: "error", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: "{}", signal: AbortSignal.timeout(15_000),
    });
    const answer = await readCappedJson<{ code?: unknown; error?: { message?: unknown } } | null>(started, REMOTE_LIMITS.bridgeError).catch(() => null);
    const code = started.status === 401 ? /Pairing code: (\d{3}) (\d{3})/.exec(await link.run(`${PATHS}\novis pair 2>/dev/null </dev/null\n`, FIND_MS))?.slice(1).join("") : answer?.code;
    if (typeof code !== "string") throw new SshPcError("no_pairing", typeof answer?.error?.message === "string" ? { said: lastSaid(answer.error.message) } : {});
    return await pairAddressPc(origin, code, label, socket);
  } catch (error) {
    if (error instanceof SshPcError) throw error;
    throw new SshPcError("no_pairing", error instanceof AddressPcError ? {} : { said: lastSaid(String(error)) });
  }
}
