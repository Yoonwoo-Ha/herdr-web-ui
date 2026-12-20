import assert from "node:assert/strict";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { appFaces } from "./app-faces.ts";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// A Mermaid diagram the virtualized chat mounts again (scrolled away and back) comes back drawn at
// its height at once, not as its code for the time a new render takes, and the diagrams share one
// theme observer. All files and HTTP traffic stay in this disposable, loopback-only app and no
// herdr session is opened.
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

const PANE = panes.omp;
const DIAGRAMS = [
  "flowchart LR\n  A[client] --> B[server]\n  B --> C[(store)]",
  "sequenceDiagram\n  participant U as user\n  participant A as agent\n  U->>A: ask\n  A-->>U: answer",
  "stateDiagram-v2\n  [*] --> idle\n  idle --> working\n  working --> idle",
];
const REPLY = ["Diagram reply.", "", ...DIAGRAMS.flatMap((diagram) => ["```mermaid", diagram, "```", ""]), "Diagrams done."].join("\n");
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
const TURNS = [
  { role: "user", ts: at(0), parts: [{ kind: "text", text: "Draw three diagrams" }] },
  { role: "assistant", ts: at(1), parts: [{ kind: "text", text: REPLY }] },
  ...Array.from({ length: 60 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    ts: at(2 + index),
    parts: [{ kind: "text", text: `Filler row ${index}. ${"Enough words that the transcript scrolls well past the diagrams. ".repeat(3)}` }],
  })),
];

const override = `<script>(() => {
  const demo = window.fetch;
  const turns = ${JSON.stringify(TURNS).replaceAll("<", "\\u003c")};
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      const body = { source: "claude-transcript", history_id: "mermaid-remount", cursor: null, turns: url.searchParams.has("before") ? [] : turns };
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
    }
    return demo(input, init);
  };
})();</script>`;

const SCROLLER = `[data-layout-pane=${JSON.stringify(PANE)}].is-current .chat-view[data-chat-virtual]`;

type Remount = { mounted: number | null; drawn: number | null; codeSeen: boolean; heightAtMount: number | null };
type Watched = Window & { __themeObservers: { live: number; made: number }; __remount: Remount };

// a wheel, as a reader scrolls: it stops the chat from following its end
async function scrollTo(page: Page, end: "top" | "bottom"): Promise<void> {
  const scroller = page.locator(SCROLLER);
  const height = await scroller.evaluate((node) => node.scrollHeight);
  await scroller.hover();
  await page.mouse.wheel(0, end === "top" ? -height : height);
  await page.waitForFunction(({ selector, end }) => {
    const node = document.querySelector<HTMLElement>(selector)!;
    return end === "top" ? node.scrollTop === 0 : node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
  }, { selector: SCROLLER, end });
}

