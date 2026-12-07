import assert from "node:assert/strict";
import { join } from "node:path";
import panes from "../site/demo/fixtures/panes.json";
import { appFaces } from "./app-faces.ts";
import { withDemoBrowser } from "./demo-browser.ts";

// HTML an agent writes into a Mermaid label stays text-like: no form control, media or embed reaches
// the chat, no address the label names is fetched while the diagram is drawn, and a diagram's own
// init directive cannot take that back. Bold, line breaks and links in a label still work. All files
// and HTTP traffic stay in this disposable, loopback-only app and no herdr session is opened.
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

const PANE = panes.omp;
const PROBE = "mermaid-probe.invalid";
const DIAGRAMS = [
  [
    "flowchart LR",
    `  A["<img src='http://${PROBE}/flow.png'>photo"] --> B["<form><input type='password' placeholder='password'><button>ok</button><select><option>x</option></select><textarea></textarea></form>sign in"]`,
    `  B --> C["<video src='http://${PROBE}/v.mp4' autoplay></video><audio src='http://${PROBE}/a.mp3'></audio><iframe src='http://${PROBE}/f'></iframe>media"]`,
  ].join("\n"),
  [
    `%%{init: {"dompurifyConfig": {"FORBID_TAGS": []}, "secure": []}}%%`,
    "flowchart LR",
    `  X["<img src='http://${PROBE}/init.png'>init"] --> Y["<input type='text'>typed"]`,
  ].join("\n"),
  `classDiagram\n  class Shelf["<img src='http://${PROBE}/class.png'>shelf"]\n  Shelf : +int books`,
  `stateDiagram-v2\n  s1 : <img src='http://${PROBE}/state.png'>state\n  [*] --> s1`,
  "flowchart LR\n  L[\"<b>bold</b><br/>second line\"] --> K[\"<a href='https://example.com' target='_blank'>docs</a>\"]",
];
const CONTROLS = "form, input, button, select, option, textarea, label, fieldset, img, picture, source, video, audio, object, embed, iframe";
const REPLY = ["Diagram reply.", "", ...DIAGRAMS.flatMap((diagram) => ["```mermaid", diagram, "```", ""]), "Diagrams done."].join("\n");
const TURNS = [
  { role: "user", ts: "2026-12-07T10:00:00.000Z", parts: [{ kind: "text", text: "Draw the diagrams" }] },
  { role: "assistant", ts: "2026-12-07T10:01:00.000Z", parts: [{ kind: "text", text: REPLY }] },
];

const override = `<script>(() => {
  const demo = window.fetch;
  const turns = ${JSON.stringify(TURNS).replaceAll("<", "\\u003c")};
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === ${JSON.stringify(PANE)}) {
      const body = { source: "claude-transcript", history_id: "mermaid-label-html", cursor: null, turns: url.searchParams.has("before") ? [] : turns };
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
    }
    return demo(input, init);
  };
})();</script>`;

await withDemoBrowser({ tempPrefix: "herdr-chat-mermaid-label-html-demo-", afterTransport: `\n    ${override}` }, async ({ newContext, origin }) => {
  const context = await newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const probed: string[] = [];
    context.on("request", (request) => { if (request.url().includes(PROBE)) probed.push(request.url()); });
    await context.addInitScript(([settings, pane]) => {
      localStorage.setItem("ovis:settings", settings!);
      localStorage.setItem(`ovis:view:${pane}`, "chat");
    }, [JSON.stringify({ language: "en", alertsOn: false, theme: "dark", palette: "codex", darkTheme: "codex", lightTheme: "codex" }), PANE]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/herdr-web-ui/demo/app/?pane=${encodeURIComponent(PANE)}`);
    const scope = page.locator(`[data-layout-pane=${JSON.stringify(PANE)}].is-current`);
    await scope.getByText("Diagrams done.", { exact: false }).waitFor();
    await appFaces(page);
    const diagrams = scope.locator(".markdown-mermaid svg");
    await diagrams.nth(DIAGRAMS.length - 1).waitFor();
    assert.equal(await diagrams.count(), DIAGRAMS.length, "every fence is drawn");
    // a label's request starts while Mermaid lays the label out, before its diagram is shown
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    const left = await scope.locator(".markdown-mermaid").evaluateAll((nodes, selector) =>
      nodes.flatMap((node, index) => [...node.querySelectorAll(selector)].map((element) => `diagram ${index}: <${element.localName}>`)), CONTROLS);
    assert.deepEqual({ left, probed }, { left: [], probed: [] }, "no form control, media or embed from a label reaches the chat, and no address a label names is fetched");
    for (const text of ["photo", "sign in", "media", "init", "typed", "shelf", "state"]) {
      assert.ok(await scope.locator(".markdown-mermaid").getByText(text, { exact: false }).count() > 0, `the label text "${text}" is still drawn`);
    }

    const plain = diagrams.nth(DIAGRAMS.length - 1);
    assert.ok(await plain.locator("foreignObject").count() > 0, "labels are still HTML labels");
    assert.equal(await plain.locator("b", { hasText: "bold" }).count(), 1, "bold survives");
    assert.ok(await plain.locator("br").count() > 0, "a line break survives");
    assert.equal(await plain.locator('a[href="https://example.com"][rel="noopener"]').count(), 1, "a link survives, with noopener");
    if (evidence !== null) await page.screenshot({ path: join(evidence, "chat-mermaid-label-html.png") });
    assert.deepEqual(errors, []);
    console.log(`PASS ${DIAGRAMS.length} diagrams: no control or media from a label, no fetch, an init directive cannot undo it, bold/br/link kept`);
  } finally { await context.close(); }
});
