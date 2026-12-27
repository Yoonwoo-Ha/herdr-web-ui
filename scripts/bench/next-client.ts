// `bun scripts/bench/next-client.ts [--runs 10] [--surface desktop|phone] [--input empty|usual|heavy] [--only start|actions|terminal|rarer|rarest|idle] [--dist <folder>] [--out <file>]` measures what the page of the new screens (next/client) does
// for what people do most, built as a PC serves it (`bun run build`), in Chromium against the scripted PCs of next/ways.
// The PC and the page share one clock, so a time goes from the moment the PC said something, or somebody pressed, to the
// start of the frame after the one that shows it. Beside it stand the main thread's work, how often the page was laid out,
// how often React drew something (`draws`), and the reads and writes of what the device keeps (localStorage and IndexedDB).
// `--dist` names another build: two of them are compared by turns on one machine, as its other work changes from minute to minute.
import { gzipSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Browser, type CDPSession, chromium, type Locator, type Page } from "playwright-core";
import type { Entity, Entry } from "../../next/protocol/v1.ts";
import { type ScriptedPc, serve } from "../../next/ways/server.ts";
import { push, shop, talk } from "../../next/ways/shop.ts";
import { appContext } from "../app-context.ts";
import { load1, readCommit, readMachine, repo } from "./machine.ts";
import { summarize, type Summary } from "./stats.ts";

declare global {
  interface Window {
    /** When the frame after the one that brought `text` into the page began, on the clock both sides share. */
    __shown(text: string): Promise<number>;
    /** Since the page began. */
    __counts: Counts;
  }
}

interface Counts { draws: number; reads: number; writes: number }

const WARMUP = 3, WAIT_MS = 10_000;
/** The page has come to rest once its main thread worked less than this between two looks. */
const REST_TASK_MS = 5;
/** The pause of a line that was lost (next/protocol/stream.ts). */
const RETRY_MS = 2_000;
/** `slow`: so many times slower than this machine, as a phone is. */
const SURFACES = [{ name: "desktop", size: { width: 1440, height: 900 }, touch: false, slow: 1 }, { name: "phone", size: { width: 390, height: 844 }, touch: true, slow: 4 }] as const;
type Surface = (typeof SURFACES)[number];
/** Entries of the conversation and panes beside it: a usual day, a long one, and a PC with nothing on it, which only starts. */
const INPUTS = [{ name: "empty", entries: 0, panes: 0 }, { name: "usual", entries: 40, panes: 0 }, { name: "heavy", entries: 2_000, panes: 100 }] as const;
type Input = (typeof INPUTS)[number];

export interface Row {
  readonly path: string; readonly surface: string; readonly input: string;
  readonly ms: Summary;
  /** The main thread's tasks, and those of them that ran scripts. */
  readonly taskMs?: Summary; readonly scriptMs?: Summary;
  readonly layouts?: Summary; readonly styles?: Summary;
  /** What the page asked the PC for. */
  readonly requests?: Summary;
  readonly draws?: Summary; readonly reads?: Summary; readonly writes?: Summary;
}
interface Cost { task: number; script: number; layouts: number; styles: number; requests: number }
interface Scene { page: Page; pc: ScriptedPc; cdp: CDPSession; surface: Surface; input: Input; runs: number; rows: Row[] }

const clock = (): number => performance.timeOrigin + performance.now();

/** Runs in the page before its own scripts. Only what changed is looked through, so the looking costs the page next to nothing. */
function install(): void {
  const counts = window.__counts = { draws: 0, reads: 0, writes: 0 };
  const count = (of: object, what: "reads" | "writes", names: readonly string[]): void => {
    for (const name of names) {
      const real: unknown = Reflect.get(of, name);
      if (typeof real !== "function") throw new Error(`there is no ${name} to count`);
      // what lasts only as long as the tab is not kept by the device, and has the same methods
      Reflect.set(of, name, function (this: unknown, ...given: unknown[]): unknown { if (this !== sessionStorage) counts[what] += 1; return Reflect.apply(real, this, given); });
    }
  };
  count(Storage.prototype, "reads", ["getItem"]);
  count(Storage.prototype, "writes", ["setItem", "removeItem"]);
  count(IDBObjectStore.prototype, "reads", ["get", "getAll"]);
  count(IDBObjectStore.prototype, "writes", ["put", "delete"]);
  // React tells its tools of each time that it has put something onto the page
  Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: { supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot() { counts.draws += 1; } } });
  window.__shown = (text) => new Promise((resolve, reject) => {
    const over = setTimeout(() => { watch.disconnect(); reject(new Error(`"${text}" did not show`)); }, 10_000);
    const watch = new MutationObserver((records) => {
      if (!records.some(({ target, addedNodes }) => (target.nodeType === Node.TEXT_NODE && target.textContent?.includes(text)) || [...addedNodes].some((node) => node.textContent?.includes(text)))) return;
      watch.disconnect();
      clearTimeout(over);
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.timeOrigin + performance.now())));
    });
    watch.observe(document, { subtree: true, childList: true, characterData: true });
  });
}

