import { chordsOf, HERDR_PREFIX_ACTIONS, type HerdrChord, type HerdrKeys, type HerdrPrefixAction } from "./herdr-binding.ts";
import { nameOf } from "./key-name.ts";

export interface KeyMap { readonly prefixes: readonly HerdrChord[]; readonly bindings: readonly { readonly action: HerdrPrefixAction; readonly chord: HerdrChord; readonly index: number | null }[] }
/** null where nothing can be pressed: no prefix that a browser hears of, or no key behind it. */
export function mapOf({ prefixes, bindings }: HerdrKeys): KeyMap | null {
  const before = prefixes.flatMap((text) => { const prefix = chordsOf(text); return prefix && !prefix.prefixed && !prefix.range ? prefix.chords : []; });
  const after = HERDR_PREFIX_ACTIONS.flatMap((action) => bindings[action].flatMap((text) => { const binding = chordsOf(text); return binding?.prefixed ? binding.chords.map((chord) => ({ action, chord, index: binding.range || (action === "switch_tab" && /^[1-9]$/.test(chord.key)) ? Number(chord.key) : null })) : []; }));
  return before.length > 0 && after.length > 0 ? { prefixes: before, bindings: after } : null;
}

/** A letter and a digit by their place where the keyboard types something else there, as Hangul; a sign by what is typed, wherever it lies. */
export function isChord(chord: HerdrChord, event: KeyboardEvent): boolean {
  const { key, ctrlKey, altKey, metaKey, shiftKey } = event;
  if (chord.hyper || ctrlKey !== chord.ctrl || altKey !== chord.alt || metaKey !== chord.meta) return false;
  if (/^[a-z0-9]$/.test(chord.key)) return shiftKey === chord.shift && nameOf(event) === chord.key;
  if (chord.key.length === 1 && chord.key !== " ") return key === chord.key && (!chord.shift || shiftKey);
  return key === chord.key && shiftKey === chord.shift;
}
