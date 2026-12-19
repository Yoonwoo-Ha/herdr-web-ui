import { HERDR_MOUSE_SCROLL_LINES } from "../../../packages/protocol/herdr-input.ts";
import { LEAVE_WITHIN_MS, terminalEnv, writeLine } from "../platform/child-io.ts";
import { WatchStreamParser } from "./watch.ts";
import { type HandOff, handOver, UNNAMED } from "../herdr/channel.ts";
import { supportedHerdrVersion } from "../herdr/version.ts";

type Grid = { cols: number; rows: number };

/** Match both ends of this CLI protocol. A daemon's JSON RPC version alone does not describe stdin. */
export function knownWindowsControl(platform: string, daemon: { version: string; protocol: number; runtime?: string }, cli: string): boolean {
  return platform === "win32" && daemon.runtime === undefined && daemon.protocol === 22
    && supportedHerdrVersion(daemon.version) && cli.trim() === `herdr ${daemon.version}`;
}

export async function windowsControlBinary(daemon: { version: string; protocol: number; runtime?: string }): Promise<string | null> {
  if (!knownWindowsControl(process.platform, daemon, `herdr ${daemon.version}`)) return null;
  const command = Bun.which(process.env["OVIS_HERDR_BIN"] || "herdr");
  if (!command) return null;
  const output = async (args: string[]) => {
    const check = Bun.spawn([command, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000, env: terminalEnv() });
    const [code, text] = await Promise.all([check.exited, new Response(check.stdout).text()]);
    return code === 0 ? text : "";
  };
  try {
    if (!knownWindowsControl(process.platform, daemon, await output(["--version"]))) return null;
    const help = await output(["terminal", "session", "control", "--help"]);
    return ["terminal session control", "--cols", "--rows", "--takeover"].every(flag => help.includes(flag)) ? command : null;
  } catch { return null; }
}

/** One or more plain SGR wheel reports (64 up, 65 down) and nothing else: what the browser sends for a wheel (apps/web/src/lib/wheelSteps.ts). */
const WHEEL_REPORTS = /^(?:\x1b\[<6[45];\d{1,5};\d{1,5}M)+$/;
/** herdr's `terminal.scroll` takes a cell as u16s: a report is 1-based, and a number past that is no cell the browser's grid has. */
const CELL_MAX = 0xffff;

/**
 * The control session's commands for what the browser typed. A write made only of wheel reports goes as herdr's own wheel
 * event, the `terminal.scroll` its attach client makes of such a report (herdr's apps/web/src/client/attach.rs, attach_scroll_action): herdr
 * routes it as it routes a wheel over the pane in its own window, as one report in the program's own mouse mode, as arrow
 * keys under alternate scroll, or through its own history. `terminal.input` would type the report's bytes into the program
 * whatever it asked for: a program that asked for no mouse reports would read them as text. Anything else is typed.
 */
export function controlCommands(text: string): object[] {
  if (!WHEEL_REPORTS.test(text)) return [{ type: "terminal.input", text }];
  return [...text.matchAll(/\x1b\[<(6[45]);(\d+);(\d+)M/g)].map(([, button, column, row]) => ({
    type: "terminal.scroll", direction: button === "64" ? "up" : "down", lines: HERDR_MOUSE_SCROLL_LINES, source: "wheel",
    column: Math.min(CELL_MAX, Math.max(0, Number(column) - 1)), row: Math.min(CELL_MAX, Math.max(0, Number(row) - 1)),
  }));
}

/**
 * Sends `commands` in order until one is refused, and tells `hand` once if herdr took any: what it took reached the
 * pane, a prefix of a write it cut short too. true only when it took them all, so a cut-short write still fails, and
 * one the pane's write gate shut out (another connection's typing lease) took none.
 */
export function sendCommands(commands: readonly object[], send: (command: object) => boolean, hand: HandOff): boolean {
  let taken = 0;
  handOver(hand, () => {
    while (taken < commands.length && send(commands[taken]!)) taken++;
    return taken > 0;
  });
  return taken === commands.length;
}

export interface WindowsControlOptions extends Grid {
  command: string;
  socket: string;
  target: string;
  takeover: boolean;
  onFrame(data: string, grid: Grid, full: boolean): void;
  onEnd(held: boolean, reason?: string): void;
}

/** One non-reconnecting child per grant. Never write into a replacement process. */
export class WindowsControl {
  readonly exited: Promise<void>;
  private readonly child;
  private live = true;
  private granted = false;
  private leaving?: ReturnType<typeof setTimeout>;
  private resumeRead?: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  private readonly opening: ReturnType<typeof setTimeout>;
  constructor(options: WindowsControlOptions) {
    // Herdr derives its client socket from the API path and adds the pipe prefix itself.
    const env = terminalEnv({ HERDR_SOCKET_PATH: options.socket.replace(/^\\\\\.\\pipe\\/i, "") });
    delete env["HERDR_SESSION"];
    delete env["HERDR_CLIENT_SOCKET_PATH"];
    this.child = Bun.spawn([options.command, "terminal", "session", "control", options.target,
      "--cols", String(options.cols), "--rows", String(options.rows), ...(options.takeover ? ["--takeover"] : [])],
    { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    const ended = (held: boolean, reason?: string) => {
      if (!this.live || this.leaving) return;
      this.kill();
      options.onEnd(held, reason);
    };
    this.opening = setTimeout(() => ended(false), 15_000);
    this.opening.unref?.();
    const parser = new WatchStreamParser({
      onFrame() {},
      onScreen: (data, cols, rows, full) => {
        if (!this.live || this.leaving || (!this.granted && !full)) return;
        if (!this.granted) clearTimeout(this.opening);
        this.granted = true;
        options.onFrame(data, { cols, rows }, full);
      },
      onEnd: (reason) => {
        ended(/already has an attached client|taken over|takeover/i.test(reason ?? ""), reason);
      },
    });
    const pump = async () => {
      const reader = this.child.stdout.getReader();
      const decoder = new TextDecoder();
      try {
        while (this.live) {
          if (this.resumeRead) await this.resumeRead.promise;
          if (!this.live) break;
          const part = await reader.read();
          if (part.done) break;
          parser.push(decoder.decode(part.value, { stream: true }));
        }
        if (this.live) { parser.push(decoder.decode()); parser.finish(); }
      } finally { reader.releaseLock(); ended(false); }
    };
    this.exited = Promise.all([pump().catch(() => {}), this.child.exited]).then(() => {
      clearTimeout(this.leaving);
      this.live = false;
    });
  }
  private send(frame: object): boolean {
    return this.live && this.granted && !this.leaving && writeLine(this.child.stdin, `${JSON.stringify(frame)}\n`);
  }
  resize(cols: number, rows: number): boolean { return this.send({ type: "terminal.resize", cols, rows }); }
  write(text: string, hand: HandOff = UNNAMED): boolean { return sendCommands(controlCommands(text), (command) => this.send(command), hand); }
  pause(): void { this.resumeRead ??= Promise.withResolvers<void>(); }
  resume(): void { this.resumeRead?.resolve(); this.resumeRead = undefined; }
  leave(): void {
    if (this.leaving) return;
    this.resume();
    // The control CLI reads release on the same stdin as the input it accepted.
    if (!this.send({ type: "terminal.release" })) { this.kill(); return; }
    this.leaving = setTimeout(() => this.kill(), LEAVE_WITHIN_MS);
  }
  kill(): void {
    if (!this.live) return;
    this.live = false;
    clearTimeout(this.opening);
    clearTimeout(this.leaving);
    this.resume();
    this.child.kill();
  }
}
