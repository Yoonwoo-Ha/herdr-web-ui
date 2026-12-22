import type { BrowserContext } from "playwright-core";

const SLOW_STEP_MS = 20_000;
const LOOK_MS = 5_000;

/**
 * Runs one step of a script's end. One still under way after 20 s says so in the log, with what `look` finds, and is
 * waited for as before: a script the lane then stops at its limit has named the step it hung in. Nothing here keeps the
 * script alive, and the step's end aborts the look (`ended`): nothing is printed after it.
 */
export async function slowStep<T>(step: string, work: () => Promise<T>, look?: (ended: AbortSignal) => Promise<string>, afterMs = SLOW_STEP_MS): Promise<T> {
  const end = new AbortController();
  const say = (what: string): void => { if (!end.signal.aborted) console.error(`SLOW ${step}: ${what}`); };
  const timer = setTimeout(() => {
    say(`still under way after ${afterMs / 1000} s`);
    look?.(end.signal).then(say, (error: unknown) => { say(`the look at it failed: ${String(error)}`); });
  }, afterMs);
  timer.unref();
  try { return await work(); } finally { clearTimeout(timer); end.abort(); }
}

const inTime = async (answer: Promise<string>): Promise<string> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => { timer = setTimeout(() => { resolve(`no answer in ${LOOK_MS / 1000} s`); }, LOOK_MS); timer.unref(); });
  try { return await Promise.race([answer.catch((error: unknown) => String(error)), late]); } finally { clearTimeout(timer); }
};

/** The logs are public: a web address without its user, query and fragment, and of any other only its scheme. */
export function publicAddress(address: string): string {
  const url = URL.parse(address);
  if (url === null) return "no address";
  return url.protocol === "http:" || url.protocol === "https:" ? url.origin + url.pathname : url.protocol;
}

/** What tells one hang from another: whether the browser process answers, the pages it still has, and what this process's children do. */
async function stuckBrowser(context: BrowserContext, ended: AbortSignal): Promise<string> {
  const targets = async (): Promise<string> => {
    const session = await context.browser()!.newBrowserCDPSession();
    try {
      const { targetInfos } = await session.send("Target.getTargets");
      return JSON.stringify(targetInfos.map(({ type, url, attached, browserContextId }) => ({ type, url: publicAddress(url), attached, browserContextId })));
    } finally { session.detach().catch(() => undefined); }
  };
  const children = async (): Promise<string> => {
    // the program's name and not its arguments, which may hold a credential
    const ps = Bun.spawn(["ps", "-A", "-o", "ppid,pid,stat,time,wchan,comm"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", signal: ended, timeout: LOOK_MS });
    ps.unref();
    const lines = (await new Response(ps.stdout).text()).split("\n");
    return lines.filter((line) => Number.parseInt(line) === process.pid).map((line) => line.trim()).join("\n");
  };
  const [has, runs] = await Promise.all([inTime(targets()), inTime(children())]);
  return `the browser's targets: ${has}\nthis process's children (ppid, pid, state, CPU time, wait, program):\n${runs}`;
}

/** Playwright gives a browser's close 30 s and then kills it; a context's close waits for the browser process without end. */
export const closeSaid = (context: BrowserContext, close: () => Promise<void>, afterMs?: number): Promise<void> =>
  slowStep(`closing the context of ${context.pages().map((page) => publicAddress(page.url())).join(", ") || "no page"}`, close, (ended) => stuckBrowser(context, ended), afterMs);
