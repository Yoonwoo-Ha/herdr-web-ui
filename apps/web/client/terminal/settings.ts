import { type Colors, KEY_BAR_INPUT_LINE_STORAGE_KEY, KEY_BAR_SEND_STORAGE_KEY, KEY_BAR_STORAGE_KEY, type KeyBarCustomStyle, type KeyBarEditState, keyBarFloats, type KeyBarItem, type KeyBarSnapshot, plainKeyBarItems, recordedKeyBar, sanitizeKeyBarItems, storedKeyBar } from "../../../../packages/terminal/index.ts";
import { recall, remember } from "../remember.ts";
import { all, brought, fields, font, notifySettings, saved, settingsVersion, touch } from "../settings.ts";

/** The settings of the terminal a person made in either client, from where both keep them, and read as they read them. */
const within = (value: unknown, least: number, most: number): number | null => typeof value === "number" && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : null;
/** What the browser would not store, with what it has in its place: it counts until the page is closed, or something else is stored there. */
const unstored = new Map<string, { value: unknown; over: string | null }>();
function keep(key: string, value: unknown): void {
  const text = JSON.stringify(value);
  remember(key, text);
  const over = recall(key);
  if (over === text) unstored.delete(key); else unstored.set(key, { value, over });
}
const lost = (key: string): { value: unknown } | undefined => { const one = unstored.get(key); return one && one.over === recall(key) ? one : undefined; };
const kept = (key: string): unknown => { const one = lost(key); return one ? one.value : saved(key); };
const chosen = <T,>(key: string, otherwise: T): boolean | T => { const value = saved(key); return typeof value === "boolean" ? value : otherwise; };
const isKept = (stored: unknown): stored is Record<string, unknown> => typeof stored === "object" && stored !== null && "value" in stored;

const SIZE_KEY = "ovis:terminal-font-size";
export const SIZES = { least: 9, most: 22 };
/** The size of the letters on every screen, unless somebody chose their own. */
export const DEFAULT_SIZE = 13;
const sizeOf = (value: unknown): number | null => { const size = within(value, SIZES.least, SIZES.most); return size && Math.round(size); };
/** The defaults of old versions, which every save of theirs wrote into the record. */
const WRITTEN = [11, 12, 13, 14];
/** The size somebody chose. An older tab knows only the record: what that says is a choice where it is not what this one's own key last said it was. */
function chosenSize(): number | null {
  const size = kept(SIZE_KEY), recorded = sizeOf(all["terminalFontSize"]);
  if (!isKept(size)) return recorded === 13 || recorded === 14 ? null : recorded;
  const mirrored = sizeOf(size["mirrored"]);
  return recorded !== null && mirrored !== null && recorded !== mirrored && !WRITTEN.includes(recorded) ? recorded : sizeOf(size["value"]);
}
function chosenLineHeight(): number | null {
  const height = saved("ovis:terminal-line-height"), given = within(isKept(height) ? height["value"] : height, 1, 1.6);
  // a bare 1.1 was the default of an old version
  return given !== null && (isKept(height) || given !== 1.1) ? Math.round(given * 20) / 20 : null;
}
/** A screen so small has its lines closer together, unless somebody chose their height. */
export const smallScreen = matchMedia("(max-width: 768px), (pointer: coarse) and (max-height: 500px)");