async function costOf(cdp: CDPSession, pc: ScriptedPc): Promise<Cost> {
  const { metrics } = await cdp.send("Performance.getMetrics"), of = (name: string): number => metrics.find((metric) => metric.name === name)?.value ?? 0;
  return { task: of("TaskDuration") * 1_000, script: of("ScriptDuration") * 1_000, layouts: of("LayoutCount"), styles: of("RecalcStyleCount"), requests: pc.came.length };
}

/** What comes after the first picture is over: later parts of the page are loaded, and nothing is drawn any more. */
async function rested(cdp: CDPSession, pc: ScriptedPc): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (let last = -Infinity, now = 0; now - last > REST_TASK_MS; [last, now] = [now, (await costOf(cdp, pc)).task]) {
    if (Date.now() > deadline) throw new Error("the page does not come to rest");
    await Bun.sleep(100);
  }
}

/** Takes `act` again and again; it answers how long it took. What it needs `before`, and what puts all back `after`, is not counted. */
async function measure({ page, cdp, pc, surface, input, runs, rows }: Scene, path: string, act: (round: number) => Promise<number>, { before: prepare, after: restore }: { before?: (round: number) => Promise<void>; after?: () => Promise<void> } = {}): Promise<void> {
  const ms: number[] = [], costs: (Cost & Counts)[] = [], counted = (): Promise<Counts> => page.evaluate(() => ({ ...window.__counts }));
  for (let round = 0; round < WARMUP + runs; round++) {
    await prepare?.(round);
    // asking the page is work of its main thread too, and so stands outside of what is measured of that
    const had = await counted(), before = await costOf(cdp, pc), took = await act(round), after = await costOf(cdp, pc), has = await counted();
    await restore?.();
    if (round < WARMUP) continue;
    ms.push(took);
    costs.push({ task: after.task - before.task, script: after.script - before.script, layouts: after.layouts - before.layouts, styles: after.styles - before.styles, requests: after.requests - before.requests,
      draws: has.draws - had.draws, reads: has.reads - had.reads, writes: has.writes - had.writes });
  }
  const of = (name: keyof (Cost & Counts)): Summary => summarize(costs.map((cost) => cost[name]));
  rows.push({ path, surface: surface.name, input: input.name, ms: summarize(ms), taskMs: of("task"), scriptMs: of("script"), layouts: of("layouts"), styles: of("styles"), requests: of("requests"), draws: of("draws"), reads: of("reads"), writes: of("writes") });
}

/** The PC says something in `tell`, and the page shows `text` for it. */
async function toldUntil(page: Page, text: string, tell: () => void): Promise<number> {
  // the page looks out for it before it is told
  const shown = await page.evaluateHandle((text) => ({ at: window.__shown(text) }), text), began = clock();
  tell();
  const at = await shown.evaluate(({ at }) => at);
  await shown.dispose();
  return at - began;
}

/** What is to be seen once a press has done its work: `text` within what `where` names, or no such thing any more. Nothing is still on its way in. */
interface Done { where: string; text?: string; gone?: true }
/** From a press until the frame after the one that shows what came of it. */
const pressed = (button: Locator, done: Done): Promise<number> => button.evaluate(async (button, { where, text = "", gone }) => {
  const isDone = (): boolean => { const all = [...document.querySelectorAll(where)].filter((one) => one.checkVisibility()); return gone ? all.length === 0 : all.some((one) => one.textContent?.includes(text) && one.getBoundingClientRect().left >= 0); }, began = performance.now();
  if (!(button instanceof HTMLElement)) throw new Error("what is to be pressed is no element of HTML");
  button.click();
  for (let done = false; !done;) {
    done = isDone();
    if (performance.now() - began > 10_000) throw new Error(`${where} ${gone ? "stays" : `with "${text}" did not show`} at ${location.pathname}`);
    if (!done) await new Promise((next) => requestAnimationFrame(next));
  }
  return await new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now() - began)));
}, done);
/** As a link does, and outside of the time. */
const goes = (page: Page, to: string): Promise<void> => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, to);

const entriesOf = (many: number, who: string): Entry[] => talk(...Array.from({ length: many }, (_, at) => at % 2
  ? { type: "text" as const, text: `${who} ${at}: the **door** is looked at.\n\n- its lock\n- its \`key\`\n\n\`\`\`ts\nconst door = open(${at});\n\`\`\`` }
  : { type: "user" as const, text: `${who} ${at}: look at the door` }));

