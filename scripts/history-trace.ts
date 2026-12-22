import type { Page } from "playwright-core";

/**
 * An init script that keeps what the app's history did, for a wait that fails (tracedWait): the last steps, each with
 * the time and where history stood, beside the window's resizes and the width a pane's panel takes
 * (DOC_PANEL_QUERY, apps/web/src/lib/panelWidth.ts). While a traced step runs it also notes each change of the popup up: a web
 * page, a file or a lazy popup (LazySurface), loading, failed or showing its body, with what stands beside a pane then. Every
 * wrapper passes its arguments and result through untouched (traverseTo's options carry the app's own marker,
 * apps/web/src/lib/historyNavigation.ts), and a recording or an install that fails is dropped, never thrown into the app
 * or reported as a page error.
 */
export function recordHistory(): void {
  if (window.top !== window) return;
  try {
    const trace: string[] = [];
    const navigation = (window as unknown as { navigation?: { currentEntry?: { index: number } | null; traverseTo(...args: unknown[]): unknown; addEventListener(type: string, listener: () => void): void } }).navigation;
    const keys = (state: unknown) => state !== null && typeof state === "object" ? Object.keys(state).join(",") : String(state);
    const note = (what: string) => {
      trace.push(`${Math.round(performance.now())} ${what} len=${history.length} at=${navigation?.currentEntry?.index}`);
      if (trace.length > 60) trace.shift();
    };
    const safely = (what: () => string | null): void => {
      try {
        const line = what();
        if (line !== null) note(line);
      } catch { /* the trace never changes what the app's call did */ }
    };
    const panelState = (): string => {
      const web = document.querySelector(".doc-panel:not(.is-hidden) .web-panel") !== null ? "web beside" : document.querySelector(".web-panel-popup") !== null ? "web popup" : "no web";
      const beside = document.querySelector(".doc-panel:not(.is-hidden) [role=tabpanel]:not([hidden]) .file-viewer:not(.web-panel)");
      const popup = document.querySelector("section.modal.file-viewer:not(.web-panel-popup)");
      const fallback = [...document.querySelectorAll(".modal-scrim > .modal:not(.file-viewer)")].find((modal) => modal.querySelector(".error-state, [role=status]") !== null);
      const file = popup ?? fallback ?? beside ?? null;
      if (file === null) return `${web}, no file`;
      const where = popup !== null ? "file popup" : fallback !== undefined ? "lazy popup" : "file beside";
      const body = file.querySelector(".file-viewer-body");
      const content = body === null ? [] : [...body.children].filter((element) => !element.matches("p[role=status]"));
      // a PDF waiting on its address draws a bare note with no role to tell it by (FileViewer's pdf case), only its words
      const pdfOpening = content.length === 1 && content[0]!.matches("p.file-viewer-note:not([role])") && content[0]!.textContent === "Opening…";
      const state = file.querySelector(".error-state, [role=alert]") !== null ? "error"
        : file.matches("[aria-busy=true]") || content.length === 0 || pdfOpening || file.querySelector(".file-viewer-note[role=status]:not(.visually-hidden)") !== null ? "loading" : "ready";
      const shows = file.querySelector(".file-viewer-name[title], .modal-title[title]")?.getAttribute("title") ?? "(no header)";
      const drawn = state === "ready" ? ` body ${content.slice(0, 3).map((element) => element.className.split(" ")[0] || element.tagName.toLowerCase()).join("+")}` : "";
      return `${web}, ${where} ${state} named ${file.getAttribute("aria-label") ?? "(none)"} shows ${shows}${drawn}`;
    };
    // the panels' parents only, for a panel coming or going, and each panel's own subtree: never the chat or the terminal
    // and the way up to the React root (#root, which main.tsx never replaces), so a shell the app swaps for another as it
    // starts (AppStarting, then App) is followed onto the new one
    const target = (watch: MutationObserver): void => {
      watch.disconnect();
      const root = document.getElementById("root");
      if (root !== null) watch.observe(root, { childList: true });
      const body = document.querySelector(".app-body");
      if (body === null) return;
      for (let above = body.parentElement; above !== null && above !== root; above = above.parentElement) watch.observe(above, { childList: true });
      const parents = body.parentElement === null ? [body] : [body, body.parentElement];
      for (const parent of parents) {
        watch.observe(parent, { childList: true });
        for (const panel of parent.children) {
          if (panel.matches(".modal-scrim")) watch.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy", "aria-label", "class", "role"] });
        }
      }
    };
    // one step's watch at a time: a new step's start ends any earlier one whose stop never came, and each ends by itself
    // once its budget is spent (the action's, then the wait's, as tracedWait arms them), so none is left behind when a
    // stop is lost
    let step: { token: string; watch: MutationObserver; cap: ReturnType<typeof setTimeout>; shown: string } | null = null;
    const end = (): void => {
      if (step === null) return;
      step.watch.disconnect();
      clearTimeout(step.cap);
      step = null;
    };
    const expiry = (token: string, budget: number) => setTimeout(() => { if (step?.token === token) end(); }, budget);
    const panels = {
      start: (token: string, budget: number) => safely(() => {
        end();
        const watch = new MutationObserver(() => safely(() => {
          if (step?.watch !== watch) return null;
          target(watch);
          const now = panelState();
          if (now === step.shown) return null;
          step.shown = now;
          return `panel ${now}`;
        }));
        step = { token, watch, cap: expiry(token, budget), shown: panelState() };
        target(watch);
        return `panel at step start ${step.shown}`;
      }),
      waiting: (token: string, budget: number) => {
        if (step?.token !== token) return;
        clearTimeout(step.cap);
        step.cap = expiry(token, budget);
      },
      stop: (token: string) => { if (step?.token === token) end(); },
    };
    Object.assign(window, { historyTrace: trace, historyPanelState: panelState, historyPanels: panels });
    for (const name of ["pushState", "replaceState"] as const) {
      const original = history[name].bind(history);
      history[name] = (...args: Parameters<History["pushState"]>) => {
        const result = original(...args);
        safely(() => `${name} [${keys(args[0])}]`);
        return result;
      };
    }
    const go = history.go.bind(history);
    history.go = (...args: Parameters<History["go"]>) => {
      safely(() => `go(${args[0]})`);
      return go(...args);
    };
    if (navigation) {
      const traverseTo = navigation.traverseTo.bind(navigation);
      navigation.traverseTo = (...args: unknown[]) => {
        safely(() => "traverseTo");
        return traverseTo(...args);
      };
      navigation.addEventListener("navigatesuccess", () => safely(() => "navigatesuccess"));
      navigation.addEventListener("navigateerror", () => safely(() => "navigateerror"));
    }
    window.addEventListener("popstate", (event) => safely(() => `popstate [${keys(event.state)}]`), true);
    window.addEventListener("resize", () => safely(() => `resize ${innerWidth}`), true);
    const wide = matchMedia("(min-width: 980px)");
    wide.addEventListener("change", () => safely(() => `wide ${wide.matches}`));
  } catch { /* a recorder that cannot install leaves the app as it is */ }
}

