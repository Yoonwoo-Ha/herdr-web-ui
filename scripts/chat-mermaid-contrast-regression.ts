import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseThemeBlocks, resolveEntry } from "../apps/web/src/lib/themeCss.ts";
import { TEXT_FLOOR } from "../packages/terminal/themes/themeContrast.ts";
import { SUPPORTED_ENTRIES } from "../apps/web/src/lib/themes.ts";
import type { ChartPalette, LabelContrast } from "./chat-mermaid-contrast-fixture.ts";
import { withBunFixtureBrowser } from "./fixture-browser-harness.ts";

/**
 * Every word of a Mermaid chart reads on what is drawn under it, in every built-in palette. Mermaid gives many kinds
 * colors of their own (black, white, #444444), some with no theme variable, and an update can add more: each kind is
 * drawn by the app's own renderer (lib/mermaid.ts, lib/mermaidTheme.ts) and its words are measured in the picture.
 *
 * Usage: bun scripts/chat-mermaid-contrast-regression.ts   (UI_EVIDENCE_DIR=<dir> for a picture of each palette)
 */
const CHARTS: Readonly<Record<string, string>> = {
  gantt: `gantt
  title Plan
  dateFormat YYYY-MM-DD
  section Build
  Design :done, a1, 2026-01-01, 5d
  Code :active, a2, after a1, 7d
  Fix :crit, a3, after a2, 4d
  Both :active, crit, a4, after a2, 4d
  A done task named past its bar :done, a5, 2026-01-01, 1d
  An active task named past its bar :active, a6, 2026-01-01, 1d
  A critical task named past its bar :active, crit, a7, 2026-01-01, 1d
  Plain :a8, 2026-01-01, 5d
  Ship :milestone, after a3, 0d`,
  c4: `C4Context
  title System
  Person(user, "User", "Asks")
  Enterprise_Boundary(b, "Ovis") {
    System(ovis, "Ovis", "Shows panes")
    Container(web, "Web", "React", "Draws")
    Component(chat, "Chat", "React", "Reads")
  }
  System_Ext(agent, "Agent", "Writes code")
  Rel(user, ovis, "Uses")
  Rel(ovis, agent, "Drives", "JSON")`,
  kanban: `kanban
  todo[Todo]
    t1[Write docs]
  doing[Doing]
    t2[Fix grid]@{ priority: 'High', assigned: 'me' }
  done[Done]
    t3[Measure]`,
  treeView: `treeView-beta
    "src"
        "index.ts"
    "README.md"`,
  eventmodeling: `eventmodeling

tf 01 ui CartUI
tf 02 cmd AddItem
tf 03 evt ItemAdded`,
  cynefin: `cynefin-beta
  title Incident

  complex
    "Find the cause"

  complicated
    "Read the data"

  clear
    "Restart"

  chaotic
    "Page on-call"`,
  railroad: `railroad-beta
title "Digit"

digit = choice(terminal("0"), nonterminal("one")) ;`,
  "railroad-ebnf": `railroad-ebnf-beta
title "Sign"

number = sign? digit ;
sign = "+" | "-" ;`,
  "railroad-abnf": `railroad-abnf-beta
title "Phone"

phone = [ "+" country ] number ;`,
  "railroad-peg": `railroad-peg-beta
title "Sum"

Sum <- Term ("+" Term)* ;`,
  packet: `packet-beta
0-15: "Source Port"
16-31: "Destination Port"`,
  venn: `venn-beta
  title "Team overlap"
  set Frontend
  set Backend
  union Frontend,Backend["APIs"]`,
  wardley: `wardley-beta
title Tea Shop

anchor Business [0.95, 0.63]
component Tea [0.63, 0.81]
component Kettle [0.43, 0.35]

Business -> Tea
Tea -> Kettle`,
  pie: `pie title Time
  "Build" : 42
  "Test" : 35
  "Review" : 23`,
  timeline: `timeline
  title History
  2024 : First commit
  2025 : Chat
  2026 : Relay`,
  mindmap: `mindmap
  root((Ovis))
    Chat
      Pictures
    Terminal`,
  gitGraph: `gitGraph
  commit id: "a"
  branch feature
  commit id: "b"
  checkout main
  commit id: "c" tag: "v1"
  merge feature`,
  treemap: `treemap-beta
"Client"
    "Chat": 30
    "Terminal": 20
"Host"
    "API": 15`,
  quadrant: `quadrantChart
  title Reach and effort
  x-axis Low effort --> High effort
  quadrant-1 Plan
  quadrant-2 Do now
  quadrant-3 Drop
  quadrant-4 Later
  Boxes: [0.3, 0.8]`,
};

