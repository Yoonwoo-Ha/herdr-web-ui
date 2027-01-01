import type { Press, Screen } from "./agent.ts";
import { homedir, locate } from "./homes.ts";
import type { ModelChange, Models, Runs } from "../wire/v1.ts";

/** The models an agent can change to while it rests, by words its own line takes. */
export interface ModelChoice {
  /** What the program itself offers, to the account of `home` where there are several. Nothing is said to a model for it. null where it did not say. */
  list(home?: string): Promise<Models["models"] | null>;
  /** Also keeps what is picked as its default for new sessions. */
  keeps?: true;
  /** The runtime knows nothing of it before its first turn, and calls it `unknown`. */
  late?: true;
  /** How the terminal is told to take one of `models`, or one of the efforts of the model it runs. */
  change(to: ModelChange, runs: Runs, models: Models["models"]): Typed;
}
export interface Typed {
  /** Typed into the empty line. */
  words: string;
  /** The next key in what that opened; null where nothing of it is on the screen, or it is about something else. */
  press?: (screen: Screen) => Press | null;
  /** The program's own word that it did it, looked for in the terminal's text with every run of blanks as one. */
  done: RegExp;
}

/** So long a program gets to answer, and so long its list is kept, or that it gave none. */
const ASK_MS = 20_000, ASK_CHARS = 8_000_000, KEPT_MS = 10 * 60_000, MISSED_MS = 30_000;

interface How { folder?: string; env?: Readonly<Record<string, string | undefined>>; ms?: number; signal?: AbortSignal }
/**
 * Runs a program of an agent that is started for this alone, and gives `heard` each line of its output until that answers
 * true, which ends it. `done`: ended so, or by itself and well. `open`: its input stays open behind `input`.
 */
export async function runProgram([program, ...rest]: readonly string[], input: string, heard: (line: string) => boolean | void, { folder = homedir(), env, ms = ASK_MS, signal, open = false }: How & { open?: boolean } = {}): Promise<"done" | "failed" | "late" | "stopped"> {
  const found = await locate(program!);
  if (signal?.aborted) return "stopped";
  if (!found) return "failed";
  let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  // a group of its own, as some start the real program below themselves
  try { child = Bun.spawn([found.path, ...rest], { cwd: folder, env: { ...found.env, ...env }, stdin: "pipe", stdout: "pipe", stderr: "ignore", detached: true, windowsHide: true }); } catch { return "failed"; }
  let ended: "late" | "stopped" | null = null;
  const end = (): void => {
    try {
      if (process.platform === "win32") Bun.spawn(["taskkill", "/pid", String(child.pid), "/t", "/f"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
      else process.kill(-child.pid, "SIGKILL");
    } catch { /* it has ended */ }
  };
  const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  // what it had said by then is still heard; one that it started and that left its group may hold the pipe open
  const stop = (why: "late" | "stopped"): void => { ended ??= why; end(); setTimeout(() => void lines.cancel().catch(() => {}), 500); };
  const over = setTimeout(() => stop("late"), ms), stopped = (): void => stop("stopped");
  signal?.addEventListener("abort", stopped);
  try {
    void child.stdin.write(input);
    await child.stdin.flush();
    if (!open) await child.stdin.end();
    let text = "", length = 0;
    for (let part; !(part = await lines.read()).done;) {
      if ((length += part.value.length) > ASK_CHARS) return "failed";
      const whole = (text + part.value).split("\n");
      text = whole.pop()!;
      for (const line of whole) if (heard(line)) return ended ?? "done";
    }
    // the last line may have no end
    if (!ended && heard(text)) return "done";
    const code = await child.exited;
    return ended ?? (code === 0 ? "done" : "failed");
  } catch { return ended ?? "failed"; } finally { clearTimeout(over); signal?.removeEventListener("abort", stopped); end(); void lines.cancel().catch(() => {}); }
}

/** The first line that `read` answers to, of a program that is asked in the home folder, where nothing else is said. null where it did not start, or said nothing of the kind in time. */
export async function askProgram<T>(argv: readonly string[], input: string, read: (line: string) => T | undefined | void, env?: How["env"]): Promise<T | null> {
  let answer: T | undefined | void;
  await runProgram(argv, input, (line) => (answer = read(line)) !== undefined, { open: true, ...env && { env } });
  return answer ?? null;
}

/** For a program that answers in lines of JSON; what `read` fails on is another line. */
export const jsonOf = <T>(read: (line: any) => T | undefined) => (line: string): T | undefined => { try { return read(JSON.parse(line)); } catch { return undefined; } };
/** Text as a pattern that finds it. */
export const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** `ask`, asked again only after a while. */
export function keptList<T>(ask: () => Promise<T | null>): () => Promise<T | null> {
  let known: { list: Promise<T | null>; until: number } | null = null;
  return () => {
    if (known && Date.now() < known.until) return known.list;
    const now = known = { list: ask(), until: Date.now() + KEPT_MS };
    void now.list.then((list) => { if (!list || (Array.isArray(list) && list.length === 0)) now.until = Date.now() + MISSED_MS; });
    return now.list;
  };
}
