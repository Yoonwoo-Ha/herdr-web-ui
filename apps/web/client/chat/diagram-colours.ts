/** What it takes to read words on what is under them (WCAG 2.2 AA). */
const READ = 4.5;

const light = (colour: string): number => [.2126, .7152, .0722].reduce((sum, share, i) => { const part = parseInt(colour.slice(i * 2 + 1, i * 2 + 3), 16) / 255; return sum + share * (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4); }, .05);
/** How far two colours, `#rrggbb`, are from each other for the eye: 1 to 21. */
export const apart = (one: string, other: string): number => { const [a, b] = [light(one), light(other)]; return Math.max(a, b) / Math.min(a, b); };

/** A ground for these words: `colour` where they can be read on it, or the first where they can on its way to black, under dark words to white. */
export function under(words: string, colour: string): string {
  const end = apart(words, "#000000") > apart(words, "#ffffff") ? 0 : 255;
  let ground = colour;
  for (let step = 1; apart(words, ground) < READ; step++) ground = colour.replace(/[\da-f]{2}/gi, (part) => { const own = parseInt(part, 16); return Math.round(own + (end - own) * step / 50).toString(16).padStart(2, "0"); });
  return ground;
}

/** The page's colours by the names Mermaid has for them; `of` knows those of the page. Its own are lilac on white. */
export function coloursOf(of: (name: string) => string, dark: boolean): Record<string, string | boolean | object> {
  const on = dark ? of("bg") : "#ffffff", filled = (name: string): string => under(on, of(name));
  const [panel, raised, line, text, strong] = ["panel", "raised", "line-strong", "text", "strong"].map(of) as [string, string, string, string, string], [accent, dim] = ["accent", "dim"].map(filled) as [string, string];
  const many = ["accent", "s-string", "s-number", "s-meta", "s-keyword", "s-type", "notice", "s-function", "done", "blocked", "working", "s-variable"].map(filled).filter((one, i, all) => all.indexOf(one) === i);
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
    xyChart: { backgroundColor: panel, titleColor: strong, plotColorPalette: many.join(","), dataLabelColor: on, xAxisLabelColor: dim, xAxisTitleColor: text, xAxisTickColor: line, xAxisLineColor: line, yAxisLabelColor: dim, yAxisTitleColor: text, yAxisTickColor: line, yAxisLineColor: line },
    arrowheadColor: dim, defaultLinkColor: dim, labelBoxBkgColor: raised, labelBoxBorderColor: line, vertLineColor: text, taskTextClickableColor: on, secondBkg: raised, vennSetTextColor: strong,
    treeView: { labelColor: text, lineColor: dim, iconColor: dim, descriptionColor: dim, highlightStroke: accent },
    packet: { startByteColor: dim, endByteColor: dim, labelColor: text, titleColor: text, blockStrokeColor: line, blockFillColor: raised },
    emUiFill: raised, emUiStroke: dim, emProcessorFill: raised, emProcessorStroke: nth(3), emReadModelFill: raised, emReadModelStroke: nth(1), emCommandFill: raised, emCommandStroke: accent, emEventFill: raised, emEventStroke: nth(2), emSwimlaneBackgroundOdd: of("bg"), emSwimlaneBackgroundStroke: line, emArrowhead: dim,
    cynefin: { complexBg: raised, complicatedBg: raised, clearBg: raised, chaoticBg: raised, confusionBg: panel, labelColor: text, textColor: text, boundaryColor: dim, arrowColor: dim, cliffColor: nth(4) },
    // it writes black and white into a Wardley map: in the dark that is a light card
    ...dark && { wardley: { backgroundColor: text, axisColor: on, axisTextColor: on, componentLabelColor: on, componentFill: text, componentStroke: on, linkStroke: on } },
    ...each("venn", 8, nth, 1), ...each("pie", 12, nth, 1), ...each("cScale", 12, nth), ...each("cScaleLabel", 12, () => on), ...each("git", 8, nth), ...each("gitBranchLabel", 8, () => on), ...Object.fromEntries([1, 2, 3, 4].map((i) => [`quadrant${i}Fill`, i % 2 ? raised : panel])),
    quadrant1TextFill: text, quadrant2TextFill: text, quadrant3TextFill: text, quadrant4TextFill: text,
  };
}

/** What it has no colour for: words beside a bar or over a line, circles or streams, arrowheads, a Kanban board, a treemap, a commit's name on a branch; and labels a pixel wider than measured. */
export const rulesOf = (named: Record<string, unknown>, of = (name: string): string => String(named[name])): string => `
  .node rect { rx: 8px; ry: 8px; } .edgeLabel { font-size: 12px; } .label > * { overflow: visible; }
  text[class*="taskTextOutside"][class], text[fill="#444444"] { fill: ${of("textColor")} !important; stroke: ${of("background")}; stroke-width: 3px; paint-order: stroke; }
  .grid .tick { opacity: 1; } .grid .tick line { opacity: .8; } [stroke="#444444"] { stroke: ${of("lineColor")}; } marker[id$="-arrowhead"] path, marker[id$="-arrowend"] path { fill: ${of("lineColor")}; }
  ${Array.from({ length: 11 }, (_, i) => `.cluster.section-${i + 1} rect { fill: ${of(`cScale${(i + 2) % 12}`)}; }`).join(" ")}
  .cluster[class*="section-"] .cluster-label, .cluster[class*="section-"] .cluster-label * { color: ${of("scaleLabelColor")}; fill: ${of("scaleLabelColor")}; }
  rect.treemapSection, rect.treemapLeaf { fill-opacity: .06; } .treemapContainer text { fill: ${of("titleColor")} !important; }
  .venn-area text, & > .node-labels text { stroke: ${of("background")}; stroke-width: 3px; paint-order: stroke; } .plot text:is([dominant-baseline="auto"], [text-anchor="start"]) { fill: ${of("textColor")}; } .eventWrapper { filter: none; } .commit-label-bkg { opacity: 1; }`;

/** The boxes of a C4 diagram have no such names: from its own settings those with white words that nobody could read, a little darker. */
export const boxesOf = (own: object | undefined): object => Object.fromEntries(Object.entries(own ?? {}).filter(([name]) => name.endsWith("_bg_color")).map(([name, fill]) => [name, under("#ffffff", fill as string)]));

/** Puts the words of a Sankey behind its streams in the drawing, so that they stand above them. In other charts a part may have that name from its writer. */
export const wordsLast = (drawing: Element): void => { for (const part of [...drawing.children]) if (part.getAttribute("class") === "node-labels") drawing.append(part); };
