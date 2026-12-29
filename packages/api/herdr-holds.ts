import { type Hold, inPieces, LEFT, type Took } from "./herdr-terminal.ts";
import { type Grid, same } from "./terminal.ts";

/** Holds one terminal of herdr open: `take` is for one that somebody else holds. */
type Holds = (grid: Grid, take: boolean, took: Took) => Hold;

/** Not the pane this server may have been started from, nor its secrets. */
const environment = (socket: string): Record<string, string | undefined> =>
  ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HERDR|OVIS)_/.test(name))), HERDR_SOCKET_PATH: socket, TERM: "xterm-256color" });

/** What it asks the terminal it runs in, before it attaches: its answer, or 250 ms. An answer later than that is typed into the pane. */
const ASKS = "\x1b[?1016$p\x1b[c", ANSWER = "\x1b[?1016;4$y\x1b[?1;2c", ANSWER_MS = 150;
/**
 * Its own key as it is pressed: plainly, in kitty's way, also with Caps Lock or Num Lock on or with its letter as text, or in xterm's. `ctrl+b q`
 * leaves it, and twice is the key itself for the program. Held or let go of, it is a key like others.
 */
const KEYS = new RegExp(`${"\x1b"}\\[200~[^]*?${"\x1b"}\\[201~|${"\x02"}|${"\x1b"}\\[(?:(\\d+)(?:::(\\d+))?;(?:5|69|133|197)(?::1)?(?:;[\\d:]+)?u|27;5;98~)`, "g"), LEAVE = "\x02q";
/** Kitty's way names the letter, and where it is on an English keyboard. That place counts where the letter is not Latin: ctrl+ㅠ is ctrl+b. */
const isB = (letter: number, place: number): boolean => letter === 98 || (place === 98 && letter >= 0x370 && !/\p{Script=Latin}/u.test(String.fromCodePoint(letter)));
/** What is typed, with that key twice, and once in a paste, where it is text. */
const typing = (bytes: Uint8Array): Buffer => Buffer.from(Buffer.from(bytes).toString("latin1").replace(KEYS, (key: string, letter: string | undefined, place: string | undefined) => {
  if (key.startsWith("\x1b[200~") || (letter && !isB(Number(letter), Number(place)))) return key;
  // by its Latin name every herdr knows it: 0.9.3 does not go by the place
  return (letter ? key.replace(/\d+(?:::\d+)?(;[\d:]+)(?:;[\d:]+)?/, "98$1") : key).repeat(2);
}), "latin1");

/**
 * The size a program's terminal has now. herdr tells only the place it has for it, which borders and a scrollbar take from.
 * `ps` knows it on every system, but takes 160 ms on a busy one.
 */