const MODE_KEY = "ovis:terminal-display-mode", SIDEWAYS_KEY = "ovis:mirror-wrap", LINE_KEY = "ovis:next-terminal-input";
const OWN_KEYS = "ovis:key-bar-own", REVISION = "ovis:key-bar-revision", STYLE = "ovis:key-bar-custom-style";
/** The key bar as it is kept this moment, with the keys somebody made: another tab may have changed it since the last word of that. */
export function barNow(): KeyBarSnapshot {
  // one that could not be written has no record that says the same
  const alone = lost(KEY_BAR_STORAGE_KEY) !== undefined, record = recall("ovis:settings") === null ? all : fields(kept("ovis:settings")), revision = kept(REVISION);
  return {
    ...storedKeyBar(kept, recordedKeyBar(record), !alone && (Array.isArray(record["keyBarItems"]) || Array.isArray(record["keyBarExtras"]))),
    keyBarOwnKeys: sanitizeKeyBarItems(kept(OWN_KEYS), []), keyBarRevision: Number.isSafeInteger(revision) ? Math.max(0, revision as number) : 0,
  };
}
export const barStyle = (): KeyBarCustomStyle => kept(STYLE) === "lean" ? "lean" : "full";
/** Keeps it as the old client does, which reads its plain keys in its record too and takes what differs there for an older tab's change. */
export function keepBar({ keyBarItems, keyBarCustomItems, keyBarOwnKeys }: KeyBarEditState, style = barStyle()): void {
  const revision = barNow().keyBarRevision + 1, plain = plainKeyBarItems(keyBarItems), { keyBarCustomItems: _, keyBarRevision: __, ...record } = fields(kept("ovis:settings"));
  keep(OWN_KEYS, keyBarOwnKeys); keep(STYLE, style);
  keep(KEY_BAR_STORAGE_KEY, { items: keyBarItems, custom: keyBarCustomItems, history: true, controls: true, send: true, inputLine: true });
  keep(KEY_BAR_SEND_STORAGE_KEY, true); keep(KEY_BAR_INPUT_LINE_STORAGE_KEY, true); keep(REVISION, revision);
  if (recall("ovis:settings") !== null) keep("ovis:settings", { ...record, keyBarItems: plain });
  delete all["keyBarCustomItems"]; delete all["keyBarRevision"]; all["keyBarItems"] = plain;
  notifySettings();
}
export function keepBarStyle(style: KeyBarCustomStyle): void { keep(STYLE, style); notifySettings(); }
let drawnBar: { at: number; items: readonly KeyBarItem[] } | undefined;

export const terminalSettings = {
  /** The font somebody chose, which the PC may have for this device. */
  get ownFont(): string | null { return font(all["terminalFontFamily"]); },
  /** What it is drawn with: signs of a prompt first, then the font somebody chose, then ours, which is as wide on every device. */
  get font(): string {
    const family = font(all["terminalFontFamily"]);
    return ['"Ovis Powerline"', '"Symbols Nerd Font Mono"', ...family ? [family] : [],
      '"Ovis Mono"', '"Ovis Korean"', "ui-monospace", "Menlo", "Consolas", '"Noto Sans Mono CJK KR"', '"D2Coding"', "monospace", '"Malgun Gothic"'].join(", ");
  },
  get size(): number { return chosenSize() ?? DEFAULT_SIZE; },
  get lineHeight(): number { return chosenLineHeight() ?? (smallScreen.matches ? 1 : 1.1); },
  get wheelSpeed(): number { return Math.round(within(all["terminalWheelSpeed"], 1, 10) ?? 1); },
  /** null: nobody chose, and only herdr-core brings any. A true in the older key was a choice, a false was none. */
  get pictures(): boolean | null { return chosen("ovis:terminal-pictures", saved("ovis:terminal-images") === true || null); },
  /** Whether a program may put something on the clipboard. */
  get copies(): boolean { return all["paneClipboard"] !== false; },
  get history(): number { return 10_000_000; },
  /**
   * What a terminal larger than this screen does: `fit` gets the size of this screen for everybody, `original` is moved
   * sideways, `wrap` has its lines broken here. A phone makes nobody's terminal small by opening it, and `fit` is no choice
   * there: every save of the old client wrote it.
   */
  get wide(): "fit" | "wrap" | "original" {
    const mode = kept(MODE_KEY);
    return mode === "original" || mode === "wrap" ? mode : !touch ? "fit" : kept(SIDEWAYS_KEY) === false ? "original" : "wrap";
  },
  /** What is typed goes into a line of its own first, and to the terminal once it is whole. */
  get line(): boolean { return (all["terminalInputMode"] ?? saved(LINE_KEY)) === "line"; },
  /** An answer the screen does not show, as a password, is typed into a field of its own. */
  get hiddenField(): boolean { return chosen("ovis:terminal-password-field", touch); },
  /** A tap on the terminal leaves the keyboard down; its button brings it. */
  get keyboardOnRequest(): boolean { return chosen("ovis:terminal-keyboard-on-request", false); },
  /** Two taps on the terminal, one right after the other, paste. */
  get tapsPaste(): boolean { return chosen("ovis:terminal-double-tap-paste", false); },
  /** Who has herdr's own window beside Ovis gets a terminal back there while it is not used here. */
  get shares(): boolean { return all["releasePaneAway"] === true; },
  /** And what is brought to the front in that window shows here too (follow-focus.ts). */
  get follows(): boolean { return all["followHerdrFocus"] === true; },
  /** Codex marks and scrolls by itself what the mouse is drawn over. */
  get codexDrag(): boolean { return all["codexDrag"] === true; },
  /** With a line to type in, the key bar stands behind a button beside that line. */
  get foldBar(): boolean { return chosen("ovis:terminal-fold-key-bar", false); },
  get haptics(): boolean { return chosen("ovis:key-bar-haptics", false); },
  /** The key bar's button for files, which it has only where somebody turned it on. */
  get attaches(): boolean { return chosen("ovis:terminal-attach-button", false); },
  get bar(): readonly KeyBarItem[] { const at = settingsVersion(); return (drawnBar?.at === at ? drawnBar : drawnBar = { at, items: barNow().keyBarItems }).items; },
  get floats(): boolean { return keyBarFloats(terminalSettings.bar, barStyle()); },
};

