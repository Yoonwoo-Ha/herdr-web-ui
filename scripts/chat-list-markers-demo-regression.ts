import assert from "node:assert/strict";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import panes from "../site/demo/fixtures/panes.json";
import { appFaces } from "./app-faces.ts";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// A list's markers sit outside its items, in the list's indent, and are drawn in the Chat font: in
// a monospace face each digit and the ". " after it take a whole cell, so "1. " outgrew the old
// fixed 20px and was cut off at the transcript's left edge (#1993), and "10." or "100." need more.
// A task's box hangs in the same indent, 1em and the gap after it, wider than a bullet's 20px (#5181).
// All files and HTTP traffic stay in this disposable, loopback-only app and no herdr session is opened.
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

const PANE = panes.omp;
const REPLY = [
  "Short:", "", "1. one", "2. two", "3. three", "",
  "Past ten:", "", "8. eight", "9. nine", "10. ten", "11. eleven", "12. twelve", "",
  "Past a hundred:", "", "99. ninety-nine", "100. a hundred", "",
  "Bullets:", "", "- a bullet", "- another", "  - nested under it", "",
  "Tasks:", "", "- [x] a done task", "- [ ] an open task", "",
  "Numbered tasks:", "", "99. [ ] a numbered task", "100. a number after it",
].join("\n");
const TURNS = [
  { role: "user", ts: "2026-10-28T10:00:00.000Z", parts: [{ kind: "text", text: "Number them\n\n1. Let's try the first\n4. The fourth would be nice too" }] },
  { role: "assistant", ts: "2026-10-28T10:00:05.000Z", parts: [{ kind: "text", text: REPLY }] },
];

const CASES = [
  { name: "default", settings: {}, defaultFace: true },
  { name: "monospace", settings: { chatFontFamily: "monospace" }, defaultFace: false },
  { name: "monospace-24px", settings: { chatFontFamily: "monospace", chatFontSize: 24 }, defaultFace: false },
] as const;

interface Marker { list: number; text: string; occupied: number; indent: number; overlapsItem: boolean; font: string }
/**
 * Use accessibility names to check the list numbers, but measure the real ::marker boxes.
 * For a native bullet, the accessible name is not the glyph and spacing Chromium paints.
 */
async function markers(page: Page, scope: Locator): Promise<Marker[]> {
  const count = await scope.locator(".markdown-list").evaluateAll((lists) => {
    let at = 0;
    for (const list of lists) for (const item of list.children) if (!item.classList.contains("markdown-task")) item.setAttribute("data-marker-at", String(at++));
    return at;
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-marker-at]" });
    const at = new Map<number, number>();
    const bounds: { left: number; right: number }[] = [];
    for (const nodeId of nodeIds) {
      const { node } = await cdp.send("DOM.describeNode", { nodeId });
      const attributes = node.attributes ?? [];
      const index = Number(attributes[attributes.indexOf("data-marker-at") + 1]);
      at.set(node.backendNodeId, index);
      const pseudo = node.pseudoElements?.find((element) => element.pseudoType === "marker");
      assert.ok(pseudo, `item ${index} has a rendered ::marker`);
      const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: pseudo.backendNodeId });
      const xs = model.border.filter((_, coordinate) => coordinate % 2 === 0);
      bounds[index] = { left: Math.min(...xs), right: Math.max(...xs) };
    }
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const texts: string[] = Array.from({ length: count }, () => "");
    for (const node of nodes) {
      if (node.role?.value !== "ListMarker") continue;
      const item = node.parentId === undefined ? undefined : byId.get(node.parentId);
      const index = item?.backendDOMNodeId === undefined ? undefined : at.get(item.backendDOMNodeId);
      if (index !== undefined) texts[index] = String(node.name?.value ?? "");
    }
    assert.ok(texts.every((text) => text !== ""), "every item's marker is named in the accessibility tree");
    return await scope.locator(".markdown-list").evaluateAll((lists, drawn) => {
      const found: Marker[] = [];
      lists.forEach((list, index) => {
        const listLeft = list.getBoundingClientRect().left;
        for (const item of list.querySelectorAll(":scope > [data-marker-at]")) {
          const marker = getComputedStyle(item, "::marker");
          const at = Number(item.getAttribute("data-marker-at"));
          const box = drawn.bounds[at];
          const text = drawn.texts[at];
          if (box === undefined || text === undefined) throw new Error(`missing rendered marker ${at}`);
          const itemLeft = item.getBoundingClientRect().left;
          found.push({
            list: index, text, occupied: itemLeft - box.left, indent: itemLeft - listLeft,
            overlapsItem: box.right > itemLeft + 0.5, font: `${marker.fontSize} ${marker.fontFamily}`,
          });
        }
      });
      return found;
    }, { bounds, texts });
  } finally { await cdp.detach(); }
}

