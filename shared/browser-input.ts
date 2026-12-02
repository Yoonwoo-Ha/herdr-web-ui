/**
 * A person driving an agent's tab of the browser a PC's server runs (server/browser-host/control.ts): what a device
 * sends on its `/ws` socket while it holds the tab. Never CDP: the server makes the few Input commands these stand for.
 *
 * A pointer's `x` and `y` are fractions (0 to 1) of the picture the device shows, which the server takes of the tab's
 * viewport as it is then; a wheel's deltas are CSS pixels. A composition is made on the device, whose own input method knows the language: `compose`
 * shows the text being composed, `insert` commits it (or pasted text, at most MAX_INSERT_BYTES of UTF-8).
 */

/** Alt 1, Control 2, Meta 4, Shift 8: CDP's own bits */
export type BrowserModifiers = number;

export type BrowserInput =
  | { kind: "mouse"; type: "pressed" | "released" | "moved"; x: number; y: number; button: "left" | "middle" | "right" | "none"; clicks: number; modifiers: BrowserModifiers }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number; modifiers: BrowserModifiers }
  | { kind: "key"; type: "down" | "up"; key: string; code: string; text: string; modifiers: BrowserModifiers }
  | { kind: "compose"; text: string; start: number; end: number }
  | { kind: "insert"; text: string }
  /** the tab's selected text, answered with `browser-copied` */
  | { kind: "copy" };

export const MAX_INSERT_BYTES = 1024 * 1024;
/** the files a person gives one file chooser of a held tab's page, in all (server/browser-host/upload.ts) */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
/** a chunk of such a file the device sends, small enough for the relay and the server's own body limit */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_KEY = 64;
const MAX_WHEEL = 10_000;

const finite = (value: unknown, limit: number): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
const fraction = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1;
const short = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_KEY;
const modifiers = (value: unknown): value is BrowserModifiers => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 15;
const oneOf = <T extends string>(value: unknown, choices: readonly T[]): value is T => choices.includes(value as T);

/** one device's input as it came off the wire, or null for anything else */
export function parseBrowserInput(value: unknown): BrowserInput | null {
  if (typeof value !== "object" || value === null) return null;
  const input = value as Record<string, unknown>;
  switch (input["kind"]) {
    case "mouse": {
      const { type, x, y, button, clicks } = input;
      if (!oneOf(type, ["pressed", "released", "moved"] as const) || !fraction(x) || !fraction(y)) return null;
      if (!oneOf(button, ["left", "middle", "right", "none"] as const) || !Number.isInteger(clicks) || (clicks as number) < 0 || (clicks as number) > 3 || !modifiers(input["modifiers"])) return null;
      return { kind: "mouse", type, x, y, button, clicks: clicks as number, modifiers: input["modifiers"] };
    }
    case "wheel": {
      const { x, y, dx, dy } = input;
      if (!fraction(x) || !fraction(y) || !finite(dx, MAX_WHEEL) || !finite(dy, MAX_WHEEL) || !modifiers(input["modifiers"])) return null;
      return { kind: "wheel", x, y, dx, dy, modifiers: input["modifiers"] };
    }
    case "key": {
      const { type, key, code, text } = input;
      if (!oneOf(type, ["down", "up"] as const) || !short(key) || key === "" || !short(code) || !short(text) || !modifiers(input["modifiers"])) return null;
      return { kind: "key", type, key, code, text, modifiers: input["modifiers"] };
    }
    case "compose": {
      const { text, start, end } = input;
      if (typeof text !== "string" || text.length > MAX_KEY * 16 || !Number.isInteger(start) || !Number.isInteger(end)) return null;
      if ((start as number) < 0 || (end as number) < (start as number) || (end as number) > text.length) return null;
      return { kind: "compose", text, start: start as number, end: end as number };
    }
    case "insert": {
      const { text } = input;
      if (typeof text !== "string" || text === "" || new TextEncoder().encode(text).length > MAX_INSERT_BYTES) return null;
      return { kind: "insert", text };
    }
    case "copy":
      return { kind: "copy" };
    default:
      return null;
  }
}
