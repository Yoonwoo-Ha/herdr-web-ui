// The scene the speed benchmark measures: a bash pane with a fixed prompt and two seeded tabs on a stack of the run's
// own, and one sampler per action. Every time ends when the frame that shows the result has been produced.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { appContext } from "../app-context.ts";
import type { Renderer } from "./definition.ts";
import { PROMPT, withLiveStack, type LiveStack } from "./live-stack.ts";
import { installSpeedProbe } from "./speed-probe.ts";

export const WARMUP = 5;
export const TABS_MANY = 22;
const FLOOD_LINES = 50_000;
const FLOOD_MEGABYTES = (FLOOD_LINES * 80) / 1_000_000;
/** Five rounds left same-code pairs up to a third apart; a flood is short, so more of them cost little. */
const FLOOD_RUNS = 15;
const WAIT = { timeout: 30_000 } as const;
const A = "TAB_A_READY>";
const B = "TAB_B_READY>";

export interface Scene {
  readonly stack: LiveStack;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly url: string;
  readonly workspace: string;
  readonly tabA: string;
  readonly tabB: string;
  readonly runs: number;
  readonly renderer: Renderer;
}

/** Until the line being typed in the current pane reads exactly `line`. */
const atLine = (page: Page, line: string): Promise<unknown> => page.waitForFunction((wanted) => {
  const rows = window.__ovisBench.now().rows;
  return ([...rows].reverse().find((row) => row.trim() !== "")?.trimEnd() ?? "") === wanted;
}, line, WAIT);

async function selectTab(page: Page, tab: string): Promise<void> {
  await page.locator(`[role="tab"][data-tab-id="${tab}"]`).click();
  await page.waitForFunction((wanted) => window.__ovisBench.now().tab === wanted, tab, WAIT);
}

async function runInPane(page: Page, command: string, prompt: string): Promise<void> {
  await page.locator(".pane-frame.is-current .pane-terminal").click();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
  await atLine(page, prompt);
}

/**
 * One action of the scene, taken a sample at a time, so that two scenes can take turns at it and the machine's other
 * work falls on both alike.
 */
export interface Sampler {
  /** how many samples to take; the first `warmup` of them are thrown away */
  readonly rounds: number;
  readonly warmup: number;
  /** one sample in ms (or ms per megabyte), by metric name */
  sample(round: number): Promise<Readonly<Record<string, number>>>;
  /** leaves the scene as the next action expects it */
  finish(): Promise<void>;
}
export type Action = (scene: Scene) => Promise<Sampler>;

/** A new tab opened with the page's own button, and closed after: from the click until the frame that shows its prompt. With `tabs`, that many are opened first. */
export const newTab = (name: string, tabs?: number): Action => async (scene) => {
  const { page, stack } = scene;
  if (tabs !== undefined) await openTabs(scene, tabs);
  const known = (await stack.snapshot()).tabs.map((tab) => tab.tab_id);
  return {
    rounds: WARMUP + scene.runs, warmup: WARMUP,
    async sample() {
      const opened = await page.evaluate(async ({ knownTabs, prompt }) => {
        const probe = window.__ovisBench;
        probe.reset();
        const button = document.querySelector<HTMLButtonElement>(".tab-strip-add");
        if (!button) throw new Error("the page has no add-tab button");
        const start = performance.now();
        button.click();
        const shownAt = await probe.shown((shown) => shown.tab !== "" && !knownTabs.includes(shown.tab) && shown.rows.some((row) => row.includes(prompt)), start, 30_000);
        return { ms: shownAt - start, tab: probe.now().tab };
      }, { knownTabs: known, prompt: PROMPT.trimEnd() });
      await stack.post("/api/tab/close", { tab_id: opened.tab });
      await page.waitForFunction((closed) => document.querySelector(`[role="tab"][data-tab-id="${CSS.escape(closed)}"]`) === null, opened.tab, WAIT);
      await selectTab(page, scene.tabA);
      await atLine(page, A);
      return { [name]: opened.ms };
    },
    finish: () => Promise.resolve(),
  };
};