const override = `<script>(() => {
  const demo = window.fetch;
  const turns = ${JSON.stringify(TURNS)};
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      const body = { source: "claude-transcript", history_id: "list-markers", cursor: null, turns: url.searchParams.has("before") ? [] : turns };
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
    }
    return demo(input, init);
  };
})();</script>`;

async function check(browser: Browser, origin: string, width: number, testCase: (typeof CASES)[number]): Promise<void> {
  const phone = width <= 480;
  const context = await appContext(browser, phone
    ? { viewport: { width, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width, height: 900 } });
  try {
    // the demo's other agents finish turns now and then: their in-app alerts stay off over the transcript
    await context.addInitScript(([settings, pane]) => {
      localStorage.setItem("ovis:settings", settings!);
      localStorage.setItem(`ovis:view:${pane}`, "chat");
    }, [JSON.stringify({ language: "en", alertsOn: false, ...testCase.settings }), PANE]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/herdr-web-ui/demo/app/?pane=${encodeURIComponent(PANE)}`);
    await page.locator(".conn-live").waitFor({ state: "attached" });
    const scope = page.locator(`[data-layout-pane=${JSON.stringify(PANE)}].is-current`);
    await scope.locator(".terminal-stack.is-chat").waitFor();
    await scope.getByText("a hundred", { exact: true }).waitFor();
    await appFaces(page);

    const found = await markers(page, scope);
    assert.equal(found.length, 2 + 3 + 5 + 2 + 3 + 1, `${testCase.name} ${width}px: every item of the message's and the reply's lists is drawn`);
    assert.deepEqual(found.filter((marker) => marker.list === 0).map((marker) => marker.text.trim()), ["1.", "4."],
      `${testCase.name} ${width}px: the user's skipping list keeps the numbers typed`);
    if (testCase.name !== "default") assert.match(found[0]!.font, /monospace/, `${testCase.name} ${width}px: the markers are drawn in the Chat font`);
    const clipped = found.filter((marker) => marker.occupied > marker.indent + 0.5 || marker.overlapsItem);
    assert.deepEqual(clipped, [], `${testCase.name} ${width}px: every marker fits inside its list's indent`);
    const boxes = await scope.locator(".markdown-task-box").evaluateAll((all) => all.map((box) => ({
      text: box.parentElement!.textContent ?? "",
      overhang: box.closest(".markdown-list")!.getBoundingClientRect().left - box.getBoundingClientRect().left,
    })));
    assert.equal(boxes.length, 3, `${testCase.name} ${width}px: every task draws its box`);
    assert.deepEqual(boxes.filter((box) => box.overhang > 0.5), [], `${testCase.name} ${width}px: every task's box fits inside its list's indent`);
    if (testCase.defaultFace) {
      const bulletIndents = [...new Set(found.filter((marker) => !/\d/.test(marker.text)).map((marker) => marker.indent))];
      assert.deepEqual(bulletIndents, [20], `${width}px: in the default face a bullet list keeps its 20px indent`);
    }
    assert.deepEqual(errors, []);
    if (evidence !== null) {
      await scope.locator(".markdown-list").first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, `chat-list-markers-${testCase.name}-${width}.png`) });
    }
    const widest = found.reduce((most, marker) => marker.occupied > most.occupied ? marker : most);
    console.log(`PASS ${width}px ${testCase.name}: ${found.length} markers fit their indents (widest "${widest.text.trim()}" ${widest.occupied.toFixed(1)}px including gap in ${widest.indent.toFixed(1)}px)`);
  } finally { await context.close(); }
}

await withDemoBrowser({ tempPrefix: "herdr-chat-list-markers-demo-", afterTransport: `\n    ${override}` }, async ({ browser, origin }) => {
  for (const width of [390, 1440]) {
    for (const testCase of CASES) await check(browser, origin, width, testCase);
  }
});