function shopOf({ entries, panes }: Input): Map<string, ScriptedPc> {
  const pcs = shop(), pc = pcs.get("")!, own = pc.entities.get("pc");
  if (own?.kind !== "pc") throw new Error("the scripted shop has no PC");
  if (entries === 0) {
    for (const one of pcs.values()) one.gone(...[...one.entities.keys()].filter((key) => key !== "pc"));
    const { others: _, ...alone } = own;
    pc.put({ ...alone, workspaces: [] });
    return pcs;
  }
  pc.gone("question:q1");
  pc.chats.set("pay", entriesOf(entries, "pay"));
  pc.chats.set("export", entriesOf(entries, "export"));
  pcs.get("mini")!.chats.set("flag", entriesOf(entries, "flag"));
  const ids = Array.from({ length: panes }, (_, at) => `more${at}`);
  if (panes) pc.put({ ...own, workspaces: [...own.workspaces, "more"] }, { kind: "workspace", id: "more", name: "more", panes: ids, tabs: ids.map((id) => `${id}-tab`) },
    ...ids.flatMap((id, at): Entity[] => [{ kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null }, { kind: "pane", id, agent: { id: "codex", name: "Codex" }, status: "idle", title: `More work ${at}`, folder: "/home/me/shop", since: Date.now() - at * 60_000 }]));
  return pcs;
}

