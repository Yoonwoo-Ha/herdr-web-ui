/**
 * One SSH connection from this PC to another one, by this PC's own `ssh`: its config, keys and agent decide who signs in
 * and where, as in a terminal here. One master signs in once; every command and the forward to the other PC's Ovis go
 * through its control socket. It never asks anything (BatchMode): a host key nobody has confirmed, a password or a
 * passphrase is a failure that names the command for a terminal, since a server that connects again by itself has nobody
 * to ask.
 *
 * The forward ends in a Unix socket in a folder of this account's alone, never on a port: another account of this PC can
 * neither connect to it nor stand in its place and be sent the device token.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { SshPcFailure, SshPcTrouble } from "../../../../packages/protocol/machines.ts";

/** Why a PC is not reached over SSH, for the log and for a client that knows no words of its own for it. */
export const SSH_PC_WORDS: Record<SshPcFailure, [string, number]> = {
  target: ["Enter where ssh goes: user@host, host:port or a name from this PC's SSH config.", 400],
  windows: ["Ovis on Windows cannot reach other PCs over SSH yet. Add that PC by its address or through your account.", 400],
  no_ssh: ["This PC has no ssh command. Install the OpenSSH client, then try again.", 400],
  host_key: ["This PC has not confirmed that PC's host key. Connect once in a terminal on this PC and check the fingerprint, then try again.", 502],
  host_key_changed: ["That PC's host key is not the one this PC knows. Only if you expect that, remove the old key, connect once in a terminal and check the new one.", 502],
  auth: ["That PC took no SSH key of this PC. Ovis signs in with a key and types no password or passphrase.", 502],
  approval: ["Tailscale waits for this SSH login to be approved. Open the link, then try again.", 502],
  unreachable: ["SSH did not reach that PC.", 502],
  unsupported: ["Ovis reaches Linux and macOS over SSH, and that PC runs neither.", 400],
  unsafe: ["Ovis did not trust what that PC says of its own Ovis.", 502],
  no_ovis: ["Ovis is not installed on that PC.", 409],
  not_running: ["Ovis is installed on that PC and does not run.", 502],
  not_started: ["Ovis did not start on that PC. Start or update it there, then try again.", 502],
  install: ["Ovis could not be installed on that PC.", 502],
  no_forward: ["SSH reached that PC, but its Ovis did not answer through it. The SSH server there may not allow forwarding (AllowTcpForwarding).", 502],
  no_pairing: ["Ovis on that PC did not let this one in.", 502],
  added: ["That PC is already added.", 409],
  self: ["That is this PC itself.", 400],
};

export class SshPcError extends Error {
  constructor(readonly failure: SshPcFailure, readonly more: Omit<SshPcTrouble, "failure"> = {}) {
    super(SSH_PC_WORDS[failure][0]);
    this.name = "SshPcError";
  }
  get trouble(): SshPcTrouble { return { failure: this.failure, ...this.more }; }
}

export interface SshDestination { /** as it is saved and shown */ readonly text: string; /** as ssh takes it */ readonly login: string; readonly host: string; readonly port?: number }

