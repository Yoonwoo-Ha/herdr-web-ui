import { describe, expect, it } from "bun:test";
import { contrast } from "./colorMath.ts";
import { mermaidThemeCss, mermaidThemeVariables, narrowFlowchart } from "./mermaidTheme.ts";

const codexDark: Record<string, string> = {
  "--surface-card": "#1f1f1f", "--bg-elevated": "#262626", "--bg": "#181818", "--border-strong": "#404040", "--text": "#ececec",
  "--text-dim": "#a3a3a3", "--accent": "#3a83f7", "--syntax-string": "#40c977", "--syntax-number": "#e5b567", "--syntax-meta": "#ad7bf9",
  "--syntax-keyword": "#fc8d8b", "--syntax-type": "#9fb4c2", "--status-done": "#40c977", "--status-blocked": "#fc8d8b",
  "--font-ui": "\"Pretendard Variable\", Pretendard, -apple-system, sans-serif",
};
const read = (values: Record<string, string>) => (property: string): string => values[property] ?? "";

describe("Mermaid's theme from the app's palette", () => {
  it("draws shapes in the chat's surfaces, borders, text and font", () => {
    const theme = mermaidThemeVariables(read(codexDark), true);
    expect(theme).toMatchObject({
      darkMode: true, background: "#1f1f1f", primaryColor: "#262626", primaryBorderColor: "#404040", primaryTextColor: "#ececec",
      lineColor: "#a3a3a3", edgeLabelBackground: "#1f1f1f", fontFamily: codexDark["--font-ui"], dropShadow: "none",
    });
  });

  it("tells slices, series and branches apart by the palette's colors, each once", () => {
    const theme = mermaidThemeVariables(read(codexDark), true);
    expect([theme["pie1"], theme["pie2"], theme["pie3"], theme["pie4"], theme["pie5"], theme["pie6"]]).toEqual(["#3a83f7", "#40c977", "#e5b567", "#ad7bf9", "#fc8d8b", "#9fb4c2"]);
    expect(theme["pie7"]).toBe("#3a83f7");
    expect(theme["git0"]).toBe("#3a83f7");
    expect((theme["xyChart"] as Record<string, string>)["plotColorPalette"]).toBe("#3a83f7,#40c977,#e5b567,#ad7bf9,#fc8d8b,#9fb4c2");
  });

  it("takes only plain colors and font names from the page, so a value cannot add to the diagram's stylesheet", () => {
    const theme = mermaidThemeVariables(read({ "--bg-elevated": "red;} svg{display:none", "--text": "rgb(10, 20, 30)", "--font-ui": "x;} * {color:red" }), false);
    expect(theme["primaryColor"]).toBe("#f3f3f3");
    expect(theme["primaryTextColor"]).toBe("rgb(10, 20, 30)");
    expect(theme["fontFamily"]).toBe("sans-serif");
    // the accent for a page that has none, as dark as its white words need it
    expect(theme["pie1"]).toBe("#2871e3");
    const read2 = read({ "--bg-elevated": "#12345", "--surface-card": "rgb(1)", "--bg": "rgba(,,,)", "--text": "rgba(58, 131, 247, 0.16)", "--text-dim": "hsl(210 50% 40% / 0.5)", "--border-strong": "#abcd" });
    expect(mermaidThemeVariables(read2, true)).toMatchObject({ primaryColor: "#262626", background: "#1f1f1f", clusterBkg: "#181818", textColor: "rgba(58, 131, 247, 0.16)", lineColor: "hsl(210 50% 40% / 0.5)", nodeBorder: "#abcd" });
  });

  it("darkens or lightens a series color its words would not read on, and leaves the others", () => {
    const pale = { "--accent": "#268bd2", "--syntax-string": "#2f6317", "--syntax-number": "rgb(200, 200, 200)" };
    const theme = mermaidThemeVariables(read(pale), false);
    expect(contrast("#268bd2", "#ffffff")).toBeLessThan(4.5);
    expect(contrast(theme["pie1"] as string, theme["pieSectionTextColor"] as string)).toBeGreaterThanOrEqual(4.5);
    expect(theme["taskBkgColor"]).toBe(theme["pie1"]!);
    expect([theme["pie2"], theme["pie3"]]).toEqual(["#2f6317", "rgb(200, 200, 200)"]);
  });

  it("writes only the theme's own colors into the stylesheet, which the drawing's cache key therefore covers", () => {
    const theme = mermaidThemeVariables(read({ ...codexDark, "--text-strong": "#fff;} svg{display:none" }), true);
    const css = mermaidThemeCss(theme);
    const known = new Set(Object.values(theme).filter((value) => typeof value === "string"));
    for (const [, value] of css.matchAll(/(?:fill|stroke|color): ([^;!]+?)(?: !important)?;/g)) expect(known.has(value!), value).toBe(true);
    expect(css).not.toContain("display");
  });

  it("draws a flowchart drawn across top-down, and leaves any other diagram as written", () => {
    expect(narrowFlowchart("flowchart LR\n  A --> B")).toBe("flowchart TD\n  A --> B");
    expect(narrowFlowchart("%%{init: {}}%%\ngraph RL;\n  A --> B")).toBe("%%{init: {}}%%\ngraph TD;\n  A --> B");
    expect(narrowFlowchart("flowchart TB\n  A --> B")).toBe("flowchart TB\n  A --> B");
    expect(narrowFlowchart("sequenceDiagram\n  A->>B: LR")).toBe("sequenceDiagram\n  A->>B: LR");
    expect(narrowFlowchart("flowchart LRX\n  A")).toBe("flowchart LRX\n  A");
    const titled = "---\ntitle: |\n  graph LR\n---\nflowchart LR\n  A --> B";
    expect(narrowFlowchart(titled)).toBe("---\ntitle: |\n  graph LR\n---\nflowchart TD\n  A --> B");
    expect(narrowFlowchart("%% graph LR in a comment\nsequenceDiagram\n  A->>B: hi\nflowchart LR")).toBe("%% graph LR in a comment\nsequenceDiagram\n  A->>B: hi\nflowchart LR");
    expect(narrowFlowchart("---\ntitle: open\nflowchart LR")).toBe("---\ntitle: open\nflowchart LR");
  });
});
