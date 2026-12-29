import mermaid from "mermaid";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNarrow } from "../parts.tsx";
import { isWild } from "./formula.ts";
import { addressOf, colour, Picture, root, useTheme } from "./picture.tsx";

/** Longer ones stay code: drawing one takes the page with it for as long as it lasts. */
const LONGEST = 20_000, KEPT = 64;
/** The least width of a chat on a PC. A Gantt chart takes the width it is drawn in, and its words shrink with it. */
const WIDTH = 820;

/** What was drawn, by its colours and its words, so that one that comes back into view has its height at once. */
const drawn = new Map<string, string | null>();
let coloured = "", count = 0, turn = Promise.resolve();

/** Its own colours are lilac on white; these are the page's. */
function colours(): Record<string, string | boolean | object> {
  const of = (name: string): string => colour(name).slice(0, 7);
  const [panel, raised, line, text, dim, strong, accent] = ["panel", "raised", "line-strong", "text", "dim", "strong", "accent"].map(of) as [string, string, string, string, string, string, string];
  const dark = root.dataset["theme"] !== "light", on = dark ? of("bg") : "#ffffff", many = ["accent", "s-string", "s-number", "s-meta", "s-keyword", "s-type", "notice", "s-function", "done", "blocked", "working", "s-variable"].map(of).filter((one, i, all) => all.indexOf(one) === i);
  const each = (name: string, n: number, value: (i: number) => string, from = 0): object => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}${i + from}`, value(i)]));
  const nth = (i: number): string => many[i % many.length]!;
  return {
    darkMode: dark, background: panel, fontFamily: "sans-serif", fontSize: "14px", textColor: text, titleColor: strong, lineColor: dim, dropShadow: "none", useGradient: false,
    primaryColor: raised, primaryTextColor: text, primaryBorderColor: line, secondaryColor: raised, secondaryTextColor: text, secondaryBorderColor: line, tertiaryColor: panel, tertiaryTextColor: text, tertiaryBorderColor: line,
    mainBkg: raised, nodeBorder: line, clusterBkg: of("bg"), clusterBorder: line, edgeLabelBackground: panel, noteBkgColor: raised, noteTextColor: text, noteBorderColor: accent,
    actorBkg: raised, actorBorder: line, actorTextColor: text, actorLineColor: dim, signalColor: dim, signalTextColor: text, sequenceNumberColor: on, activationBkgColor: raised, activationBorderColor: accent,
    taskBkgColor: accent, taskBorderColor: accent, taskTextColor: on, taskTextDarkColor: on, taskTextLightColor: on, taskTextOutsideColor: text, activeTaskBkgColor: nth(7), activeTaskBorderColor: nth(7), doneTaskBkgColor: dim, doneTaskBorderColor: dim,
    critBkgColor: nth(4), critBorderColor: nth(4), gridColor: line, todayLineColor: nth(6), sectionBkgColor: raised, altSectionBkgColor: panel, sectionBkgColor2: raised,
    pieStrokeColor: panel, pieOuterStrokeColor: line, pieTitleTextColor: strong, pieSectionTextColor: on, pieLegendTextColor: text, pieOpacity: "1", scaleLabelColor: on, commitLabelColor: text, commitLabelBackground: raised, tagLabelColor: text, tagLabelBackground: raised, tagLabelBorder: line,
    quadrantPointFill: accent, quadrantPointTextFill: text, quadrantTitleFill: strong, quadrantXAxisTextFill: text, quadrantYAxisTextFill: text, quadrantInternalBorderStrokeFill: line, quadrantExternalBorderStrokeFill: line,
    xyChart: { backgroundColor: panel, titleColor: strong, plotColorPalette: many.join(","), xAxisLabelColor: dim, xAxisTitleColor: text, xAxisTickColor: line, xAxisLineColor: line, yAxisLabelColor: dim, yAxisTitleColor: text, yAxisTickColor: line, yAxisLineColor: line },
    arrowheadColor: dim, defaultLinkColor: dim, labelBoxBkgColor: raised, labelBoxBorderColor: line, vertLineColor: text, taskTextClickableColor: on, secondBkg: raised, vennSetTextColor: strong,
    treeView: { labelColor: text, lineColor: dim, iconColor: dim, descriptionColor: dim, highlightStroke: accent },
    packet: { startByteColor: dim, endByteColor: dim, labelColor: text, titleColor: text, blockStrokeColor: line, blockFillColor: raised },
    cynefin: { complexBg: raised, complicatedBg: raised, clearBg: raised, chaoticBg: raised, confusionBg: panel, labelColor: text, textColor: text, boundaryColor: dim, arrowColor: dim, cliffColor: nth(4) },
    // it writes black and white into a Wardley map: in the dark that is a light card
    ...dark && { wardley: { backgroundColor: text, axisColor: on, axisTextColor: on, componentLabelColor: on, componentFill: text, componentStroke: on, linkStroke: on } },
    ...each("venn", 8, nth, 1), ...each("pie", 12, nth, 1), ...each("cScale", 12, nth), ...each("cScaleLabel", 12, () => on), ...each("git", 8, nth), ...each("gitBranchLabel", 8, () => on), ...Object.fromEntries([1, 2, 3, 4].map((i) => [`quadrant${i}Fill`, i % 2 ? raised : panel])),
    quadrant1TextFill: text, quadrant2TextFill: text, quadrant3TextFill: text, quadrant4TextFill: text,
  };
}

/** What it has no colour for: words beside a bar or over a line, arrowheads, a Kanban board, a treemap, a commit's name on a branch; and labels a pixel wider than measured. */
const rules = (named: Record<string, unknown>, of = (name: string): string => String(named[name])): string => `
  .node rect { rx: 8px; ry: 8px; } .edgeLabel { font-size: 12px; } .label > * { overflow: visible; }
  text[class*="taskTextOutside"][class], text[fill="#444444"] { fill: ${of("textColor")} !important; stroke: ${of("background")}; stroke-width: 3px; paint-order: stroke; }
  .grid .tick { opacity: 1; } .grid .tick line { opacity: .8; } [stroke="#444444"] { stroke: ${of("lineColor")}; } marker[id$="-arrowhead"] path, marker[id$="-arrowend"] path { fill: ${of("lineColor")}; }
  ${Array.from({ length: 11 }, (_, i) => `.cluster.section-${i + 1} rect { fill: ${of(`cScale${(i + 2) % 12}`)}; }`).join(" ")}
  .cluster[class*="section-"] .cluster-label, .cluster[class*="section-"] .cluster-label * { color: ${of("scaleLabelColor")}; fill: ${of("scaleLabelColor")}; }
  rect.treemapSection, rect.treemapLeaf { fill-opacity: .06; } .treemapContainer text { fill: ${of("titleColor")} !important; }
  .eventWrapper { filter: none; } .commit-label-bkg { opacity: 1; }`;

/** It is measured in the page, where a picture would fetch what an agent named, and a field pass for one of ours. */
const NO_TAGS = "style form input button select textarea label fieldset dialog img picture source track video audio object embed iframe frame frameset link meta base".split(" ");

/** On a phone a flowchart across the page would shrink until nobody can read it: there it goes down. */
function downwards(code: string): string {
  const lines = code.split("\n");
  let front = false;
  const first = lines.findIndex((line) => { const words = line.trim(); if (words === "---") front = !front; else return !front && words !== "" && !words.startsWith("%%"); });
  if (first >= 0) lines[first] = lines[first]!.replace(/^(\s*(?:flowchart|graph))[ \t]+(?:LR|RL)(?=[ \t]*(?:;|$))/, "$1 TD");
  return lines.join("\n");
}

// before Safari 16.4 nobody can make one: that of a page nobody sees does as well
try { new CSSStyleSheet(); } catch {
  window.CSSStyleSheet = function (): CSSStyleSheet { return document.implementation.createHTMLDocument("").head.appendChild(document.createElement("style")).sheet!; } as unknown as typeof CSSStyleSheet;
}

/** One of its shapes shows a picture from anywhere, and fetches it before anything looks at the drawing. */
class NoImage { decode(): Promise<never> { return Promise.reject(new Error("A diagram shows no picture from elsewhere")); } }

/** The address of a picture of it; null where it is no diagram, or nobody wants it any more. One at a time: Mermaid has one page to measure in, and one set of colours. */
function draw(code: string, key: string, now: string, wanted: () => boolean): Promise<string | null> {
  const done = turn.then(async () => {
    if (drawn.has(key) || !wanted()) return drawn.get(key) ?? null;
    // what an agent wrote sets no rules: `strict` lets no HTML and no click through, and `secure` names what its first lines may not change
    const page = coloured === now ? null : colours();
    if (page) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: page, themeCSS: rules(page), dompurifyConfig: { FORBID_TAGS: NO_TAGS }, arrowMarkerAbsolute: false, secure: ["arrowMarkerAbsolute", "secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "theme", "themeVariables", "themeCSS", "fontFamily", "altFontFamily", "dompurifyConfig"] });
    coloured = now;
    const desk = document.createElement("div");
    desk.style.cssText = `max-width:${WIDTH}px`;
    document.body.append(desk);
    let picture: string | null = null;
    const images = window.Image;
    window.Image = NoImage as unknown as typeof Image;
    try {
      const { svg } = await mermaid.render(`diagram-${count++}`, code, desk), image = new DOMParser().parseFromString(svg, "text/html").querySelector("svg")!, [, , width, height] = image.getAttribute("viewBox")!.split(/[\s,]+/);
      image.setAttribute("width", width!);
      image.setAttribute("height", height!);
      image.setAttribute("color", colour("text"));
      // shown as a picture: whatever got through, a picture runs nothing, fetches nothing and has no way to the page
      picture = addressOf(image);
    } catch { /* it stays code */ } finally { desk.remove(); window.Image = images; }
    // a Gantt chart has a line for today
    if (!/^\s*gantt\b/m.test(code)) {
      if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
      drawn.set(key, picture);
    }
    return picture;
  });
  turn = done.then(() => {}, () => {});
  return done;
}

/** A Mermaid diagram; `children`, its code, until it is drawn and where it cannot be. */
export function Diagram({ code: written, children }: { code: string; children: ReactNode }) {
  const now = useTheme(), narrow = useNarrow(), much = written.length > LONGEST || isWild(written), code = useMemo(() => narrow && !much ? downwards(written) : written, [narrow, much, written]), key = `${now}\n${code}`;
  const [shown, setShown] = useState<{ key: string; code: string; picture: string | null } | null>(null);
  // the one in the colours before stays until it is drawn in the new ones
  const picture = drawn.get(key) ?? (shown?.code === code ? shown.picture : null), done = much || drawn.has(key) || shown?.key === key;
  useEffect(() => {
    if (done) return;
    let here = true;
    void draw(code, key, now, () => here).then((picture) => { if (here) setShown({ key, code, picture }); });
    return () => { here = false; };
  }, [code, key, now, done]);
  return picture === null ? <>{children}</> : <Picture src={picture} label={/^\s*(?:accTitle|title)\s*:?\s*(.+)$/m.exec(code)?.[1] ?? null}>{children}</Picture>;
}
