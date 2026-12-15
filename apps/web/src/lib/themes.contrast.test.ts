import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { provenanceFailures } from "../../../../scripts/herdr-theme-overrides.ts";
import { hex, over, rgb } from "./colorMath.ts";
import { contrastRatio } from "./terminalFold.ts";
import { customRow, readThemeFile } from "./customThemes.ts";
import { parseThemeBlocks, resolveEntry } from "./themeCss.ts";
import { CONTRAST_PAIRS, INDICATOR_FLOOR, LIGHT_ANSI_PAIRS, TEXT_FLOOR } from "./themeContrast.ts";
import { BASE16_KEYS, deriveTheme, type Base16 } from "./themeDerive.ts";
import { SUPPORTED_ENTRIES } from "./themes.ts";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const blocks = parseThemeBlocks(css);
const chatCss = readFileSync(new URL("../components/ChatView.css", import.meta.url), "utf8");
const EDITORIAL_CODE = '[data-markdown-style="editorial"] .chat-turn-agent .markdown :not(pre):not(.markdown-file):not(.markdown-code-link):not(a) > code';
const TINTED_MARKER = '[data-markdown-style="tinted"] .chat-turn-agent .markdown .markdown-list > li::marker';

/** the value a rule in ChatView.css declares for a property, so a check reads the color the page draws */
function declared(selector: string, property: string): string {
  const start = chatCss.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing rule ${selector} in ChatView.css`);
  const body = chatCss.slice(start + selector.length + 2, chatCss.indexOf("}", start));
  const match = new RegExp(String.raw`(?:^|[;\s])${property}:\s*([^;]+);`).exec(body);
  if (!match?.[1]) throw new Error(`Missing ${property} in ${selector}`);
  return match[1].trim();
}

function paint(value: string, colors: Record<string, string>): string {
  const role = /^var\((--[\w-]+)\)$/.exec(value);
  if (role?.[1]) return colors[role[1]] ?? "";
  const mixed = /^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s*(\d+(?:\.\d+)?)%,\s*var\((--[\w-]+)\)\)$/.exec(value);
  if (mixed?.[1] && mixed[2] && mixed[3]) return hex(over(rgb(colors[mixed[1]] ?? ""), rgb(colors[mixed[3]] ?? ""), Number(mixed[2]) / 100));
  throw new Error(`Cannot paint ${value}`);
}

function mixRule(role: string): { fg: string; weight: number; base: string } {
  const match = new RegExp(String.raw`--${role}:\s*color-mix\(in srgb,\s*var\((--[\w-]+)\)\s*(\d+(?:\.\d+)?)%,\s*var\((--[\w-]+)\)\)`).exec(css);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`Missing color-mix formula for --${role} in styles.css`);
  return { fg: match[1], weight: Number(match[2]) / 100, base: match[3] };
}

describe("theme contrast", () => {
  it("checks every supported theme entry", () => {
    expect(SUPPORTED_ENTRIES.length).toBeGreaterThan(0);
  });

  for (const entry of SUPPORTED_ENTRIES) {
    it(`${entry.id}/${entry.mode} meets the WCAG AA floors`, () => {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const below = [...CONTRAST_PAIRS, ...(entry.mode === "light" ? LIGHT_ANSI_PAIRS : [])].flatMap(({ fg, bg, floor }) => {
        const ratio = contrastRatio(colors[`--${fg}`] ?? "", colors[`--${bg}`] ?? "");
        if (ratio === null) return [`${fg} on ${bg}: ${colors[`--${fg}`]} / ${colors[`--${bg}`]} is not #rrggbb`];
        return ratio < floor ? [`${fg} on ${bg}: ${ratio.toFixed(2)}:1 < ${floor}:1 (${colors[`--${fg}`]} / ${colors[`--${bg}`]})`] : [];
      });
      expect(below).toEqual([]);
    });

    it(`${entry.id}/${entry.mode} keeps the user chat bubble readable and separated from the canvas`, () => {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const bubbleBgRule = mixRule("bubble-bg");
      const bubbleEdgeRule = mixRule("bubble-edge");
      const bg = colors["--bg"] ?? "";
      const bubbleBg = hex(over(rgb(colors[bubbleBgRule.fg] ?? ""), rgb(colors[bubbleBgRule.base] ?? ""), bubbleBgRule.weight));
      const bubbleEdge = hex(over(rgb(colors[bubbleEdgeRule.fg] ?? ""), rgb(colors[bubbleEdgeRule.base] ?? ""), bubbleEdgeRule.weight));

      for (const role of ["--text-strong", "--text", "--text-dim"] as const) {
        const fg = colors[role] ?? "";
        const ratio = contrastRatio(fg, bubbleBg);
        expect(ratio, `${role} (${fg}) on --bubble-bg (${bubbleBg})`).not.toBeNull();
        expect(ratio!, `${role} (${fg}) on --bubble-bg (${bubbleBg})`).toBeGreaterThanOrEqual(TEXT_FLOOR);
      }

      const bgDiff = contrastRatio(bubbleBg, bg);
      expect(bgDiff, `--bubble-bg (${bubbleBg}) vs --bg (${bg})`).not.toBeNull();
      expect(bgDiff!, `--bubble-bg (${bubbleBg}) vs --bg (${bg})`).toBeGreaterThanOrEqual(1.08);

      const edgeDiff = contrastRatio(bubbleEdge, bg);
      expect(edgeDiff, `--bubble-edge (${bubbleEdge}) vs --bg (${bg})`).not.toBeNull();
      expect(edgeDiff!, `--bubble-edge (${bubbleEdge}) vs --bg (${bg})`).toBeGreaterThanOrEqual(1.5);
    });

    it(`${entry.id}/${entry.mode} separates the open tab from the chrome strip while keeping labels AA`, () => {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const rootScope = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")));
      const lightScope = css.slice(css.indexOf('[data-theme="light"] {'), css.indexOf("\n}", css.indexOf('[data-theme="light"] {')));
      const resolveColor = (token: string): string => {
        const ref = /^var\((--[\w-]+)\)$/.exec(token);
        if (ref?.[1]) return colors[ref[1]] ?? "";
        if (/^#[0-9a-f]{3}$/i.test(token)) return `#${token[1]}${token[1]}${token[2]}${token[2]}${token[3]}${token[3]}`;
        return token;
      };
      const evalRole = (role: string): string => {
        const pattern = new RegExp(String.raw`${role}:\s*([^;]+);`);
        const raw = (entry.mode === "light" ? pattern.exec(lightScope)?.[1] : undefined)?.trim()
          ?? pattern.exec(rootScope)?.[1]?.trim() ?? "";
        const ref = /^var\((--[\w-]+)\)$/.exec(raw);
        if (ref?.[1] && !/^#[0-9a-f]{6}$/i.test(colors[ref[1]] ?? "")) return evalRole(ref[1]);
        const mixed = /^color-mix\(in srgb,\s*([^,\s]+)\s*(\d+(?:\.\d+)?)%,\s*(.+?)\)$/.exec(raw);
        if (mixed?.[1] && mixed[2] && mixed[3]) return hex(over(rgb(resolveColor(mixed[1])), rgb(resolveColor(mixed[3])), Number(mixed[2]) / 100));
        return resolveColor(raw);
      };
      const strip = evalRole("--tab-strip-bg");
      const openTab = evalRole("--tab-open-bg");

      const sep = contrastRatio(openTab, strip);
      expect(sep, `--tab-open-bg (${openTab}) vs --tab-strip-bg (${strip})`).not.toBeNull();
      expect(sep!, `--tab-open-bg (${openTab}) vs --tab-strip-bg (${strip})`).toBeGreaterThanOrEqual(entry.mode === "light" ? 1.18 : 1.10);

      for (const role of ["--text-strong", "--text", "--text-dim"] as const) {
        const fg = colors[role] ?? "";
        const ratio = contrastRatio(fg, openTab);
        expect(ratio, `${role} (${fg}) on --tab-open-bg (${openTab})`).not.toBeNull();
        expect(ratio!, `${role} (${fg}) on --tab-open-bg (${openTab})`).toBeGreaterThanOrEqual(TEXT_FLOOR);
      }

      const dimOnStrip = contrastRatio(colors["--text-dim"] ?? "", strip);
      expect(dimOnStrip, `--text-dim on --tab-strip-bg (${strip})`).not.toBeNull();
      expect(dimOnStrip!, `--text-dim on --tab-strip-bg (${strip})`).toBeGreaterThanOrEqual(TEXT_FLOOR);
    });

    it(`${entry.id}/${entry.mode} keeps every chat Markdown style preset readable (WCAG AA)`, () => {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const mix = (fg: string, bg: string, weight: number) => hex(over(rgb(fg), rgb(bg), weight));
      const bg = colors["--bg"]!;
      const elev = colors["--bg-elevated"]!;
      const strong = colors["--text-strong"]!;
      const dim = colors["--text-dim"]!;
      const accent = colors["--accent"]!;
      const fn = colors["--syntax-function"]!;
      const ty = colors["--syntax-type"]!;
      const kw = colors["--syntax-keyword"]!;
      const meta = colors["--syntax-meta"]!;
      const variable = colors["--syntax-variable"]!;
      const checks: readonly [string, string, string][] = [
        ["editorial code", paint(declared(EDITORIAL_CODE, "color"), colors), mix(accent, bg, 0.07)],
        ["editorial blockquote", dim, mix(accent, bg, 0.04)],
        ["editorial table header", strong, mix(elev, bg, 0.75)],
        ["tinted heading", mix(fn, strong, 0.42), bg],
        ["tinted subheading", mix(ty, strong, 0.38), bg],
        ["tinted code", mix(kw, strong, 0.38), mix(kw, bg, 0.06)],
        ["tinted blockquote", dim, mix(ty, bg, 0.04)],
        ["tinted list number", paint(declared(TINTED_MARKER, "color"), colors), bg],
        ["tinted table header", mix(ty, strong, 0.38), mix(elev, bg, 0.75)],
        ["colorful heading", mix(fn, strong, 0.7), bg],
        ["colorful subheading", mix(ty, strong, 0.7), bg],
        ["colorful detail", mix(meta, strong, 0.7), bg],
        ["colorful strong", mix(variable, strong, 0.7), bg],
        ["colorful emphasis", mix(meta, strong, 0.7), bg],
        ["colorful code", mix(kw, strong, 0.7), elev],
        ["colorful table header", mix(ty, strong, 0.7), elev],
      ];
      const below = checks.flatMap(([name, fg, surface]) => {
        const ratio = contrastRatio(fg, surface);
        return ratio === null || ratio < TEXT_FLOOR ? [`${name}: ${ratio?.toFixed(2) ?? "invalid"}:1 (${fg} on ${surface})`] : [];
      });
      expect(below).toEqual([]);
    });
  }

  it("keeps Editorial inline code readable in an imported theme whose text and accent sit on either side of its ground", () => {
    const file = readThemeFile(JSON.stringify({ name: "Gray", base00: "757575", base01: "757575", base02: "757575", base05: "ffffff", base0D: "000000" }));
    if (!("theme" in file)) throw new Error(`the gray theme did not import: ${file.error}`);
    const colors = Object.fromEntries(Object.entries(customRow(file.theme, "dark").vars ?? {}).map(([role, value]) => [`--${role}`, value]));
    const pill = hex(over(rgb(colors["--accent"]!), rgb(colors["--bg"]!), 0.07));
    expect(contrastRatio(paint(declared(EDITORIAL_CODE, "color"), colors), pill)!).toBeGreaterThanOrEqual(TEXT_FLOOR);
  });

  it("holds status text tokens to 4.5:1 and --status-idle to 3:1 across every row surface in CONTRAST_PAIRS", () => {
    const rowSurfaces = ["bg", "bg-panel", "bg-elevated", "bg-input", "bg-hover", "notice-tint"] as const;
    const floorOf = (fg: string, bg: string): number =>
      Math.max(0, ...CONTRAST_PAIRS.filter((pair) => pair.fg === fg && pair.bg === bg).map((pair) => pair.floor));
    const missing: string[] = [];
    for (const fg of ["status-working", "status-blocked", "status-done"] as const) {
      for (const bg of rowSurfaces) {
        const floor = floorOf(fg, bg);
        if (floor < TEXT_FLOOR) missing.push(`${fg} on ${bg}: floor ${floor} < ${TEXT_FLOOR}`);
      }
    }
    for (const bg of rowSurfaces) {
      const floor = floorOf("status-idle", bg);
      if (floor < INDICATOR_FLOOR) missing.push(`status-idle on ${bg}: floor ${floor} < ${INDICATOR_FLOOR}`);
    }
    expect(missing).toEqual([]);
  });

  it("keeps --status-idle at least 3:1 across row surfaces in every built-in theme and records herdr overrides", () => {
    const rowSurfaces = ["bg", "bg-panel", "bg-elevated", "bg-input", "bg-hover", "notice-tint"] as const;
    const below: string[] = [];
    for (const entry of SUPPORTED_ENTRIES) {
      const colors = resolveEntry(blocks, entry.id, entry.mode).resolved;
      const idle = colors["--status-idle"] ?? "";
      for (const bg of rowSurfaces) {
        const surface = colors[`--${bg}`] ?? "";
        const ratio = contrastRatio(idle, surface);
        if (ratio === null || ratio < INDICATOR_FLOOR) {
          below.push(`${entry.id}/${entry.mode} status-idle on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${INDICATOR_FLOOR}:1 (${idle} / ${surface})`);
        }
      }
    }
    expect(below).toEqual([]);
    expect(provenanceFailures(css)).toEqual([]);
  });

  it("holds derived custom themes to 4.5:1 for status text tokens and 3:1 for --status-idle across every row surface", () => {
    const rowSurfaces = ["bg", "bg-panel", "bg-elevated", "bg-input", "bg-hover", "notice-tint"] as const;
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
      const below: string[] = [];
      for (const fg of ["status-working", "status-blocked", "status-done"] as const) {
        for (const bg of rowSurfaces) {
          const ratio = contrastRatio(vars[fg], vars[bg]);
          if (ratio === null || ratio < TEXT_FLOOR) below.push(`${label} ${fg} on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${TEXT_FLOOR}:1`);
        }
      }
      for (const bg of rowSurfaces) {
        const ratio = contrastRatio(vars["status-idle"], vars[bg]);
        if (ratio === null || ratio < INDICATOR_FLOOR) below.push(`${label} status-idle on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${INDICATOR_FLOOR}:1`);
      }
      for (const { fg, bg, floor } of [...CONTRAST_PAIRS, ...(mode === "light" ? LIGHT_ANSI_PAIRS : [])]) {
        const ratio = contrastRatio(vars[fg as keyof typeof vars], vars[bg as keyof typeof vars]);
        if (ratio === null || ratio < floor) below.push(`${label} ${fg} on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${floor}:1`);
      }
      expect(below).toEqual([]);
    };

    checkDerived("solarized-light", solarizedLight);
    checkDerived("mid-gray", midGray);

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
      for (const entry of SUPPORTED_ENTRIES) {
        root.dataset["theme"] = entry.mode;
        root.dataset["palette"] = entry.id;
        check(`${entry.id}/${entry.mode}`, resolveEntry(blocks, entry.id, entry.mode).resolved["--border-strong"]!);
      }
      expect(failures).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