/** Opens a page of its own at `path`; it is ready once `text` shows. */
async function opened(browser: Browser, { size, touch, slow }: Surface, url: string, text: string) {
  const context = await appContext(browser, { viewport: size, hasTouch: touch, isMobile: touch });
  await context.addInitScript(install);
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  page.setDefaultTimeout(WAIT_MS);
  await cdp.send("Performance.enable");
  if (slow > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
  await page.goto(url, { waitUntil: "commit" });
  const shows = await page.evaluate(async (text) => {
    const at = document.body?.textContent?.includes(text) ? performance.timeOrigin + performance.now() : await window.__shown(text);
    const first = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? await new Promise<number>((resolve) => { new PerformanceObserver((list) => { for (const entry of list.getEntriesByName("first-contentful-paint")) resolve(entry.startTime); }).observe({ type: "paint", buffered: true }); });
    return { all: at - performance.timeOrigin, first };
  }, text);
  return { context, page, cdp, shows };
}

async function start(browser: Browser, pc: ScriptedPc, surface: Surface, input: Input, origin: string, runs: number, rows: Row[]): Promise<void> {
  const first: number[] = [], all: number[] = [], task: number[] = [], script: number[] = [], requests: number[] = [], counts: Counts[] = [];
  for (let round = -1; round < runs; round++) {
    const came = pc.came.length, { context, page, cdp, shows } = await opened(browser, surface, `${origin}/next/${input.entries ? "pane/pay" : ""}`, input.entries ? `pay ${input.entries - 1}:` : "New work"), cost = await costOf(cdp, pc), counted = await page.evaluate(() => ({ ...window.__counts }));
    await context.close();
    if (round < 0) continue;
    first.push(shows.first);
    all.push(shows.all);
    task.push(cost.task);
    script.push(cost.script);
    requests.push(cost.requests - came);
    counts.push(counted);
  }
  rows.push({ path: "start: first picture", surface: surface.name, input: input.name, ms: summarize(first) });
  rows.push({ path: input.entries ? "start: the chat shows" : "start: nothing is there yet", surface: surface.name, input: input.name, ms: summarize(all), taskMs: summarize(task), scriptMs: summarize(script), requests: summarize(requests),
    draws: summarize(counts.map(({ draws }) => draws)), reads: summarize(counts.map(({ reads }) => reads)), writes: summarize(counts.map(({ writes }) => writes)) });
}

async function actions(scene: Scene): Promise<void> {
  const { page, pc, cdp, input, surface } = scene;
  await rested(cdp, pc);
  await measure(scene, "chat: a new answer shows", (round) => {
    const text = `News ${round} of the door`;
    return toldUntil(page, text, () => pc.say("pay", { ...talk({ type: "text", text })[0]!, id: `news${round}` }));
  });
  await measure(scene, "chat: the agent writes on", (round) => {
    const words = `word${round}-`;
    return toldUntil(page, words, () => pc.writes("pay", `The door ${Array.from({ length: round + 1 }, (_, at) => `word${at}-`).join(" ")}`));
  });
  pc.forgets("pay");
  const line = page.locator(".composer [role=combobox]").first();
  await line.focus();
  await measure(scene, "message box: a letter", async (round) => {
    const letter = "abcdefghijklmnopqrstuvwxyz"[round % 26]!, wanted = await line.inputValue() + letter;
    // the page listens before the key is pressed
    const typed = await line.evaluateHandle((box, wanted) => ({ took: new Promise<number>((resolve, reject) => {
      const over = setTimeout(() => reject(new Error("no key came")), 10_000);
      addEventListener("keydown", ({ timeStamp }) => requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(over);
        const value = box instanceof HTMLTextAreaElement ? box.value : null;
        if (value === wanted) resolve(performance.now() - timeStamp); else reject(new Error(`the box has "${value}" and not "${wanted}"`));
      })), { once: true, capture: true });
    }) }), wanted);
    await page.keyboard.press(letter);
    const took = await typed.evaluate(({ took }) => took);
    await typed.dispose();
    return took;
  });
  pc.onMessage = (pane, { text }) => { pc.say(pane, { ...talk({ type: "user", text })[0]!, id: `sent ${text}` }); };
  // the row of the record and not the one that waits: the PC has the message then
  await measure(scene, "a message is sent", (round) => pressed(page.getByRole("button", { name: "Send", exact: true }), { where: `[role=log] [data-id="sent Look at gate ${round}"]` }), { before: (round) => line.fill(`Look at gate ${round}`) });
  const yes = page.getByRole("region", { name: "Question" }).getByRole("button", { name: /Yes/ }).first();
  await measure(scene, "a question is answered", () => pressed(yes, { where: "section.card", gone: true }), { before: async (round) => {
    pc.put(push(`ask${round}`));
    // a new card takes no press before it can have been read
    await yes.and(page.locator(":not([aria-disabled=true], :disabled)")).waitFor();
  } });
  const end = page.getByRole("log").first(), toEnd = (): Promise<void> => end.evaluate((log) => {
    let box: Element | null = log;
    while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
    if (!box) throw new Error("the chat has nothing to scroll");
    box.scrollTop = box.scrollHeight;
  });
  await measure(scene, "chat: scrolled up 20 steps", () => end.evaluate(async (log) => {
    let box: Element | null = log;
    while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
    const from = box!.scrollTop, began = performance.now();
    for (let step = 0; step < 20; step++) { box!.scrollTop -= 100; await new Promise((next) => requestAnimationFrame(next)); }
    if (box!.scrollTop >= from) throw new Error("the chat did not scroll");
    return performance.now() - began;
  }), { before: async () => { await toEnd(); await rested(cdp, pc); }, after: toEnd });
  // it asks anew at once, and hears then what was said meanwhile
  let lost = 0;
  // a line that is lost twice within its pause waits for that, by design
  const rests = async (): Promise<void> => {
    while (Date.now() - lost < 2 * RETRY_MS) await Bun.sleep(25);
  };
  await measure(scene, "chat: its line is lost and back", (round) => {
    const text = `Meanwhile ${round} here`;
    return toldUntil(page, text, () => {
      lost = Date.now();
      pc.cut();
      pc.say("pay", { ...talk({ type: "text", text })[0]!, id: `meanwhile ${round}` });
    });
  }, { before: rests });
  // as a phone that was put away: nothing of the page runs, its line ends without its hearing of it, and something is said
  const system = await page.context().browser()!.newBrowserCDPSession();
  /** Stops all that draws the page; what it gives has it run again. */
  const stop = async (): Promise<() => void> => {
    const ids = (await system.send("SystemInfo.getProcessInfo")).processInfo.flatMap(({ id, type }) => type === "renderer" ? [id] : []);
    const goOn = (): void => { for (const id of ids) process.kill(id, "SIGCONT"); };
    const stand = async (): Promise<boolean> => (await Bun.$`ps -o stat= -p ${ids.join(",")}`.text()).trim().split("\n").every((state) => state.trim().startsWith("T"));
    try {
      for (const id of ids) process.kill(id, "SIGSTOP");
      const deadline = Date.now() + 5_000;
      while (!await stand()) {
        if (Date.now() > deadline) throw new Error("the page does not stand still");
        await Bun.sleep(10);
      }
    } catch (error) { goOn(); throw error; }
    return goOn;
  };
  await measure(scene, "chat: looked at after a sleep", async (round) => {
    const text = `Asleep ${round} here`, shown = await page.evaluateHandle((text) => ({ at: window.__shown(text) }), text);
    const goOn = await stop();
    let began: number;
    try {
      lost = Date.now();
      pc.cut();
      pc.say("pay", { ...talk({ type: "text", text })[0]!, id: `asleep ${round}` });
    } finally {
      began = clock();
      goOn();
    }
    const at = await shown.evaluate(({ at }) => at);
    await shown.dispose();
    if (at < began) throw new Error("the page did not stand still");
    return at - began;
  }, { before: rests });
  await measure(scene, "from the chat to its terminal", () => pressed(page.locator("header a[href$='/pane/pay/terminal']").first(), { where: "section.terminal", text: "ready-to-go" }), { after: async () => {
    await goes(page, "/next/pane/pay");
    await line.waitFor();
    await rested(cdp, pc);
  } });
  if (surface.name === "phone") await measure(scene, "the list is opened", () => pressed(page.locator("a.back"), { where: ".list", text: "환불" }), { after: async () => {
    await goes(page, "/next/pane/pay");
    await page.locator(".list").waitFor({ state: "hidden" });
    await rested(cdp, pc);
  } });
  if (surface.name === "desktop") {
    await measure(scene, "list: a pane changes its title", (round) => {
      const title = `Title ${round} here`;
      return toldUntil(page, title, () => pc.change("retry", { title }));
    });
    // the list leads to the face of a pane that was open last, and to the terminal of one that never was
    for (const [pane, words] of [["export", `export ${input.entries - 1}:`], ["flag", `flag ${input.entries - 1}:`], ["pay", "News"]] as const) {
      await page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, `/next/${pane === "flag" ? "pc/mini/" : ""}pane/${pane}`);
      await page.getByRole("log").getByText(words).last().waitFor();
    }
    await rested(cdp, pc);
    const toChat = (path: string, last: string): Promise<number> => page.evaluate(async ({ path, last }) => {
        const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href*='/pane/']")], link = links.find((one) => one.pathname === path && one.checkVisibility());
        if (!link) throw new Error(`nothing leads to ${path}, only to ${links.map((one) => one.pathname).join()}`);
        const began = performance.now();
        link.click();
        while (!document.querySelector("[role=log]")?.textContent?.includes(last)) {
          if (performance.now() - began > 10_000) throw new Error(`the chat with "${last}" did not show at ${location.pathname}, but ${[...document.querySelectorAll("[role=log]")].map((log) => `"${log.textContent?.slice(-80)}"`).join(" and ") || "no chat"}`);
          await new Promise((next) => requestAnimationFrame(next));
        }
        return await new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now() - began)));
      }, { path, last });
    const ends = { pay: "News", export: `export ${input.entries - 1}:`, flag: `flag ${input.entries - 1}:` };
    await measure(scene, "list: to another chat", (round) => round % 2 ? toChat("/next/pane/pay", ends.pay) : toChat("/next/pane/export", ends.export));
    await measure(scene, "list: to a chat of another PC", () => toChat("/next/pc/mini/pane/flag", ends.flag), { after: async () => { await toChat("/next/pane/pay", ends.pay); } });
  }
}