const SIZE = 'stty size < "/proc/$0/fd/0" || stty size < "/dev/$(ps -o tty= -p "$0" | tr -d " ")"';
export async function sizeOf(pid: number | null): Promise<Grid> {
  const child = Bun.spawn(["sh", "-c", SIZE, String(pid)], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [rows, columns] = (await new Response(child.stdout).text()).trim().split(" ").map(Number);
  return rows && columns ? { columns, rows } : { columns: 80, rows: 24 };
}

/** herdr hands a size on to the program after about 100 ms, on a Mac after up to 200, and no more once it is left. */
const SIZED_MS = 100, SIZED_MOST_MS = 600;

/** `herdr terminal attach`, on a PTY. `size` is the one the program has now. */
export function attaching(command: readonly string[], socket: string, terminal: string, size: () => Promise<Grid>): Holds {
  return (grid, take, took) => {
    const from = Date.now(), silent = Promise.withResolvers<void>();
    let sized = 0;
    const child: Bun.Subprocess = Bun.spawn([...command, "terminal", "attach", terminal, ...take ? ["--takeover"] : []], {
      env: environment(socket),
      terminal: { cols: grid.columns, rows: grid.rows, data(pty, bytes) {
        const text = Buffer.from(bytes).toString("latin1");
        if (text.includes(ASKS) && Date.now() - from < ANSWER_MS) pty.write(ANSWER);
        took(text);
      }, exit: () => silent.resolve() },
    });
    return {
      // its last words may still be on their way when it is gone
      over: Promise.all([child.exited, Promise.race([silent.promise, Bun.sleep(500)])]),
      type: (bytes) => void child.terminal!.write(typing(bytes)),
      size(to) {
        sized = Date.now();
        grid = to;
        child.terminal!.resize(to.columns, to.rows);
      },
      paint: () => child.kill("SIGWINCH"),
      leave: () => void (async () => {
        await Bun.sleep(Math.max(0, sized + SIZED_MS - Date.now()));
        while (Date.now() < sized + SIZED_MOST_MS && !same(await size().catch(() => grid), grid)) await Bun.sleep(20);
        child.terminal!.write(LEAVE);
      })(),
      kill: () => child.kill(),
    };
  };
}

/** Reads a line of JSON for each screen, as `herdr terminal session` prints them. */
async function screens(from: ReadableStream<Uint8Array>, took: Took): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  took(MODES);
  for await (const part of from) {
    const lines = (rest + decoder.decode(part, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const { type, bytes, reason, full, width, height } = JSON.parse(line) as { type: string; bytes?: string; reason?: string; full?: boolean; width?: number; height?: number };
      if (type === "terminal.frame") took(Buffer.from(bytes!, "base64").toString("latin1"), { columns: width!, rows: height!, whole: full === true });
      if (type === "terminal.closed") took(LEFT + (reason ?? ""));
    }
  }
}

/** What the attach asks of its terminal at its start: the mouse, and pastes that are marked. */
const MODES = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?2004h";
/** The two keys that also turn herdr's own pages. */
const UP = "\x1b[5~", DOWN = "\x1b[6~";
/** What the attach does not type as it is: a report of the mouse, and those keys, unless they stand in a paste. */
const REPORTS = new RegExp(`(${"\x1b"}\\[200~[^]*?${"\x1b"}\\[201~|${"\x1b"}\\[(?:<\\d+;\\d+;\\d+[Mm]|[56]~))`);
const REPORT = new RegExp(`^${"\x1b"}\\[<(\\d+);(\\d+);(\\d+)([Mm])$`);
/** How long the control may leave what is typed unread. */
const READS_MS = 10_000;
/** Lines a turn of the wheel goes. */
const WHEEL = 3;

/** One thing typed, as the control has it. Of the mouse herdr tells the program what that has asked for. */
function said(part: string, rows: number): object | null {
  const [, code, column, row, end] = REPORT.exec(part) ?? [];
  if (!code) {
    return part === UP || part === DOWN ? { type: "terminal.scroll", direction: part === UP ? "up" : "down", lines: Math.max(1, rows - 1), source: "page_key" }
      : { type: "terminal.input", bytes: Buffer.from(part, "latin1").toString("base64") };
  }
  const bits = Number(code), moves = (bits & 32) !== 0, which = bits & 3 | (bits & 192) >> 4, button = ["left", "middle", "right"][which];
  const at = { column: Number(column) - 1, row: Number(row) - 1, modifiers: (bits & 4 ? 1 : 0) | (bits & 16 ? 2 : 0) | (bits & 8 ? 4 : 0) };
  if (moves) return { type: "terminal.mouse", ...button ? { action: "drag", button } : { action: "move" }, ...at };
  if (which === 4 || which === 5) return { type: "terminal.scroll", direction: which === 4 ? "up" : "down", lines: WHEEL, source: "wheel", ...at };
  // it has no word for a wheel that is turned sideways, nor for a fourth button
  return which > 3 ? null : { type: "terminal.mouse", action: end === "m" || !button ? "up" : "down", ...button ? { button } : {}, ...at };
}

/**
 * `herdr terminal session control`, for Windows, where there is no attach: the same screens and keys, a line of JSON each.
 * Pictures, a wheel turned sideways, and a program's wish for more keys than a plain terminal has do not come this way.
 */
export function controlling(command: readonly string[], socket: string, terminal: string): Holds {
  return (grid, take, took) => {
    const child = Bun.spawn([...command, "terminal", "session", "control", terminal, "--cols", String(grid.columns), "--rows", String(grid.rows), ...take ? ["--takeover"] : []], {
      // it puts the pipe's prefix before the name itself
      env: environment(socket.replace(/^\\\\\.\\pipe\\/, "")), stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    /** On Windows a closed pipe refuses only later. */
    const say = async (...all: object[]): Promise<void> => {
      await child.stdin.write(all.map((what) => `${JSON.stringify(what)}\n`).join(""));
      await child.stdin.flush();
    };
    /** What is nothing to anybody once it is gone. */
    const tell = (what: object): void => void say(what).catch(() => {});
    const size = (to: Grid): void => {
      grid = to;
      tell({ type: "terminal.resize", cols: to.columns, rows: to.rows });
    };
    return {
      // one that says what nobody can read is held no longer
      over: Promise.all([child.exited, screens(child.stdout, took).catch(() => child.kill())]),
      async type(bytes) {
        const parts = Buffer.from(bytes).toString("latin1").split(REPORTS).flatMap((part) => part.startsWith("\x1b[200~") ? part : inPieces(part));
        const { promise: unread, reject } = Promise.withResolvers<never>();
        const late = setTimeout(() => { child.kill(); reject(new Error("herdr's control does not read")); }, READS_MS);
        try { await Promise.race([say(...parts.flatMap((part) => said(part, grid.rows) ?? [])), unread]); } finally { clearTimeout(late); }
      },
      size,
      paint: () => size(grid),
      leave: () => tell({ type: "terminal.release" }),
      kill: () => child.kill(),
    };
  };
}

/** A paste without a line's end, a tab or another key in it: without its marks it does the same, also in a program that knows none. */
const LINE = new RegExp(`${"\x1b"}\\[200~(\\P{Cc}*)${"\x1b"}\\[201~`, "gu");
/** herdr takes 1 MiB at once at most, and a byte is written with up to six. */
const AT_ONCE = 150_000;
/** Those that look on now. They end with nobody's terminal, so not by themselves with this server. */
const watchers = new Set<Bun.Subprocess>();
process.on("exit", () => { for (const child of watchers) child.kill(); });

/**
 * `herdr terminal session observe`, while another program holds the terminal: what that one shows, at its size. What is
 * typed goes the way of commands, as it is. Nobody says there which modes the program has asked for: a mouse only turns
 * the pages, and several lines stay marked as one paste, or a shell would run each. `scroll` answers whether there was
 * anything to turn: where a program has the whole screen, a key for that is its own.
 */
export function watching(command: readonly string[], socket: string, terminal: string, type: (text: string) => Promise<unknown>, scroll: (lines: number) => Promise<boolean>): Holds {
  return (grid, _take, took) => {
    const over = Promise.withResolvers<void>(), decoder = new TextDecoder();
    let child: Bun.Subprocess<"pipe", "pipe", "ignore">, drawn = false;
    /** Its first screen is a whole one, and no other is for certain. */
    const begin = (): void => {
      const before = child, one = child = Bun.spawn([...command, "terminal", "session", "observe", terminal, "--cols", String(grid.columns), "--rows", String(grid.rows)], { env: environment(socket.replace(/^\\\\\.\\pipe\\/, "")), stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      watchers.add(one);
      drawn = false;
      before?.kill();
      void screens(one.stdout, (part, says) => {
        if (child !== one) return;
        drawn ||= says !== undefined;
        took(part, says);
      }).catch(() => one.kill()).then(() => one.exited).then(() => {
        watchers.delete(one);
        if (child === one) over.resolve();
      });
    };
    /** Without herdr's program, which may be away for a moment, it is over: who looks comes again. */
    const anew = (): void => { try { begin(); } catch { child.kill(); over.resolve(); } };
    begin();
    return {
      over: over.promise,
      async type(bytes) {
        for (const part of decoder.decode(bytes, { stream: true }).replace(LINE, "$1").split(REPORTS)) {
          const what = said(part, grid.rows) as { type: string; direction?: string; lines?: number; source?: string } | null;
          const turned = what?.type === "terminal.scroll" && await scroll(what.direction === "up" ? what.lines! : -what.lines!);
          if (what?.type !== "terminal.input" && (turned || what?.source !== "page_key")) continue;
          for (const piece of inPieces(Buffer.from(part).toString("latin1"), AT_ONCE)) await type(Buffer.from(piece, "latin1").toString());
        }
      },
      size(to) { grid = to; anew(); },
      paint() { if (drawn) anew(); },
      leave: () => child.kill(),
      kill: () => child.kill(),
    };
  };
}
