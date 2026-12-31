import { deepEqual } from "node:assert/strict";
import type { Page } from "playwright-core";
import { talk } from "./shop.ts";
import { until, type Ways } from "./ways.ts";

/** Whether the words of a Mermaid chart can be read. It gives many of its kinds colours of their own, some of them with no name for a theme to set, and an update may bring more. */

/** One of each kind, by the name Mermaid has for it, with all that the kind writes words on. */
const CHARTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "with boxes and lines": {
    "flowchart-v2": "flowchart LR\n  a[Order] -- pays --> b{Paid?}\n  subgraph Shop\n    b -->|yes| c([Sent])\n    c --> d[(Kept)]\n  end",
    "flowchart-elk": "flowchart-elk LR\n  a[Order] -- pays --> b{Paid?}",
    swimlane: "swimlane-beta\n  subgraph Client\n    a[Ask] --> b[Show]\n  end\n  subgraph Host\n    c[Read]\n  end\n  a -- sends --> c",
    agentflow: "agentflow-beta TB\n  flow Loop\n    a[Read] --> b{Good?}\n  end\n  b -- yes --> c([Done])",
    sequence: "sequenceDiagram\n  autonumber\n  actor Person\n  participant Page\n  box Machine\n    participant Host\n  end\n  Person->>+Page: Ask\n  Note over Page,Host: Over the net\n  loop Every second\n    Page->>Host: Read\n  end\n  alt good\n    Host-->>Page: Answer\n  else bad\n    Host--xPage: Refuse\n  end\n  Page-->>-Person: Show",
    classDiagram: "classDiagram\n  class Pane {\n    +String id\n    +send(text) bool\n  }\n  <<interface>> Pane\n  Pane \"1\" --> \"*\" Row : has\n  note for Pane \"One of many\"\n  namespace Chat {\n    class Row\n  }",
    stateDiagram: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Working : asked\n  state Working {\n    Reading --> Writing\n  }\n  note right of Idle : Waits\n  Working --> [*]",
    er: "erDiagram\n  PERSON ||--o{ ORDER : places\n  PERSON {\n    string name PK \"the whole one\"\n    int age\n    string mail\n  }\n  ORDER {\n    int id\n  }",
    requirement: "requirementDiagram\n  requirement fast {\n    id: 1\n    text: It is fast.\n    risk: high\n    verifymethod: test\n  }\n  element page {\n    type: simulation\n  }\n  page - satisfies -> fast",
    c4: `C4Context\n  title System\n  Person(user, "User", "Asks")\n  Person_Ext(guest, "Guest", "Looks")\n  Enterprise_Boundary(b, "Ovis") {\n${["System", "SystemDb", "SystemQueue", "System_Ext", "SystemDb_Ext", "SystemQueue_Ext"].map((shape) => `    ${shape}(${shape}, "${shape}", "Shows panes")`).join("\n")}\n  }\n${["Container", "ContainerDb", "ContainerQueue", "Container_Ext", "ContainerDb_Ext", "ContainerQueue_Ext", "Component", "ComponentDb", "ComponentQueue", "Component_Ext", "ComponentDb_Ext", "ComponentQueue_Ext"].map((shape) => `  ${shape}(${shape}, "${shape}", "React", "Draws")`).join("\n")}\n  Rel(user, System, "Uses")\n  Rel(System, Container, "Drives", "JSON")`,
    mindmap: `mindmap\n  root((Ovis))\n${Array.from({ length: 12 }, (_, i) => `    Part ${i + 1}\n      Leaf ${i + 1}`).join("\n")}`,
    block: "block-beta\n  columns 2\n  a[\"One\"] b[\"Two\"]\n  block:c\n    d[\"Three\"]\n  end\n  a -- \"to\" --> b",
    kanban: `kanban\n${Array.from({ length: 12 }, (_, i) => `  c${i}[Part ${i + 1}]\n    t${i}[Work ${i + 1}]${i % 2 ? "" : "@{ priority: 'High', assigned: 'me', ticket: 'A-1' }"}`).join("\n")}`,
    architecture: "architecture-beta\n  group api(cloud)[API]\n  service db(database)[Database] in api\n  service server(server)[Server] in api\n  db:L -[keeps]- R:server",
    eventmodeling: "eventmodeling\n\ntf 01 ui CartUI\ntf 02 cmd AddItem\ntf 03 evt ItemAdded\ntf 04 rmo Cart\ntf 05 pcr Mailer",
    railroad: "railroad-beta\ntitle \"Digit\"\n\ndigit = choice(terminal(\"0\"), nonterminal(\"one\")) ;",
    railroadEbnf: "railroad-ebnf-beta\ntitle \"Sign\"\n\nnumber = sign? digit ;\nsign = \"+\" | \"-\" ;",
    railroadAbnf: "railroad-abnf-beta\ntitle \"Phone\"\n\nphone = [ \"+\" country ] number ;",
    railroadPeg: "railroad-peg-beta\ntitle \"Sum\"\n\nSum <- Term (\"+\" Term)* ;",
    usecase: "usecase-beta\n  actor Person\n  systemBoundary Ovis\n    Ask(Ask an agent)\n    Read(Read the answer)\n  end\n  Person --> Ask\n  Person -- often --> Read\n  Ask ..> : include Read\n  note for Ask \"In words\"",
  },
  "of numbers, plans and places": {
    gantt: "gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Build\n  Design :done, a1, 2026-01-01, 5d\n  Code :active, a2, after a1, 7d\n  Fix :crit, a3, after a2, 4d\n  Both :active, crit, a4, after a2, 4d\n  Gone :done, crit, a5, after a2, 4d\n  A done task named past its bar :done, a6, 2026-01-01, 1d\n  An active task named past its bar :active, a7, 2026-01-01, 1d\n  A critical task named past its bar :crit, a8, 2026-01-01, 1d\n  section Ship\n  Plain :a9, 2026-01-01, 5d\n  Ship :milestone, after a3, 0d",
    pie: `pie showData title Time\n${Array.from({ length: 12 }, (_, i) => `  "Part ${i + 1}" : ${20 + i}`).join("\n")}`,
    journey: `journey\n  title A day\n${Array.from({ length: 8 }, (_, i) => `  section Part ${i + 1}\n    Work ${i + 1}: ${i % 5 + 1}: Me, You`).join("\n")}`,
    gitGraph: `gitGraph\n  commit id: "a"\n${Array.from({ length: 8 }, (_, i) => `  branch part${i}\n  commit id: "b${i}"${i % 2 ? "" : ` tag: "v${i}"`}${i === 2 ? " type: HIGHLIGHT" : i === 3 ? " type: REVERSE" : ""}`).join("\n")}\n  checkout main\n  merge part1`,
    timeline: `timeline\n  title History\n${Array.from({ length: 12 }, (_, i) => `  ${2015 + i} : First ${i + 1} : Then ${i + 1}`).join("\n")}`,
    quadrantChart: "quadrantChart\n  title Reach and effort\n  x-axis Low effort --> High effort\n  y-axis Low reach --> High reach\n  quadrant-1 Plan\n  quadrant-2 Do now\n  quadrant-3 Drop\n  quadrant-4 Later\n  Boxes: [0.3, 0.8]\n  Lists: [0.7, 0.2]",
    sankey: "sankey-beta\n\nSun,Heat,20\nSun,Light,10\nLight,Room,6\nLight,Lost,4\nHeat,Lost,20",
    xychart: "---\nconfig:\n  xyChart:\n    showDataLabel: true\n---\nxychart-beta\n  title \"Sales\"\n  x-axis [jan, feb, mar]\n  y-axis \"Pounds\" 0 --> 100\n  bar [50, 60, 75]\n  line [40, 65, 70]",
    "xychart, numbers above": "---\nconfig:\n  xyChart:\n    showDataLabel: true\n    showDataLabelOutsideBar: true\n---\nxychart-beta\n  x-axis [jan, feb]\n  y-axis 0 --> 100\n  bar [50, 60]",
    "xychart, numbers beside": "---\nconfig:\n  xyChart:\n    showDataLabel: true\n    showDataLabelOutsideBar: true\n---\nxychart-beta horizontal\n  x-axis [jan, feb]\n  y-axis 0 --> 100\n  bar [50, 60]",
    packet: "packet-beta\n  title Header\n0-15: \"Source Port\"\n16-31: \"Destination Port\"",
    radar: "radar-beta\n  title Marks\n  axis a[\"Read\"], b[\"Write\"], c[\"Draw\"]\n  curve x[\"Alice\"]{85, 90, 80}\n  curve y[\"Bob\"]{70, 75, 85}\n  max 100",
    ishikawa: "ishikawa-beta\n  Slow page\n    Machine\n      Old disk\n    Method\n      No cache\n        None kept",
    treeView: "treeView-beta\n    \"src\"\n        \"index.ts\"\n    \"README.md\"",
    treemap: `treemap-beta\n${Array.from({ length: 6 }, (_, i) => `"Part ${i + 1}"\n    "Left ${i + 1}": 30\n    "Right ${i + 1}": 20`).join("\n")}`,
    venn: `venn-beta\n  title Overlap\n  set Front\n  set Back\n  set Host\n  union Front,Back["Wire"]\n  union Back,Host["Core"]`,
    wardley: "wardley-beta\ntitle Tea Shop\n\nanchor Business [0.95, 0.63]\ncomponent Tea [0.63, 0.81]\ncomponent Kettle [0.43, 0.35]\n\nBusiness -> Tea\nTea -> Kettle",
    cynefin: "cynefin-beta\n  title Incident\n\n  complex\n    \"Find the cause\"\n\n  complicated\n    \"Read the data\"\n\n  clear\n    \"Restart\"\n\n  chaotic\n    \"Page on-call\"\n\n  confusion\n    \"Ask around\"",
  },
};