async function check(browser: Browser, origin: string, width: number, theme: "dark" | "light"): Promise<void> {
  const phone = width <= 480;
  const label = `${width} ${theme}`;
  const context = await appContext(browser, phone
    ? { viewport: { width, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width, height: 900 } });
  try {
    await context.addInitScript(([settings, pane]) => {
      localStorage.setItem("ovis:settings", settings!);
      localStorage.setItem(`ovis:view:${pane}`, "chat");
      // counts the observers watching <html>'s theme that are live
      const counts = { live: 0, made: 0 };
      (window as unknown as Watched).__themeObservers = counts;
      const Native = window.MutationObserver;
      window.MutationObserver = class extends Native {
        #theme = false;
        override observe(target: Node, options?: MutationObserverInit): void {
          if (!this.#theme && target === document.documentElement && options?.attributeFilter?.includes("data-theme")) {
            this.#theme = true;
            counts.live += 1;
            counts.made += 1;
          }
          super.observe(target, options);
        }
        override disconnect(): void {
          if (this.#theme) counts.live -= 1;
          this.#theme = false;
          super.disconnect();
        }
      };
    }, [JSON.stringify({ language: "en", alertsOn: false, theme, palette: "codex", darkTheme: "codex", lightTheme: "codex" }), PANE]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/herdr-web-ui/demo/app/?pane=${encodeURIComponent(PANE)}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    const scope = page.locator(`[data-layout-pane=${JSON.stringify(PANE)}].is-current`);
    await scope.locator(".terminal-stack.is-chat").waitFor();
    await scope.getByText("Filler row 59.", { exact: false }).waitFor();
    await appFaces(page);

    const diagrams = scope.locator(".markdown-mermaid svg");
    await scrollTo(page, "top");
    await diagrams.nth(DIAGRAMS.length - 1).waitFor();
    assert.equal(await diagrams.count(), DIAGRAMS.length, `${label}: every fence is drawn`);
    const observers = await page.evaluate(() => (window as unknown as Watched).__themeObservers.live);
    assert.equal(observers, 1, `${label}: the ${DIAGRAMS.length} diagrams share one theme observer, not ${observers}`);

    await scrollTo(page, "bottom");
    await scope.getByText("Diagram reply.", { exact: true }).waitFor({ state: "detached" });
    await page.evaluate((selector) => {
      const scroller = document.querySelector<HTMLElement>(selector)!;
      const watch: Remount = { mounted: null, drawn: null, codeSeen: false, heightAtMount: null };
      (window as unknown as Watched).__remount = watch;
      const seen = (): void => {
        const row = [...scroller.querySelectorAll<HTMLElement>("[data-chat-row]")].find((item) => item.textContent?.includes("Diagram reply."));
        if (row === undefined) return;
        const now = performance.now();
        if (watch.mounted === null) {
          watch.mounted = now;
          watch.heightAtMount = row.getBoundingClientRect().height;
        }
        if ([...row.querySelectorAll(".markdown-code")].some((code) => /flowchart|sequenceDiagram|stateDiagram/.test(code.textContent ?? ""))) watch.codeSeen = true;
        if (watch.drawn === null && row.querySelectorAll(".markdown-mermaid svg").length === 3) watch.drawn = now;
      };
      new MutationObserver(seen).observe(scroller, { childList: true, subtree: true, characterData: true });
    }, SCROLLER);
    await scrollTo(page, "top");
    await page.waitForFunction(() => (window as unknown as Watched).__remount.drawn !== null);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const remount = await page.evaluate((selector) => {
      const { mounted, drawn, codeSeen, heightAtMount } = (window as unknown as Watched).__remount;
      const row = [...document.querySelector(selector)!.querySelectorAll<HTMLElement>("[data-chat-row]")].find((item) => item.textContent?.includes("Diagram reply."))!;
      return { codeMs: Math.round(drawn! - mounted!), codeSeen, heightJump: Math.round(row.getBoundingClientRect().height - heightAtMount!) };
    }, SCROLLER);
    console.log(`${label}: back in view, code shown ${remount.codeMs} ms, row height moved ${remount.heightJump}px`);
    assert.equal(remount.codeSeen, false, `${label}: the diagrams come back drawn, never as their code (${remount.codeMs} ms of code)`);
    assert.equal(remount.heightJump, 0, `${label}: the row keeps the height it came back with`);
    if (evidence !== null) await page.screenshot({ path: join(evidence, `chat-mermaid-remount-${theme}-${width}.png`) });

    // Read the CSS palette for each theme so a palette update still checks that all diagrams redraw.
    const raised = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg-elevated").trim());
    const initial = await raised();
    const other = theme === "dark" ? "light" : "dark";
    const drawnIn = (fill: string) => page.waitForFunction(({ selector, fill, count }) => {
      const svgs = [...document.querySelectorAll(`${selector} .markdown-mermaid svg`)];
      return svgs.length === count && svgs.every((svg) => svg.querySelector("style")?.textContent?.includes(fill));
    }, { selector: `[data-layout-pane=${JSON.stringify(PANE)}].is-current`, fill, count: DIAGRAMS.length });
    await drawnIn(`fill:${initial}`);
    await page.evaluate((next) => { document.documentElement.dataset.theme = next; }, other);
    const switched = await raised();
    assert.notEqual(switched, initial, "switching themes changes the node fill");
    await drawnIn(`fill:${switched}`);
    assert.deepEqual(errors, []);
    console.log(`PASS ${label}: ${DIAGRAMS.length} diagrams on one theme observer, back in view drawn at once at the same height, redrawn on a theme switch`);
  } finally { await context.close(); }
}

await withDemoBrowser({ tempPrefix: "herdr-chat-mermaid-remount-demo-", afterTransport: `\n    ${override}` }, async ({ browser, origin }) => {
  for (const [width, theme] of [[1280, "dark"], [1280, "light"], [390, "light"]] as const) await check(browser, origin, width, theme);
});
