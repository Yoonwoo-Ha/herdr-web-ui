/**
 * Another computer of the person's, reached by SSH, as far as their Chrome there needs it (own-chromes.ts). Nothing is put on it. For as
 * long as the connection lives a shell there does the few things that are written below, and a port of its own 127.0.0.1 leads to a
 * socket here (own-extension.ts door).
 *
 * It is the person's own way there: their ssh with their configuration and their keys, as `ssh <name>` in a terminal of theirs. Nobody
 * is asked for a password, and no key of a computer is taken that ssh does not know.
 *
 * This PC may have their Chrome, too. The shell and the port are here then, and all else is the same.
 */
import { type AddressInfo, createConnection, createServer, isIP, type Server } from "node:net";
import * as z from "zod/mini";
import type { Place } from "../../../../packages/browser/sites.ts";
import type { OwnBrowserId } from "../../../../packages/protocol/browser-control.ts";
import { inTime } from "./chrome-cdp.ts";
import { EXTENSION } from "./own-extension.ts";

/** This PC itself among the computers: no ssh would take that for a name. */
export const THIS_PC = "-";

/**
 * How each of their browsers is found there: on a Mac by the name of its `app`, and by its `folder` of profiles; on Linux by its program and
 * that folder, if it is made for that. `runs`: what is in the name of its program as it runs.
 */
const BROWSERS: Record<OwnBrowserId, { readonly app: string; readonly folder: string; readonly linux?: { readonly program: string; readonly folder: string }; readonly runs: string }> = {
  chrome: { app: "Google Chrome", folder: "Google/Chrome", linux: { program: "/opt/google/chrome/google-chrome", folder: "google-chrome" }, runs: "hrome" },
  aside: { app: "Aside", folder: "Aside", runs: "Aside" },
};

export interface FarOptions {
  /** which of their browsers is looked for there: Chrome, where it is not said */
  readonly browser?: OwnBrowserId | undefined;
  /** as ssh knows it, or THIS_PC */
  readonly host: string;
  /** the socket here */
  readonly socket: string;
  /** another configuration than the person's own: a trial's */
  readonly config?: string | undefined;
  /** the program and the folder with its profiles: a trial's. No other one is looked for then */
  readonly program?: string | undefined;
  readonly data?: string | undefined;
  /** The connection before this one, by its `self`. A computer that was asleep may hold that open still: it is ended there. */
  readonly before?: string | undefined;
}

/** Why a computer is not reached: it wants more than a key, ssh does not know it for sure, nothing answers there, or it does but its remote login does not, it gives no port, or has another kind of system. */
export type Unreached = "key" | "unknown" | "silent" | "login" | "port" | "system";
export class NotReached extends Error {
  constructor(readonly why: Unreached, said: string) { super(said || `the computer is not reached: ${why}`); }
}

/** What stands there of their Chrome. */
export interface Found {
  readonly mac: boolean;
  /** it is installed, and it is open */
  readonly there: boolean;
  readonly open: boolean;
  /** its first number, as it was open last */
  readonly version: number;
  /** they are signed in at its screen */
  readonly screen: boolean;
  /** the profile that they used last, and the version of the extension in each that has it */
  readonly last: string | undefined;
  readonly having: ReadonlyMap<string, string>;
  /** what each profile is called there */
  readonly profiles: ReadonlyMap<string, string>;
}

export interface Far extends Place {
  /** the port there that leads here */
  readonly port: number;
  looks(): Promise<Found>;
  /** Hands these arguments to the Chrome that is open there, as a second start of it would. They stand in no list of programs. */
  hands(args: readonly string[]): Promise<void>;
  /** Opens it as they would, and in front of nothing. */
  opens(): Promise<void>;
  /** the program there that keeps this connection, if there is one */
  readonly self: string;
  /** the connection has ended */
  readonly ended: Promise<void>;
  close(): void;
}

