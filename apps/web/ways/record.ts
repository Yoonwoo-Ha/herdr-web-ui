import { readdirSync, readFileSync } from "node:fs";
import type { BrowserContext, Page } from "playwright-core";

interface Told { tellsWay: (what: string) => Promise<void>; standsNow: () => Promise<string[]> }
/** So many of the last things that happened on a page are told, and so long a page may take to tell how it stands. */
const MOST = 24, TELLS_MS = 2_000;
/** Kept here and not on the page: one that is loaded again, or answers no more, has told all until then. */
const did = new WeakMap<Page, { since: number; lines: string[] }>();
function note(page: Page, what: string): void {
  const its = did.get(page) ?? { since: performance.now(), lines: [] };
  did.set(page, its);
  its.lines.push(`${Math.round(performance.now() - its.since)} ${what}`);
  if (its.lines.length > MOST) its.lines.shift();
}

/** Writes down for each page of `context` what is pressed on it, what has the keyboard and where it goes: a press that comes to nothing leaves nothing else to see. */
export async function records(context: BrowserContext): Promise<void> {
  context.on("page", (page) => { page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) note(page, `goes to ${URL.parse(frame.url())?.pathname ?? frame.url()}`); }); });
  await context.exposeBinding("tellsWay", ({ page }, what: string) => { note(page, what); });
  await context.addInitScript(watches);
}

/** On the page itself. */
function watches(): void {
  if (window !== top) return;
  const SHOWS_MS = 300, /** One that is drawn at all has had its next picture by then. */ DRAWS_MS = 500, own = globalThis as unknown as Told, tells = own.tellsWay;
  const nameOf = (one: EventTarget | null): string => {
    if (!(one instanceof Element)) return one === document ? "the page" : "nothing";
    const on = one.closest("a, button, input, textarea, select, summary, [role], [data-menu]") ?? one, words = on.getAttribute("aria-label") ?? on.textContent;
    return `${on.tagName.toLowerCase()}${on.getAttribute("role") ? `[${on.getAttribute("role")}]` : ""} "${words.trim().slice(0, 40)}"${on.isConnected ? "" : " (taken away)"}`;
  };
  const says = (what: string): void => { tells(what).catch(() => {}); };
  let down: EventTarget | null = null;
  for (const kind of ["pointerdown", "pointerup", "pointercancel", "click", "contextmenu"]) addEventListener(kind, (event) => {
    const { target } = event;
    says(`${kind} on ${nameOf(target)}${kind === "pointerup" && down instanceof Element && !down.isConnected ? `, and what was pressed is taken away` : ""}`);
    if (kind === "pointerdown") down = target;
    if (kind !== "click" && kind !== "contextmenu") return;
    // a page that does not listen yet draws nothing for a press. It is watched for that long alone: a busy page would pay for it
    const drawn = new MutationObserver(() => { drawn.disconnect(); clearTimeout(none); }), none = setTimeout(() => { drawn.disconnect(); says(`nothing was drawn in ${SHOWS_MS} ms after the ${kind} on ${nameOf(target)}`); }, SHOWS_MS);
    drawn.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }, true);
  addEventListener("focusin", ({ target }) => { says(`the keyboard to ${nameOf(target)}`); }, true);
  // Playwright presses nothing that has not stood still for two pictures, and says no more than that it waits
  const draws = (): Promise<boolean> => new Promise((done) => { requestAnimationFrame(() => { done(true); }); setTimeout(() => { done(false); }, DRAWS_MS); });
  own.standsNow = async () => [...document.hidden || await draws() ? [] : [`no picture was drawn in ${DRAWS_MS} ms`], `at ${location.pathname}, ${document.hidden ? "hidden" : "seen"}, the keyboard is with ${nameOf(document.activeElement)}`,
    ...[...document.querySelectorAll<HTMLElement>("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")].map((one) => `open: ${nameOf(one)}, ${one.getClientRects().length > 0 && getComputedStyle(one).visibility === "visible" ? "seen" : "not seen"}: ${one.innerText.replace(/\s+/g, " ").slice(0, 160)}`)];
}

/** Each process that draws pages for this one: how old it is, and how long its main thread, which runs what a page brings, has had a processor. */
function drawing(): Map<string, { age: number; used: number }> {
  const stat = (pid: string): string[] => { const all = readFileSync(`/proc/${pid}/task/${pid}/stat`, "utf8"); return all.slice(all.lastIndexOf(")") + 2).split(" "); };
  const isOurs = (pid: string): boolean => pid === String(process.pid) || (Number(pid) > 1 && isOurs(stat(pid)[1]!));
  const up = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000;
  return new Map(readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    try {
      if (!/WebProcess\0|--type=renderer/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8")) || !isOurs(pid)) return [];
      const its = stat(pid);
      return [[pid, { age: up - Number(its[19]) * 10, used: (Number(its[11]) + Number(its[12])) * 10 }] as const];
    } catch { return []; } // it has ended meanwhile
  }));
}

/** A page that gives no answer goes round without an end, and takes a processor for itself, or waits for something, and takes none (#8870). No browser says which process is whose: it is about as old as its page. */
async function atWork(since: number): Promise<string[]> {
  try {
    const before = drawing(), from = performance.now(), old = (ms: number): string => `${(ms / 1000).toFixed(1)} s old`;
    await Bun.sleep(1_000);
    const now = drawing(), took = performance.now() - from;
    return [`it is ${old(from - since)}. What draws the pages here had of a processor: ${[...before].filter(([pid]) => now.has(pid)).map(([pid, { age, used }]) => `${Math.round((now.get(pid)!.used - used) / took * 100)}% (${old(age)})`).join(", ")}`];
  } catch { return []; } // only Linux tells it so
}

/** What was written down of each of them, for whoever reads why a way has fallen. */
export async function recorded(pages: readonly Page[]): Promise<string> {
  const told = await Promise.all(pages.map(async (page, i) => {
    const now = await Promise.race([
      page.evaluate(() => (globalThis as unknown as Told).standsNow()).catch(() => ["it does not tell how it stands"]),
      Bun.sleep(TELLS_MS).then(() => null),
    ]) ?? ["it does not answer", ...await atWork(did.get(page)?.since ?? performance.now())];
    return `page ${i + 1}:\n${[...did.get(page)?.lines ?? [], ...now].map((line) => `  | ${line}`).join("\n")}`;
  }));
  return told.join("\n");
}