async function terminal(scene: Scene): Promise<void> {
  const { page, pc } = scene, printed = pc.terminal("pay"), field = page.locator("section.terminal textarea").first(), lines = "The quick brown fox looks at the door of the shop and at its lock once more.".padEnd(80, ".");
  await measure(scene, "terminal: a line shows", (round) => toldUntil(page, `line-${round}-end`, () => printed.print(`line-${round}-end\r\n`)));
  await field.focus();
  await measure(scene, "terminal: a key, and its echo", async (round) => {
    const before = printed.typed.length, echo = `echo-${round}-end`, deadline = Date.now() + 10_000;
    const shown = await page.evaluateHandle((text) => ({ at: window.__shown(text) }), echo), began = clock(), pressing = page.keyboard.press("a");
    while (printed.typed.length === before) {
      if (Date.now() > deadline) throw new Error("the key did not reach the terminal");
      await Bun.sleep(0);
    }
    printed.print(`${echo}\r\n`);
    await pressing;
    const at = await shown.evaluate(({ at }) => at);
    await shown.dispose();
    return at - began;
  });
  await measure(scene, "terminal: 1 MB is printed", (round) => toldUntil(page, `flood-${round}-end`, () => {
    for (let part = 0; part < 128; part++) printed.print(`${lines}\r\n`.repeat(100));
    printed.print(`flood-${round}-end\r\n`);
  }));
}