let tracedSteps = 0;
// how long a step's watch outlives a stop that never reaches the page: an action of several 10 s waits (the diff step
// clicks through Files), then one wait of 10 s
const ACTION_BUDGET_MS = 60_000;
const WAIT_BUDGET_MS = 30_000;

async function bounded<T>(read: Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([read.catch(() => otherwise), new Promise<T>((resolve) => { timer = setTimeout(() => resolve(otherwise), 2_000); })])
    .finally(() => clearTimeout(timer));
}

/**
 * A wait that says, when it fails, what the page held then and what its history and panels did on the way
 * (recordHistory): the window's width and whether a pane's panel has room in it, the panel up and its state, the file it names and shows, its note,
 * the entry history stands on and the app's own fields in it. The panels are watched from before the step's action to its
 * end, and a passing step waits on nothing but that start. The failure itself is thrown as it came, whatever the
 * diagnostic does.
 */
export const tracedWait = (page: Page) => async (step: string, act: () => Promise<unknown>, wait: () => Promise<unknown>): Promise<void> => {
  const token = `${step} ${++tracedSteps}`;
  await bounded(page.evaluate(([token, budget]) => (window as unknown as { historyPanels?: { start(token: string, budget: number): void } }).historyPanels?.start(token, budget), [token, ACTION_BUDGET_MS] as const), undefined);
  let failed: { error: unknown } | null = null;
  try {
    await act();
    void page.evaluate(([token, budget]) => (window as unknown as { historyPanels?: { waiting(token: string, budget: number): void } }).historyPanels?.waiting(token, budget), [token, WAIT_BUDGET_MS] as const).catch(() => undefined);
    await wait();
  } catch (error) {
    failed = { error };
  }
  if (failed !== null) {
    try {
      const state = await bounded(page.evaluate(() => {
        const navigation = (window as unknown as { navigation?: { currentEntry?: { key: string; index: number } | null } }).navigation;
        const entry = (history.state ?? {}) as Record<string, unknown>;
        const panel = (window as unknown as { historyPanelState?: () => string }).historyPanelState?.() ?? "no panel reader";
        const note = document.querySelector(".modal .file-viewer-note, .doc-panel:not(.is-hidden) .file-viewer-note, .error-state .error-message")?.textContent?.slice(0, 80) ?? null;
        return [...(window as unknown as { historyTrace?: string[] }).historyTrace ?? ["no trace recorded"],
          `now ${Math.round(performance.now())} width ${innerWidth} wide ${matchMedia("(min-width: 980px)").matches} panel ${panel} note ${JSON.stringify(note)}`,
          `entry key ${navigation?.currentEntry?.key} index ${navigation?.currentEntry?.index} state [${Object.keys(entry).join(",")}]`,
          `app's entry fields: file-preview ${JSON.stringify(entry["ovis:file-preview"] ?? null)} web-panel ${JSON.stringify(entry["ovis:web-panel"] ?? null)} sheet ${JSON.stringify(entry["ovis:sheet"] ?? null)}`,
          `focus ${document.activeElement?.tagName}.${document.activeElement?.className}`];
      }), ["no page state: the page did not answer within 2 s"]);
      console.error(`${step} failed; page:\n${state.join("\n")}`);
    } catch { /* a diagnostic that fails still lets the step's own failure through */ }
  }
  // not waited on: the page ends a step's watch by itself when this is lost (recordHistory)
  void page.evaluate((token) => (window as unknown as { historyPanels?: { stop(token: string): void } }).historyPanels?.stop(token), token).catch(() => undefined);
  if (failed !== null) throw failed.error;
};