/** A click on the other seeded tab: until the frame that shows its 25 lines and prompt. */
export const tabSwitch: Action = (scene) => Promise.resolve({
  rounds: WARMUP + scene.runs, warmup: WARMUP,
  async sample(round) {
    const [tab, marker] = round % 2 === 0 ? [scene.tabB, B] as const : [scene.tabA, A] as const;
    return { tab_switch: await scene.page.evaluate(async ({ to, wanted }) => {
      const probe = window.__ovisBench;
      probe.reset();
      const target = document.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${CSS.escape(to)}"]`);
      if (!target) throw new Error(`the page has no tab ${to}`);
      const start = performance.now();
      target.click();
      return await probe.shown((shown) => shown.tab === to && shown.rows.some((row) => row.includes(wanted)), start, 30_000) - start;
    }, { to: tab, wanted: marker }) };
  },
  async finish() {
    await selectTab(scene.page, scene.tabA);
    await atLine(scene.page, A);
  },
});

/** One key typed at the prompt: from its keydown until the frame that draws the shell's own echo. */
export const typingEcho: Action = async (scene) => {
  const { page } = scene;
  await page.locator(".pane-frame.is-current .pane-terminal").click();
  let typed = "";
  return {
    rounds: WARMUP + scene.runs, warmup: WARMUP,
    async sample(round) {
      if (typed.length >= 16) {
        await page.keyboard.press("Control+U");
        typed = "";
        await atLine(page, A);
      }
      const key = "abcdefghijklmnopqrstuvwxyz"[round % 26]!;
      typed += key;
      await page.evaluate(() => window.__ovisBench.reset());
      await page.keyboard.press(key);
      return { typing_echo: await page.evaluate(async (line) => {
        const probe = window.__ovisBench;
        const start = probe.keydownAt;
        const echoed = await probe.shown((shown) => shown.predicted === 0 && ([...shown.rows].reverse().find((row) => row.trim() !== "")?.trimEnd() ?? "") === line, start, 30_000);
        return echoed - start;
      }, `${A} ${typed}`) };
    },
    async finish() {
      await page.keyboard.press("Control+U");
      await atLine(page, A);
    },
  };
};

/** The pane's address opened in a new page: from navigation start until the frame that draws its prompt. */
export const coldPaint: Action = (scene) => Promise.resolve({
  rounds: WARMUP + scene.runs, warmup: WARMUP,
  async sample() {
    const fresh = await scene.context.newPage();
    try {
      await fresh.goto(scene.url, { waitUntil: "commit" });
      // the page's clock starts at its navigation, so the time a frame was produced at is the time since then
      // a fresh page can fall back to another renderer than the scene's first page drew with: only a frame of the asked one counts
      return { cold_first_paint: await fresh.evaluate(({ wanted, renderer }) => window.__ovisBench.shown((shown) => shown.renderer === renderer && shown.rows.some((row) => row.includes(wanted)), 0, 30_000), { wanted: A, renderer: scene.renderer }) };
    } finally {
      await fresh.close();
    }
  },
  finish: () => Promise.resolve(),
});

/**
 * The CPU time the host process's threads have run so far, in ms, or null where it cannot be read. From each thread's
 * schedstat, which counts nanoseconds: /proc/<pid>/stat counts 10 ms ticks, too coarse for a flood that costs the host
 * well under 100 ms.
 */
function hostCpuMs(pid: number): number | null {
  let threads: string[];
  try { threads = readdirSync(`/proc/${pid}/task`); } catch { return null; }
  let nanoseconds = 0, read = 0;
  for (const thread of threads) {
    let ran: number;
    // a thread that ended since the listing has no file any more, and its time is not the flood's
    try { ran = Number(readFileSync(`/proc/${pid}/task/${thread}/schedstat`, "latin1").split(" ")[0]); } catch { continue; }
    if (!Number.isFinite(ran)) continue;
    nanoseconds += ran;
    read++;
  }
  return read === 0 ? null : nanoseconds / 1e6;
}

/** Four megabytes of output printed into the pane: the CPU time the page's main thread and the host process spend on it, per megabyte. */
export const flood: Action = async (scene) => {
  const { page, context, stack } = scene;
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const taskSeconds = async (): Promise<number> => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const task = metrics.find((metric) => metric.name === "TaskDuration");
    assert.ok(task, "Chromium reports no TaskDuration");
    return task.value;
  };
  await page.locator(".pane-frame.is-current .pane-terminal").click();
  return {
    rounds: 1 + FLOOD_RUNS, warmup: 1,
    async sample(round) {
      // the end marker is worked out by the shell, so the typed command never shows it
      await page.keyboard.type(`clear; yes ${"x".repeat(79)} | head -n ${FLOOD_LINES}; echo FLOOD_$((1000+${round}))`);
      await page.evaluate(() => window.__ovisBench.reset());
      const before = { task: await taskSeconds(), host: hostCpuMs(stack.hostPid) };
      await page.keyboard.press("Enter");
      await page.evaluate((marker) => window.__ovisBench.shown((shown) => shown.rows.some((row) => row.trimEnd() === marker), 0, 240_000), `FLOOD_${1000 + round}`);
      const after = { task: await taskSeconds(), host: hostCpuMs(stack.hostPid) };
      await atLine(page, A);
      return {
        flood_browser_cpu: ((after.task - before.task) * 1000) / FLOOD_MEGABYTES,
        ...(before.host !== null && after.host !== null ? { flood_host_cpu: Math.round((100 * (after.host - before.host)) / FLOOD_MEGABYTES) / 100 } : {}),
      };
    },
    async finish() {
      await runInPane(page, "clear", A);
      await cdp.detach();
    },
  };
};