/** What people do less often: they look for a word, stop an agent, take a picture along, look at what was changed, open a tab, and look at a web page. */
async function rarer(scene: Scene): Promise<void> {
  const { page, pc, cdp, surface, input } = scene, line = page.locator(".composer [role=combobox]").first();
  await rested(cdp, pc);
  const back = async (): Promise<void> => {
    await goes(page, "/next/pane/pay");
    await line.waitFor();
    await rested(cdp, pc);
  };
  const more = async (): Promise<void> => { await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click(); };
  const choice = (name: string | RegExp): Locator => surface.name === "phone" ? page.getByRole("dialog", { name: "More" }).getByRole("button", { name }) : page.getByRole("menuitem", { name });
  const changes = choice(/^Changed files/);
  await measure(scene, "the changed files are opened", () => pressed(changes, { where: surface.name === "phone" ? "main" : "[data-box]", text: "payments.ts" }), { before: async () => {
    await more();
    await changes.waitFor();
    await rested(cdp, pc);
  }, after: async () => {
    if (surface.name === "phone") return await back();
    await page.locator("[data-box]").getByRole("button", { name: "Close", exact: true }).click();
    await page.locator("[data-box]").waitFor({ state: "detached" });
    await rested(cdp, pc);
  } });
  const files = page.locator(".composer input[type=file]"), picture = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 3_000, height: 2_000 }), context = canvas.getContext("2d")!;
    for (let at = 0; at < 300; at++) { context.fillStyle = `hsl(${at * 7} 60% 50%)`; context.fillRect(at * 10, (at * 37) % 1_500, 400, 400); }
    return canvas.toDataURL("image/jpeg").split(",")[1]!;
  }), "base64");
  await measure(scene, "message box: a picture", async (round) => {
    // its name stands there while it is read or could not be, and the small picture of it only once it is drawn
    const drawn = await page.evaluateHandle(() => ({ at: (async () => {
      const began = performance.now();
      while (![...document.querySelectorAll<HTMLImageElement>(".composer li img")].some((one) => one.complete && one.naturalWidth > 0)) {
        if (performance.now() - began > 10_000) throw new Error("the picture did not come into the box");
        await new Promise((next) => requestAnimationFrame(next));
      }
      return performance.timeOrigin + performance.now();
    })() })), began = clock();
    await files.setInputFiles({ name: `shot-${round}.jpg`, mimeType: "image/jpeg", buffer: picture });
    const at = await drawn.evaluate(({ at }) => at);
    await drawn.dispose();
    return at - began;
  }, { after: async () => {
    await page.getByRole("button", { name: /^Remove shot-/ }).click();
    await rested(cdp, pc);
  } });
  await measure(scene, "an agent is stopped", () => pressed(page.getByRole("button", { name: "Stop", exact: true }), { where: "button[aria-label=Stop]", gone: true }), { before: async () => {
    pc.change("pay", { status: "working" });
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor();
    // a press is not taken for one on what stands there now before that
    const since = Date.now();
    while (Date.now() - since < 1_100) await Bun.sleep(25);
    await rested(cdp, pc);
  } });
  await measure(scene, "a new tab is opened", () => pressed(page.getByRole("button", { name: "New tab", exact: true }).first(), { where: "section.terminal textarea" }), { after: async () => {
    const made = decodeURIComponent(new URL(page.url()).pathname.split("/")[3] ?? "");
    await back();
    pc.gone(`pane:${made}`, `tab:${made}-tab`);
    await rested(cdp, pc);
  } });
  await more();
  await choice("Search conversation").click();
  const field = page.getByRole("combobox", { name: "Search conversation" });
  await field.waitFor();
  await measure(scene, "chat: a word is looked for", (round) => {
    // what somebody wrote, and each has a number that is even
    const words = `pay ${(round * 2) % input.entries}: look`;
    return toldUntil(page, words, () => { field.fill(words).catch((error: unknown) => console.error(error)); });
  }, { after: async () => {
    await field.fill("");
    await page.locator("#finds [role=option]").first().waitFor({ state: "detached" });
    await rested(cdp, pc);
  } });
  await page.keyboard.press("Escape");
  // a phone leaves a web page to a computer
  if (surface.name === "phone") return;
  const own = pc.entities.get("pc"), web = pc.browser("pay");
  if (own?.kind !== "pc") throw new Error("the scripted shop has no PC");
  pc.put({ ...own, browses: true });
  web.put({ url: "https://jobs.example.com/apply", title: "Apply", driven: true });
  web.draw(picture);
  pc.change("pay", { status: "working", page: { url: "https://jobs.example.com/apply", at: Date.now(), driven: "pay" } });
  await goes(page, "/next/pane/pay/web/-");
  await page.locator("canvas[role=img]").waitFor();
  await measure(scene, "web page: a picture shows", async () => {
    const seen = web.seen, began = clock(), deadline = Date.now() + 10_000;
    web.draw(picture);
    // the page says so once it has drawn it
    while (web.seen === seen) {
      if (Date.now() > deadline) throw new Error("the picture did not show");
      await Bun.sleep(0);
    }
    return clock() - began;
  });
}