const ANSWERS_MS = 15_000;
/** A line of `ifconfig` or of `ip` that has an address, and what it says of that: the address, the other end of a line from one point to another, and the bits of both. */
const ADDRESS = /^(?:\d+: \S+)?\s+inet6? (.*)/, NETWORK = /^([\d.:a-f]+)(?:%[^\s/]+)?(?: (?:peer|-->) ([\d.:a-f]+)(?:%[^\s/]+)?)?(?:\/(\d+)| netmask 0x([\da-f]{1,8})| prefixlen (\d+))(?=\s|$)/;
const coded = (given: string, from: "utf8" | "base64", to: "utf8" | "base64"): string => Buffer.from(given, from).toString(to);
const Profiles = z.record(z.string(), z.object({ name: z.string(), gaia_given_name: z.optional(z.string()), is_using_default_name: z.optional(z.boolean()) }));
/** As Chrome names them itself: by who is signed in there, and by the profile's own name where they gave it one, or are in two. */
function called(given: string): Map<string, string> {
  try {
    const all = Object.entries(Profiles.parse(JSON.parse(given)));
    return new Map(all.map(([profile, { name, gaia_given_name: whose, is_using_default_name: plain }]) =>
      [profile, !whose || whose === name ? name : plain && all.filter(([, other]) => other.gaia_given_name === whose).length === 1 ? whose : `${whose} (${name})`]));
  } catch { return new Map(); }
}
/** None, as a number, where it is not one run of ones. */
const bitsOf = (mask: string): number => { const bits = 32 - Math.log2(2 ** 32 - parseInt(mask, 16)); return Number.isInteger(bits) ? bits : NaN; };
/** The networks that such a line says, each as an address and its bits. An agent could not be kept out of one that is not understood, so that fails. */
function networksOf(line: string): string[] {
  const [, given] = ADDRESS.exec(line) ?? [];
  if (given === undefined) return [];
  const [, own = "", other, bits, mask, prefix] = NETWORK.exec(given) ?? [], ends = other === undefined ? [own] : [own, other], family = isIP(own), most = family === 4 ? 32 : 128;
  const its = mask === undefined ? Number(bits ?? prefix) : bitsOf(mask);
  if (family === 0 || ends.some((end) => isIP(end) !== family) || !(its <= most)) throw new NotReached("system", "it says of a network what is not understood");
  // one of all addresses is that address alone
  return ends.map((end) => `${end}/${its || most}`);
}

/**
 * What the shell does there. It is given on the connection, as all that it is asked: `<number> <what> <for what>`. Each answer is one
 * line, which begins with `mark`: what else the computer says as somebody comes is none.
 */
