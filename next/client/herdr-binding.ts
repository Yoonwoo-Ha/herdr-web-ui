/** What herdr binds behind its prefix and this page can do, as a PC tells it (`/api/herdr-ui`, resolved there), and how such a binding is read. */
export const HERDR_PREFIX_ACTIONS = [
  "help", "settings", "workspace_picker", "goto", "new_workspace", "previous_workspace", "next_workspace",
  "new_tab", "rename_tab", "previous_tab", "next_tab", "switch_tab", "split_vertical", "split_horizontal", "zoom", "toggle_sidebar",
] as const;
export type HerdrPrefixAction = (typeof HERDR_PREFIX_ACTIONS)[number];
export interface HerdrKeys { prefix: string; prefixes: string[]; bindings: Record<HerdrPrefixAction, string[]> }

interface Held { readonly ctrl: boolean; readonly alt: boolean; readonly shift: boolean; readonly meta: boolean; /** No browser tells of it: with it no key fits. */ readonly hyper: boolean }
/** `key`: a small letter, a digit, a sign, or the name that a browser has for it. */
export interface HerdrChord extends Held { readonly key: string }

const HOLDS: Readonly<Record<string, keyof Held>> = { ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt", meta: "alt", cmd: "meta", command: "meta", super: "meta", hyper: "hyper" };
const NAMED: Readonly<Record<string, string>> = {
  space: " ", enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", backspace: "Backspace", bs: "Backspace", left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown",
  minus: "-", comma: ",", period: ".", slash: "/", backslash: "\\", quote: "'", double_quote: "\"", "double-quote": "\"", semicolon: ";", colon: ":", percent: "%", ampersand: "&", backtick: "`", plus: "+",
};

/** The keys of one binding, nine for `1..9`; null where herdr would not take it. A PC tells only those that it does take. */
export function chordsOf(text: string): { prefixed: boolean; range: boolean; chords: HerdrChord[] } | null {
  const prefixed = text.trim().startsWith("prefix+"), body = text.trim().slice(prefixed ? 7 : 0).trim(), held = { ctrl: false, alt: false, shift: false, meta: false, hyper: false };
  // a plus is the key behind the last one that parts them
  const plus = body === "+" || body.endsWith("++"), parts = body === "+" ? [] : (plus ? body.slice(0, -2) : body).split("+").map((part) => part.trim());
  let key = plus ? "+" : "";
  for (const part of parts) {
    const holds = Object.hasOwn(HOLDS, part.toLowerCase()) ? HOLDS[part.toLowerCase()] : undefined;
    if (holds) held[holds] = true; else if (part === "" || key) return null; else key = part;
  }
  if (key === "1..9") return { prefixed, range: true, chords: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => ({ ...held, key: String(digit) })) };
  if (/^[A-Z]$/.test(key)) [held.shift, key] = [true, key.toLowerCase()];
  else if (Object.hasOwn(NAMED, key.toLowerCase())) key = NAMED[key.toLowerCase()]!;
  else if (/^f\d{1,3}$/i.test(key) && Number(key.slice(1)) <= 255) key = `F${Number(key.slice(1))}`;
  else if (!/^.$/su.test(key)) return null;
  return { prefixed, range: false, chords: [{ ...held, key }] };
}