/** Letters, digits and `_.+-`, and none begins with a sign: nothing ssh takes for an option, nor a shell of its config (`ProxyCommand … %h`) for anything but a name. */
const NAME = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_.+-]*`;
const DESTINATION = new RegExp(String.raw`^(?:ssh://)?(?:(${NAME})@)?(${NAME}|\[[0-9a-f:.]+\])(?::(\d{1,5}))?/?$`, "iu");

export function sshDestination(value: unknown): SshDestination {
  const [, user, host = "", digits] = (typeof value === "string" && value.length <= 512 && DESTINATION.exec(value.trim())) || [];
  const port = digits === undefined ? undefined : Number(digits), at = user === undefined ? "" : `${user}@`;
  if (host === "" || port !== undefined && (port < 1 || port > 65_535)) throw new SshPcError("target");
  return { text: `${at}${host}${port === undefined ? "" : `:${port}`}`, login: at + host.replace(/^\[|\]$/g, ""), host, ...(port === undefined ? {} : { port }) };
}

/** `ssh` or `ssh-copy-id` as a person types it for that PC. */
const typed = (command: string, { login, port }: SshDestination): string => `${command}${port === undefined ? "" : ` -p ${port}`} ${login}`;

const TAILSCALE_WAITS = /Tailscale SSH requires an additional check/;
const SAID_LINES = 8, SAID_CHARS = 1200;
/** What a program said last, without the colours and cursor moves of a terminal. */
export function lastSaid(text: string): string {
  const lines = Bun.stripANSI(text).replace(/\r/g, "\n").replace(/[^\P{Cc}\n]/gu, "").split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.slice(-SAID_LINES).join("\n").slice(-SAID_CHARS);
}

/** What ssh's last words mean. The other PC may have written some of them (its banner), so no command for a person's terminal is ever taken from them. */
export function sshRefusal(text: string, to: SshDestination): SshPcError {
  const last = lastSaid(text), said = last ? { said: last } : {};
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(text)) return new SshPcError("host_key_changed", said);
  if (/Host key verification failed|host key is known for/.test(text)) return new SshPcError("host_key", { ...said, command: typed("ssh", to) });
  if (TAILSCALE_WAITS.test(text)) return new SshPcError("approval", { ...said, command: typed("ssh", to) });
  if (/Permission denied \(|Too many authentication failures|No more authentication methods/i.test(text)) return new SshPcError("auth", { ...said, command: typed("ssh-copy-id", to) });
  return new SshPcError("unreachable", said);
}

const OPTIONS = ["BatchMode=yes", "ConnectTimeout=15", "ServerAliveInterval=15", "ServerAliveCountMax=3", "ControlPersist=no", "ClearAllForwardings=yes",
  "ForwardAgent=no", "ForwardX11=no", "PermitLocalCommand=no", "RemoteCommand=none", "RequestTTY=no", "LogLevel=INFO"].flatMap((option) => ["-o", option]);
/** So long a sign-in may take, and one that waits for a person in Tailscale. */
const OPENS_MS = 30_000, APPROVAL_MS = 150_000;
const KEPT_CHARS = 16_384, ANSWER_CHARS = 1024 * 1024;

export class SshLink {
  readonly #to: SshDestination;
  readonly #ssh: string;
  #dir = "";
  #master: Subprocess<"pipe", "ignore", "pipe"> | undefined;
  #heard = "";
  #closed = false;
  /** Told once when a connection that was open is lost, and not when it is closed from here. */
  onLost: ((error: SshPcError) => void) | undefined;

  /** `OVIS_SSH` names another ssh than the one on this server's PATH. */
  constructor(to: SshDestination, ssh = process.env["OVIS_SSH"]?.trim() || "ssh") { this.#to = to; this.#ssh = ssh; }

  get to(): SshDestination { return this.#to; }
  /** What ssh says while it signs in: the link that Tailscale waits for, say. */
  said(): string { return lastSaid(this.#heard); }

  async open(): Promise<void> {
    if (process.platform === "win32") throw new SshPcError("windows");
    // a socket's path is short: 104 bytes on macOS, where TMPDIR alone may have 50
    this.#dir = mkdtempSync("/tmp/ovis-ssh-");
    const { login, port } = this.#to;
    let master: Subprocess<"pipe", "ignore", "pipe">;
    try {
      // it lasts as long as its input: a server that is killed outright leaves no connection behind
      master = this.#master = Bun.spawn([this.#ssh, "-T", "-M", "-S", this.#control, ...OPTIONS, ...(port === undefined ? [] : ["-p", String(port)]), "--", login, "sh -c 'exec cat >/dev/null'"],
        { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
    } catch (error) {
      this.close();
      throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new SshPcError("no_ssh") : error;
    }
    let ended = false, isOpen = false;
    const over = Promise.all([master.exited, this.#hear(master.stderr)]).then(() => {
      ended = true;
      if (isOpen && !this.#closed) { const error = sshRefusal(this.#heard, this.#to); this.close(); this.onLost?.(error); }
    });
    const began = performance.now();
    // ssh makes its control socket once it is signed in
    while (!existsSync(this.#control)) {
      const isLate = performance.now() - began > (TAILSCALE_WAITS.test(this.#heard) ? APPROVAL_MS : OPENS_MS);
      if (this.#closed || ended || isLate) { this.close(); throw await this.#refusal(); }
      await Promise.race([over, Bun.sleep(50)]);
    }
    isOpen = true;
    this.#heard = "";
  }

  /** What `script` prints there, run by `sh` whatever the login shell is. `heard` is told each piece as it comes. */
  async run(script: string, timeoutMs: number, heard?: (text: string) => void): Promise<string> {
    const child = Bun.spawn([this.#ssh, ...this.#through, "-T", "--", this.#to.login, "sh -s"], { stdin: new Blob([script]), stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    let answer = "";
    try {
      for await (const piece of child.stdout.pipeThrough(new TextDecoderStream() as never) as ReadableStream<string>) {
        answer += piece;
        heard?.(piece);
        if (answer.length > ANSWER_CHARS) child.kill();
      }
      await child.exited;
    } finally { clearTimeout(timer); }
    // 255 is ssh's own: the connection is gone, and what came is not the whole answer
    if (this.#closed || child.signalCode !== null || child.exitCode === 255) throw new SshPcError("unreachable", answer ? { said: lastSaid(answer) } : {});
    return answer;
  }

  /** The socket on this PC that leads to `port` on that PC's own loopback, and to no other address there. */
  async forward(port: number): Promise<string> {
    const socket = join(this.#dir, "ovis");
    const asked = Bun.spawn([this.#ssh, ...this.#through, "-o", "StreamLocalBindMask=0177", "-O", "forward", "-L", `${socket}:127.0.0.1:${port}`, "--", this.#to.login], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const [code, said] = await Promise.all([asked.exited, new Response(asked.stderr).text()]);
    if (this.#closed) throw new SshPcError("unreachable");
    if (code !== 0) throw new SshPcError("no_forward", { said: lastSaid(said) });
    return socket;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#master?.kill();
    if (this.#dir) rmSync(this.#dir, { recursive: true, force: true });
  }

  get #control(): string { return join(this.#dir, "master"); }
  /** Through the master alone: without it, ssh would sign in anew with another config than the person's. */
  get #through(): string[] { return ["-F", "none", "-S", this.#control, "-o", "ProxyCommand=false"]; }

  async #refusal(): Promise<SshPcError> {
    const error = sshRefusal(this.#heard, this.#to);
    return error.failure === "host_key_changed" ? new SshPcError(error.failure, { ...error.more, ...await this.#forgets() }) : error;
  }
  /** What takes the key that this PC knows out of its list, by what ssh's own config says of that PC: the name it has there, and the file. */
  async #forgets(): Promise<{ command?: string }> {
    const { login, port } = this.#to;
    const asked = Bun.spawn([this.#ssh, "-G", ...(port === undefined ? [] : ["-p", String(port)]), "--", login], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
    const config = await new Response(asked.stdout).text(), of = (name: string): string | undefined => new RegExp(`^${name} (.+)$`, "m").exec(config)?.[1];
    const host = of("hostname"), at = of("port"), name = of("hostkeyalias") ?? (at === undefined || at === "22" ? host : `[${host}]:${at}`), file = of("userknownhostsfile")?.split(" ")[0];
    if (!host || !name) return {};
    const quoted = (word: string): string => /^[\w./:-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
    return { command: `ssh-keygen${!file || file.endsWith("/.ssh/known_hosts") ? "" : ` -f ${quoted(file)}`} -R ${quoted(name)}` };
  }

  async #hear(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    try { for await (const piece of stream) this.#heard = (this.#heard + decoder.decode(piece, { stream: true })).slice(-KEPT_CHARS); } catch { /* it ended with ssh */ }
  }
}