const shell = (mark: string, ...[program, data, before, app, folder, linux, linuxFolder, runs]: string[]): string => `{
export LC_ALL=C PATH=/usr/bin:/bin:/usr/sbin:/sbin
plain() { printf %s "$1" | base64 --decode; }
says() { printf '%s %s %s\\n' ${mark} "$1" "$(base64 | tr -d '\\n')"; }
# the program there that keeps a connection, by when it began, too: another one may have its number since
self() { [ "$1" -gt 1 ] && echo $1 $(ps -o lstart= -p "$1"); }
before=$(plain '${before}')
[ "$before" ] && [ "$(self "\${before%% *}")" = "$before" ] && kill "\${before%% *}"
its=$PPID
while [ "$its" -gt 1 ]; do case $(ps -o comm= -p "$its") in *sshd*) break ;; esac; its=$(ps -o ppid= -p "$its" | tr -d ' '); done
system=$(uname -s); own=$(plain '${program}'); program=$own; data=$(plain '${data}'); app=$(plain '${app}'); runs=$(plain '${runs}')
case $system in
Darwin)
  [ "$program" ] || for program in "/Applications/$app.app/Contents/MacOS/$app" "$HOME/Applications/$app.app/Contents/MacOS/$app"; do [ -x "$program" ] && break; done
  [ "$data" ] || data="$HOME/Library/Application Support/$(plain '${folder}')" ;;
*)
  [ "$program" ] || program=$(plain '${linux}')
  [ "$data" ] || data="\${XDG_CONFIG_HOME:-$HOME/.config}/$(plain '${linuxFolder}')" ;;
esac
# its lock says which program has it: one that has crashed leaves that behind, and another program may have the number since
opened() { [ -S "$data/SingletonSocket" ] && lock=$(readlink "$data/SingletonLock") && case $(ps -o comm= -p "\${lock##*-}") in *"$runs"*) ;; *) false ;; esac; }
# On Linux their desktop tells their own services which one is their screen. A trial's program knows that itself
screen() { case $system in Darwin) [ "$(stat -f %Su /dev/console)" = "$(id -un)" ] ;; *) [ "$own" ] || opened || systemctl --user show-environment | grep -qE '^(WAYLAND_)?DISPLAY=.' ;; esac; }
look() {
  echo "system $system"
  [ "$program" ] && [ -x "$program" ] && echo there
  opened && echo open
  screen && echo screen
  echo "version $(cat "$data/Last Version")"
  echo "last $(grep -o '"last_used":"[^"]*"' "$data/Local State" | head -n 1 | cut -d '"' -f 4)"
  # what the profiles are called, without the addresses of their accounts. Some an echo makes other signs of a backslash
  printf 'profiles %s\\n' "$(sed -nE 's/"(user_name|gaia_name|gaia_id)":"([^"\\\\]|\\\\.)*"/"\\1":""/g; s/.*"info_cache":(\\{.*\\}),"last_active_profiles".*/\\1/p' "$data/Local State")"
  for one in "$data"/*/Extensions/${EXTENSION}/*/manifest.json; do [ -f "$one" ] && echo "has \${one#"$data"/}"; done
  networks
}
networks() { echo networks; if [ "$system" = Darwin ]; then ifconfig; else ip -o address; fi; }
# not every Linux has nc
hand() {
  at=$(readlink "$data/SingletonSocket")
  if command -v nc >/dev/null; then plain "$1" | nc -U -w 5 "$at"
  else plain "$1" | python3 -c 'import socket, sys; s = socket.socket(socket.AF_UNIX); s.settimeout(5); s.connect(sys.argv[1]); s.sendall(sys.stdin.buffer.read()); print(s.recv(99).decode())' "$at"; fi
}
start() {
  if [ "$own" ]; then nohup "$program" "--user-data-dir=$data" >/dev/null 2>&1 </dev/null &
  # that hands on the environment that it has itself
  elif [ "$system" = Darwin ]; then env -i /usr/bin/open -g -a "$app"
  # by what starts their own services: so it has their screen and their keyring, and does not end with whoever asks for it here. In a scope
  # it lasts as long as any program of it, as Chrome starts itself anew for an update
  else systemd-run --user --collect -p StandardOutput=null -p StandardError=null systemd-run --user --scope --collect "$program"; fi
}
name() { if [ "$system" = Darwin ]; then dscacheutil -q host -a name "$1" | sed -n 's/^ip.*_address: //p'; else getent ahosts "$1" | cut -d ' ' -f 1; fi; }
self "$its" | says 0
while read -r id what one; do
  case $what in
  look) look | says "$id" ;;
  hand) hand "$one" | says "$id" ;;
  start) start; echo | says "$id" ;;
  name) { name "$one"; networks; } | says "$id" & ;;
  networks) networks | says "$id" & ;;
  esac
done
} 2>/dev/null
`;

