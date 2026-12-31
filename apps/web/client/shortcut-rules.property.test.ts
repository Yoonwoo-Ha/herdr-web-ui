import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Key } from "./keys.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { window: globalThis.window ?? globalThis, matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
const { all, notifySettings } = await import("./settings.ts"), { KEYS, usualOf, withChord } = await import("./keys.ts"), { HOLD, isHold } = await import("./hold-key.ts"), { ROWS } = await import("./shortcut-rules.ts");

/** All that a key does in these screens, wherever that is taken: in a chat one holds the message. */
const TAKEN: readonly (Key | "hold")[] = [...Object.keys(KEYS) as Key[], "hold"];
const nameOf = (key: Key | "hold"): string | null => key === "hold" ? HOLD.name : KEYS[key][1];
const usual = (key: Key | "hold"): string | null => key === "hold" ? HOLD.chord : usualOf(key);
const isTaken = (key: Key | "hold"): boolean => key === "hold" ? isHold({ key: "Enter", altKey: true, shiftKey: false, ctrlKey: false, metaKey: false }) : withChord(usual(key) ?? "") === key;

test("Every key that these screens take has a row in the settings, and whatever is turned off there is taken no more, while each other one still is (#4793)", () => {
  expect([...ROWS].sort()).toEqual([...TAKEN].sort());
  fc.assert(fc.property(fc.shuffledSubarray(TAKEN.filter((key) => nameOf(key) !== null)), (off) => {
    all["shortcutOverrides"] = Object.fromEntries(off.map((key) => [nameOf(key)!, null]));
    notifySettings();
    expect(TAKEN.filter(isTaken)).toEqual(TAKEN.filter((key) => usual(key) !== null && !off.includes(key)));
  }), { examples: [[["hold"]], [[]]] });
});

test("A message is held with Alt and Enter alone, with nothing else held beside them (#4793)", () => {
  all["shortcutOverrides"] = {};
  fc.assert(fc.property(fc.constantFrom("Enter", " ", "e", "Escape", "Process"), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), (key, altKey, shiftKey, ctrlKey, metaKey) => {
    expect(isHold({ key, altKey, shiftKey, ctrlKey, metaKey })).toBe(key === "Enter" && altKey && !shiftKey && !ctrlKey && !metaKey);
  }));
});