/** How many words each chart has, and those with a letter that is hard to tell from what is under it: less than 4.5 (WCAG 2.2 AA). */
const read = (page: Page): Promise<{ words: number; hard: string[] }[]> => page.locator(".says img").evaluateAll(async (images) => {
  const ground = getComputedStyle(document.documentElement).getPropertyValue("--panel"), LARGER = 3, found: { words: number; hard: string[] }[] = [];
  const light = (r: number, g: number, b: number): number => [r, g, b].reduce((sum, part, i) => sum + [.2126, .7152, .0722][i]! * (part <= 10 ? part / 255 / 12.92 : ((part / 255 + .055) / 1.055) ** 2.4), .05);
  /** What is seen of a picture, so large that a letter is more than its edges. */
  const seen = (picture: HTMLImageElement): ImageData => {
    const ink = Object.assign(document.createElement("canvas"), { width: picture.naturalWidth * LARGER, height: picture.naturalHeight * LARGER }).getContext("2d", { willReadFrequently: true })!, { width, height } = ink.canvas;
    ink.fillStyle = ground;
    ink.fillRect(0, 0, width, height);
    ink.drawImage(picture, 0, 0, width, height);
    return ink.getImageData(0, 0, width, height);
  };
  /** Where the letter at `index` of a text stands; undefined where that is not drawn. A range knows it for HTML alone: within a drawing WebKit gives another place for it. */
  const range = document.createRange(), placeOf = (text: Node, index: number, long: number): { left: number; top: number; right: number; bottom: number } | undefined => {
    const own = text.parentElement as Element;
    if (!(own instanceof SVGTextContentElement)) { range.setStart(text, index); range.setEnd(text, index + long); return range.getBoundingClientRect(); }
    const all = own.textContent!, count = own.getNumberOfChars();
    if (count === 0) return undefined;
    let before = text.nodeValue!.slice(0, index);
    for (let node = text.previousSibling; node; node = node.previousSibling) before = node.textContent! + before;
    // the letters are counted as they are shown: one blank stands for several, none at either end, and WebKit takes the end of a line for none
    const ways = [(said: string) => said, (said: string) => said.replace(/\s+/g, " "), (said: string) => said.replace(/\s+/g, " ").trimStart(), (said: string) => said.replace(/\n/g, "").replace(/\s+/g, " ").trimStart()];
    const shown = ways.find((as) => as(all).length === count) ?? ways.find((as) => as(all).trimEnd().length === count);
    if (!shown) throw new Error(`Nobody knows how the letters of ${JSON.stringify(all)} are counted: ${count}`);
    const { x, y, width, height } = own.getExtentOfChar(shown(before).length), at = own.getScreenCTM()!, ends = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(at));
    const [across, down] = [ends.map(({ x }) => x), ends.map(({ y }) => y)];
    return { left: Math.min(...across), top: Math.min(...down), right: Math.max(...across), bottom: Math.max(...down) };
  };
  for (const image of images as HTMLImageElement[]) {
    // nobody can look into a picture: here it stands on the page, for the places of its words
    const host = document.body.appendChild(document.createElement("div")), shade = host.attachShadow({ mode: "open" });
    host.style.cssText = "position:fixed;left:0;top:0";
    shade.append(document.importNode(new DOMParser().parseFromString(decodeURIComponent(image.src.replace(/^[^,]*,/, "")), "image/svg+xml").documentElement, true));
    const drawing = shade.firstElementChild as SVGSVGElement, bare = drawing.cloneNode(true) as SVGSVGElement, without = new Image();
    for (const one of bare.querySelectorAll<HTMLElement>("text, tspan, foreignObject *")) for (const name of ["color", "fill"]) one.style.setProperty(name, "transparent", "important");
    without.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(bare))}`;
    await without.decode();
    const { data: one, width: wide, height: high } = seen(image), { data: other } = seen(without), texts = document.createTreeWalker(drawing, NodeFilter.SHOW_TEXT), hard: string[] = [];
    let words = 0;
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      if (!text.nodeValue!.trim() || text.parentElement!.closest("style, title, desc, defs") || getComputedStyle(text.parentElement!).visibility !== "visible") continue;
      let least = Infinity, its = "";
      for (const { 0: letter, index } of text.nodeValue!.matchAll(/[\p{L}\p{N}]/gu)) {
        const place = placeOf(text, index, letter.length);
        if (!place) continue;
        const { left, top, right, bottom } = place, [from, to] = [Math.max(0, Math.round(left * LARGER)), Math.min(wide, Math.round(right * LARGER))];
        let most = 0, where = "";
        for (let y = Math.max(0, Math.round(top * LARGER)); y < Math.min(high, Math.round(bottom * LARGER)); y += 1) for (let i = (y * wide + from) * 4; i < (y * wide + to) * 4; i += 4) {
          most ||= 1;
          if (one[i] === other[i] && one[i + 1] === other[i + 1] && one[i + 2] === other[i + 2]) continue;
          const [a, b] = [light(one[i]!, one[i + 1]!, one[i + 2]!), light(other[i]!, other[i + 1]!, other[i + 2]!)], apart = Math.max(a, b) / Math.min(a, b);
          if (apart > most) { most = apart; where = `${one.slice(i, i + 3).join()} on ${other.slice(i, i + 3).join()}`; }
        }
        // one that is no wider than nothing is not drawn
        if (most === 0) continue;
        if (most < least) { least = most; its = `"${letter}" ${most.toFixed(2)}, ${where}`; }
      }
      if (least === Infinity) continue;
      words += 1;
      if (least < 4.5) hard.push(`"${text.nodeValue!.trim()}": ${its}`);
    }
    host.remove();
    found.push({ words, hard });
  }
  return found;
});

/** The palettes that one walk goes over. The first of them is chosen as the page opens: with another than codex, the usual one, it has the colours of all. */
const PALETTES = [["amber"], ["catppuccin", "codex"], ["charcoal", "tokyo-night"]], ALL = Object.values(CHARTS).flatMap(Object.keys);

// how a browser draws them is the same in all palettes, and WebKit takes long for it
export const CHART_WAYS: Ways = Object.fromEntries((["dark", "light"] as const).flatMap((side) => Object.entries(CHARTS).flatMap(([sort, charts]) => PALETTES.map((palettes, i): [string, Ways[string]] => [`every word of a chart ${sort} is read on what is drawn under it, in ${palettes.join(" and ")} ${side} (#7364)`, { ...i > 0 && { on: "chromium" }, size: { width: 1100, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
  const { default: mermaid } = await import("mermaid"), names = Object.keys(charts);
  mermaid.initialize({ startOnLoad: false });
  // these three are no charts: what stands for a mistake, for a broken beginning, and for the version of Mermaid
  deepEqual(mermaid.getRegisteredDiagramsMetadata().map(({ id }) => id).filter((id) => !["error", "---", "info", ...ALL].includes(id)), [], "kinds of which there is no chart here");
  pc.gone("question:q1");
  pc.another("pay", talk({ type: "text", text: Object.values(charts).map((code) => `\`\`\`mermaid\n${code}\n\`\`\``).join("\n\nand\n\n") }));
  await page.addInitScript(([theme, palette]) => { localStorage.setItem("ovis:settings", JSON.stringify({ theme, [`${theme}Theme`]: palette })); }, [side, palettes[0]]);
  await open();
  const drawn = page.locator(".says img"), hard: string[] = [];
  let before: string[] = [];
  for (const palette of palettes) {
    await page.evaluate(([theme, palette]) => { Object.assign(document.documentElement.dataset, { theme, palette }); }, [side, palette]);
    let now: string[] = [];
    // one is drawn after the other, and all of them may take longer than one wait has time for
    for (const n of names.keys()) await until(async () => (now = (await drawn.evaluateAll((all) => all.map((one) => (one as HTMLImageElement).src))).filter((one) => !before.includes(one))).length > n).catch(async () => { throw new Error(`Drawn are ${now.length} of ${names.length} in ${side} ${palette}; these stay code: ${JSON.stringify(await page.locator(".says pre").allInnerTexts())}`); });
    before = now;
    hard.push(...(await read(page)).flatMap(({ words, hard }, i) => words === 0 ? [`${palette}, ${names[i]}: no words`] : hard.map((one) => `${palette}, ${names[i]}: ${one}`)));
  }
  deepEqual(hard, []);
} }]))));
