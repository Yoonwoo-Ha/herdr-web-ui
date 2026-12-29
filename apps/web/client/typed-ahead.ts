import { composes, MAC } from "./keys.ts";
import { dropKeys, takeKeys, type Taken, takesOver } from "./keys-ahead.ts";
import { touch } from "./settings.ts";
import { screenAt } from "./way.ts";

/** A Hangul syllable may go on for as long as nobody pauses: Safari does not say while one is written, and elsewhere the last one of a word stays open until another key. */
const PAUSE_MS = 1_000, SYLLABLE = /[\u3131-\u318e\uac00-\ud7a3]$/;

/** `as`: a name for what was asked for, another one with each press. `leads`: the pane it is for, by its address at its PC, once that is known, and `to` the screen that shows it. */
interface Ahead extends Taken { as: string; leads?: string; to?: string; put: number; /** Somebody went on elsewhere: what was typed still goes where it was meant for, but not the keyboard. */ left: boolean; give?: () => void }
let ahead: Ahead | undefined;

function end(): void { const own = ahead; ahead = undefined; own?.over.abort(); own?.field.remove(); }

/** What a shell gets for the keys that are no text, as long as no program has asked for something else. */
const KEYS: Readonly<Record<string, string>> = { Backspace: "\x7f", Tab: "\t", Enter: "\r", Escape: "\x1b", Delete: "\x1b[3~" };
const MOVES: Readonly<Record<string, string>> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };

/** The key as the shell gets it. undefined: it is text, which is left to the field with what composes it, or one for the browser. */
function bytesOf({ key, keyCode, ctrlKey, altKey, shiftKey, metaKey }: KeyboardEvent): string | undefined {
  const sign = key.length === 1, held = 1 + Number(shiftKey) + 2 * Number(altKey) + 4 * Number(ctrlKey), move = MOVES[key];
  // a sign of the third level, what pastes, and what the browser has with Shift
  if (metaKey || (sign && (ctrlKey === altKey || (altKey && MAC) || (ctrlKey && (shiftKey || keyCode === 86))))) return undefined;
  if (move) return held === 1 ? `\x1b[${move}` : `\x1b[1;${held}${move}`;
  if (key === "Tab" && shiftKey) return "\x1b[Z";
  // a word, as the terminal itself does it
  if (key === "Backspace" && ctrlKey && !altKey) return "\x17";
  // a keyboard that writes another script has the letter of the key
  const letter = key > "~" ? String.fromCharCode(keyCode).toLowerCase() : key;
  const bytes = !sign ? KEYS[key] : !ctrlKey ? letter : /[@-_a-z ]/.test(letter) ? String.fromCharCode(letter.charCodeAt(0) & 31) : undefined;
  return bytes && altKey ? `\x1b${bytes}` : bytes;
}

/**
 * Takes the keyboard while a terminal is made that somebody asked for, `as` that. What they type went into the
 * one they looked at or to the button, which a space or Enter pressed once more. The field is out of sight, and what
 * is typed there is mended by the shell itself. `given`: it has the keyboard already.
 */
export function typeAhead(as: string, given?: Taken): void {
  end();
  const taken = given ?? takeKeys(), { field } = taken;
  const own: Ahead = ahead = Object.assign(taken, { as, put: performance.now(), left: document.activeElement !== field });
  // where the keys end that are no text. Safari deletes within a syllable first and tells of the key afterwards, or the other way round
  let keysEnd = field.value.search(/[^\t\n]*$/), pressed = false, deleted = false;
  field.addEventListener("keydown", (event) => {
    const late = deleted && event.key === "Backspace";
    deleted = false;
    if (composes(event)) { pressed = true; return; }
    if (late) return event.preventDefault();
    const keys = bytesOf(event);
    pressed = keys === "\x7f" && field.value.length > keysEnd;
    if (keys === undefined || pressed) return;
    event.preventDefault();
    field.setRangeText(keys, field.selectionStart, field.selectionEnd, "end");
    keysEnd = field.value.length;
  });
  field.addEventListener("keyup", () => { pressed = false; });
  // of a second space soon after the first a Mac makes a full stop and a space, in the place of the first: the shell gets the two that were pressed
  field.addEventListener("beforeinput", (event) => {
    const { value, selectionStart, selectionEnd } = field;
    if (!MAC || touch || event.data !== ". " || !/^\s$/.test(value.slice(selectionStart, selectionEnd))) return;
    event.preventDefault();
    field.setRangeText(" ", selectionEnd, selectionEnd, "end");
  });
  field.addEventListener("input", (event) => { own.put = performance.now(); deleted = !pressed && (event as InputEvent).inputType === "deleteContentBackward"; pressed = false; });
  field.addEventListener("blur", () => {
    if (ahead !== own || !document.hasFocus()) return;
    if (own.closes()) return;
    if (own.leads === undefined) return end();
    own.left = true;
    own.give?.();
  });
}

/** No terminal comes of what was asked for `as` this, or not to where somebody is now. What was typed goes nowhere, and who has typed nothing has the keyboard where it was. */
export function letGo(as: string): void {
  if (ahead?.as !== as || ahead.leads !== undefined) return;
  const own = ahead;
  ahead = undefined;
  dropKeys(own, own.before);
}

/** `pane` is the one that was asked for `as` this, shown at the screen `to`. Whether it may have the keyboard: somebody may type elsewhere by now. */
export function leadTo(pane: string, as: string, to: string): boolean {
  if (ahead?.as === as) Object.assign(ahead, { leads: pane, to });
  return ahead !== undefined || !document.activeElement?.matches("input, textarea, [contenteditable]");
}
export const typesAhead = (pane: string): boolean => ahead?.leads === pane;

/** Its terminal is not drawn any more: it may have ended before anybody could type in it. */
export function leave(pane: string): void { if (typesAhead(pane) && ahead?.to !== screenAt(location.href)) end(); }

/** Gives what was typed to the terminal, and the keyboard with it unless somebody has left with that, once that is `ready` and no word is in the middle of being written: it would come apart. Until then it can be called off. */
export function handOver(ready: () => boolean, take: (typed: string, keyboard: boolean) => void): () => void {
  const own = ahead!, { field } = own;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const give = (): void => {
    if (ahead !== own) return;
    if (!ready() || !own.left && (SYLLABLE.test(field.value) ? performance.now() - own.put < PAUSE_MS : own.composes)) { timer = setTimeout(give, 50); return; }
    ahead = undefined;
    own.over.abort();
    take(field.value, !own.left);
    field.remove();
  };
  // the keyboard is on its way elsewhere at that moment
  own.give = () => { clearTimeout(timer); timer = setTimeout(give); };
  give();
  return () => clearTimeout(timer);
}

takesOver({ typeAhead, letGo, leadTo, leave, taking: () => ahead?.as });
