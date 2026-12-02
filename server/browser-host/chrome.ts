/**
 * The Chrome or Edge a server runs for its agents (server/browser-host/host.ts): one already installed on the PC, started
 * headless with a profile of Ovis's own and spoken to over a pipe (`--remote-debugging-pipe`), so no port of it is open
 * to any other program or user of the PC. Every request it makes goes through the server's policy proxy
 * (server/browser-host/proxy.ts), loopback included.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";

const LINUX_NAMES = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge-stable", "microsoft-edge"];

/** where a Mac keeps each, in /Applications or the user's own ~/Applications */
const MAC_APPS = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Chromium.app/Contents/MacOS/Chromium"];
/** where Windows keeps each, per user (LOCALAPPDATA) or for every user (the Program Files folders); Edge is always there */
const WINDOWS_APPS = ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"];

/** the browser program this PC has installed: by the PATH a server was started with on Linux, in the usual places on a Mac or Windows; null when there is none */
export function chromeProgram(platform: string, env: Record<string, string | undefined>, exists: (file: string) => boolean = existsSync): string | null {
  const candidates = platform === "linux"
    ? LINUX_NAMES.flatMap((name) => (env["PATH"] ?? "").split(posix.delimiter).filter((dir) => dir !== "").map((dir) => posix.join(dir, name)))
    : platform === "darwin"
      ? ["/Applications", ...(env["HOME"] ? [posix.join(env["HOME"], "Applications")] : [])].flatMap((root) => MAC_APPS.map((app) => posix.join(root, app)))
      : platform === "win32"
        ? WINDOWS_APPS.flatMap((app) => [env["LOCALAPPDATA"], env["PROGRAMFILES"] ?? env["ProgramFiles"], env["PROGRAMFILES(X86)"] ?? env["ProgramFiles(x86)"]]
          .flatMap((root) => root ? [win32.join(root, app)] : []))
        : [];
  return candidates.find((file) => exists(file)) ?? null;
}

/** how long a started browser may take to answer its first command */
export const START_MS = 30_000;

export interface ChromeStart {
  program: string;
  profile: string;
  /** the policy proxy's port on 127.0.0.1 */
  proxyPort: number;
}

/** the switches it starts with: headless, the pipe, its own profile, and every request through the proxy */
export function chromeArgs({ profile, proxyPort }: Omit<ChromeStart, "program">): string[] {
  return [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", "--password-store=basic", "--use-mock-keychain",
    // loopback too (Chrome lets it bypass a proxy by default), and no QUIC or WebRTC UDP, which a proxy would not see
    `--proxy-server=http://127.0.0.1:${proxyPort}`, "--proxy-bypass-list=<-loopback>", "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "about:blank",
  ];
}

/** what a start that failed said, with the one line that fixes it where it is known */
export function startFailure(stderr: string, code: number | null): string {
  if (/No usable sandbox|setuid sandbox|zygote_host_impl/i.test(stderr)) {
    return "The browser could not start its sandbox, which this Linux restricts: allow it for Chrome (an AppArmor profile, or `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). Ovis never turns the sandbox off.";
  }
  const last = stderr.trim().split("\n").filter((line) => line.trim() !== "").at(-1) ?? "";
  return `The browser did not start (exit ${code ?? "signal"})${last === "" ? "" : `: ${last.slice(0, 300)}`}`;
}

export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export class CdpError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

/** a started browser and its pipe: commands with their answers, and every event */
export class ChromePipe {
  private next = 1;
  private waiting = new Map<number, { done: (result: Record<string, unknown>) => void; failed: (error: Error) => void }>();
  private listeners = new Set<(message: CdpMessage) => void>();
  private ended = false;
  readonly exited: Promise<void>;

  private constructor(private child: ChildProcess, private input: Writable, output: Readable) {
    // a browser gone before it read its pipe fails the write (EPIPE): every command waiting fails, never the server
    input.on("error", (error) => {
      for (const { failed } of this.waiting.values()) failed(new CdpError(`The browser closed: ${error.message}`, -32000));
      this.waiting.clear();
    });
    let buffered = "";
    // a character may be split across two chunks
    const decoder = new TextDecoder();
    output.on("data", (chunk: Buffer) => {
      buffered += decoder.decode(chunk, { stream: true });
      for (let end = buffered.indexOf("\0"); end >= 0; end = buffered.indexOf("\0")) {
        const text = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message: CdpMessage;
        try {
          message = JSON.parse(text) as CdpMessage;
        } catch {
          continue;
        }
        this.receive(message);
      }
    });
    this.exited = new Promise((exited) => child.once("exit", () => {
      this.ended = true;
      for (const { failed } of this.waiting.values()) failed(new CdpError("The browser closed.", -32000));
      this.waiting.clear();
      exited();
    }));
  }

  /** starts the browser; rejects with what it said when it ends before answering */
  static async start(options: ChromeStart, startMs = START_MS): Promise<ChromePipe> {
    const child = spawn(options.program, chromeArgs(options), { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    // heard before anything else: a program that cannot run (gone since it was found) says so only here
    const spawnFailed = new Promise<never>((_, reject) => child.once("error", (error) => reject(new Error(`The browser did not start: ${error.message}`))));
    const input = child.stdio[3] as Writable | null, output = child.stdio[4] as Readable | null;
    if (input === null || output === null) return spawnFailed;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8"); });
    const pipe = new ChromePipe(child, input, output);
    const failed = new Promise<never>((_, reject) => child.once("exit", (code) => reject(new Error(startFailure(stderr, code)))));
    // one that runs but never answers is ended; what rejects then comes with its exit, so the profile is free again
    let late = false;
    const timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, startMs);
    try {
      await Promise.race([pipe.send("Browser.getVersion"), failed, spawnFailed]);
    } catch (error) {
      throw late ? new Error(`The browser did not answer within ${startMs / 1000} s.`) : error;
    } finally {
      clearTimeout(timer);
    }
    return pipe;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get closed(): boolean {
    return this.ended;
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.ended) return Promise.reject(new CdpError("The browser closed.", -32000));
    const id = this.next++;
    return new Promise((done, failed) => {
      this.waiting.set(id, { done, failed });
      this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    });
  }

  listen(listener: (message: CdpMessage) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  close(): void {
    if (this.ended) return;
    this.child.kill("SIGTERM");
  }

  private receive(message: CdpMessage): void {
    if (typeof message.id === "number") {
      const waiting = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) waiting?.failed(new CdpError(message.error.message, message.error.code));
      else waiting?.done(message.result ?? {});
      return;
    }
    for (const listener of [...this.listeners]) listener(message);
  }
}
