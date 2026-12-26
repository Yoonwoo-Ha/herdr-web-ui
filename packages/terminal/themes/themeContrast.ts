/**
 * What "readable" means for a theme, as pairs of a foreground role and the surface it is drawn on:
 * WCAG 2.2 AA, 4.5:1 for text on the surfaces it sits on (1.4.3) — including `--status-working`,
 * `--status-blocked` and `--status-done`, which render as body and label text in chat, PRs, menus
 * and diffs as well as dots — and 3:1 for non-text graphical indicators such as `--status-idle`
 * and `--accent` (1.4.11), plus Ovis's own 4.5:1 floors: `--notice` and the `--syntax-*`
 * colours on their surfaces, and a light row's ANSI colours on its `--term-bg`. The terminal's
 * default foreground is left out: xterm draws every cell with a minimum contrast ratio of its own.
 * The hosted relay app adds its own pairs: text on `--notice-tint`, its state glyphs (StatusDot)
 * on every surface a row can take, and the focus ring on the canvas and panel it is drawn over.
 *
 * One list, held two ways: themes.contrast.test.ts checks every theme of apps/web/src/styles.css against it,
 * and themeDerive.ts moves an imported theme's colours until they meet it.
 */
import { LIGHT_ANSI_ROLES } from "./themeRoles.ts";

export const TEXT_FLOOR = 4.5;
export const INDICATOR_FLOOR = 3;

export interface ContrastPair { readonly fg: string; readonly bg: string; readonly floor: number }

const SURFACES = ["bg", "bg-panel", "bg-elevated", "bg-input", "bg-hover"] as const;
const ROW_SURFACES = [...SURFACES, "notice-tint"] as const;

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...["text", "text-strong", "text-dim"].flatMap((fg) => SURFACES.map((bg) => ({ fg, bg, floor: TEXT_FLOOR }))),
  { fg: "primary-text", bg: "primary", floor: TEXT_FLOOR },
  { fg: "danger-text", bg: "bg", floor: TEXT_FLOOR },
  { fg: "danger-text", bg: "bg-panel", floor: TEXT_FLOOR },
  ...["status-working", "status-blocked", "status-done"].flatMap((fg) => ROW_SURFACES.map((bg) => ({ fg, bg, floor: TEXT_FLOOR }))),
  ...["bg", "bg-panel", "bg-elevated"].map((bg) => ({ fg: "notice", bg, floor: TEXT_FLOOR })),
  ...["syntax-function", "syntax-keyword", "syntax-string", "syntax-number", "syntax-type", "syntax-variable", "syntax-meta"]
    .flatMap((fg) => ["bg", "bg-panel", "bg-elevated"].map((bg) => ({ fg, bg, floor: TEXT_FLOOR }))),
  ...["notice", "text", "text-strong"].map((fg) => ({ fg, bg: "notice-tint", floor: TEXT_FLOOR })),
  ...["status-idle", "notice", "text-dim"].flatMap((fg) => ROW_SURFACES.map((bg) => ({ fg, bg, floor: INDICATOR_FLOOR }))),
  ...["bg", "bg-panel"].map((bg) => ({ fg: "accent", bg, floor: INDICATOR_FLOOR })),
];

/** Dark rows use xterm's own ANSI colours; a light row sets all sixteen. */
export const LIGHT_ANSI_PAIRS: readonly ContrastPair[] = Object.values(LIGHT_ANSI_ROLES).map((fg) => ({ fg, bg: "term-bg", floor: TEXT_FLOOR }));
