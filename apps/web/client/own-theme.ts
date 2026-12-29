import css from "./own-theme.css?inline";
import { addStyle, brought, saved } from "./settings.ts";

addStyle(css);

/** One of today's Ovis: what it has worked out of the theme file, for the first picture of its page. */
interface Row { id?: unknown; mode?: unknown; vars?: Record<string, string>; terminal?: Record<string, string> }
/** What own-theme.css takes from it. One that lacks any of these is not drawn at all, as there. */
const NAMES = ["", "-panel", "-elevated", "-hover", "-input"].map((part) => `bg${part}`).concat("border border-strong text text-dim text-strong accent accent-tint primary primary-text notice scrim shadow-card shadow-drawer".split(" "),
  ["working", "blocked", "done"].flatMap((status) => [`status-${status}`, `status-${status}-tint`]), ["function", "keyword", "string", "number", "type", "variable", "meta"].map((sign) => `syntax-${sign}`));
/** A colour or a shadow, and nothing that fetches. */
const SAFE = /^(?!.*url)[#a-z0-9(),.\s-]{1,120}$/is, COLOR = /^#(?:[\da-f]{3,4}){1,2}$/i;

/**
 * The ring or the point of an agent at work (turning.ts) in a colour that no build knew. It is the picture the page has, with that colour
 * in its palette, which comes behind the 33 bytes that every PNG of this kind begins with: its length, its name, the colours, and their sum.
 */
function picture(name: "--ring" | "--breath", colour: string): string {
  const [, kept] = /base64,([\w+/=]+)/.exec(getComputedStyle(document.documentElement).getPropertyValue(name))!;
  const bytes = Uint8Array.from(atob(kept!), (sign) => sign.charCodeAt(0)), view = new DataView(bytes.buffer), from = 41, to = from + view.getUint32(33);
  // a canvas knows every way to write a colour
  const ink = document.createElement("canvas").getContext("2d")!;
  ink.fillStyle = colour;
  ink.fillRect(0, 0, 1, 1);
  const own = ink.getImageData(0, 0, 1, 1).data;
  for (let i = from; i < to; i += 1) bytes[i] = own[(i - from) % 3]!;
  let sum = -1;
  for (const byte of bytes.subarray(from - 4, to)) { sum ^= byte; for (let i = 0; i < 8; i += 1) sum = sum >>> 1 ^ (sum & 1 && 0xedb88320); }
  view.setUint32(to, ~sum);
  return `url("data:image/png;base64,${btoa(String.fromCharCode(...bytes))}")`;
}

/** Draws the page in the colours of the theme `id`, which somebody chose for `side`. One made for the other side alone stays as it is. */
export function draw(side: "dark" | "light", id: string): void {
  const row = (saved("ovis:custom-theme-rows") as Record<string, Row> | null)?.[side], { dataset, style } = document.documentElement;
  if (row?.id !== `custom:${id}` || (row.mode !== "dark" && row.mode !== "light") || !CSS.supports("color", "color-mix(in srgb, #000 50%, #fff)")) return;
  const { vars = {}, terminal = {} } = row, { bg = "" } = vars;
  if (!NAMES.every((name) => SAFE.test(vars[name] ?? "")) || !terminal["background"] || !terminal["foreground"] || !Object.values(terminal).every((color) => COLOR.test(color))) return;
  for (const name of [...NAMES, "bubble-bg"]) if (SAFE.test(vars[name] ?? "")) style.setProperty(`--own-${name}`, vars[name]!.replace("var(--border)", "var(--own-border)")); else style.removeProperty(`--own-${name}`);
  // worked out here, for a browser's own bars take no mixture
  if (/^#[\da-f]{6}$/i.test(bg)) style.setProperty("--own-chrome", bg.replace(/[\da-f]{2}/gi, (part) => Math.round(parseInt(part, 16) * .82).toString(16).padStart(2, "0"))); else style.removeProperty("--own-chrome");
  style.setProperty("--own-ring", picture("--ring", vars["notice"]!));
  style.setProperty("--own-breath", picture("--breath", vars["status-working"]!));
  brought.terminal = terminal;
  Object.assign(dataset, { theme: row.mode, palette: `own-${side}` });
}
