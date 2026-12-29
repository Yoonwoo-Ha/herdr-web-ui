import { expect, it } from "bun:test";
import { HERDR_PREFIX_ACTIONS, type HerdrKeys, type HerdrPrefixAction } from "./herdr-binding.ts";
import { isChord, mapOf } from "./herdr-chords.ts";

/** What a PC tells: the usual keys that are asked for here, and those that its config.toml has in their place. */
const USUAL: Partial<HerdrKeys["bindings"]> = { help: ["prefix+?"], new_tab: ["prefix+c"], rename_tab: ["prefix+shift+t"], switch_tab: ["prefix+1..9"], split_vertical: ["prefix+v"], zoom: ["prefix+z"] };
const told = (own: Partial<HerdrKeys["bindings"]> = {}, prefixes = ["ctrl+b"]): HerdrKeys => ({ prefix: prefixes[0]!, prefixes, bindings: Object.fromEntries(HERDR_PREFIX_ACTIONS.map((action) => [action, own[action] ?? USUAL[action] ?? []])) as Record<HerdrPrefixAction, string[]> });

const key = (key: string, code: string, held: object = {}): KeyboardEvent => ({ key, code, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...held }) as KeyboardEvent;
const acts = (event: KeyboardEvent): (string | number | null)[] => mapOf(told())!.bindings.filter(({ chord }) => isChord(chord, event)).flatMap(({ action, index }) => [action, index]);

it("knows a letter and a digit by their place where the keyboard types Hangul or a sign there, and a sign by what is typed", () => {
  expect(acts(key("ㅊ", "KeyC"))).toEqual(["new_tab", null]);
  expect(acts(key("ㅆ", "KeyT", { shiftKey: true }))).toEqual(["rename_tab", null]);
  expect(acts(key("&", "Digit1"))).toEqual(["switch_tab", 1]);
  expect(acts(key("?", "Slash", { shiftKey: true }))).toEqual(["help", null]);
  expect(acts(key("?", "KeyM", { shiftKey: true }))).toEqual(["help", null]);
  expect(acts(key("c", "KeyC", { ctrlKey: true }))).toEqual([]);
});

it("takes every prefix of the config, and a key of it only where it was moved to", () => {
  const { prefixes, bindings } = mapOf(told({ new_tab: ["prefix+t"], split_vertical: [] }, ["ctrl+a", "ctrl+space"]))!;
  expect([["a", "KeyA"], [" ", "Space"], ["b", "KeyB"]].map(([typed, code]) => prefixes.some((prefix) => isChord(prefix, key(typed!, code!, { ctrlKey: true }))))).toEqual([true, true, false]);
  expect(["new_tab", "split_vertical", "zoom"].map((action) => bindings.filter((one) => one.action === action).map(({ chord }) => chord.key))).toEqual([["t"], [], ["z"]]);
});
