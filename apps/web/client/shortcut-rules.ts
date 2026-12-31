import type { Key } from "./keys.ts";

/**
 * Which keys somebody may give to an action. Both clients keep them in one place, and today's Ovis drops a key that it
 * does not allow, so these are its rules (shortcutRecorder.test.ts of the old client holds the two together).
 */
const SIGNS = Array.from("abcdefghijklmnopqrstuvwxyz0123456789,"), MOVES = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown"];
const KEYS: ReadonlySet<string> = new Set([...SIGNS, ...Array.from("-=[];'\\./`§"), ...MOVES, "Home", "End"]);
/** What the list offers, each with Ctrl or ⌘ and Shift. The other signs are known by their place on the keyboard, so there they would name another key on most. */
export const LISTED: readonly string[] = [...SIGNS, ...MOVES];

/** The rows of the settings, in the order of today's, and then what only these screens do. */
export const ROWS: readonly (Key | "hold")[] = ["search", "find", "face", "write", "quote", "up", "down", "list", "begin", "newTab", "renameTab", "splitRight", "splitDown", "zoom", "closePane", "closeTab", "reopen", "paneBefore", "paneAfter", "tabBefore", "tabAfter", "workspaceBefore", "workspaceAfter", "agentBefore", "agentAfter", "settings", "hold", "waiting", "mine"];

/** Whether a browser or the system usually keeps this key for itself, pressed with Ctrl or ⌘ and Shift. */
const isKept = (key: string, mac: boolean): boolean => (mac ? /^(?:[ntbpw345q[\]])$/ : /^(?:[ntbpwcijo]|Page(?:Up|Down))$/).test(key);

/** Who else uses a key that somebody chose: programs in a terminal, which do not get it any more, or the browser, which may take it first. `value` is as it is kept: `k`, or `ctrl+alt+k`. */
export function riskOf(value: string, mac: boolean): "terminal" | "browser" | null {
  const held = value.split("+"), key = held.pop()!;
  if (held.length === 0) return isKept(key, mac) ? "browser" : null;
  if (!held.includes("meta")) return "terminal";
  return mac && (/^(?:[0-9defgjloprsuy=\-[\]]|Arrow(?:Left|Right))$/.test(key) || (held.includes("alt") && /^[ciu]$/.test(key))) ? "browser" : null;
}

/** What is kept of the key that was pressed, or why it cannot be one: nothing is held with it that makes it more than a letter, there is no such key, or a browser, the system or the editing of text has it. */
export function keptAs(held: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">, key: string, mac: boolean): { value: string } | { problem: "chord" | "key" | "reserved" } {
  const { ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta } = held, app = !alt && (mac ? meta && !ctrl : ctrl && !meta);
  if (!ctrl && !alt && !meta) return { problem: "chord" };
  if (!KEYS.has(key)) return { problem: "key" };
  if (app && shift) return isKept(key, mac) ? { problem: "reserved" } : { value: key };
  if (meta && !mac) return { problem: "chord" };
  if (app && (mac ? /^[acvxzntwqhm`]$/ : /^[acvxzntw]$/).test(key)) return { problem: "reserved" };
  if (ctrl && !meta && (mac && key.startsWith("Arrow") || !alt && key.startsWith("Page"))) return { problem: "reserved" };
  return { value: [ctrl && "ctrl", alt && "alt", shift && "shift", meta && "meta", key].filter(Boolean).join("+") };
}