const blocks = parseThemeBlocks(readFileSync(new URL("../apps/web/src/styles.css", import.meta.url), "utf8"));
const palettes: ChartPalette[] = SUPPORTED_ENTRIES.map(({ id, mode }) => ({ name: `${id}/${mode}`, dark: mode === "dark", colors: resolveEntry(blocks, id, mode).resolved }));
/** Palettes measured at once, each in a page of its own. */
const PAGES = 4;

await withBunFixtureBrowser({
  tempPrefix: "ovis-chat-mermaid-contrast-",
  entry: join(import.meta.dir, "chat-mermaid-contrast-fixture.ts"),
  html: '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/chat-mermaid-contrast-fixture.js"></script>',
}, async (browser) => {
  const queue = [...palettes];
  const lowest = new Map<string, { contrast: number; at: string }>();
  const failures: string[] = [];
  let measuredWidth = false;
  const note = (palette: string, { kind, text, contrast }: LabelContrast) => {
    const at = `${kind} "${text}" in ${palette}`;
    if (contrast < (lowest.get(kind)?.contrast ?? Infinity)) lowest.set(kind, { contrast, at });
    if (contrast < TEXT_FLOOR) failures.push(`${at}: ${contrast.toFixed(2)}`);
  };
  await Promise.all(Array.from({ length: PAGES }, () => browser.openPage({ viewport: { width: 1600, height: 900 }, settings: false }, async ({ page }) => {
    for (let palette = queue.shift(); palette !== undefined; palette = queue.shift()) {
      const labels = await page.evaluate(([palette, charts]) => window.chartQA.draw(palette, charts), [palette, CHARTS] as const);
      for (const kind of Object.keys(CHARTS)) assert.ok(labels.some((label) => label.kind === kind), `${kind} has words in ${palette.name}`);
      // a window wider than the chat lane (lib/mermaid.ts): a chart as wide as the window would shrink its words to fit the lane
      if (!measuredWidth) {
        measuredWidth = true;
        assert.equal(await page.locator("#root svg").nth(Object.keys(CHARTS).indexOf("gantt")).getAttribute("viewBox").then((box) => box?.split(" ")[2]), "820", "a Gantt chart is drawn as wide as the chat lane");
      }
      await browser.shot(page, `chat-mermaid-contrast-${palette.name.replace("/", "-")}.png`, { fullPage: true });
      const words = (await page.screenshot({ fullPage: true })).toString("base64");
      await page.evaluate(() => window.chartQA.hideWords());
      const bare = (await page.screenshot({ fullPage: true })).toString("base64");
      for (const label of await page.evaluate(([words, bare, labels]) => window.chartQA.measure(words, bare, labels), [words, bare, labels] as const)) note(palette.name, label);
    }
  })));
  for (const [kind, { contrast, at }] of lowest) console.log(`CONTRAST ${kind}: lowest ${contrast.toFixed(2)}, ${at}`);
  assert.deepEqual(failures.sort(), [], `every word at ${TEXT_FLOOR}:1 or more on what is under it`);
  console.log(`PASS ${lowest.size} kinds of Mermaid chart read in ${palettes.length} palettes`);
});
