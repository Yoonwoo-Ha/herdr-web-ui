/**
 * Copyright (c) 2016 The xterm.js authors. All rights reserved.
 * @license MIT
 * Adapted for Ovis.
 */

import { displayWidth } from "../../protocol/secret-prompt.ts";
import { C0 } from "./controls.ts";
import type { TerminalInputHost, TextAreaViewportBounds } from "./input.ts";
import type { InputPlatform } from "./platform.ts";

/** Hangul jamo and syllables: a key or an edit that a Korean input method composes. */
const HANGUL_KEY = /^[ᄀ-ᇿ㄰-㆏가-힯]$/;
const HANGUL_TEXT = /^[ᄀ-ᇿ㄰-㆏가-힯]+$/;
/** Shift, Ctrl, Alt, CapsLock and the Meta keys: holding one is no key of its own. */
const MODIFIER_KEYS = [16, 17, 18, 20, 91, 93];
/**
 * How long an open 229 key keeps its diff armed for an edit delivered in a later IPC turn. A lost
 * keyup must not keep it armed: dictation's hypotheses would then reach the PTY one by one.
 */
const DELAYED_229_MS = 1000;
/**
 * How long a send's held text stays drawn from the first frame drawn after that send, unless a drawn frame shows it first
 * (see EchoSend): an echo that never comes lets it go. Until a frame is drawn the pty has not answered, and the round
 * trip (a slow relay, a stalled page) is no sign that it never will.
 */
const ECHO_HOLD_MS = 400;
/**
 * The longest a send's held text stays drawn from that send, frames or none: past a slow relay's round trip, a program
 * that never echoes (raw mode, a secret read the screen does not tell) shows none of what it did not print for longer.
 */
const ECHO_CAP_MS = 2500;
/** A control character (Backspace, Enter, an arrow, a report) moves the pty's cursor where held text cannot follow. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

let segmenter: Intl.Segmenter | undefined;
/** Text as the screen holds it, a grapheme a cell (code points where the browser has no Intl.Segmenter, Safari 14). */
function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter !== 'function') return Array.from(text);
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

interface IPosition {
  start: number;
  end: number;
}

/**
 * Text the pty got and has yet to echo, from one send, let go at whichever comes first: ECHO_CAP_MS from that send (cap),
 * or ECHO_HOLD_MS from the first frame drawn after it (hold, set by that frame). Neither is set again: no later send or
 * frame moves the end of one, and none takes over another's.
 */
interface EchoSend {
  text: string;
  cap: ReturnType<typeof setTimeout>;
  hold: ReturnType<typeof setTimeout> | undefined;
}

/** What a commit drew before its send read it: the pty has none of it, so it has no cell of the pty's and no ends. */
interface EchoProvisional {
  text: string;
}

const textOf = (entries: readonly { readonly text: string }[]): string => entries.map((entry) => entry.text).join('');

/** One cell of committed/preedit text waiting for the PTY's echo. */
export interface HeldCell { readonly x: number; readonly text: string; readonly wide?: true }
export interface HeldPatch {
  readonly rows: ReadonlyMap<number, readonly HeldCell[]>;
  readonly cursor: { readonly x: number; readonly y: number } | null;
}
export const NO_HELD: HeldPatch = { rows: new Map(), cursor: null };

/** Text that is typed and not echoed yet, as cells by row, and where it leaves the cursor. */
export interface HeldCells extends HeldPatch {
  readonly cursor: { readonly x: number; readonly y: number };
}

/**
 * Encapsulates the logic for handling compositionstart, compositionupdate and compositionend
 * events, displaying the in-progress composition to the UI and forwarding the final composition
 * to the handler.
 */
export class CompositionHelper {
  /**
   * Whether input composition is currently happening, eg. via a mobile keyboard, speech input or
   * IME. This variable determines whether the compositionText should be displayed on the UI.
   */
  private _isComposing: boolean;
  public get isComposing(): boolean { return this._isComposing; }

  /**
   * The position within the input textarea's value of the current composition.
   */
  private _compositionPosition: IPosition;

  /** Finished compositions may overlap before their deferred sends run (#6089). */
  private readonly _pendingSends: (() => void)[] = [];
  private _sentUpTo = 0;
  private _generation = 0;
  /** macOS Safari can replace Hangul in the editor without any composition events. */
  private _replacementComposition = false;
  /** A replacement edit arrived with no keydown yet; Safari 26 sends that keydown after it. */
  private _editAwaitingKey = false;
  /** Text whose insertion ended a replacement after its keydown was held back (keydown 229). */
  private _commitInsert: string | undefined;
  /** The key now down went down while a composition was under way (keydown 229): see takeComposedKeyInsert. */
  private _keyInComposition = false;
  /** The preedit is dictation's hypothesis, replaced in place with no key of its own. */
  private _dictation = false;
  private _inputViewportBounds: TextAreaViewportBounds | undefined;
  /**
   * What the pty has yet to echo, drawn from the cell its cursor was on (x, y) until a drawn frame shows it there. A
   * committed syllable was otherwise on no layer for a round trip, and the next one was composed in its cell. `sent` is
   * what the pty got, in the order it got it: the only text with cells of the pty's, so a frame's echo, the start and the
   * ends look at it alone. `provisional` follows it: what commits drew before their sends read them, in commit order. A
   * commit's send takes its own provisional text away and adds what it sent to the end of `sent`, as the pty gets it.
   */
  private _echo: { x: number; y: number; sent: EchoSend[]; provisional: EchoProvisional[] } | undefined;
  /** The provisional text of the commit being sent now, which what it sends replaces (noteSent). */
  private _sending: EchoProvisional | undefined;

  /**
   * Data already sent due to keydown event.
   */
  private _dataAlreadySent: string;
  /**
   * The text before the caret that the composition in progress took over: an Android keyboard starts one on the
   * word it already let out (Samsung Keyboard re-checks each word on space, a suggestion tap replaces it). The pty
   * holds that text, so it is neither drawn nor sent again.
   */
  private _recomposed = '';
  /**
   * Text put in the textarea for a native copy (a right-click's selection, a mark on Linux): never sent, so nothing a
   * composition takes over and nothing to delete. It is selected there: what is typed next takes its place.
   */
  private _staged: string | undefined;
  /** Counts compositions: a deferred commit reads up to where the next one began. */
  private _compositions = 0;
  /** The textarea as the composition in progress found it. */
  private _startValue = '';
  /** Whether the composition in progress knows where it starts: Chrome selects its range before its first edit. */
  private _placed = true;
  /** What the composition in progress holds, as its last update named it. */
  private _preedit = '';
  /**
   * The text after the caret when the composition in progress began: the pty holds it after its cursor (an input method
   * put the caret between a pair it inserted, #5122), so the composition goes in before it and sends none of it.
   */
  private _tail = '';
  /** Where the edit under way puts its text (the selection at beforeinput). */
  private _editFrom: number | undefined;
  /**
   * The textarea's text as its last insertion left it, the range that insertion holds, and where the pty's cursor
   * is in it: after the inserted text, whatever caret the input method set. Only a caret moved inside that range, with no
   * edit of its own, is a move to send (see selectionchange).
   */
  private _edited: { value: string; from: number; to: number; caret: number } | undefined;