/** What people do least often: the lists behind / and @, a question beside the chat, the model, the settings, the accounts, a pairing code, and a search in the terminal. */
async function rarest(scene: Scene): Promise<void> {
  const { page, pc, cdp, surface } = scene, line = page.locator(".composer [role=combobox]").first(), offers = page.locator("#commands");
  const done = (doing: Promise<unknown>): void => { doing.catch((error: unknown) => console.error(error)); };
  const rests = (): Promise<unknown> => rested(cdp, pc);
  const closes = async (what: Locator): Promise<void> => {
    await page.keyboard.press("Escape");
    await what.waitFor({ state: "hidden" });
    await rests();
  };
  await rests();
  const empties = async (): Promise<void> => {
    await line.fill("");
    await offers.waitFor({ state: "detached" });
    await rests();
  };
  await measure(scene, "message box: the commands", () => toldUntil(page, "clear", () => done(line.fill("/cl"))), { after: empties });
  await measure(scene, "message box: the files", () => toldUntil(page, "payments.ts", () => done(line.fill("see @pay"))), { after: empties });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await measure(scene, "a question beside the chat", (round) => toldUntil(page, `Beside ${round} here`, () => done(send.evaluate((button) => { if (button instanceof HTMLElement) button.click(); }))), { before: async (round) => {
    pc.aside = { answer: `Beside ${round} here` };
    await line.fill(`/btw what is ${round}?`);
    await rests();
  }, after: async () => {
    const side = page.locator("section.side");
    await side.getByRole("button", { name: "Close", exact: true }).first().click();
    await side.waitFor({ state: "detached" });
    await rests();
  } });
  const models = page.getByRole("dialog", { name: "Model and reasoning" });
  await measure(scene, "the models are opened", () => pressed(page.locator(".composer").getByRole("button", { name: /Opus/ }), { where: "[role=dialog]", text: "Haiku" }), { after: () => closes(models) });

  const terminal = page.getByRole("search").getByRole("searchbox");
  await goes(page, "/next/pane/pay/terminal");
  await page.locator("section.terminal", { hasText: "ready-to-go" }).first().waitFor();
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await page.getByText("Find in terminal").click();
  await terminal.waitFor();
  await measure(scene, "terminal: a word is looked for", (round) => toldUntil(page, `/${100 + round}`, () => done(terminal.press("Enter"))), { before: async (round) => {
    pc.onFind = () => ({ total: 100 + round, at: null, behind: 0 });
    await terminal.fill(`door ${round}`);
    await rests();
  } });
  // on a phone it gives its place in the history back as it goes, and that is to be over before the page goes on
  await closes(terminal);

  // beside the list of a desktop stands a chat: a terminal would take the Escape that closes what is over it
  const list = surface.name === "phone" ? "/next/" : "/next/pane/pay", strip = page.getByRole("button", { name: /^Subscription usage/ }).first();
  await goes(page, list);
  const usage = page.getByRole("dialog", { name: "Subscription usage" }), settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await measure(scene, "the accounts are opened", () => pressed(strip, { where: "[role=dialog]", text: "sam@example.com" }), { before: async () => {
    await strip.focus();
    await rests();
  }, after: () => closes(usage) });
  await measure(scene, "the settings are opened", () => pressed(page.locator("a[href='/next/settings']").first(), { where: "[role=dialog]", text: "Appearance" }), { after: async () => {
    await goes(page, list);
    await settings.waitFor({ state: "hidden" });
    await rests();
  } });
  await goes(page, "/next/settings");
  const search = settings.getByRole("searchbox", { name: "Search settings" });
  await search.waitFor();
  await measure(scene, "settings: a word is looked for", () => toldUntil(page, "Tokyo Night", () => done(search.fill("tokyo"))), { before: async () => {
    await search.fill("");
    await settings.getByRole("region", { name: "Search results" }).waitFor({ state: "detached" });
    await rests();
  } });
  await search.fill("");
  await goes(page, "/next/settings/devices");
  const code = page.getByRole("dialog", { name: "Add a connection" });
  await measure(scene, "a pairing code is made", () => pressed(code.getByRole("button", { name: "Get a pairing code" }), { where: "[role=dialog] output" }), { before: async () => {
    await page.getByRole("button", { name: "Add a connection" }).click();
    await code.waitFor();
    await rests();
  }, after: () => closes(code) });
}

/** So long nothing is done, each time. */
const IDLE_MS = 20_000;
/** What a page costs while nobody does anything, for so long as `IDLE_MS`; and the least that any time here can be: words put into the page itself, without a PC and without React. */
async function idle(scene: Scene): Promise<void> {
  const { page, pc, cdp, surface } = scene, rests = async (): Promise<number> => {
    for (const end = Date.now() + IDLE_MS; Date.now() < end; await Bun.sleep(250)) if (page.isClosed()) throw new Error("the page went away while nothing was done");
    return IDLE_MS;
  };
  await rested(cdp, pc);
  await measure(scene, "the least: words in the page", (round) => page.evaluate(async (text) => {
    const shown = window.__shown(text), began = performance.timeOrigin + performance.now(), words = Object.assign(document.createElement("p"), { textContent: text });
    document.body.append(words);
    const at = await shown;
    words.remove();
    return at - began;
  }, `least ${round}`));
  await measure(scene, "nothing is done: a chat is open", rests);
  if (surface.name === "desktop") return;
  await goes(page, "/next/");
  await page.locator(".agents").waitFor();
  await rested(cdp, pc);
  await measure(scene, "nothing is done: list is open", rests);
}

