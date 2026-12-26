import { TEXT_FLOOR } from "../../../../packages/terminal/themes/themeContrast.ts";
import { fit } from "../../../../packages/terminal/themes/themeDerive.ts";

/**
 * Mermaid's `base` theme filled in from the app's palette: the chat's surfaces, borders, text and font for the
 * shapes, and the palette's accent and syntax colors for what a diagram tells apart by color (pie slices, chart
 * series, git branches, timeline sections). Mermaid's own default and dark themes are lilac and grey boxes in
 * Arial that match no palette of the app.
 *
 * Read from the page's custom properties, which a theme file sets: a value is taken only when it is a plain color
 * (or, for the font, a plain family list), since Mermaid writes it into the stylesheet of an SVG that is put into
 * the page.
 */
export type MermaidThemeVariables = Record<string, string | boolean | Record<string, string>>;

const NUMBER = String.raw`\s*[\d.]+%?\s*`;
/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, or `rgb()`/`hsl()` (and their `a` forms) of three numbers and an optional alpha. */
const COLOR = new RegExp(String.raw`^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|hsl)a?\(${NUMBER}(?:[,\s]${NUMBER}){2}(?:[,/]${NUMBER})?\))$`, "i");
const HEX = /^#[0-9a-f]{6}$/;
const FAMILY = /^[\p{L}\p{N}\s"',_-]+$/u;

const FALLBACK = {
  dark: { surface: "#1f1f1f", raised: "#262626", canvas: "#181818", border: "#404040", text: "#ececec", dim: "#a3a3a3", accent: "#3a83f7" },
  light: { surface: "#f9f9f9", raised: "#f3f3f3", canvas: "#ffffff", border: "#d0d0d0", text: "#1a1c1f", dim: "#5d6067", accent: "#3a83f7" },
};

/** The palette's colors a diagram tells apart, most distinct first; repeats in a palette are dropped. */
const SERIES = ["--accent", "--syntax-string", "--syntax-number", "--syntax-meta", "--syntax-keyword", "--syntax-type", "--notice", "--syntax-function", "--status-done", "--status-blocked", "--status-working", "--syntax-variable"];

export function mermaidThemeVariables(read: (property: string) => string, dark: boolean): MermaidThemeVariables {
  const fallback = dark ? FALLBACK.dark : FALLBACK.light;
  const color = (property: string, otherwise: string): string => {
    const value = read(property).trim();
    return COLOR.test(value) ? value : otherwise;
  };
  const surface = color("--surface-card", color("--bg-panel", fallback.surface));
  const raised = color("--bg-elevated", fallback.raised);
  const canvas = color("--bg", fallback.canvas);
  const border = color("--border-strong", fallback.border);
  const text = color("--text", fallback.text);
  const dim = color("--text-dim", fallback.dim);
  const accent = color("--accent", fallback.accent);
  const font = read("--font-ui").trim();
  // text on a filled series color: the dark canvas reads on the dark palette's light colors, white on the light one's deep ones
  const onSeries = dark ? canvas : "#ffffff";
  // a color too close to that text gives up a little lightness; one not written as #rrggbb is taken as it is
  const filled = (value: string): string => {
    const [fill, words] = [value.toLowerCase(), onSeries.toLowerCase()];
    return HEX.test(fill) && HEX.test(words) ? fit(fill, [{ color: words, floor: TEXT_FLOOR }]) : value;
  };
  const series = [...new Set(SERIES.map((property) => color(property, "")).filter((value) => value !== "").map(filled))];
  if (series.length === 0) series.push(filled(accent));
  const nth = (index: number): string => series[index % series.length]!;
  const variables: MermaidThemeVariables = {
    darkMode: dark, background: surface, fontFamily: FAMILY.test(font) ? font : "sans-serif", fontSize: "14px",
    primaryColor: raised, primaryTextColor: text, primaryBorderColor: border,
    secondaryColor: raised, secondaryTextColor: text, secondaryBorderColor: border,
    tertiaryColor: surface, tertiaryTextColor: text, tertiaryBorderColor: border,
    mainBkg: raised, nodeBorder: border, nodeTextColor: text, textColor: text, titleColor: text,
    lineColor: dim, arrowheadColor: dim, defaultLinkColor: dim,
    edgeLabelBackground: surface, clusterBkg: canvas, clusterBorder: border,
    noteBkgColor: raised, noteTextColor: text, noteBorderColor: accent,
    actorBkg: raised, actorBorder: border, actorTextColor: text, actorLineColor: dim, signalColor: dim, signalTextColor: text,
    labelBoxBkgColor: raised, labelBoxBorderColor: border, labelTextColor: text, loopTextColor: text,
    activationBkgColor: raised, activationBorderColor: accent, sequenceNumberColor: onSeries,
    taskBkgColor: filled(accent), taskBorderColor: filled(accent), taskTextOutsideColor: text, vertLineColor: text,
    // a done, active or linked task's words too: beside its bar they are set back to `text` (mermaidThemeCss)
    taskTextColor: onSeries, taskTextLightColor: onSeries, taskTextDarkColor: onSeries, taskTextClickableColor: onSeries,
    activeTaskBkgColor: nth(7), activeTaskBorderColor: nth(7), doneTaskBkgColor: dim, doneTaskBorderColor: dim,
    critBkgColor: nth(4), critBorderColor: nth(4), gridColor: border, todayLineColor: nth(6),
    sectionBkgColor: raised, altSectionBkgColor: surface, sectionBkgColor2: raised,
    pieStrokeColor: surface, pieOuterStrokeColor: border, pieTitleTextColor: text, pieSectionTextColor: onSeries, pieLegendTextColor: text, pieOpacity: "1",
    scaleLabelColor: onSeries, branchLabelColor: onSeries, commitLabelColor: text, commitLabelBackground: raised,
    tagLabelColor: text, tagLabelBackground: raised, tagLabelBorder: border,
    quadrantTitleFill: text, quadrantPointFill: accent, quadrantPointTextFill: text, quadrantXAxisTextFill: text, quadrantYAxisTextFill: text,
    quadrantInternalBorderStrokeFill: border, quadrantExternalBorderStrokeFill: border,
    xyChart: {
      backgroundColor: surface, titleColor: text, plotColorPalette: series.join(","),
      xAxisLabelColor: dim, xAxisTitleColor: text, xAxisTickColor: border, xAxisLineColor: border,
      yAxisLabelColor: dim, yAxisTitleColor: text, yAxisTickColor: border, yAxisLineColor: border,
    },
    secondBkg: raised, // a railroad's quoted words
    treeView: { labelColor: text, lineColor: dim, iconColor: dim, descriptionColor: dim, highlightStroke: accent },
    packet: { startByteColor: dim, endByteColor: dim, labelColor: text, titleColor: text, blockStrokeColor: border, blockFillColor: raised },
    cynefin: {
      complexBg: raised, complicatedBg: raised, clearBg: raised, chaoticBg: raised, confusionBg: surface,
      labelColor: text, textColor: text, boundaryColor: dim, arrowColor: dim, cliffColor: nth(4),
    },
    emUiFill: raised, emUiStroke: dim, emProcessorFill: raised, emProcessorStroke: nth(3), emReadModelFill: raised, emReadModelStroke: nth(1),
    emCommandFill: raised, emCommandStroke: nth(0), emEventFill: raised, emEventStroke: nth(2),
    emSwimlaneBackgroundOdd: canvas, emSwimlaneBackgroundStroke: border,
    vennSetTextColor: color("--text-strong", text),
    // Mermaid drops a Wardley map's stylesheet and writes black and white into it, so on a dark palette the map is a light card
    ...(dark ? { wardley: { backgroundColor: text, axisColor: canvas, axisTextColor: canvas, componentLabelColor: canvas, componentFill: text, componentStroke: canvas, linkStroke: canvas } } : {}),
    dropShadow: "none", useGradient: false,
  };
  for (let index = 0; index < 12; index++) {
    variables[`pie${index + 1}`] = nth(index);
    variables[`cScale${index}`] = nth(index);
    variables[`cScaleLabel${index}`] = onSeries;
  }
  for (let index = 0; index < 8; index++) {
    variables[`git${index}`] = nth(index);
    variables[`gitBranchLabel${index}`] = onSeries;
    variables[`venn${index + 1}`] = nth(index);
  }
  for (const index of [1, 2, 3, 4]) {
    variables[`quadrant${index}Fill`] = index % 2 === 0 ? surface : raised;
    variables[`quadrant${index}TextFill`] = text;
  }
  return variables;
}

/** C4 writes its own fills into its boxes: the ones its white words do not read on, a little darker. */
const C4_FILLS = { container: "#438dd5", component: "#85bbf0", external_system: "#999999", external_container: "#b3b3b3", external_component: "#cccccc" };
export const MERMAID_C4 = Object.fromEntries(Object.entries(C4_FILLS).flatMap(([type, fill]) =>
  ["", "_db", "_queue"].map((shape) => [`${type}${shape}_bg_color`, fit(fill, [{ color: "#ffffff", floor: TEXT_FLOOR }])])));

/**
 * Rounded nodes and smaller edge labels, as the app's own cards and captions are drawn, and the colors Mermaid has no
 * variable for. Made of `mermaidThemeVariables` alone, so the key of those stands for this too.
 */
export function mermaidThemeCss(variables: MermaidThemeVariables): string {
  const color = (name: string): string => {
    const value = variables[name];
    return typeof value === "string" ? value : "";
  };
  const [surface, text, strong, line, onSeries] = ["background", "textColor", "vennSetTextColor", "lineColor", "scaleLabelColor"].map(color) as [string, string, string, string, string];
  return [
    ".node rect { rx: 8px; ry: 8px; } .edgeLabel { font-size: 12px; }",
    // words that can lie over a bar or a line, outlined: Gantt's beside a task, and C4's own #444444 unless the diagram gives a color
    `text[class*="taskTextOutside"][class], text[fill="#444444"] { fill: ${text} !important; stroke: ${surface}; stroke-width: 3px; paint-order: stroke; }`,
    `.grid .tick { opacity: 1; } .grid .tick line { opacity: 0.8; } [stroke="#444444"] { stroke: ${line}; } marker[id$="-arrowhead"] path, marker[id$="-arrowend"] path { fill: ${line}; }`,
    // a Kanban column in its series color as it is, its title in the color of words on that
    ...Array.from({ length: 11 }, (_, index) => `.cluster.section-${index + 1} rect { fill: ${color(`cScale${(index + 2) % 12}`)}; }`),
    `.cluster[class*="section-"] .cluster-label, .cluster[class*="section-"] .cluster-label * { color: ${onSeries}; fill: ${onSeries}; }`,
    // Treemap's words on a tint, a timeline's events no brighter than their section, a commit's name over a branch
    `rect.treemapSection, rect.treemapLeaf { fill-opacity: 0.06; } .treemapContainer text { fill: ${strong} !important; }`,
    ".eventWrapper { filter: none; } .commit-label-bkg { opacity: 1; }",
  ].join("\n");
}

const FENCE = /^\s*---\s*$/;

/**
 * A flowchart drawn across (LR or RL) shrinks to the width of a phone until its words cannot be read: there it is
 * drawn top-down, its nodes and edges the same. Only the diagram's own first line changes, after any front matter,
 * directives and comments; anything else is left as written.
 */
export function narrowFlowchart(source: string): string {
  const lines = source.split("\n");
  let index = 0;
  if (FENCE.test(lines[0] ?? "")) {
    index = lines.findIndex((line, at) => at > 0 && FENCE.test(line)) + 1;
    if (index === 0) return source;
  }
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.trim() === "" || /^\s*%%/.test(line)) continue;
    const header = line.replace(/^(\s*(?:flowchart|graph))[ \t]+(?:LR|RL)(?=[ \t]*(?:;|$))/, "$1 TD");
    if (header === line) return source;
    lines[index] = header;
    return lines.join("\n");
  }
  return source;
}