  /** The 229 fallback's deferred textarea diff, until it runs or a following key flushes it. */
  private _pendingTextareaChange: ((keepIfUnchanged?: boolean, lineBreak?: boolean) => boolean) | undefined;
  /**
   * iOS WebKit third-party keyboards and those of Android (Gboard, Samsung Keyboard) deliver keydown(229)
   * in an earlier IPC turn than its beforeinput/input/keyup, so setTimeout(0) can fire while the textarea
   * is still unchanged: often on iOS, for one or two letters in a hundred on Android.
   * Track open 229 keys so delayed edits still diff and forward once.
   */
  private readonly _editsComeLate: boolean;
  private _open229Keys = 0;
  private _last229KeyAt = 0;

  constructor(
    private readonly _textarea: HTMLTextAreaElement,
    private readonly _compositionView: HTMLElement,
    private readonly host: TerminalInputHost,
    private readonly platform: InputPlatform,
    private readonly send: (data: string, committed?: boolean) => void,
    private readonly stdinDisabled: () => boolean,
  ) {
    this._editsComeLate = platform.isAppleWebKit || platform.isAndroid;
    this._isComposing = false;
    this._compositionPosition = { start: 0, end: 0 };
    this._dataAlreadySent = '';
  }

  /** A reset/disposal must not forward an old pane's deferred input into its replacement. */
  public reset(): void {
    this._generation++;
    this._replacementComposition = false;
    this._dictation = false;
    this._editAwaitingKey = false;
    this._commitInsert = undefined;
    this._keyInComposition = false;
    this._pendingSends.length = 0;
    this._notePending();
    this._pendingTextareaChange = undefined;
    this._open229Keys = 0;
    this._isComposing = false;
    this._sentUpTo = 0;
    this._dataAlreadySent = '';
    this._recomposed = '';
    this._staged = undefined;
    this._placed = true;
    this._preedit = '';
    this._tail = '';
    this._editFrom = undefined;
    this._edited = undefined;
    this._compositionPosition = { start: 0, end: 0 };
    this._textarea.value = '';
    this._compositionView.textContent = '';
    this._compositionView.classList.remove('active');
    this._compositionView.style.display = 'none';
    this._preeditChanged();
    this._dropEcho();
  }

  public setInputViewport(bounds: TextAreaViewportBounds | undefined): void {
    this._inputViewportBounds = bounds;
    this.updateTextareaPosition();
    this.updateCompositionElements(true);
  }

  public updateTextareaPosition(): void {
    const position = this._inputCell();
    if (this._isComposing || !position) return;
    const cell = this.host.cell();
    const x = Math.min(position.x, this.host.cols() - 1);
    const cursor = this._cursorPosition(x, position.y, cell);
    const width = cell.width * this.host.cellWidth(x, position.y);
    const bounds = this._inputViewportBounds;
    this._textarea.style.left = cursor.left + 'px';
    this._textarea.style.top = cursor.top + 'px';
    this._textarea.style.width = Math.max(1, bounds ? Math.min(width, bounds.right - cursor.left) : width) + 'px';
    this._textarea.style.height = cell.height + 'px';
    this._textarea.style.lineHeight = cell.height + 'px';
  }