/** What a page fetches before it shows anything, packed as it is sent: as the walks weigh it (next/ways/run.ts), without its words. */
async function firstLoad(dist: string): Promise<number> {
  const page = await Bun.file(join(dist, "next/index.html")).text();
  const files = [...page.matchAll(/<(?:script|link rel="(?:stylesheet|modulepreload)")[^>]*(?:src|href)="([^"]+)"/g)].map(([, path]) => path!);
  const sizes = await Promise.all(files.map(async (path) => gzipSync(await Bun.file(join(dist, path)).bytes()).length));
  return sizes.reduce((sum, size) => sum + size, gzipSync(page).length);
}

/** Which build it was: the folder says little, and the commit is that of this script. A file is named for what is in it. */
async function buildOf(dist: string): Promise<{ folder: string; entry: string }> {
  const entry = /\/(index-[^"/]+\.js)"/.exec(await Bun.file(join(dist, "next/index.html")).text())?.[1];
  if (entry === undefined) throw new Error(`${dist} has no build of the new screens`);
  return { folder: dist, entry };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "10" }, surface: { type: "string" }, input: { type: "string" }, only: { type: "string" }, dist: { type: "string", default: join(repo, "dist") }, out: { type: "string" } } });
  const dist = resolve(values.dist);
  const surfaces = SURFACES.filter(({ name }) => (values.surface ?? name) === name), inputs = INPUTS.filter(({ name }) => (values.input ?? name) === name);
  if (surfaces.length === 0 || inputs.length === 0) throw new Error("--surface is desktop or phone, --input is empty, usual or heavy");
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs takes a positive whole number, not ${values.runs}`);
  if (!["start", "actions", "terminal", "rarer", "rarest", "idle", undefined].includes(values.only)) throw new Error("--only is start, actions, terminal, rarer, rarest or idle");
  const build = await buildOf(dist), before = load1(), rows: Row[] = [], failed: { surface: string; input: string; what: string; reason: string }[] = [];
  const browser = await chromium.launch(process.env["CHROME_PATH"] ? { executablePath: process.env["CHROME_PATH"] } : {});
  try {
    for (const surface of surfaces) for (const input of inputs) {
      for (const [what, path, text, act] of [["start", "", "", null], ["actions", "/next/pane/pay", `pay ${input.entries - 1}:`, actions], ["terminal", "/next/pane/pay/terminal", "ready-to-go", terminal], ["rarer", "/next/pane/pay", `pay ${input.entries - 1}:`, rarer], ["rarest", "/next/pane/pay", `pay ${input.entries - 1}:`, rarest], ["idle", "/next/pane/pay", `pay ${input.entries - 1}:`, idle]] as const) {
        if ((values.only ?? what) !== what || (input.entries === 0 && what !== "start")) continue;
        const pcs = shopOf(input), pc = pcs.get("")!, server = serve(() => pcs, dist), origin = server.url.origin;
        pc.terminal("pay").print("ready-to-go\r\n");
        console.error(`[bench] ${what} ${surface.name} ${input.name}: ${Math.round(performance.now() / 1_000)} s`);
        try {
          if (act === null) { await start(browser, pc, surface, input, origin, runs, rows); continue; }
          const { context, page, cdp } = await opened(browser, surface, origin + path, text);
          try { await act({ page, pc, cdp, surface, input, runs, rows }); } finally { await context.close(); }
        } catch (error) {
          failed.push({ surface: surface.name, input: input.name, what, reason: error instanceof Error ? error.message : String(error) });
        } finally { await server.stop(true); }
      }
    }
  } finally { await browser.close(); }
  const result = { schema: 1, commit: readCommit(), build, machine: readMachine(), load1: { before, after: load1() }, runs, firstLoadBytes: await firstLoad(dist), rows, failed };
  if (values.out) writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`<<<NEXT_CLIENT_BENCH\n${JSON.stringify(result)}\nNEXT_CLIENT_BENCH>>>`);
  for (const { path, surface, input, ms, taskMs, scriptMs, layouts, styles, requests, draws, reads, writes } of rows) console.log(`${path.padEnd(32)} ${surface.padEnd(8)} ${input.padEnd(6)} min ${ms.min} median ${ms.median} ms${taskMs ? `, tasks ${taskMs.min}/${taskMs.median} ms, scripts ${scriptMs?.median} ms` : ""}${layouts ? `, ${layouts.median} layouts, ${styles?.median} styles` : ""}${requests ? `, ${requests.median} requests` : ""}${draws ? `, ${draws.median} draws, ${reads?.median} reads, ${writes?.median} writes` : ""}`);
  console.log(`first load ${result.firstLoadBytes} bytes, build ${build.entry}`);
  for (const { surface, input, what, reason } of failed) console.log(`FAILED ${what} ${surface} ${input}: ${reason}`);
  if (failed.length > 0) process.exitCode = 1;
}

if (import.meta.main) await main();