/** The looks of the bar and of a key, for the terminal and for the editor of its keys. One in a bar as wide as the screen is lower than what a finger can press of it. */
export const barLook = (floats: boolean): string => `relative flex flex-none items-center ${floats ? "mx-2 mt-1 gap-0.5 rounded-full border border-hair-strong bg-raised p-0.5 shadow-menu" : "gap-1 border-t border-hair bg-panel px-2 pt-1.5"}`;
export const keyLook = (floats: boolean): string => floats ? "h-11 rounded-full bg-panel active:bg-accent-soft active:text-strong" : "h-9 rounded-sm border border-hair bg-raised px-1 shadow-edge before:absolute before:-inset-y-1 before:inset-x-0 active:border-accent active:bg-hover active:text-strong aria-pressed:border-accent";

/** Keeps what the line's button was last pressed for in the record the old client keeps, where there is one: a part of it would be a choice of all the rest. */
export function keepLine(line: boolean): void {
  const now = saved("ovis:settings"), mode = line ? "line" : "direct";
  all["terminalInputMode"] = mode;
  if (typeof now === "object" && now !== null) remember("ovis:settings", JSON.stringify({ ...now, terminalInputMode: mode }));
  else remember(LINE_KEY, JSON.stringify(mode));
  notifySettings();
}

/** Keeps whether the lines of a wider terminal are broken here, for the old client too. */
export function keepWrap(wraps: boolean): void {
  const wide = wraps ? "wrap" : "original";
  // as it is now: the old client may have said something since
  const mode = kept(MODE_KEY);
  if (mode === "original" || mode === "wrap") keep(MODE_KEY, wide);
  else keep(SIDEWAYS_KEY, wraps);
}

/** Keeps a size made with two fingers where the old client looks for it too. */
export function keepSize(made: number): void {
  const now = saved("ovis:settings");
  keep(SIZE_KEY, { value: made, mirrored: sizeOf((now as Record<string, unknown> | null)?.["terminalFontSize"]) });
}