async function openTabs(scene: Scene, total: number): Promise<void> {
  const { stack, page } = scene;
  const others: string[] = [];
  for (let index = 0; index < 3; index++) {
    others.push((await stack.post<{ workspace_id: string }>("/api/workspace/create", { cwd: stack.home, label: `bench-${index}`, agent: null })).workspace_id);
  }
  const have = (await stack.snapshot()).tabs.length;
  for (let index = 0; index < total - have; index++) {
    const workspace = index < 8 ? scene.workspace : others[index % others.length]!;
    await stack.post("/api/tab/create", { workspace_id: workspace, cwd: stack.home, label: null, agent: null });
  }
  assert.equal((await stack.snapshot()).tabs.length, total, `${total} tabs are open`);
  await selectTab(page, scene.tabA);
  await atLine(page, A);
}

export interface SceneAsk {
  readonly browser: Browser;
  /** the checkout whose host and web client are measured */
  readonly tree: string;
  readonly label: string;
  readonly renderer: Renderer;
  readonly runs: number;
}

/**
 * Starts a stack of the asked tree, opens its pane with the asked renderer, seeds the two tabs and runs `run` on the
 * scene; or on the reason there is none, when the pane drew with another renderer than the one asked for.
 */
export function withScene<T>(ask: SceneAsk, run: (scene: Scene | { readonly reason: string }) => Promise<T>): Promise<T> {
  const { browser, renderer } = ask;
  return withLiveStack(ask.label, async (stack) => {
    const first = await stack.post<{ workspace_id: string; pane_id: string }>("/api/workspace/create", { cwd: stack.home, label: "bench", agent: null });
    const second = await stack.post<{ pane_id: string }>("/api/tab/create", { workspace_id: first.workspace_id, cwd: stack.home, label: null, agent: null });
    const panes = (await stack.snapshot()).panes;
    const tabA = panes.find((pane) => pane.pane_id === first.pane_id)?.tab_id;
    const tabB = panes.find((pane) => pane.pane_id === second.pane_id)?.tab_id;
    assert.ok(tabA && tabB, "the two tabs of the scene");
    // the renderer is this run's own choice, so a lane's OVIS_TEST_RENDERER does not apply
    const context = await appContext(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, { testRenderer: false });
    try {
      await context.addInitScript((choice) => {
        localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false }));
        localStorage.setItem("ovis:renderer", JSON.stringify(choice));
        localStorage.setItem("ovis:terminal-predictive-echo", JSON.stringify("off"));
      }, renderer);
      await context.addInitScript(installSpeedProbe);
      const page = await context.newPage();
      page.setDefaultTimeout(WAIT.timeout);
      const url = `${stack.origin}/?pane=${encodeURIComponent(first.pane_id)}&view=terminal&renderer=${renderer}`;
      await page.goto(url);
      await atLine(page, PROMPT.trimEnd());
      const drawn = await page.evaluate(() => window.__ovisBench.now().renderer);
      if (drawn !== renderer) return await run({ reason: `asked for ${renderer}, the pane drew with ${drawn ?? "no known renderer"}` });
      await runInPane(page, `clear; seq 1 25 | sed 's/^/LINE_A_/'; PS1='${A} '`, A);
      await selectTab(page, tabB);
      await atLine(page, PROMPT.trimEnd());
      await runInPane(page, `clear; seq 1 25 | sed 's/^/LINE_B_/'; PS1='${B} '`, B);
      await selectTab(page, tabA);
      await atLine(page, A);
      return await run({ stack, context, page, url, workspace: first.workspace_id, tabA, tabB, runs: ask.runs, renderer });
    } finally {
      await context.close();
    }
  }, ask.tree);
}

/** The GPU the page's WebGL2 names, for the record: a headless machine's is a software one. */
export const gpuOf = (page: Page): Promise<string | null> => page.evaluate(() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
});
