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
  const series = [...new Set(SERIES.map((property) => color(property, "")).filter((value) => value !== ""))];
  if (series.length === 0) series.push(accent);
  const nth = (index: number): string => series[index % series.length]!;
  // text on a filled series color: the dark canvas reads on the dark palette's light colors, white on the light one's deep ones
  const onSeries = dark ? canvas : "#ffffff";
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
    taskBkgColor: accent, taskBorderColor: accent, taskTextColor: onSeries, taskTextOutsideColor: text, taskTextLightColor: text, taskTextDarkColor: text,
    activeTaskBkgColor: nth(7), activeTaskBorderColor: nth(7), doneTaskBkgColor: dim, doneTaskBorderColor: dim,
    critBkgColor: nth(4), critBorderColor: nth(4), gridColor: border, todayLineColor: nth(6),
    sectionBkgColor: raised, altSectionBkgColor: surface, sectionBkgColor2: raised,
    pieStrokeColor: surface, pieOuterStrokeColor: border, pieTitleTextColor: text, pieSectionTextColor: onSeries, pieLegendTextColor: text,
    scaleLabelColor: onSeries, branchLabelColor: onSeries, commitLabelColor: text, commitLabelBackground: raised,
    tagLabelColor: text, tagLabelBackground: raised, tagLabelBorder: border,
    quadrantTitleFill: text, quadrantPointFill: accent, quadrantPointTextFill: text, quadrantXAxisTextFill: text, quadrantYAxisTextFill: text,
    quadrantInternalBorderStrokeFill: border, quadrantExternalBorderStrokeFill: border,
    xyChart: {
      backgroundColor: surface, titleColor: text, plotColorPalette: series.join(","),
      xAxisLabelColor: dim, xAxisTitleColor: text, xAxisTickColor: border, xAxisLineColor: border,
      yAxisLabelColor: dim, yAxisTitleColor: text, yAxisTickColor: border, yAxisLineColor: border,
    },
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
  }
  return variables;
}

/** Rounded nodes and smaller edge labels, as the app's own cards and captions are drawn. */
export const MERMAID_THEME_CSS = ".node rect { rx: 8px; ry: 8px; } .edgeLabel { font-size: 12px; }";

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
