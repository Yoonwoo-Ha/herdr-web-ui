/**
 * Copyright (c) 2016 The xterm.js authors. All rights reserved.
 * @license MIT
 * Adapted for Ovis.
 */

import { displayWidth } from "../../../shared/secret-prompt.ts";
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
/** How long held text stays drawn after the last of it was sent or a drawn frame last showed part of it (see _echo): an echo that never comes lets it go. */
const ECHO_HOLD_MS = 400;
/** A control character (Backspace, Enter, an arrow, a report) moves the pty's cursor where held text cannot follow. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

interface IPosition {
  start: number;
  end: number;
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
  /** The preedit is dictation's hypothesis, replaced in place with no key of its own. */
  private _dictation = false;
  private _inputViewportBounds: TextAreaViewportBounds | undefined;
  /**
   * Text sent that the pty has yet to echo, drawn from the cell its cursor is on (x, y) until a drawn frame shows it
   * there. A committed syllable was otherwise on no layer for a round trip, and the next one was composed in its cell.
   */
  private _echo: { text: string; x: number; y: number; width: number; timer: ReturnType<typeof setTimeout> } | undefined;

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
  /** Text put in the textarea for a native copy (a right-click's selection): never sent, so nothing a composition takes over. */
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
   * iOS WebKit third-party keyboards deliver keydown(229) in an earlier IPC turn than its
   * beforeinput/input/keyup, so setTimeout(0) often fires while the textarea is still unchanged.
   * Track open 229 keys so delayed edits still diff and forward once.
   */
  private _open229Keys = 0;
  private _last229KeyAt = 0;

  constructor(
    private readonly _textarea: HTMLTextAreaElement,
    private readonly _compositionView: HTMLElement,
    private readonly _echoView: HTMLElement,
    private readonly host: TerminalInputHost,
    private readonly platform: InputPlatform,
    private readonly send: (data: string, committed?: boolean) => void,
    private readonly stdinDisabled: () => boolean,
  ) {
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
    this._pendingSends.length = 0;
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
    this._dropEcho();
  }

  public setInputViewport(bounds: TextAreaViewportBounds | undefined): void {
    this._inputViewportBounds = bounds;
    // the mount sets the bounds again after every drawn frame: a hold is drawn where they put it, not dropped
    this._drawEcho();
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
    if (this._replacementComposition && (ev.inputType === 'insertReplacementText'
      || ev.inputType === 'deleteContentBackward' || ev.inputType === 'deleteContentForward')) return;
    // keydown() held back this key while the syllable was pending, so Terminal will treat
    // its insertion as already handled by keydown. Mark it to be forwarded once.
    const commitInsert = this._replacementComposition && keyDownSeen && ev.inputType === 'insertText' ? ev.data ?? undefined : undefined;
    // Not finishReplacement(): this event precedes the edit a pending 229 diff waits for.
    this._finishReplacementComposition();
    this._commitInsert = commitInsert;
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

  /** The textarea now holds the terminal's selection for a native copy, which the pty never got. */
  public stageSelection(): void {
    this._staged = this._textarea.value;
    this._edited = undefined;
  }

  /** Keep Safari's provisional DOM edits out of Terminal._inputEvent and its 229 fallback. */
  public input(ev: InputEvent, keyDownSeen = false): boolean {
    this._staged = undefined;
    const value = this._textarea.value;
    const data = ev.inputType.startsWith('insert') ? ev.data : null;
    const from = this._editFrom ?? (this._textarea.selectionEnd ?? value.length) - (data?.length ?? 0);
    this._editFrom = undefined;
    const to = from + (data?.length ?? 0);
    this._edited = data && value.substring(from, to) === data ? { value, from, to, caret: to } : undefined;
    if (!this._replacementComposition) {
      if (this.platform.isAppleWebKit && this._pendingTextareaChange && !ev.isComposing) {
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
    // a 229 diff still armed for this key (Apple WebKit) measures from the caret the move left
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
    for (const send of this._pendingSends.splice(0)) send();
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
    this._tail = this._textarea.selectionStart === caret && value !== this._staged ? value.substring(caret) : '';
    this._compositionPosition = { start: value.length - this._tail.length, end: value.length - this._tail.length };
    this._sentUpTo = Math.min(this._sentUpTo, this._compositionPosition.start);
    this._compositionView.textContent = '';
    this._dataAlreadySent = '';
    this._compositionView.classList.add('active');
    this._compositionView.style.display = 'flex';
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
      if (this.platform.isAppleWebKit) {
        this._expireOpen229Keys();
        this._open229Keys++;
        this._last229KeyAt = performance.now();
      }
      this._handleAnyTextareaChanges();
      return false;
    }

    return true;
  }

  /** Release an open Apple WebKit 229 key once all pending keys have lifted. */
  public keyup(ev: KeyboardEvent): void {
    if (!this.platform.isAppleWebKit || this._open229Keys === 0) return;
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
    this._isComposing = false;
    const recomposed = this._recomposed;
    this._recomposed = '';
    const tail = this._tail;
    this._tail = '';
    this._placed = true;
    const composition = this._compositions;

    if (!waitForPropagation) {
      // Drain older commits before the key that interrupts the current composition.
      for (const send of this._pendingSends.splice(0)) send();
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
      this.noteSent(shown, true);
      const send = (): void => {
        this._takeBackEcho(shown);
        const from = start + this._dataAlreadySent.length;
        // a composition begun since owns the text from its start, even one begun where this one did
        const end = this._compositions !== composition
          ? this._compositionPosition.start : this._compositionEnd(tail);
        const input = this._sliceComposed(from, end, from === start ? recomposed : '', composed);
        if (input) this.send(input, true);
      };
      this._pendingSends.push(send);
      setTimeout(() => {
        const index = this._pendingSends.indexOf(send);
        if (index !== -1) {
          this._pendingSends.splice(index, 1);
          send();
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
        const before = Array.from(oldValue);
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
    setTimeout(() => change(this.platform.isAppleWebKit && this._open229Keys > 0), 0);
  }

  /**
   * Something the user sent to the pty (`committed`: a composition's commit). A commit is drawn where it was composed
   * until its echo is (echoDrawn), and a space sent while one waits is drawn after it, where the pty echoes it.
   * Nothing is held at a masked prompt, which echoes nothing and whose text the page keeps none of (#4918). Other
   * typed text, which no composition view showed, is never drawn: a masked prompt the screen does not tell may be up.
   */
  public noteSent(data: string, committed = false): void {
    const echo = this._echo;
    if (!data || (!echo && !committed)) return;
    if (CONTROL.test(data) || (!committed && data.trim() !== '') || (committed && this.host.secretUp?.())) {
      this._dropEcho();
      return;
    }
    const at = echo ?? this.host.cursor();
    if (!at) return;
    const text = (echo?.text ?? '') + data;
    const width = displayWidth(text);
    const cell = this.host.cell();
    // a row's end wraps the text where this layer does not follow it, and a cell out of view is not drawn
    if (at.x + width >= this.host.cols() || this._cursorPosition(at.x, at.y, cell).offscreen
      || this._cursorPosition(at.x + width, at.y, cell).offscreen) {
      this._dropEcho();
      return;
    }
    if (echo) {
      // what was just sent waits its own hold for its echo, not what is left of the text before it
      clearTimeout(echo.timer);
      echo.text = text;
      echo.width = width;
      echo.timer = setTimeout(() => this._dropEcho(), ECHO_HOLD_MS);
    } else this._echo = { text, x: at.x, y: at.y, width, timer: setTimeout(() => this._dropEcho(), ECHO_HOLD_MS) };
    this._drawEcho();
    this.updateCompositionElements(true);
  }

  /**
   * A frame was drawn: the held characters the screen now shows in the cells they were typed in are let go, in order,
   * and the rest stays held. The cursor tells nothing here: herdr's redraw of a pane can come in parts, the cursor
   * already past the text or parked elsewhere before the part that draws its row.
   */
  public echoDrawn(): void {
    const echo = this._echo;
    if (!echo) return;
    // a view scrolled back has no cursor, and the held text would be drawn over history
    const cursor = this.host.cursor();
    if (!cursor) {
      this._dropEcho();
      return;
    }
    const rest = Array.from(echo.text);
    let x = echo.x;
    // a held space is shown by a blank cell as by its own
    while (rest.length > 0 && (rest[0]!.trim() === '' || this.host.cellText?.(x, echo.y) === rest[0])) x += displayWidth(rest.shift()!);
    if (rest.length === 0) {
      this._dropEcho();
      return;
    }
    if (x === echo.x) return;
    clearTimeout(echo.timer);
    this._echo = { text: rest.join(''), x, y: echo.y, width: echo.width - (x - echo.x), timer: setTimeout(() => this._dropEcho(), ECHO_HOLD_MS) };
    this._drawEcho();
  }

  /** Text drawn at the end of the held text for a commit not yet read: what the commit sends replaces it. */
  private _takeBackEcho(text: string): void {
    const echo = this._echo;
    if (!echo || !text || !echo.text.endsWith(text)) return;
    if (echo.text === text) {
      this._dropEcho();
      return;
    }
    echo.text = echo.text.slice(0, -text.length);
    echo.width = displayWidth(echo.text);
    this._drawEcho();
  }

  private _dropEcho(): void {
    if (!this._echo) return;
    clearTimeout(this._echo.timer);
    this._echo = undefined;
    this._drawEcho();
    this.updateCompositionElements(true);
  }

  private _drawEcho(): void {
    const echo = this._echo;
    const view = this._echoView;
    if (!echo) {
      view.textContent = '';
      view.classList.remove('active');
      view.style.display = 'none';
      return;
    }
    const cell = this.host.cell();
    const at = this._cursorPosition(echo.x, echo.y, cell);
    const font = this.host.font();
    view.style.left = at.left + 'px';
    view.style.top = at.top + 'px';
    view.style.height = cell.height + 'px';
    view.style.lineHeight = cell.height + 'px';
    view.style.fontFamily = font.family;
    view.style.fontSize = font.size + 'px';
    view.textContent = echo.text;
    view.classList.add('active');
    view.style.display = 'flex';
  }

  /** Where input goes next: after the text still waiting for its echo, where the pty's cursor will be once it is drawn. */
  private _inputCell(): { readonly x: number; readonly y: number } | null {
    const echo = this._echo;
    return echo ? { x: echo.x + echo.width, y: echo.y } : this.host.cursor();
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