  private _cursorPosition(x: number, y: number, cell: { width: number; height: number }): { left: number; top: number; offscreen: boolean } {
    const cursorLeft = x * cell.width;
    const cursorTop = y * cell.height;
    const bounds = this._inputViewportBounds;
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) {
      return { left: cursorLeft, top: cursorTop, offscreen: false };
    }
    const offscreen = cursorLeft < bounds.left || cursorLeft + cell.width > bounds.right
      || cursorTop < bounds.top || cursorTop + cell.height > bounds.bottom;
    if (!offscreen) return { left: cursorLeft, top: cursorTop, offscreen: false };
    return {
      left: Math.min(Math.max(cursorLeft, bounds.left), Math.max(bounds.left, bounds.right - cell.width)),
      top: Math.min(Math.max(cursorTop, bounds.top), Math.max(bounds.top, bounds.bottom - cell.height)),
      offscreen: true
    };
  }

  /** Safari #432: beforeinput supplies the pre-edit range; keydown 229 arrives AFTER input. */
  public beforeinput(ev: InputEvent, keyDownSeen = false): void {
    if (ev.inputType === 'insertCompositionText' && this._isComposing && !this._placed) this._placeComposition();
    this._editFrom = this._textarea.selectionStart ?? undefined;
    this._expireOpen229Keys();
    if (!this._replacementComposition) this._editAwaitingKey = false;
    if (!this.platform.isAppleWebKit || ev.isComposing || this.host.screenReaderMode?.()
      || (this._isComposing && !this._replacementComposition)) return;
    if (this._replacementComposition) {
      if (ev.inputType === 'insertReplacementText' || ev.inputType === 'deleteContentBackward' || ev.inputType === 'deleteContentForward') return;
      const cheonjiinStroke = ev.inputType === 'insertText' && (ev.data === 'ㆍ' || ev.data === 'ᆢ');
      if (cheonjiinStroke && !this._dictation && this._editFrom === this._compositionPosition.end) return;
    }
    // keydown() held back this key while the syllable was pending, so Terminal will treat
    // its insertion as already handled by keydown. Mark it to be forwarded once.
    const commitInsert = this._replacementComposition && keyDownSeen && ev.inputType === 'insertText' ? ev.data ?? undefined : undefined;
    // Not finishReplacement(): this event precedes the edit a pending 229 diff waits for.
    this._finishReplacementComposition();
    this._commitInsert = commitInsert;
    // Of a second space soon after the first a Mac makes a full stop and a space. Safari tells of that as a change of the
    // first one, which stands there as U+00A0, before the key itself (229), which puts nothing in. A terminal gets the
    // space that was pressed.
    const { value, selectionStart, selectionEnd } = this._textarea;
    if (this.platform.isMac && !this.platform.isTouch && ev.inputType === 'insertReplacementText' && ev.data === '. ' && /^\s$/.test(value.slice(selectionStart, selectionEnd))) {
      ev.preventDefault();
      // the first space stays selected for it, and the next letter would take its place
      this._textarea.selectionStart = selectionEnd;
      this.send(' ');
      return;
    }
    // Only a Hangul preedit or a dictation hypothesis starts this path. Paste, emoji and browsers
    // emitting real composition events retain their existing input handling. iPadOS puts two
    // syllables back at once when a final consonant moves on (\ub9dd + \u314f: \ub9c8\uc544).
    // Dictation replaces its hypothesis in place (thi, this, this is): sending each one put
    // every provisional word in the pane, so the corrected text is sent once, at the commit.
    // A replacement of text before the caret (already sent) keeps its existing handling, and a
    // terminal that takes no input (view only) holds no phrase to send once input returns.
    const dictation = ev.inputType === 'insertReplacementText' && !!ev.data
      && !this._pendingTextareaChange
      && this._textarea.selectionStart === this._textarea.value.length
      && !this.stdinDisabled();
    if ((ev.inputType === 'insertText' && ev.data && HANGUL_TEXT.test(ev.data)) || dictation) {
      this._commitInsert = undefined;
      this.compositionstart();
      this._replacementComposition = true;
      this._dictation = dictation;
    }
  }

  /**
   * iPadOS Safari with a hardware keyboard and the iPhone's on-screen keyboard report each Hangul
   * jamo as a printable keydown (its own keyCode on an iPad, 0 on an iPhone, never 229) and then
   * compose in the editor with deleteContentBackward and insertText, never with composition
   * events. Sending the key on keydown cancels that edit, so every jamo reached the PTY on its own
   * (한 as ㅎㅏㄴ). Such a key is left to the editor: beforeinput takes its insertion as a
   * replacement preedit, which the next other key, paste or blur commits.
   */
  public passHangulKey(ev: KeyboardEvent): boolean {
    if (!this.platform.isAppleWebKit || ev.keyCode === 229 || ev.isComposing || ev.ctrlKey || ev.altKey || ev.metaKey
      || this.host.screenReaderMode?.() || (this._isComposing && !this._replacementComposition)
      || !HANGUL_KEY.test(ev.key)) return false;
    this._editAwaitingKey = false;
    this._commitInsert = undefined;
    return true;
  }

  /** Whether this insertion ended a replacement and still has to be forwarded (see beforeinput). */
  public takeCommitInsert(ev: InputEvent): boolean {
    if (this._commitInsert === undefined || ev.inputType !== 'insertText' || ev.data !== this._commitInsert) return false;
    this._commitInsert = undefined;
    return true;
  }

  /**
   * Firefox lets a key that ends a composition (a period typed on 녕) go down as keydown(229) while it is composed, and
   * puts the key's own character in a task after the commit's deferred send has read the textarea, with no keypress:
   * nothing else sends it. A commit still waiting to read the textarea sends it itself.
   */
  public takeComposedKeyInsert(ev: InputEvent): boolean {
    if (!this._keyInComposition || ev.inputType !== 'insertText' || !ev.data || ev.isComposing || this._isComposing) return false;
    this._keyInComposition = false;
    if (this._pendingSends.length > 0) return false;
    this._sentUpTo = Math.max(this._sentUpTo, this._textarea.selectionEnd ?? this._textarea.value.length);
    return true;
  }

  /** A commit that still waits to read the textarea sends what stands behind its syllable as well: text put in meanwhile goes with it. */
  public get commitsPending(): boolean { return this._pendingSends.length > 0; }

  /** The textarea now holds the terminal's selection for a native copy, which the pty never got. */
  public stageSelection(): void {
    this._staged = this._textarea.value;
    this._edited = undefined;
    // a key whose keyup has not come would send it as its own edit, at a paste or the next key
    this._pendingTextareaChange = undefined;
  }

  /** Keep Safari's provisional DOM edits, and one a 229 key's diff waits for, out of Terminal._inputEvent. */
  public input(ev: InputEvent, keyDownSeen = false): boolean {
    this._staged = undefined;
    const value = this._textarea.value;
    const data = ev.inputType.startsWith('insert') ? ev.data : null;
    const from = this._editFrom ?? (this._textarea.selectionEnd ?? value.length) - (data?.length ?? 0);
    this._editFrom = undefined;
    const to = from + (data?.length ?? 0);
    this._edited = data && value.substring(from, to) === data ? { value, from, to, caret: to } : undefined;
    if (!this._replacementComposition) {
      if (this._editsComeLate && this._pendingTextareaChange && !ev.isComposing) {
        const lineBreak = ev.inputType === 'insertLineBreak';
        if (this._pendingTextareaChange(this._open229Keys > 0, lineBreak)) {
          if (lineBreak) this._textarea.value = '';
          // The same key may edit again before its keyup (a deleted space, then ". "): diff that too.
          if (this._open229Keys > 0) this._handleAnyTextareaChanges();
          return true;
        }
      }
      return false;
    }
    const start = this._compositionPosition.start;
    const before = this._compositionView.textContent;
    this._compositionPosition.end = Math.max(start, this._textarea.selectionEnd ?? this._textarea.value.length);
    this._compositionView.textContent = this._textarea.value.substring(start, this._compositionPosition.end);
    this._preeditChanged();
    // An unchanged replacement is the input method committing the preedit, not an applied key:
    // Safari 27 then passes Backspace on (keyCode 8) to delete the last jamo, which must happen.
    // Dictation has no key of its own to wait for: a Backspace after it is the user's.
    if (!keyDownSeen && !this._dictation && this._compositionView.textContent !== before) this._editAwaitingKey = true;
    this.updateCompositionElements();
    if (this._compositionPosition.end === start) {
      // Backspace removed the entire preedit. Nothing has reached the PTY to delete.
      this._replacementComposition = false;
      this._dictation = false;
      this._isComposing = false;
      this._compositionView.classList.remove('active');
      this._compositionView.style.display = 'none';
      this._preeditChanged();
    }
    return true;
  }

  /**
   * An input method can move the caret with no key of its own: one that pairs symbols inserts （） and puts the caret
   * between them (WeType, Sogou; #5122). The pty's cursor stayed after the pair, so what followed went in after it.
   * Send the move as arrow keys, one per character the caret crossed. A move with no edit before it, over text
   * the pty never got (a copy's selection, iOS's held-Backspace space), or of a screen reader sends nothing.
   */
  public selectionchange(): void {
    const edited = this._edited;
    const value = this._textarea.value;
    const caret = this._textarea.selectionEnd ?? value.length;
    // a move past what the last edit put in crosses text the pty may not hold (iOS's held-Backspace space)
    if (!edited || value !== edited.value || caret < edited.from || caret > edited.to) {
      this._edited = undefined;
      return;
    }
    // a range selected for a while (Chrome's composition range) moves nothing until it collapses
    if (this._textarea.selectionStart !== caret || caret === edited.caret || this._isComposing || this._replacementComposition
      || this.host.screenReaderMode?.()) return;
    // what the edits before the move hold goes out first, at the cursor they were made at
    this._pendingTextareaChange?.(this._open229Keys > 0);
    this.flushCommits();
    const crossed = Array.from(value.substring(Math.min(caret, edited.caret), Math.max(caret, edited.caret))).length;
    const arrow = C0.ESC + (this.host.modes().applicationCursorKeys ? 'O' : '[') + (caret < edited.caret ? 'D' : 'C');
    edited.caret = caret;
    // one key each: the embedder routes a lone arrow as a key in the program's cursor mode
    for (let i = 0; i < crossed; i++) this.send(arrow);
    // a 229 diff still armed for this key measures from the caret the move left
    if (this._pendingTextareaChange) {
      this._pendingTextareaChange = undefined;
      this._handleAnyTextareaChanges();
    }
  }

  /**
   * Its keypress sent this insertion itself (a character, or a whole string as in #1488): the 229
   * diff waiting for it must not send it again. Called once the insertion is in the textarea.
   */
  public skipTextareaChange(): void {
    if (!this._pendingTextareaChange) return;
    this._pendingTextareaChange = undefined;
    if (this._open229Keys > 0) this._handleAnyTextareaChanges();
  }

  /** Commit the corrected DOM range before a following key, paste, syllable or blur. */
  public finishReplacement(): void {
    // A paste, blur or embedder key clears or extends the textarea: diff the 229 edit first.
    this._pendingTextareaChange?.(false);
    this._open229Keys = 0;
    this._finishReplacementComposition();
  }

  private _finishReplacementComposition(): void {
    if (this._replacementComposition) {
      this._editAwaitingKey = false;
      this._finalizeComposition(false);
    }
  }

  /**
   * Input that bypasses the textarea (the embedder's: a key bar's arrow, Tab or Esc) can move the
   * shell cursor off the end of the textarea's text, where the 229 fallback sends its DELs: a
   * Gboard replacement then deleted text the user never edited (#2836). Empty it as Enter does.
   * A composition in progress, or one whose deferred send has yet to read it, keeps its text:
   * sending that here would put the commit first, under the label the embedder gave its own
   * input (a key bar key, the Stop).
   */
  public clearTextarea(): void {
    this.finishReplacement();
    if (this._isComposing || this._pendingSends.length > 0) return;
    this._textarea.value = '';
  }

  /**
   * Sends what the composition in progress holds now, at once (a key that must follow it, pressed
   * outside the keyboard), and ends it here: the input method's own end of it later sends nothing.
   */
  public commitNow(): void {
    this.finishReplacement();
    // up to the caret, also before the update's own timer has caught the preedit's end up (_finalizeComposition)
    if (this._isComposing) this._finalizeComposition(false);
    this.flushCommits();
  }

  /** Sends, now and in order, the commits of compositions already ended whose deferred send has not run. */
  public flushCommits(): void {
    const sends = this._pendingSends.splice(0);
    // the mark follows the queue, emptied above, also when a send's subscriber throws
    try {
      for (const send of sends) send();
    } finally {
      this._notePending();
    }
  }

  /** The composition view says while a commit's send is still deferred (data-commits-pending), which a browser check waits out. */
  private _notePending(): void {
    this._compositionView.toggleAttribute('data-commits-pending', this._pendingSends.length > 0);
  }

  /** What the composition in progress holds that has not been sent, '' with none in progress. */
  public unsentComposition(): string {
    if (!this._isComposing) return '';
    return this._textarea.value.substring(Math.max(this._compositionPosition.start, this._sentUpTo), this._compositionEnd());
  }

  /** Where the composition in progress ends in the textarea: before the text that followed the caret it began at. */
  private _compositionEnd(tail = this._tail): number {
    const value = this._textarea.value;
    return tail && value.endsWith(tail) ? value.length - tail.length : value.length;
  }

  /**
   * The composition's text so far went out another way (as a chord): its commit sends none of it,
   * whenever the input method lets it out, and only text composed after it goes as typed.
   */
  public markCompositionSent(): void {
    this._sentUpTo = Math.max(this._sentUpTo, this._compositionEnd());
  }

  /**
   * Handles the compositionstart event, activating the composition view. A composition event (native) may begin on
   * text already in the textarea, which its first edit shows (_placeComposition).
   */
  public compositionstart(native = false): void {
    // a caret moved since the last edit, its selectionchange still queued, goes out before the composition begins there
    if (native) this.selectionchange();
    this.finishReplacement();
    this._isComposing = true;
    this._compositions++;
    this._startValue = this._textarea.value;
    this._placed = !native;
    this._recomposed = '';
    this._preedit = '';
    const value = this._textarea.value;
    const caret = this._textarea.selectionEnd ?? value.length;
    const from = this._textarea.selectionStart ?? caret;
    const staged = value === this._staged;
    this._tail = from === caret && !staged ? value.substring(caret) : '';
    const start = staged ? from : value.length - this._tail.length;
    this._compositionPosition = { start, end: start };
    this._sentUpTo = Math.min(this._sentUpTo, this._compositionPosition.start);
    this._compositionView.textContent = '';
    this._dataAlreadySent = '';
    this._compositionView.classList.add('active');
    this._compositionView.style.display = 'flex';
    this._preeditChanged();
  }

  /**
   * Handles the compositionupdate event, updating the composition view.
   * @param ev The event.
   */
  public compositionupdate(ev: Pick<CompositionEvent, 'data'>): void {
    if (!this._isComposing) return;
    this._preedit = ev.data;
    this._drawPreedit();
    this.updateCompositionElements();
    const generation = this._generation;
    setTimeout(() => {
      if (generation !== this._generation) return;
      this._compositionPosition.end = this._compositionEnd();
    }, 0);
  }

  /**
   * Handles the compositionend event, hiding the composition view and sending the composition to
   * the handler.
   */
  public compositionend(): void {
    if (!this._isComposing) return;
    this._finalizeComposition(true);
  }

  /**
   * The text at the end of the textarea the composition in progress is on. Chrome selects a composition's range
   * before each edit of it: a range on text already there is the word a keyboard composes again (Samsung Keyboard on
   * space, a suggestion; setComposingRegion). Before that first edit, a preedit that names the text the textarea
   * ends with is that word too, but only for drawing (a new syllable can match the one before it).
   */
  private _takenText(editing: boolean): string {
    const value = this._textarea.value;
    if (value !== this._startValue || value === this._staged || this._textarea.selectionEnd !== value.length) return '';
    const start = this._textarea.selectionStart ?? value.length;
    if (start < value.length) return value.substring(start);
    return !editing && this._preedit && value.endsWith(this._preedit) ? this._preedit : '';
  }

  /** The first edit of a composition: whether it is on text the pty holds, which then counts as sent. */
  private _placeComposition(): void {
    this._placed = true;
    const taken = this._takenText(true);
    if (taken) {
      // a word ended just before and taken over now goes out first, while this composition is under way
      this.flushCommits();
      this._recomposed = taken;
      this._compositionPosition.start = this._textarea.value.length - taken.length;
      this._sentUpTo = this._textarea.value.length;
    }
    this._drawPreedit();
  }

  /**
   * The word taken over is on the screen already: only what the preedit adds after it is drawn. A preedit that
   * changed the word draws nothing, as its commit sends nothing (_sliceComposed).
   */
  private _drawPreedit(): void {
    const taken = this._placed ? this._recomposed : this._takenText(false);
    this._compositionView.textContent = this._preedit.startsWith(taken) ? this._preedit.slice(taken.length) : '';
    this._preeditChanged();
  }

  /**
   * Handles the keydown event, routing any necessary events to the CompositionHelper functions.
   * @param ev The keydown event.
   * @returns Whether the Terminal should continue processing the keydown event.
   */
  public keydown(ev: KeyboardEvent): boolean {
    // a caret moved since the last edit goes out before this key; a shortcut's own move (Cmd+Left) is the browser's
    this.selectionchange();
    if (ev.metaKey || ev.ctrlKey) this._edited = undefined;
    // Enter, Ctrl+C and Backspace clear the textarea: send the earlier 229 edit before that.
    this._pendingTextareaChange?.(false);
    if (ev.keyCode !== 229) this._open229Keys = 0;
    this._keyInComposition = ev.keyCode === 229 && this._isComposing && !this._replacementComposition;
    const editBefore = this._editAwaitingKey;
    this._editAwaitingKey = false;
    this._commitInsert = undefined;
    const deleteKey = (ev.keyCode === 8 || ev.keyCode === 46) && !ev.ctrlKey && !ev.altKey && !ev.metaKey;
    if (editBefore && deleteKey) {
      // Safari already applied this Backspace/Delete to the pending syllable (and may have
      // emptied it). Sending DEL would delete text that reached the PTY earlier.
      ev.preventDefault();
      return false;
    }
    if (this._replacementComposition) {
      // Switching layouts and holding modifiers do not commit a provisional syllable.
      if ([229, ...MODIFIER_KEYS, 129].includes(ev.keyCode)) return false;
      // Backspace/Delete edit the pending syllable; input() tracks the DOM edit that follows.
      if (deleteKey) return false;
      this.finishReplacement();
    }
    if (this._isComposing || this._pendingSends.length > 0) {
      if (ev.keyCode === 20 || ev.keyCode === 229) {
        // 20 is CapsLock, 229 is Enter
        // Continue composing if the keyCode is the "composition character"
        // A space right after a syllable: its edit may come only after that commit's deferred send, which then diffs it
        if (ev.keyCode === 229 && !this._isComposing) this._open229Key();
        return false;
      }
      if (ev.keyCode === 16 || ev.keyCode === 17 || ev.keyCode === 18) {
        // Continue composing if the keyCode is a modifier key
        return false;
      }
      // Finish composition immediately. This is mainly here for the case where enter is
      // pressed and the handler needs to be triggered before the command is executed.
      this._finalizeComposition(false);
    }

    if (ev.keyCode === 229) {
      // If the "composition character" is used but gets to this point it means a non-composition
      // character (eg. numbers and punctuation) was pressed when the IME was active.
      this._open229Key();
      this._handleAnyTextareaChanges();
      return false;
    }

    return true;
  }

  private _open229Key(): void {
    if (!this._editsComeLate) return;
    this._expireOpen229Keys();
    this._open229Keys++;
    this._last229KeyAt = performance.now();
  }

  /** Release an open 229 key once all pending keys have lifted. */
  public keyup(ev: KeyboardEvent): void {
    if (!this._editsComeLate || this._open229Keys === 0) return;
    if (MODIFIER_KEYS.includes(ev.keyCode)) return;
    this._open229Keys = Math.max(0, this._open229Keys - 1);
    if (this._open229Keys === 0) this._pendingTextareaChange?.(false);
  }

  /** Open 229 keys whose keyup never came stop holding the diff armed (see DELAYED_229_MS). */
  private _expireOpen229Keys(): void {
    if (this._open229Keys === 0 || performance.now() - this._last229KeyAt < DELAYED_229_MS) return;
    this._open229Keys = 0;
    // Called before an edit applies: an armed diff has nothing of its own left to send.
    this._pendingTextareaChange = undefined;
  }

  /**
   * Finalizes the composition, resuming regular input actions. This is called when a composition
   * is ending.
   * @param waitForPropagation Whether to wait for events to propagate before sending
   *   the input. This should be false if a non-composition keystroke is entered before the
   *   compositionend event is triggered, such as enter, so that the composition is sent before
   *   the command is executed.
   */
  private _finalizeComposition(waitForPropagation: boolean): void {
    this._replacementComposition = false;
    this._dictation = false;
    this._compositionView.classList.remove('active');
    this._compositionView.style.display = 'none';
    const shown = this._compositionView.textContent ?? '';
    // what was composed is sent: the hidden view keeps none of it (a password typed at a prompt included)
    this._compositionView.textContent = '';
    this._preeditChanged();
    this._isComposing = false;
    const recomposed = this._recomposed;
    this._recomposed = '';
    const tail = this._tail;
    this._tail = '';
    this._placed = true;
    const composition = this._compositions;

    if (!waitForPropagation) {
      // Drain older commits before the key that interrupts the current composition.
      this.flushCommits();
      const end = Math.max(this._compositionPosition.end, this._textarea.selectionEnd ?? 0);
      const start = this._compositionPosition.start;
      const input = this._sliceComposed(start, end, recomposed, this._textarea.value.substring(start, end));
      if (input) this.send(input, true);
    } else {
      const start = this._compositionPosition.start;
      // what the composition ended with, before a key after it (a space) adds to the textarea
      const composed = this._textarea.value.substring(start, this._compositionEnd(tail));
      // Read the textarea after DOM edits propagate. compositionend.data can still contain
      // the previous final consonant when Korean moves it to the following syllable.
      // Until then what the view showed is drawn in its place, so no frame shows neither.
      const provisional = this._noteProvisional(shown);
      const send = (): void => {
        const from = start + this._dataAlreadySent.length;
        // a composition begun since owns the text from its start, even one begun where this one did
        const end = this._compositions !== composition
          ? this._compositionPosition.start : this._compositionEnd(tail);
        const input = this._sliceComposed(from, end, from === start ? recomposed : '', composed);
        // what this commit sends replaces its own provisional text, after whatever the pty got before it
        this._sending = provisional;
        try {
          if (input) this.send(input, true);
        } finally {
          this._sending = undefined;
        }
        if (provisional) this._dropProvisional(provisional);
      };
      this._pendingSends.push(send);
      this._notePending();
      setTimeout(() => {
        const index = this._pendingSends.indexOf(send);
        if (index !== -1) {
          this._pendingSends.splice(index, 1);
          try {
            send();
          } finally {
            this._notePending();
          }
          // the last commit alone: one behind it still takes along what the key puts in
          if (this._open229Keys > 0 && this._pendingSends.length === 0 && !this._isComposing && !this._pendingTextareaChange) this._handleAnyTextareaChanges();
        }
      }, 0);
    }
  }

  /**
   * What a commit from start to end sends. A composition that took over a word the pty holds (recomposed) sends what
   * it adds after that word. A word the keyboard changed (a suggestion) stays as the pty has it, as before: nothing
   * shows which text a DEL would erase there (a right-click's copy, an arrow key, a cleared textarea). Only what was
   * typed after the composition (composed) goes then.
   */
  private _sliceComposed(start: number, end: number, recomposed: string, composed: string): string {
    const text = this._textarea.value.substring(start, end);
    if (!recomposed || text.startsWith(recomposed)) return this._sliceUnsent(start, end);
    this._sentUpTo = Math.max(this._sentUpTo, end);
    return text.startsWith(composed) ? text.substring(composed.length) : '';
  }

  private _sliceUnsent(start: number, end: number): string {
    const from = Math.max(start, this._sentUpTo);
    const to = Math.max(from, end);
    this._sentUpTo = Math.max(this._sentUpTo, to);
    return this._textarea.value.substring(from, to);
  }

  /**
   * Apply any changes made to the textarea after the current event chain is allowed to complete.
   * This should be called when not currently composing but a keydown event with the "composition
   * character" (229) is triggered, in order to allow non-composition text to be entered when an
   * IME is active.
   */
  private _handleAnyTextareaChanges(): void {
    const oldValue = this._textarea.value;
    const caret = this._textarea.selectionEnd ?? oldValue.length;
    // what stands selected for a copy goes with this edit, and the pty has none of it
    const sent = oldValue === this._staged ? oldValue.substring(0, this._textarea.selectionStart ?? caret) : oldValue;
    const change = (keepIfUnchanged = false, lineBreak = false): boolean => {
      if (this._pendingTextareaChange !== change) return false;
      // Ignore if a composition has started since the timeout
      if (this._isComposing) {
        this._pendingTextareaChange = undefined;
        return false;
      }
      const newValue = this._textarea.value;
      if (newValue === oldValue) {
        if (!keepIfUnchanged) this._pendingTextareaChange = undefined;
        return false;
      }
      this._pendingTextareaChange = undefined;
      let input: string;
      if (caret < oldValue.length) {
        // An edit before the end of what was sent: the PTY cursor is at the caret only when an input method moved
        // it there (selectionchange), so DEL could erase other text. Forward only a plain insertion at the caret.
        const head = oldValue.substring(0, caret);
        const tail = oldValue.substring(caret);
        let inserted = newValue.length > oldValue.length && newValue.startsWith(head) && newValue.endsWith(tail)
          ? newValue.substring(caret, newValue.length - tail.length) : '';
        if (lineBreak && inserted.endsWith('\n')) inserted = inserted.slice(0, -1) + C0.CR;
        input = inserted;
        this._dataAlreadySent = input;
      } else {
        // Gboard can replace a trailing space with ". ". The old value is then no
        // longer a substring: replace(oldValue, '') would resend the whole line.
        // Keep the shared prefix and replace only the edited suffix. Compare code
        // points so an emoji is never split into two surrogate halves.
        const before = Array.from(sent);
        const after = Array.from(newValue);
        let prefix = 0;
        while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
        let inserted = after.slice(prefix).join('');
        if (lineBreak && inserted.endsWith('\n')) inserted = inserted.slice(0, -1) + C0.CR;
        this._dataAlreadySent = inserted;
        input = C0.DEL.repeat(before.length - prefix) + inserted;
      }
      if (input) this.send(input);
      return true;
    };
    this._pendingTextareaChange = change;
    setTimeout(() => change(this._open229Keys > 0), 0);
  }

  /**
   * Something the user sent to the pty (`committed`: a composition's commit). A commit is drawn where it was composed
   * until its echo is (echoDrawn), and a space sent while one waits is drawn after it, where the pty echoes it.
   * Nothing is held at a masked prompt, which echoes nothing and whose text the page keeps none of (#4918). Other
   * typed text, which no composition view showed, is never drawn: a masked prompt the screen does not tell may be up.
   */
  public noteSent(data: string, committed = false): void {
    const at = this._echoStart(data, committed);
    if (!at) return;
    const send: EchoSend = { text: data, cap: setTimeout(() => this._letGoEcho(send), ECHO_CAP_MS), hold: undefined };
    const echo = this._echo ??= { x: at.x, y: at.y, sent: [], provisional: [] };
    const sending = this._sending ? echo.provisional.indexOf(this._sending) : -1;
    if (sending !== -1) echo.provisional.splice(sending, 1);
    echo.sent.push(send);
    this.host.requestFrame?.();
    this.updateCompositionElements(true);
  }

  /** A commit's text, drawn from compositionend until its send reads it (_finalizeComposition). */
  private _noteProvisional(text: string): EchoProvisional | undefined {
    const at = this._echoStart(text, true);
    if (!at) return undefined;
    const entry: EchoProvisional = { text };
    (this._echo ??= { x: at.x, y: at.y, sent: [], provisional: [] }).provisional.push(entry);
    this.host.requestFrame?.();
    this.updateCompositionElements(true);
    return entry;
  }

  /**
   * Where the held text begins once `data` is added, or undefined when nothing is held for it: a key that moves the pty's
   * cursor, a masked prompt, or a row's end let go of what was held too.
   */
  private _echoStart(data: string, committed: boolean): { readonly x: number; readonly y: number } | undefined {
    const echo = this._echo;
    if (!data || (!echo && !committed)) return undefined;
    if (CONTROL.test(data) || (!committed && data.trim() !== '') || (committed && this.host.secretUp?.())) {
      this._dropEcho();
      return undefined;
    }
    const at = echo ?? this.host.cursor();
    if (!at) return undefined;
    // the commit being sent: what it sends replaces its provisional text
    const held = echo ? textOf(echo.sent) + textOf(echo.provisional.filter((entry) => entry !== this._sending)) : '';
    const width = displayWidth(held + data);
    // its echo is looked for in one row, and what is out of view is not drawn
    if (at.x + width >= this.host.cols() || !this._shows(at.x, at.y) || !this._shows(at.x + width - 1, at.y)) {
      this._dropEcho();
      return undefined;
    }
    return at;
  }

  /** A commit's provisional text its send did not replace (it sent nothing, or nothing it sent is held): it goes. */
  private _dropProvisional(entry: EchoProvisional): void {
    const echo = this._echo;
    const index = echo?.provisional.indexOf(entry) ?? -1;
    if (!echo || index === -1) return;
    echo.provisional.splice(index, 1);
    this._drawOrDropEcho(echo);
  }

  /**
   * A frame was drawn: the sent characters the screen now shows in the cells they were typed in are let go, in order,
   * and the rest stays held. The cursor alone tells nothing here: herdr's redraw of a pane can come in parts, the cursor
   * already past the text or parked elsewhere before the part that draws its row. Only a frame that drew output
   * (`output`) is the pty's answer: one that drew only what is held here changed no cell of the screen, so it shows no
   * echo (a syllable already in that cell is not this one's) and starts no send's hold.
   */
  public echoDrawn(output: boolean): void {
    const echo = this._echo;
    const cursor = this.host.cursor();
    if (!echo || this.dropEchoOffCursor() || !output || !cursor) return;
    const sent = graphemes(textOf(echo.sent));
    /** how many of them the screen shows from there on: a held space is shown by a blank cell as by its own */
    const shownFrom = (x: number, y: number): number => {
      let count = 0;
      while (count < sent.length && (sent[count]!.trim() === '' || this.host.cellText?.(x, y) === sent[count])) x += displayWidth(sent[count++]!);
      return count;
    };
    // a program that broke its line before the word has it elsewhere, right before the cursor: in another row, or in this
    // one again where the lines above went up for it
    const moved = sent.length > 0 && (cursor.y !== echo.y || cursor.x < echo.x) && shownFrom(cursor.x - displayWidth(sent.join('')), cursor.y) === sent.length;
    const shown = moved ? sent.length : shownFrom(echo.x, echo.y);
    this._releaseEcho(echo, Array.from(sent.slice(0, shown).join('')).length);
    if (moved) Object.assign(echo, { x: cursor.x, y: cursor.y });
    // the first frame drawn with output after a send still held: its hold begins here, and no later frame moves it
    for (const send of echo.sent) send.hold ??= setTimeout(() => this._letGoEcho(send), ECHO_HOLD_MS);
    if (shown > 0) this._drawOrDropEcho(echo);
  }

  /** The view no longer shows the cursor (scrolled back): held text would be drawn over history. True when it went. */
  public dropEchoOffCursor(): boolean {
    if (!this._echo || this.host.cursor()) return false;
    this._dropEcho();
    return true;
  }

  /**
   * A send's end came (its cap or its hold): it goes, with what was sent before it, which the pty got first and whose
   * first frame and cap came no later. What was sent after it, and what is not sent yet, stays.
   */
  private _letGoEcho(send: EchoSend): void {
    const echo = this._echo;
    const index = echo?.sent.indexOf(send) ?? -1;
    if (!echo || index === -1) return;
    this._releaseEcho(echo, Array.from(textOf(echo.sent.slice(0, index + 1))).length);
    this._drawOrDropEcho(echo);
  }

  /**
   * The first `count` sent characters are let go: the start moves past their cells, measured as the screen draws them (a
   * grapheme spread over two sends takes its cells once), and what follows keeps its own ends.
   */
  private _releaseEcho(echo: NonNullable<CompositionHelper['_echo']>, count: number): void {
    const released = Array.from(textOf(echo.sent)).slice(0, count).join('');
    echo.x += graphemes(released).reduce((width, grapheme) => width + displayWidth(grapheme), 0);
    while (count > 0) {
      const send = echo.sent[0]!;
      const taken = Array.from(send.text).slice(0, count).join('');
      count -= Array.from(taken).length;
      if (taken === send.text) {
        clearTimeout(send.cap);
        clearTimeout(send.hold);
        echo.sent.shift();
      } else send.text = send.text.slice(taken.length);
    }
  }

  private _drawOrDropEcho(echo: NonNullable<CompositionHelper['_echo']>): void {
    if (echo.sent.length === 0 && echo.provisional.length === 0) this._dropEcho();
    else this.host.requestFrame?.();
  }

  private _dropEcho(): void {
    if (!this._echo) return;
    for (const send of this._echo.sent) {
      clearTimeout(send.cap);
      clearTimeout(send.hold);
    }
    this._echo = undefined;
    this.host.requestFrame?.();
    this.updateCompositionElements(true);
  }

  /**
   * What waits for its echo, then the preedit being composed, as the cells the frame being drawn paints over the screen
   * from where it was typed, and the cursor after them. They are the renderer's own glyphs and colours, so a syllable
   * looks the same while it is composed, once it is committed and once its echo takes its place. The composition view
   * drawn over the cursor was DOM text, the GPU renderer's glyphs never match it, and each syllable changed look as it
   * committed. The view now only places the input method's window (`data-drawn`, terminal.css), and shows the
   * preedit itself where the rows cannot (_drawnPreedit). `live`: the frame shows the cursor's row; on no other is
   * anything drawn.
   */
  public heldCells(live = true): HeldCells | undefined {
    const echo = this._echo;
    const held = echo ? textOf(echo.sent) + textOf(echo.provisional) : '';
    const start = !live ? null : echo ? { x: echo.x, y: echo.y } : this.host.cursor();
    const cells = (text: string): HeldCells | undefined => start && text ? this._cellsFrom(start, text) : undefined;
    const preedit = this._drawnPreedit();
    const all = preedit ? cells(held + preedit) : undefined;
    this._compositionView.toggleAttribute('data-drawn', all !== undefined);
    return all ?? cells(held);
  }

  /** `text` in the cells from there on, and in the next rows where the terminal breaks it; nothing where its end would not be seen. */
  private _cellsFrom(start: { readonly x: number; readonly y: number }, text: string): HeldCells | undefined {
    let { x, y } = start;
    const rows = new Map<number, HeldCell[]>();
    for (const character of graphemes(text)) {
      const width = displayWidth(character);
      if (x + width > this.host.cols()) { x = 0; y += 1; }
      const row = rows.get(y) ?? [];
      const last = row[row.length - 1];
      // a mark that takes no column of its own is drawn with the character before it
      if (width === 0 && last) row[row.length - 1] = { ...last, text: last.text + character };
      else if (width > 0) row.push(width === 2 ? { x, text: character, wide: true } : { x, text: character });
      if (row.length > 0) rows.set(y, row);
      x += width;
    }
    return y < this.host.rows() && this._shows(start.x, start.y) && this._shows(x - 1, y) ? { rows, cursor: { x, y } } : undefined;
  }

  /** Whether a cell is in view. In rows folded to the width of their box every column is. */
  private _shows(x: number, y: number): boolean {
    const bounds = this._inputViewportBounds, { width, height } = this.host.cell();
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return true;
    // a part of a pixel hides nothing
    return (this.host.folded?.() || (x * width > bounds.left - 1 && (x + 1) * width < bounds.right + 1)) && y * height > bounds.top - 1 && (y + 1) * height < bounds.bottom + 1;
  }

  /**
   * The preedit the rows draw: none where the composition view shows it instead, as it did before: a masked prompt, a
   * preedit with a control in it, or with a mark that stands alone (a cell drawn from it would not be what the input
   * method shows). So it does for one whose end lies out of view (_cellsFrom).
   */
  private _drawnPreedit(): string {
    const view = this._compositionView;
    const text = view.classList.contains('active') ? view.textContent ?? '' : '';
    if (!text || CONTROL.test(text) || this.host.secretUp?.()) return '';
    return graphemes(text).some((character) => displayWidth(character) === 0) ? '' : text;
  }

  /** The preedit changed or closed: its view shows it until the next frame draws it in the rows (heldCells). */
  private _preeditChanged(): void {
    this._compositionView.toggleAttribute('data-drawn', false);
    this.host.requestFrame?.();
  }

  /** Where input goes next: after the text still waiting for its echo, where the pty's cursor will be once it is drawn. */
  private _inputCell(): { readonly x: number; readonly y: number } | null {
    const echo = this._echo;
    return echo ? { x: echo.x + displayWidth(textOf(echo.sent) + textOf(echo.provisional)), y: echo.y } : this.host.cursor();
  }

  /**
   * Positions the composition view on top of the cursor and the textarea just below it (so the
   * IME helper dialog is positioned correctly).
   * @param dontRecurse Whether to use setTimeout to recursively trigger another update, this is
   *   necessary as the IME events across browsers are not consistently triggered.
   */
  public updateCompositionElements(dontRecurse?: boolean): void {
    if (!this._isComposing) {
      return;
    }

    const position = this._inputCell();
    if (position) {
      const cell = this.host.cell();
      const cursor = this._cursorPosition(Math.min(position.x, this.host.cols() - 1), position.y, cell);
      const bounds = this._inputViewportBounds;
      const cellHeight = cell.height;
      const font = this.host.font();
      let compositionLeft = cursor.left;

      this._compositionView.style.left = compositionLeft + 'px';
      this._compositionView.style.top = cursor.top + 'px';
      this._compositionView.style.height = cellHeight + 'px';
      this._compositionView.style.lineHeight = cellHeight + 'px';
      this._compositionView.style.fontFamily = font.family;
      this._compositionView.style.fontSize = font.size + 'px';
      this._compositionView.style.maxWidth = '';
      this._compositionView.style.overflow = '';
      this._compositionView.style.transform = '';
      // Sync the textarea to the exact position of the composition view so the IME knows where the
      // text is.
      const compositionViewBounds = this._compositionView.getBoundingClientRect();
      let compositionWidth = Math.max(compositionViewBounds.width, 1);
      if (bounds && bounds.right > bounds.left && bounds.bottom > bounds.top) {
        if (cursor.offscreen) {
          compositionWidth = Math.max(1, Math.min(compositionWidth, bounds.right - bounds.left));
          compositionLeft = Math.max(bounds.left, Math.min(cursor.left, bounds.right - compositionWidth));
        } else {
          compositionWidth = Math.max(1, Math.min(compositionWidth, bounds.right - compositionLeft));
        }
        this._compositionView.style.left = compositionLeft + 'px';
        // A composition too long for the room right of the cursor moves left instead of losing its
        // newest characters at the edge, and one wider than the bounds shows its end (flex-end in
        // xterm.css), as a single-line field keeps its caret in view. 100% is the width drawn, which
        // an embedder may still change after the measure above (a font fitted to the row).
        this._compositionView.style.maxWidth = (bounds.right - bounds.left) + 'px';
        this._compositionView.style.overflow = 'hidden';
        this._compositionView.style.transform = `translateX(min(0px, calc(${bounds.right - compositionLeft}px - 100%)))`;
      }
      this._textarea.style.left = compositionLeft + 'px';
      this._textarea.style.top = cursor.top + 'px';
      // Ensure the text area is at least 1x1, otherwise certain IMEs may break
      this._textarea.style.width = compositionWidth + 'px';
      this._textarea.style.height = Math.max(compositionViewBounds.height, 1) + 'px';
      this._textarea.style.lineHeight = compositionViewBounds.height + 'px';
      // Firefox places the IME's candidate window as if the text in this narrow nowrap textarea were
      // never scrolled: the text typed before the preedit pushed it out of the box, and the window
      // opened that far left of the cursor (#2936). The box grows left by that overflow instead, so
      // nothing scrolls and the preedit stays where it is drawn.
      if (this.platform.isFirefox) {
        const overflow = this._textarea.scrollWidth - this._textarea.clientWidth;
        if (overflow > 0) {
          this._textarea.style.left = (compositionLeft - overflow) + 'px';
          this._textarea.style.width = (compositionWidth + overflow) + 'px';
        }
      }
    }

    if (!dontRecurse) {
      const generation = this._generation;
      setTimeout(() => { if (generation === this._generation) this.updateCompositionElements(true); }, 0);
    }
  }
}
