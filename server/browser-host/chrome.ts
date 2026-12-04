/**
 * The Chrome or Edge a server runs for its agents (server/browser-host/host.ts): one already installed on the PC, started
 * headless with a profile of Ovis's own and spoken to over a pipe (`--remote-debugging-pipe`), so no port of it is open
 * to any other program or user of the PC. Every request it makes goes through the server's policy proxy
 * (server/browser-host/proxy.ts), loopback included.
 *
 * Or the browser the person uses (ChromeSocket): one they opened to agents themselves, reached at the socket it names
 * in its profile folder (DevToolsActivePort). Ovis did not start it and never ends it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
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

/** what the server's browser is driven through: commands with their answers, and every event */
export abstract class CdpLink {
  private next = 1;
  protected waiting = new Map<number, { done: (result: Record<string, unknown>) => void; failed: (error: Error) => void }>();
  private listeners = new Set<(message: CdpMessage) => void>();
  protected ended = false;
  abstract readonly exited: Promise<void>;
  /** the browser's process, when Ovis started it */
  abstract readonly pid: number | undefined;
  /** ends the link: a browser Ovis started is ended, the person's own is only let go of */
  abstract close(): void;
  protected abstract write(text: string): void;

  get closed(): boolean {
    return this.ended;
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.ended) return Promise.reject(new CdpError("The browser closed.", -32000));
    const id = this.next++;
    return new Promise((done, failed) => {
      this.waiting.set(id, { done, failed });
      this.write(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  listen(listener: (message: CdpMessage) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** every command waiting fails with `error` */
  protected fail(error: Error): void {
    for (const { failed } of this.waiting.values()) failed(error);
    this.waiting.clear();
  }

  protected receive(message: CdpMessage): void {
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

/** a started browser and its pipe */
export class ChromePipe extends CdpLink {
  readonly exited: Promise<void>;

  private constructor(private child: ChildProcess, private input: Writable, output: Readable) {
    super();
    // a browser gone before it read its pipe fails the write (EPIPE): every command waiting fails, never the server
    input.on("error", (error) => this.fail(new CdpError(`The browser closed: ${error.message}`, -32000)));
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
      this.fail(new CdpError("The browser closed.", -32000));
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

  protected write(text: string): void {
    this.input.write(`${text}\0`);
  }

  close(): void {
    if (this.ended) return;
    this.child.kill("SIGTERM");
  }
}

/**
 * The browser-level WebSocket of the person's own browser, from the DevToolsActivePort file it writes in its profile
 * folder while open to agents (chrome://inspect/#remote-debugging): a port line, then the socket's path. Loopback only.
 */
export async function attachEndpoint(portFile: string): Promise<string> {
  const [port, path] = (await readFile(portFile, "utf8")).split("\n").map((line) => line.trim());
  if (!/^\d{1,5}$/.test(port ?? "") || !/^\/devtools\/browser\/[\w-]+$/.test(path ?? "")) throw new Error("The browser's DevToolsActivePort file does not name a debugging socket.");
  return `ws://127.0.0.1:${port}${path}`;
}

/** the person's own browser over its debugging socket: closing lets go of it, the browser and its tabs stay */
export class ChromeSocket extends CdpLink {
  readonly exited: Promise<void>;
  readonly pid = undefined;

  private constructor(private socket: WebSocket) {
    super();
    socket.addEventListener("message", (event) => {
      try {
        this.receive(JSON.parse(String(event.data)) as CdpMessage);
      } catch {}
    });
    this.exited = new Promise((exited) => socket.addEventListener("close", () => {
      this.ended = true;
      this.fail(new CdpError("The browser closed the connection.", -32000));
      exited();
    }));
  }

  /**
   * Connects to the browser whose DevToolsActivePort file `portFile` is (attachEndpoint); rejects with why it could not,
   * also once `signal` aborts before it answered; `letIn` is told the moment the browser let Ovis in
   */
  static async connect(portFile: string, ms = START_MS, signal?: AbortSignal, letIn?: () => void): Promise<ChromeSocket> {
    const socket = new WebSocket(await attachEndpoint(portFile));
    await new Promise<void>((opened, failed) => {
      // a browser opened from chrome://inspect asks the person to allow each connection: the wait covers their answer
      const timer = setTimeout(() => { socket.close(); failed(new Error(`The browser did not answer within ${ms / 1000} s.`)); }, ms);
      const stop = () => { clearTimeout(timer); socket.close(); failed(new Error("Ovis stopped waiting for it.")); };
      if (signal?.aborted) stop();
      signal?.addEventListener("abort", stop, { once: true });
      socket.addEventListener("open", () => { signal?.removeEventListener("abort", stop); letIn?.(); }, { once: true });
      socket.addEventListener("open", () => { clearTimeout(timer); opened(); }, { once: true });
      socket.addEventListener("close", () => { clearTimeout(timer); failed(new Error("The browser refused the connection (remote debugging is off, or it was not allowed).")); }, { once: true });
    });
    const link = new ChromeSocket(socket);
    // one that let Ovis in but never answers is let go of, never waited for: within the time any start has, however long
    // the person had to let it in
    const answerMs = Math.min(ms, START_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    try {
      await Promise.race([
        link.send("Browser.getVersion"),
        new Promise((_, late) => { timer = setTimeout(() => late(new Error(`The browser did not answer within ${answerMs / 1000} s.`)), answerMs); }),
        new Promise((_, stopped) => { stop = () => stopped(new Error("Ovis stopped waiting for it.")); if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true }); }),
      ]);
    } catch (error) {
      link.close();
      throw error;
    } finally {
      clearTimeout(timer);
      if (stop) signal?.removeEventListener("abort", stop);
    }
    return link;
  }

  protected write(text: string): void {
    this.socket.send(text);
  }

  close(): void {
    if (!this.ended) this.socket.close();
  }
}
