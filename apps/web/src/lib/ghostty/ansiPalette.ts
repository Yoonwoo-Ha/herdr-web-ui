/**
 * Curated Ghostty / Zed One-Dark ANSI 16 fallback palette used whenever a terminal theme
 * leaves ANSI slots unset (dark CSS theme blocks omit --term-black..--term-bright-white).
 * Every foreground slot (indices 1..15) natively meets >= 4.5:1 WCAG AA contrast on dark
 * terminal surfaces (#15171b, #181818, #1e1e2e).
 */
export const DEFAULT_DARK_ANSI = [
  "#2b303b", // 0: black
  "#e06c75", // 1: red
  "#7ec699", // 2: green
  "#e5c07b", // 3: yellow
  "#6cb6ff", // 4: blue
  "#c695e8", // 5: magenta
  "#56b6c2", // 6: cyan
  "#c8ccd4", // 7: white
  "#7f8796", // 8: brightBlack
  "#f4878e", // 9: brightRed
  "#98d8ae", // 10: brightGreen
  "#f2d291", // 11: brightYellow
  "#8cc8ff", // 12: brightBlue
  "#d8b2f3", // 13: brightMagenta
  "#76ced9", // 14: brightCyan
  "#eef1f6", // 15: brightWhite
] as const;
