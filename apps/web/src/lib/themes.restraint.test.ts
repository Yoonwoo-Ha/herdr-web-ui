import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { contrast, lab, rgb } from "../../../../packages/terminal/colorMath.ts";
import { parseThemeBlocks, resolveEntry } from "./themeCss.ts";
import { TEXT_FLOOR } from "../../../../packages/terminal/themes/themeContrast.ts";
import { BASE16_KEYS, deriveTheme, type Base16 } from "../../../../packages/terminal/themes/themeDerive.ts";
import { SUPPORTED_ENTRIES } from "./themes.ts";

const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const paneCanvasCss = readFileSync(new URL("../components/PaneCanvas.css", import.meta.url), "utf8");
const promptCardCss = readFileSync(new URL("../components/PromptCard.css", import.meta.url), "utf8");
const blocks = parseThemeBlocks(stylesCss);

/** The neutral ink of the design (neutralInk in scripts/herdr-theme-proposal.ts) has a chroma of 0.025 at most; the rest is its rounding to #rrggbb. */
const INK_CHROMA = 0.029;

function chroma(hexColor: string): number {
  const [, a, b] = lab(rgb(hexColor));
  return Math.hypot(a, b);
}

describe("accent restraint across all themes", () => {
  it("keeps primary buttons neutral ink with WCAG AA contrast across all 24 theme entries", () => {
    const violations: string[] = [];
    for (const entry of SUPPORTED_ENTRIES) {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const primary = colors["--primary"] ?? "";
      const primaryHover = colors["--primary-hover"] ?? "";
      const primaryText = colors["--primary-text"] ?? "";
      const accent = colors["--accent"] ?? "";

      // Chromatic themes must not paint primary buttons with their saturated accent hue.
      if (chroma(accent) >= 0.08 && primary.toLowerCase() === accent.toLowerCase()) {
        violations.push(`${entry.id}/${entry.mode}: --primary (${primary}) still equals saturated --accent (${accent})`);
      }
      for (const [role, fill] of [["--primary", primary], ["--primary-hover", primaryHover]] as const) {
        if (chroma(fill) > INK_CHROMA) violations.push(`${entry.id}/${entry.mode}: ${role} (${fill}) chroma ${chroma(fill).toFixed(3)} exceeds the neutral ink's`);
      }
      if (contrast(primaryText, primary) < TEXT_FLOOR) {
        violations.push(`${entry.id}/${entry.mode}: primary-text (${primaryText}) on primary (${primary}) is ${contrast(primaryText, primary).toFixed(2)}:1 < ${TEXT_FLOOR}:1`);
      }
      if (contrast(primaryText, primaryHover) < TEXT_FLOOR) {
        violations.push(`${entry.id}/${entry.mode}: primary-text (${primaryText}) on primary-hover (${primaryHover}) is ${contrast(primaryText, primaryHover).toFixed(2)}:1 < ${TEXT_FLOOR}:1`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("holds an imported theme's button to the ink's chroma as it is written, also near black, where rounding to #rrggbb adds the most", () => {
    const over: string[] = [];
    const hold = (base00: string, base05: string): void => {
      const seeds = Object.fromEntries(BASE16_KEYS.map((key, at) => [key, at < 3 ? base00 : base05])) as Base16;
      const { vars } = deriveTheme(seeds);
      for (const role of ["primary", "primary-hover"] as const) {
        const ink = chroma(vars[role]), read = contrast(vars["primary-text"], vars[role]);
        if (ink > 0.025 || read < TEXT_FLOOR) over.push(`${base05} on ${base00}: --${role} ${vars[role]} chroma ${ink.toFixed(4)}, ${read.toFixed(2)}:1`);
      }
    };
    hold("#786ac2", "#951a2b");
    const steps = ["00", "55", "aa", "ff"];
    const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    for (const [at, color] of colors.entries()) for (const base00 of ["#786ac2", "#101018", colors[(at * 7 + 3) % colors.length]!]) hold(base00, color);
    expect(over).toEqual([]);
  });

  it("reserves --accent for focus rings, switches, links and small dots, not bubbles, pane headers or lens icons", () => {
    const rootBlock = stylesCss.slice(stylesCss.indexOf(":root {"), stylesCss.indexOf("\n}", stylesCss.indexOf(":root {")));
    expect(rootBlock).toContain("--switch-thumb-on: var(--accent);");
    expect(rootBlock).not.toContain("--bubble-bg: color-mix(in srgb, var(--accent)");
    expect(rootBlock).not.toContain("--bubble-edge: color-mix(in srgb, var(--accent)");
    expect(stylesCss).not.toMatch(/\.lens-option\[aria-pressed="true"\]\s+svg\s*\{[^}]*color:\s*var\(--accent\)/);
    expect(paneCanvasCss).not.toMatch(/\.pane-frame\.is-current\s+\.pane-frame-head\s*\{[^}]*color:\s*var\(--accent\)/);
    expect(promptCardCss).toContain("accent-color: var(--accent);");
  });

  it("derives neutral primary buttons for imported custom themes while keeping accent", () => {
    const { vars } = deriveTheme({
      base00: "#12100e", base01: "#181613", base02: "#211e1a", base03: "#5c5347",
      base04: "#9b9183", base05: "#d8d0c3", base06: "#e8e0d3", base07: "#f2ebdf",
      base08: "#ff7b70", base09: "#e8875f", base0A: "#e8c55c", base0B: "#93c36b",
      base0C: "#6cb8d6", base0D: "#f0a830", base0E: "#b49dd6", base0F: "#d6a0c9",
    });
    expect(vars.primary).toBe(vars.text);
    expect(vars["primary-text"]).toBe(vars.bg);
    expect(vars.accent).not.toBe(vars.primary);
    expect(contrast(vars["primary-text"], vars.primary)).toBeGreaterThanOrEqual(TEXT_FLOOR);
  });

  it("takes the hue out of an imported theme's coloured text for its primary buttons, and leaves the text", () => {
    const colors = ["#dc322f", "#cb4b16", "#b58900", "#859900", "#2aa198", "#22aa44", "#6c71c4", "#d33682"];
    const theme = (grounds: readonly string[], text: string): Base16 => Object.fromEntries(BASE16_KEYS.map((key, at) =>
      [key, at < 3 ? grounds[at]! : at < 8 ? text : colors[at - 8]!])) as Base16;
    for (const seeds of [
      theme(["#ffffff", "#ffffff", "#ffffff"], "#0a1f8f"),
      theme(["#101018", "#1a1a26", "#262636"], "#ffd400"),
      theme(["#ffe100", "#ffd000", "#ffc000"], "#5a0010"),
    ]) {
      const { vars } = deriveTheme(seeds);
      expect(vars.text).toBe(seeds.base05);
      for (const role of ["primary", "primary-hover"] as const) {
        expect(chroma(vars[role]), `--${role} ${vars[role]} from ${seeds.base05}`).toBeLessThanOrEqual(0.025);
        expect(contrast(vars["primary-text"], vars[role]), `on --${role} ${vars[role]}`).toBeGreaterThanOrEqual(TEXT_FLOOR);
      }
    }
  });
});