const NAMES = ["background", "foreground", "cursor", "selectionBackground", "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
/** The themes of themes.css as a terminal has them, in the order of NAMES. A dark one keeps the engine's own sixteen colours, a light one needs some that can be read on it. */
const COLORS: Readonly<Record<string, string>> = {
  "black dark": "#000000 #c0caf5 #c0caf5 #2d3650",
  "gruvbox dark": "#282828 #ebdbb2 #ebdbb2 #4b3f27",
  "gruvbox-light light": "#fbf1c7 #3c3836 #3c3836 #ebdbb2 #3c3836 #9d0006 #676200 #8e5100 #076678 #8f3f71 #316b48 #504945 #504945 #9d0006 #676200 #8e5100 #076678 #8f3f71 #316b48 #3c3836",
  "one-dark dark": "#282c34 #abb2bf #abb2bf #334659",
  "one-light light": "#fafafa #383a42 #383a42 #cddbf8 #383a42 #a51110 #287c2a #995f00 #2f64dd #a626a4 #0072a9 #686b77 #686b77 #a51110 #287c2a #995f00 #2f64dd #a626a4 #0072a9 #383a42",
  "solarized dark": "#002b36 #93a1a1 #93a1a1 #083e55",
  "solarized-light light": "#fdf6e3 #657b83 #657b83 #c9dcdf #556a72 #b60006 #5d6e00 #8a5f00 #006baf #c12073 #00746d #5a6a6c #586e75 #b60006 #5d6e00 #8a5f00 #006baf #c12073 #00746d #556a72",
  "kanagawa dark": "#1f1f28 #dcd7ba #dcd7ba #32384b",
  "kanagawa-lotus light": "#f2ecbc #545464 #545464 #dcd5ac #545464 #95002b #4a6228 #625b2a #4d699b #624c83 #216276 #43436c #43436c #95002b #4a6228 #625b2a #4d699b #624c83 #216276 #545464",
  "rose-pine dark": "#191724 #e0def4 #e0def4 #3b344b",
  "rose-pine-dawn light": "#faf4ed #464261 #464261 #f2e9e1 #464261 #873a52 #286983 #9e5600 #286983 #755f8d #33717c #605b78 #605b78 #873a52 #286983 #9e5600 #286983 #755f8d #33717c #464261",
  "dracula dark": "#282a36 #f8f8f2 #f8f8f2 #463f5d",
  "nord dark": "#2e3440 #eceff4 #eceff4 #40505d",
  "vesper dark": "#101010 #ffffff #ffffff #232323",
  "codex dark": "#15171b #e3e7ee #7bb4ff #2a4365",
  "codex light": "#fbfcfd #1d2229 #2f6feb #cddffb #24292f #b82e38 #257044 #8a5700 #225cc0 #7c40b2 #116c76 #555f6e #555f6e #c8343f #2b7c4d #966000 #2868d8 #8b4bc4 #147883 #0f1318",
  "amber dark": "#181613 #d8d0c3 #f0a830 #4a3d26",
  "amber light": "#faf8f3 #2a251f #8c5000 #f0d9ae #2a251f #a82323 #2f6317 #8c5000 #155a72 #8a3f7a #0f6b6f #685e52 #5a5045 #c42b2b #3b741c #9d5a00 #1d6f8c #a24b90 #117676 #16120d",
  "catppuccin dark": "#1e1e2e #cdd6f4 #f5e0dc #3b3d4f",
  "catppuccin light": "#eff1f5 #4c4f69 #dc8a78 #d2d4dc #4c4f69 #ac0c2f #28651b #8a5710 #1750bf #712fc6 #0e6b70 #5c5f77 #64677d #c41545 #2f7620 #905c13 #0b59f4 #8839ef #13737a #4c4f69",
  "charcoal dark": "#171717 #cbc7c0 #cbc7c0 #49443d",
  "charcoal light": "#fafaf9 #242424 #242424 #dedad3 #242424 #b3261e #22743a #8a5300 #0b6e8a #6f42c1 #0f6f74 #5f5b56 #4e4b47 #c92d24 #277d3f #9f6100 #1a7391 #7f52d1 #13767e #111111",
  "tokyo-night dark": "#1a1b26 #c0caf5 #c0caf5 #2d3650",
  "tokyo-night light": "#e1e2e7 #3760bf #3760bf #b6cae7 #3760bf #90001b #405b1f #6c4d1f #004db6 #7847bd #005f4a #41508a #41508a #90001b #405b1f #6c4d1f #004db6 #7847bd #005f4a #3760bf",
};
export function colorsNow(): Colors {
  const { theme = "dark", palette = "codex" } = document.documentElement.dataset;
  if (brought.terminal && palette.startsWith("own-")) return brought.terminal;
  const given = (COLORS[`${palette} ${theme}`] ?? COLORS[`codex ${theme}`]!).split(" ");
  return Object.fromEntries(given.map((color, i) => [NAMES[i], color]));
}
