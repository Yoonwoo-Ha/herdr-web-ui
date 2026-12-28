import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import { contrastRatio } from "../terminalFold.ts";
import { CONTRAST_PAIRS, LIGHT_ANSI_PAIRS } from "./themeContrast.ts";
import { BASE16_KEYS, deriveTheme, type Base16 } from "./themeDerive.ts";
import { LIGHT_ANSI_ROLES } from "./themeRoles.ts";

function contrastFailures(mode: "dark" | "light", color: (role: string) => string): string[] {
  return [...CONTRAST_PAIRS, ...(mode === "light" ? LIGHT_ANSI_PAIRS : [])].flatMap(({ fg, bg, floor }) => {
    const text = color(fg), ground = color(bg);
    const ratio = contrastRatio(text, ground);
    return ratio === null || ratio < floor ? [`${fg} on ${bg}: ${ratio?.toFixed(2) ?? "invalid"}:1 < ${floor}:1 (${text} / ${ground})`] : [];
  });
}

describe("the contrast of a theme that somebody brings", () => {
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