/** What ssh says of a computer that it does not reach, and with which number it has ended. */
function whyNot(said: string, code: number | null): Unreached {
  if (/Permission denied|Too many authentication failures|no more authentication methods/i.test(said)) return "key";
  if (/host key/i.test(said) || said.includes("IDENTIFICATION HAS CHANGED")) return "unknown";
  if (/forwarding (?:failed|request)|administratively prohibited/i.test(said)) return "port";
  // where it was there, and has no such shell, the number is that shell's: ssh has one of its own for a way that is cut
  if (said.includes("Allocated port")) return code === 255 ? "silent" : "system";
  // something there has refused the connection, or has taken it and said nothing. Which one that was, behind another computer, nobody knows
  return /^(?:ssh: connect to .*: Connection (?:refused|reset by peer)|\w+_exchange_identification: |Connection (?:closed by|reset by|timed out during banner) )/m.test(said) && !said.includes(" UNKNOWN port 65535") ? "login" : "silent";
}

/** A port of this PC's own 127.0.0.1 that leads to the socket, as ssh makes one on another. */
async function leads(socket: string): Promise<Server> {
  const server = createServer({ allowHalfOpen: true }, (from) => {
    const to = createConnection({ path: socket, allowHalfOpen: true });
    for (const [one, other] of [[from, to], [to, from]] as const) one.on("error", () => { other.destroy(); }).pipe(other);
  });
  await new Promise<void>((done, fails) => { server.once("error", fails).listen(0, "127.0.0.1", done); });
  return server;
}

