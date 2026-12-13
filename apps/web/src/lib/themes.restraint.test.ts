import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { contrast, lab, rgb } from "./colorMath.ts";
import { parseThemeBlocks, resolveEntry } from "./themeCss.ts";
import { TEXT_FLOOR } from "./themeContrast.ts";
import { deriveTheme } from "./themeDerive.ts";
import { SUPPORTED_ENTRIES } from "./themes.ts";

const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const paneCanvasCss = readFileSync(new URL("../components/PaneCanvas.css", import.meta.url), "utf8");
const promptCardCss = readFileSync(new URL("../components/PromptCard.css", import.meta.url), "utf8");
const blocks = parseThemeBlocks(stylesCss);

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
      if (chroma(primary) > 0.065) {
        violations.push(`${entry.id}/${entry.mode}: --primary (${primary}) chroma ${chroma(primary).toFixed(3)} exceeds neutral ceiling`);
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
});
