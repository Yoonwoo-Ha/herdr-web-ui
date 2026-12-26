import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { provenanceFailures } from "../../../../scripts/herdr-theme-overrides.ts";
import { hex, over, rgb } from "../../../../packages/terminal/colorMath.ts";
import { contrastRatio } from "../../../../packages/terminal/terminalFold.ts";
import { customRow, readThemeFile } from "../../../../packages/terminal/themes/customThemes.ts";
import { parseThemeBlocks, resolveEntry } from "./themeCss.ts";
import { CONTRAST_PAIRS, LIGHT_ANSI_PAIRS, TEXT_FLOOR } from "../../../../packages/terminal/themes/themeContrast.ts";
import { BASE16_KEYS, deriveTheme, type Base16 } from "../../../../packages/terminal/themes/themeDerive.ts";
import { LIGHT_ANSI_ROLES } from "../../../../packages/terminal/themes/themeRoles.ts";
import { SUPPORTED_ENTRIES, type Mode } from "./themes.ts";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const blocks = parseThemeBlocks(css);
const chatCss = readFileSync(new URL("../components/ChatView.css", import.meta.url), "utf8");
const entries = SUPPORTED_ENTRIES.map(({ id, mode }) => ({ id, mode, colors: resolveEntry(blocks, id, mode).resolved }));

