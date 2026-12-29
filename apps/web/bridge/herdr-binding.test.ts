import { expect, it } from "bun:test";
import { bindingChords, HERDR_PREFIX_ACTIONS as OURS, parseHerdrBinding, resolveHerdrKeys } from "../../../packages/protocol/herdr-keys.ts";
import { chordsOf, HERDR_PREFIX_ACTIONS } from "../client/herdr-binding.ts";
import { mapOf } from "../client/herdr-chords.ts";

const parsed = (text: string) => { const one = parseHerdrBinding(text); return one && { prefixed: one.prefixed, range: one.range, chords: bindingChords(one, "switch_tab").map(({ chord }) => chord) }; };

it("reads each binding of herdr as the PC does that resolves them, and knows the same actions", () => {
  expect([...HERDR_PREFIX_ACTIONS]).toEqual([...OURS]);
  const usual = resolveHerdrKeys(undefined), names = ["space", "enter", "return", "esc", "escape", "tab", "backspace", "bs", "left", "right", "up", "down", "minus", "comma", "period", "slash", "backslash", "quote", "double_quote", "double-quote",
    "semicolon", "colon", "percent", "ampersand", "backtick", "plus", "a", "A", "T", "7", "+", "-", "|", "?", "한", "1..9", "f1", "F12", "f255", "f256", "f1234", "nothing", "constructor", "toString", "", " ", "a+b", "1..9+a", "a+1..9", "1..9+1..9", "++", "+a", "a+", "+++"];
  const held = ["", "ctrl+", "control+", "shift+", "alt+", "option+", "meta+", "cmd+", "command+", "super+", "hyper+", "ctrl+shift+", "Ctrl + Alt+", "ctrl+ctrl+", "constructor+", "+", "ctrl++"];
  const all = [...usual.prefixes, ...Object.values(usual.bindings).flat(), ...["", "prefix+", " prefix+ ", "prefix"].flatMap((before) => held.flatMap((mods) => names.flatMap((name) => [`${before}${mods}${name}`, `${before}${name}${mods && "+"}${mods.slice(0, -1)}`])))];
  expect(all.length).toBeGreaterThan(5_000);
  expect(all.filter((text) => JSON.stringify(ordered(chordsOf(text))) !== JSON.stringify(ordered(parsed(text)))).slice(0, 12)).toEqual([]);
  // and which tab each of them leads to, also where a PC would not have told it
  for (const action of ["switch_tab", "zoom"] as const) {
    const ours = (text: string) => mapOf({ prefix: "ctrl+b", prefixes: ["ctrl+b"], bindings: { ...usual.bindings, ...Object.fromEntries(OURS.map((one) => [one, []])), [action]: [text] } })?.bindings.map(({ chord, index }) => [chord.key, index]) ?? [];
    const theirs = (text: string) => { const one = parseHerdrBinding(text); return one?.prefixed ? bindingChords(one, action).map(({ chord, index }) => [chord.key, index]) : []; };
    expect(all.filter((text) => JSON.stringify(ours(text)) !== JSON.stringify(theirs(text))).slice(0, 12), action).toEqual([]);
  }
});

/** Whatever the order of its fields. */
function ordered(one: ReturnType<typeof chordsOf>): unknown {
  return one && [one.prefixed, one.range, one.chords.map(({ ctrl, alt, shift, meta, hyper, key }) => [ctrl, alt, shift, meta, hyper, key])];
}
