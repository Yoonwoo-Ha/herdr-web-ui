import { describe, expect, it } from "bun:test";
import { encodeChord, encodeKey, type KeyboardModes } from "./key-encoding.ts";

const LEGACY: KeyboardModes = { applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 0 };
const CURSOR: KeyboardModes = { ...LEGACY, applicationCursor: true };
const KITTY: KeyboardModes = { ...LEGACY, kittyFlags: 1 };
/** Codex's flags: disambiguate, event types and alternate keys */
const CODEX: KeyboardModes = { ...LEGACY, kittyFlags: 7 };
const OTHER_KEYS: KeyboardModes = { ...LEGACY, modifyOtherKeys: 2 };

const table = (modes: KeyboardModes, cases: Record<string, string | null>) => {
  for (const [name, bytes] of Object.entries(cases)) expect({ name, bytes: encodeKey(name, modes) }).toEqual({ name, bytes });
};

describe("encodeKey", () => {
  it("types the browser's and herdr's key names as xterm sends them in legacy mode", () => {
    table(LEGACY, {
      esc: "\x1b", Escape: "\x1b", "ctrl+c": "\x03", "C-c": "\x03", "ctrl+alt+c": "\x1b\x03", "alt+x": "\x1bx", "shift+a": "A",
      "alt+shift+a": "\x1bA", "ctrl+[": "\x1b", "ctrl+space": "\x00", "alt+|": "\x1b|", x: "x", X: "X", "한": "한", plus: "+",
      enter: "\r", "alt+enter": "\x1b\r", tab: "\t", "shift+tab": "\x1b[Z", backspace: "\x7f", "ctrl+backspace": "\x08", space: " ",
      up: "\x1b[A", Down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F", "ctrl+up": "\x1b[1;5A", "shift+end": "\x1b[1;2F",
      insert: "\x1b[2~", delete: "\x1b[3~", pageup: "\x1b[5~", pagedown: "\x1b[6~", "shift+delete": "\x1b[3;2~",
      f1: "\x1bOP", f3: "\x1bOR", "ctrl+f3": "\x1b[1;5R", f5: "\x1b[15~", f12: "\x1b[24~", "alt+f12": "\x1b[24;3~",
    });
  });

  it("types cursor keys in the application form while the program has DECCKM on, a chord in its CSI form", () => {
    table(CURSOR, { up: "\x1bOA", left: "\x1bOD", home: "\x1bOH", end: "\x1bOF", "ctrl+up": "\x1b[1;5A", esc: "\x1b", "ctrl+c": "\x03" });
  });

  it("types Esc and every ctrl or alt chord as kitty's CSI u once the program asked to disambiguate", () => {
    table(KITTY, {
      esc: "\x1b[27u", "alt+esc": "\x1b[27;3u", "ctrl+c": "\x1b[99;5u", "C-c": "\x1b[99;5u", "alt+x": "\x1b[120;3u", "ctrl+alt+c": "\x1b[99;7u",
      "ctrl+shift+a": "\x1b[97;6u", "alt+|": "\x1b[124;3u", "shift+a": "A", x: "x",
      enter: "\r", "ctrl+enter": "\x1b[13;5u", tab: "\t", "shift+tab": "\x1b[9;2u", backspace: "\x7f", space: " ", "ctrl+space": "\x1b[32;5u",
      up: "\x1b[A", "ctrl+up": "\x1b[1;5A", "ctrl+f3": "\x1b[13;5~", "shift+f1": "\x1b[1;2P", pageup: "\x1b[5~",
      // kitty sends an unmodified F1-F4 as CSI, not SS3: left to hc rather than guessed
      f1: null, f2: null, f3: null, f4: null,
    });
    table({ ...KITTY, applicationCursor: true }, { up: "\x1bOA" });
  });

  it("adds the shifted key a chord with shift reports when the program asked for alternate keys", () => {
    table(CODEX, { "ctrl+c": "\x1b[99;5u", "ctrl+shift+a": "\x1b[97:65;6u", "ctrl+shift+/": null, esc: "\x1b[27u", f1: null, f4: null });
  });

  it("leaves to hc what it cannot type the way the program reads it", () => {
    // every key as an escape code, or modifyOtherKeys on a chord: hc's terminal.keys encodes those
    table({ ...LEGACY, kittyFlags: 9 }, { esc: null, x: null, up: null });
    table(OTHER_KEYS, { "ctrl+c": null, "alt+x": null, "shift+a": null, esc: "\x1b", up: "\x1b[A", "ctrl+up": "\x1b[1;5A", x: "x" });
    // no bytes every terminal agrees on, or no such key
    table(LEGACY, { "ctrl+shift+a": null, "ctrl+é": null, "shift+1": null, f13: null, "super+a": null, nonsense: null, "": null, "ctrl+": null, "\n": null, "\x7f": null });
  });
});

describe("encodeChord", () => {
  // hc 0.1.23's own bytes for each, read by a program that asked for the mode
  it("gives a chord Ovis presses by itself hc's bytes, or leaves it to hc", () => {
    const chords = (modes: KeyboardModes, cases: Record<string, string | null>) => {
      expect(Object.fromEntries(Object.keys(cases).map((name) => [name, encodeChord(name, modes)]))).toEqual(cases);
    };
    const kitty = { "alt+enter": "\x1b[13;3u", "ctrl+enter": "\x1b[13;5u", "shift+enter": "\x1b[13;2u", "ctrl+q": "\x1b[113;5u", "ctrl+x": "\x1b[120;5u", "ctrl+alt+m": "\x1b[109;7u",
      // hc writes these two otherwise: `CSI 113;2u` and `CSI 113;6u`
      "shift+q": null, "shift+tab": "\x1b[9;2u" };
    chords(KITTY, { ...kitty, "ctrl+shift+q": "\x1b[113;6u" });
    chords(CODEX, { ...kitty, "ctrl+shift+q": null });
    chords(LEGACY, { "alt+enter": "\x1b\r", "alt+q": "\x1bq", "ctrl+q": "\x11", "ctrl+x": "\x18",
      // `CSI 27;5;13~` and the like at hc: as legacy codes they are Enter, Tab and Esc alone, or another chord
      "ctrl+enter": null, "shift+enter": null, "ctrl+alt+enter": null, "ctrl+tab": null, "ctrl+alt+m": null, "alt+shift+q": null, "alt+f3": null, "shift+tab": "\x1b[Z" });
    chords(OTHER_KEYS, { "alt+enter": null, "ctrl+q": null, "ctrl+enter": null, "shift+tab": null });
    // a card's keys, and those of Codex's queue
    const chorded = { "alt+up": "\x1b[1;3A", "alt+down": "\x1b[1;3B", "ctrl+alt+up": "\x1b[1;7A" };
    const arrows = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", ...chorded };
    const pressed = { up: "\x1b[1;1:1A", down: "\x1b[1;1:1B", right: "\x1b[1;1:1C", left: "\x1b[1;1:1D", "alt+up": "\x1b[1;3:1A", "alt+down": "\x1b[1;3:1B", "ctrl+alt+up": "\x1b[1;7:1A" };
    chords(LEGACY, { ...arrows, esc: "\x1b", Escape: "\x1b", home: null, f5: null, "ctrl+[": null });
    chords(OTHER_KEYS, { ...arrows, esc: "\x1b" });
    chords(CURSOR, { up: "\x1bOA", down: "\x1bOB", right: "\x1bOC", left: "\x1bOD", ...chorded, esc: "\x1b" });
    chords(KITTY, { ...arrows, esc: "\x1b[27u", "alt+esc": "\x1b[27;3u" });
    chords({ ...KITTY, applicationCursor: true }, { ...arrows, esc: "\x1b[27u" });
    for (const applicationCursor of [false, true]) chords({ ...CODEX, applicationCursor }, { ...pressed, esc: "\x1b[27u" });
    for (const modes of [LEGACY, OTHER_KEYS, CURSOR, KITTY, CODEX]) chords(modes, { space: " " });
    // kitty's flags without its first one: hc writes kitty's codes there, encodeKey the old ones
    for (const kittyFlags of [2, 4, 6]) chords({ ...LEGACY, kittyFlags }, { up: null, "alt+up": null, esc: null, "shift+tab": null, "alt+m": null, "ctrl+q": null });
  });
});