// Read each rule once, including both sides of the contrast check. The percentages live in the stylesheets.
function rule(sheet: string, selector: string): Record<string, string> {
  const start = sheet.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`Missing rule ${selector}`);
  const body = sheet.slice(start + selector.length + 3, sheet.indexOf("}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  return Object.fromEntries([...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value!.trim()]));
}

const dark = rule(css, ":root");
const light = { ...dark, ...rule(css, '[data-theme="light"]') };
const code = ":not(pre):not(.markdown-file):not(.markdown-code-link):not(a) > code";
const quote = rule(chatCss, ".markdown blockquote");
const baseCode = rule(chatCss, ".markdown :not(pre) > code");
const table = rule(chatCss, ".markdown th");
const heading = ":is(.markdown-h1, .markdown-h2)";
const subheading = ":is(.markdown-h3, .markdown-h4)";
const markdown = ["editorial", "tinted", "colorful"].map((style) => {
  const scope = `[data-markdown-style="${style}"] .chat-turn-agent .markdown`;
  const part = (selector: string) => rule(chatCss, `${scope} ${selector}`);
  const parts: Record<string, Record<string, string>> = {
    code: { ...baseCode, ...part(code) },
    table: { ...table, ...part("th") },
    quote: { ...quote, ...part("blockquote") },
  };
  if (style !== "editorial") {
    parts["heading"] = part(heading);
    parts["subheading"] = part(subheading);
    parts["marker"] = part(".markdown-list > li::marker");
  }
  if (style === "colorful") {
    parts["detail"] = part(":is(.markdown-h5, .markdown-h6)");
    parts["strong"] = part(":is(strong, b)");
    parts["emphasis"] = part(":is(em, i)");
  }
  return { style, parts, vars: style === "editorial" ? {} : rule(chatCss, scope) };
});

// The mixes used here are between two sRGB colors, or a wash over the page.
function paint(value: string, colors: Record<string, string>): string {
  if (value === "transparent") return colors["--bg"]!;
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  if (/^#[\da-f]{3}$/i.test(value)) return value.replace(/[\da-f]/gi, "$&$&");
  const ref = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (ref && colors[ref]) return paint(colors[ref], colors);
  const mix = /^color-mix\(in srgb,\s*([^,\s]+)\s*(\d+(?:\.\d+)?)%,\s*(.+?)\)$/.exec(value);
  if (!mix || Number(mix[2]) > 100) throw new Error(`Cannot paint ${value}`);
  return hex(over(rgb(paint(mix[1]!, colors)), rgb(paint(mix[3]!, colors)), Number(mix[2]) / 100));
}

function checkContrast(label: string, text: string, surface: string, floor = TEXT_FLOOR) {
  expect(contrastRatio(text, surface) ?? 0, `${label}: ${text} on ${surface}`).toBeGreaterThanOrEqual(floor);
}

function contrastFailures(mode: Mode, color: (role: string) => string): string[] {
  return [...CONTRAST_PAIRS, ...(mode === "light" ? LIGHT_ANSI_PAIRS : [])].flatMap(({ fg, bg, floor }) => {
    const text = color(fg), ground = color(bg);
    const ratio = contrastRatio(text, ground);
    return ratio === null || ratio < floor ? [`${fg} on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${floor}:1 (${text} / ${ground})`] : [];
  });
}

describe("theme contrast", () => {
  for (const { id, mode, colors } of entries) {
    it(`${id}/${mode} meets the contrast floors for theme roles, chat and tabs`, () => {
      expect(contrastFailures(mode, (role) => colors[`--${role}`] ?? "")).toEqual([]);
      const vars = { ...(mode === "light" ? light : dark), ...colors };
      const bubble = paint("var(--bubble-bg)", vars);
      const strip = paint("var(--tab-strip-bg)", vars);
      const tab = paint("var(--tab-open-bg)", vars);
      for (const role of ["--text-strong", "--text", "--text-dim"]) {
        checkContrast(`${role} on bubble`, colors[role]!, bubble);
        checkContrast(`${role} on open tab`, colors[role]!, tab);
      }
      checkContrast("bubble", bubble, colors["--bg"]!, 1.08);
      checkContrast("bubble edge", paint("var(--bubble-edge)", vars), colors["--bg"]!, 1.5);
      checkContrast("open tab", tab, strip, mode === "light" ? 1.18 : 1.10);
      checkContrast("dim label on strip", colors["--text-dim"]!, strip);
      for (const preset of markdown) {
        const palette = { ...colors, ...preset.vars };
        for (const [part, style] of Object.entries(preset.parts)) {
          checkContrast(`${preset.style} ${part}`, paint(style["color"]!, palette), paint(style["background"] ?? "var(--bg)", palette));
        }
      }
    });
  }

  it("keeps Editorial inline code readable in an imported theme whose text and accent sit on either side of its ground", () => {
    const file = readThemeFile(JSON.stringify({ name: "Gray", base00: "757575", base01: "757575", base02: "757575", base05: "ffffff", base0D: "000000" }));
    if (!("theme" in file)) throw new Error(`the gray theme did not import: ${file.error}`);
    const colors = Object.fromEntries(Object.entries(customRow(file.theme, "dark").vars ?? {}).map(([role, value]) => [`--${role}`, value]));
    const inline = markdown.find(({ style }) => style === "editorial")!.parts["code"]!;
    checkContrast("editorial code", paint(inline["color"]!, colors), paint(inline["background"]!, colors));
  });

  it("keeps quotes and inline code readable in imported themes with a middle ground or a strong panel color", () => {
    const paperColor = ["1c1c1c", "af005f", "5faf00", "d7af5f", "5fafd7", "808080", "d7875f", "d0d0d0", "585858", "5faf5f", "afd700", "af87d7", "ffaf00", "ff5faf", "00afaf", "5f8787"];
    const files = [
      { name: "Middle grey", base00: "757575", base05: "ffffff" },
      { name: "Middle blue", base00: "5878a8", base05: "081020" },
      { name: "Middle rose", base00: "a86878", base05: "10080c" },
      { name: "PaperColor Dark", ...Object.fromEntries(BASE16_KEYS.map((key, at) => [key, paperColor[at]!])) },
    ];
    const { parts } = markdown.find(({ style }) => style === "editorial")!;
    for (const file of files) {
      const read = readThemeFile(JSON.stringify(file));
      if (!("theme" in read)) throw new Error(`${file.name} did not import: ${read.error}`);
      const { vars } = deriveTheme((read.theme.dark ?? read.theme.light)!);
      const colors = Object.fromEntries(Object.entries(vars).map(([role, value]) => [`--${role}`, value]));
      for (const part of ["quote", "code"]) checkContrast(`${file.name} ${part}`, paint(parts[part]!["color"]!, colors), paint(parts[part]!["background"]!, colors));
      checkContrast(`${file.name} bubble`, vars.text, vars["bubble-bg"]);
    }
  });

  it("requires AA contrast for row text, indicators, syntax and light terminal colors", () => {
    const surfaces = ["bg", "bg-panel", "bg-elevated", "bg-input", "bg-hover"];
    const rows = [...surfaces, "notice-tint"];
    const requirePairs = (roles: string[], backgrounds: string[], minimum: number) => {
      for (const fg of roles) for (const bg of backgrounds) {
        expect(CONTRAST_PAIRS.some((pair) => pair.fg === fg && pair.bg === bg && pair.floor >= minimum), `${fg} on ${bg}`).toBe(true);
      }
    };
    requirePairs(["status-working", "status-blocked", "status-done"], rows, 4.5);
    requirePairs(["status-idle"], rows, 3);
    requirePairs(["text", "text-dim"], surfaces, 4.5);
    requirePairs(["primary-text"], ["primary"], 4.5);
    requirePairs(["function", "keyword", "string", "number", "type", "variable", "meta"].map((role) => `syntax-${role}`), ["bg-panel", "bg-elevated"], 4.5);
    const ansi = LIGHT_ANSI_PAIRS.filter(({ bg, floor }) => bg === "term-bg" && floor >= 4.5);
    expect(ansi.map(({ fg }) => fg).sort()).toEqual(Object.values(LIGHT_ANSI_ROLES).sort());
  });

  it("records herdr overrides", () => {
    expect(provenanceFailures(css)).toEqual([]);
  });

  it("holds derived custom themes to the same contrast floors", () => {
    const solarizedLight: Base16 = {
      base00: "#fdf6e3", base01: "#eee8d5", base02: "#93a1a1", base03: "#839496",
      base04: "#657b83", base05: "#586e75", base06: "#073642", base07: "#002b36",
      base08: "#dc322f", base09: "#cb4b16", base0A: "#b58900", base0B: "#859900",
      base0C: "#2aa198", base0D: "#268bd2", base0E: "#6c71c4", base0F: "#d33682",
    };
    const midGray: Base16 = {
      base00: "#757575", base01: "#757575", base02: "#757575", base03: "#757575",
      base04: "#757575", base05: "#ffffff", base06: "#ffffff", base07: "#ffffff",
      base08: "#dc322f", base09: "#cb4b16", base0A: "#b58900", base0B: "#859900",
      base0C: "#2aa198", base0D: "#000000", base0E: "#6c71c4", base0F: "#d33682",
    };
    const checkDerived = (label: string, seeds: Base16): void => {
      const { mode, vars } = deriveTheme(seeds);
      expect(contrastFailures(mode, (role) => vars[role as keyof typeof vars]), label).toEqual([]);
      const colors = { ...(mode === "light" ? light : dark), ...Object.fromEntries(Object.entries(vars).map(([role, value]) => [`--${role}`, value])) };
      const bubble = paint("var(--bubble-bg)", colors);
      for (const role of ["text-strong", "text", "text-dim"] as const) checkContrast(`${label}: ${role} on the bubble the page paints`, vars[role], bubble);
      if (label !== "random") checkContrast(`${label}: the bubble`, bubble, vars.bg, 1.05);
    };

    checkDerived("solarized-light", solarizedLight);
    checkDerived("mid-gray", midGray);
    checkDerived("mid-gray, black text", { ...midGray, base00: "#787878", base01: "#787878", base02: "#787878", base05: "#000000", base0D: "#ffffff" });
    checkDerived("solarized-dark", { ...solarizedLight, base00: "#002b36", base01: "#073642", base02: "#586e75", base05: "#839496" });

    const color = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
    const palette = fc.tuple(...BASE16_KEYS.map(() => color)).map((values) =>
      Object.fromEntries(BASE16_KEYS.map((key, index) => [key, values[index]!])) as Base16,
    );
    fc.assert(fc.property(palette, (seeds) => {
      checkDerived("random", seeds);
    }), { seed: 3703, numRuns: 25 });
  });
});

describe("prefers-contrast: more (#3466 item 6)", () => {
  it("upgrades --border to --border-strong for every built-in theme and base root selector", async () => {
    const moreContrastCss = css.replace(/@media\s*\(\s*prefers-contrast:\s*more\s*\)/g, "@media all");
    expect(moreContrastCss).not.toBe(css);
    const window = new Window({ width: 1024, height: 768 });
    try {
      const style = window.document.createElement("style");
      style.textContent = moreContrastCss;
      window.document.head.appendChild(style);
      const root = window.document.documentElement;
      const failures: string[] = [];
      const check = (label: string, expectedStrong: string) => {
        const computed = window.getComputedStyle(root);
        const border = computed.getPropertyValue("--border").trim().toLowerCase();
        const strong = computed.getPropertyValue("--border-strong").trim().toLowerCase();
        if (border !== expectedStrong.toLowerCase() || border !== strong) {
          failures.push(`${label}: --border is ${border || "(empty)"}, expected --border-strong ${expectedStrong} (computed ${strong})`);
        }
      };

      // Base :root (no attributes) and [data-theme="light"] (no data-palette)
      check(":root", resolveEntry(blocks, "amber", "dark").resolved["--border-strong"]!);
      root.dataset["theme"] = "light";
      check('[data-theme="light"]', resolveEntry(blocks, "amber", "light").resolved["--border-strong"]!);

      // Every supported theme entry (all 25 built-in dark/light palettes)
      for (const entry of entries) {
        root.dataset["theme"] = entry.mode;
        root.dataset["palette"] = entry.id;
        check(`${entry.id}/${entry.mode}`, entry.colors["--border-strong"]!);
      }
      expect(failures).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