/** Fails with NotReached. */
export async function far({ host, socket, config, program, data, before, browser = "chrome" }: FarOptions): Promise<Far> {
  const here = host === THIS_PC, its = BROWSERS[browser];
  if (!here && host.startsWith("-")) throw new NotReached("silent", "that is no name of a computer");
  const mark = crypto.randomUUID(), port = Promise.withResolvers<number>(), waits = new Map<number, ReturnType<typeof Promise.withResolvers<string>>>();
  const ssh = Bun.spawn(here ? ["/bin/sh"] : [
    "ssh", ...config === undefined ? [] : ["-F", config], "-T", "-a", "-x",
    ...["BatchMode=yes", "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "ControlMaster=no", "ControlPath=none", "RemoteCommand=none", "PermitLocalCommand=no", "ConnectTimeout=10", "ServerAliveInterval=15", "ServerAliveCountMax=4", "ExitOnForwardFailure=no", "LogLevel=INFO"].flatMap((one) => ["-o", one]),
    "-R", `127.0.0.1:0:${socket}`, "--", host, "/bin/sh",
  ], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: process.env });
  /** `stood`: its shell has answered, so that whatever ends it afterwards is a cut */
  let said = "", next = 0, over = false, stood = false;
  const lines = async (stream: ReadableStream<Uint8Array>, hears: (line: string) => void): Promise<void> => {
    const reads = new TextDecoder();
    let rest = "";
    for await (const chunk of stream) {
      const all = `${rest}${reads.decode(chunk, { stream: true })}`.split("\n");
      rest = all.pop()!;
      for (const line of all) hears(line);
    }
  };
  const reads = [
    lines(ssh.stderr, (line) => {
      said = `${said}${line}\n`.slice(-4_000);
      const [, its] = /^Allocated port (\d+) for remote forward/.exec(line) ?? [];
      // the person's own configuration may have it forward others
      if (its !== undefined && line.includes(socket)) port.resolve(Number(its));
      else if (/remote port forwarding failed for listen port 0/.test(line)) port.reject(new NotReached("port", line));
    }),
    lines(ssh.stdout, (line) => {
      const [first, id, answer = ""] = line.split(" ");
      if (first !== mark) return;
      stood = true;
      waits.get(Number(id))?.resolve(coded(answer, "base64", "utf8"));
      waits.delete(Number(id));
    }),
  ];
  const ended = Promise.allSettled([ssh.exited, ...reads]).then(() => {
    over = true;
    for (const one of waits.values()) one.reject(new NotReached(stood ? "silent" : whyNot(said, ssh.exitCode), said.trim().split("\n").at(-1)!));
    waits.clear();
  });
  if (here) leads(socket).then((server) => {
    port.resolve((server.address() as AddressInfo).port);
    void ended.then(() => { server.close(); });
  }, (error: unknown) => { port.reject(new NotReached("port", String(error))); });
  /** One that has just gone is told nothing: Bun says so by throwing, or by a promise that fails. Whoever waits for its answer hears of the end. */
  const sends = (given: string): void => {
    const { stdin } = ssh;
    for (const does of [() => stdin.write(given), () => stdin.flush()]) void (async () => does())().catch(() => undefined);
  };
  /** the shell itself is the first thing that is asked, which says that it is there */
  const asks = (what: string, of = ""): Promise<string> => {
    if (over) return Promise.reject(new NotReached("silent", ""));
    const id = next++, answer = Promise.withResolvers<string>();
    waits.set(id, answer);
    sends(id === 0 ? what : `${id} ${what} ${of}\n`);
    return inTime(answer.promise, ANSWERS_MS).catch((error: unknown) => { throw error instanceof NotReached ? error : new NotReached("silent", "it says nothing"); });
  };
  const close = (): void => ssh.kill();
  port.promise.catch(() => undefined);
  let networks: string[] = [];
  /** It says so with each site that it is asked for, too: somebody may have carried it into another one since, or joined one from it. The lines that are left are what it was asked. */
  const isIn = (answer: string): string[] => {
    const all = answer.split("\n"), at = all.lastIndexOf("networks"), its = at < 0 ? [] : all.slice(at).flatMap(networksOf);
    if (its.length === 0) throw new NotReached("system", "it does not say which networks it is in");
    networks = its;
    return all.slice(0, at);
  };
  /** what is looked up just now */
  const looking = new Map<string, Promise<string[]>>();
  try {
    const [there, self] = await Promise.all([inTime(port.promise, ANSWERS_MS), asks(shell(mark, ...[program, data, here ? "" : before, its.app, its.folder, its.linux?.program, its.linux?.folder, its.runs].map((one = "") => coded(one, "utf8", "base64"))))]);
    const looks = async (): Promise<Found> => {
      const all = isIn(await asks("look")), one = (word: string): string | undefined => all.find((line) => line.startsWith(`${word} `))?.slice(word.length + 1).trim() || undefined;
      return {
        mac: one("system") === "Darwin", there: all.includes("there"), open: all.includes("open"), screen: all.includes("screen"), version: parseInt(one("version") ?? "0"), last: one("last"), profiles: called(one("profiles") ?? ""),
        having: new Map(all.flatMap((line) => { const [, profile, version] = /^has ([^/]+)\/Extensions\/\w+\/([^/_]+)/.exec(line) ?? []; return profile === undefined ? [] : [[profile, version!]]; })),
      };
    };
    return {
      // here it would be the ssh by which somebody has started Ovis itself
      port: there, self: here ? "" : self.trim(), looks, ended, close,
      async hands(args) {
        const said = await asks("hand", coded(["START", "/", "chrome", ...args].join("\0"), "utf8", "base64"));
        if (!said.startsWith("ACK")) throw new Error("their Chrome does not answer");
      },
      async opens() { await asks("start"); },
      networks: () => networks,
      resolve(host) {
        const inNumbers = isIP(host) !== 0;
        if (!inNumbers && !/^[\w.-]+$/.test(host)) return Promise.resolve([]);
        const before = looking.get(host);
        if (before) return before;
        const found = asks(inNumbers ? "networks" : "name", host).then(isIn).then((all) => inNumbers ? [host] : [...new Set(all.filter((one) => isIP(one) !== 0))]), over = (): void => { looking.delete(host); };
        looking.set(host, found);
        // whoever has that name may have it lead somewhere else a moment later
        found.then(over, over);
        return found;
      },
    };
  } catch (error) {
    close();
    throw error instanceof NotReached ? error : new NotReached("silent", said.trim());
  }
}
