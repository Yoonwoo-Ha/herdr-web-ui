import { useEffect, useRef, type RefObject } from "react";
import type { TerminalColors } from "./themes.ts";
import { type FontSettled, isFontSettled, loadFontStack, markFontSettled, measurableFontStack, monoFaceArrived, openingFontStack, terminalFontStack } from "./fontFamily.ts";
import { modalOpen } from "./focus.ts";
import { addServedFonts } from "./userFonts.ts";
import { inUse, keepsCoreGrid, takeKeptCoreGrid } from "./paneTerminalShared.ts";
import { TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP } from "./settings-model.ts";
import { fitLineHeight } from "./terminalLineHeight.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import type { HerdrSocket } from "./ws.ts";
import type { GhosttyFit, GhosttyTerminal } from "./ghostty/terminal.ts";
import { typeAheadFocused } from "./typeAhead.ts";
import { terminalScreen } from "./terminalScreen.ts";

export interface TerminalRefitsDeps {
  activeRef: RefObject<boolean>;
  autoSelected: boolean;
  baseFontRef: RefObject<number>;
  pinchingRef: RefObject<boolean>;
  fontSettledRef: RefObject<FontSettled>;
  chatView: boolean;
  chatViewRef: RefObject<boolean>;
  coarseRef: RefObject<boolean>;
  findOpenRef: RefObject<boolean>;
  fitRef: RefObject<GhosttyFit | null>;
  fittedRef: RefObject<() => void>;
  fixedGridRef: RefObject<boolean>;
  follow: boolean;
  keepWidth?: boolean;
  keepWidthRef?: RefObject<boolean>;
  reattachRef?: RefObject<() => void>;
  retireOutputRef?: RefObject<() => void>;
  followCursorRef: RefObject<() => void>;
  keyboardHoldsRef: RefObject<(force: boolean) => boolean>;
  observeRef: RefObject<boolean>;
  colors: TerminalColors;
  paneRef: RefObject<string | null>;
  peekRef: RefObject<TerminalPeek | null>;
  releasedRef?: RefObject<boolean>;
  sharedGridRef: RefObject<{ cols: number; rows: number } | null>;
  shown: boolean;
  sizesPty: () => boolean;
  socketRef: RefObject<HerdrSocket | null>;
  termRef: RefObject<GhosttyTerminal | null>;
  terminalFontFamily: string;
  terminalFontSize: number;
  terminalLineHeight?: number;
}

export function useTerminalRefits(deps: TerminalRefitsDeps): void {
  const { activeRef, autoSelected, baseFontRef, pinchingRef, fontSettledRef, chatView, chatViewRef, coarseRef, findOpenRef, fitRef, fittedRef, fixedGridRef, follow, keepWidth = false, keepWidthRef, reattachRef, retireOutputRef, followCursorRef, keyboardHoldsRef, observeRef, colors, paneRef, peekRef, releasedRef, sharedGridRef, shown, sizesPty, socketRef, termRef, terminalFontFamily, terminalFontSize, terminalLineHeight = TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP } = deps;
  const keepingWidth = (): boolean => keepWidthRef?.current ?? keepWidth;
  // a fit that sizes no pty (out of use, or not this page's to size: a following split) leaves a kept herdr-core
  // pty drawn in its grid
  const keptUndriven = (): boolean => keepsCoreGrid(socketRef.current, paneRef.current) && !(inUse() && sizesPty());
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = { ...colors };
  }, [colors]);

  // the font follows too, and a font change moves the grid. xterm measures the cell (and the DOM
  // renderer its glyph widths) when fontFamily or fontSize changes, and setting the same value
  // again changes nothing: so a chosen family is set only once its faces loaded, or the cell would
  // stay measured from a fallback
  const fontFamily = terminalFontStack(terminalFontFamily);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    let superseded = false;
    const apply = (): void => {
      if (superseded || termRef.current !== term) return;
      const pinching = pinchingRef.current;
      const size = pinching ? baseFontRef.current : terminalFontSize;
      baseFontRef.current = size;
      // only a face that has loaded: one still loading would be measured as its fallback, so it is
      // set once it arrives (below)
      const family = measurableFontStack(openingFontStack(fontFamily));
      const fontChanged = term.options.fontSize !== size || term.options.fontFamily !== family;
      if (fontChanged) {
        term.options.fontSize = size;
        term.options.fontFamily = family;
      }
      const lineHeightChanged = fitLineHeight(term, terminalLineHeight);
      if (!fontChanged && !lineHeightChanged) return;
      if (observeRef.current || fixedGridRef.current || keepingWidth() || chatViewRef.current || keyboardHoldsRef.current(true) || keptUndriven()) {
        if (keepingWidth() || fixedGridRef.current || observeRef.current) followCursorRef.current();
        return;
      }
      try {
        fitRef.current?.fit();
        fittedRef.current();
      } catch {
        return;
      }
      const pane = paneRef.current;
      if (!pinching && pane && sizesPty() && inUse()) socketRef.current?.resize(pane, term.cols, term.rows, true);
    };
    if (isFontSettled(fontFamily, terminalFontSize)) {
      apply();
      fontSettledRef.current.settle();
      if (openingFontStack(fontFamily) !== fontFamily) void monoFaceArrived(terminalFontSize).then(apply);
      return () => { superseded = true; };
    }
    void addServedFonts(terminalFontFamily).then(() => loadFontStack(fontFamily, terminalFontSize)).then(() => {
      if (superseded) return;
      markFontSettled(fontFamily, terminalFontSize);
      apply();
      fontSettledRef.current.settle();
      if (openingFontStack(fontFamily) !== fontFamily) void monoFaceArrived(terminalFontSize).then(apply);
    });
    return () => { superseded = true; };
  }, [terminalFontSize, fontFamily, terminalLineHeight]);

  // the grid must re-fit when the lens switches back: the chat lens covered it, and a
  // resize while covered may have been skipped by a zero-size layout
  useEffect(() => {
    if (chatView) {
      const pane = paneRef.current;
      if (pane) socketRef.current?.releaseSize(pane);
      const shared = sharedGridRef.current;
      const hidden = termRef.current;
      if (shared && hidden && !observeRef.current && (hidden.cols !== shared.cols || hidden.rows !== shared.rows)) hidden.resize(shared.cols, shared.rows);
      return;
    }
    // Into the terminal from the chat: the history this browser keeps (a herdr-core server's terminal-history) shows
    // its newest rows, once per switch, unless a selection is being made in it. herdr's own view is shared with its
    // other clients (its TUI, other browsers): a lens switch here is no reason to move theirs, so that view stays
    // where it is and the way to the bottom shows over it (components/TerminalViewportTools.tsx)
    const landAtBottom = (): void => {
      const shown = termRef.current;
      if (shown && !terminalScreen(shown).hasSelection()) shown.scrollToBottom();
    };
    const reclaim = paneRef.current && socketRef.current?.canRequestWindowsFit(paneRef.current);
    if (observeRef.current || keepingWidth() || (fixedGridRef.current && !reclaim) || keptUndriven()) { landAtBottom(); return; }
    if (keyboardHoldsRef.current(true)) { landAtBottom(); return; }
    const term = termRef.current;
    try {
      fitRef.current?.fit();
      fittedRef.current();
    } catch {
      landAtBottom();
      return;
    }
    landAtBottom();
    const pane = paneRef.current;
    if (pane && term && sizesPty() && inUse()) socketRef.current?.resize(pane, term.cols, term.rows, true);
    if (activeRef.current && (!autoSelected || peekRef.current !== null) && !coarseRef.current && !modalOpen() && !findOpenRef.current && !typeAheadFocused()) term?.focus();
  }, [chatView]);

  const wasShown = useRef(shown);
  useEffect(() => {
    if (wasShown.current === shown) return;
    wasShown.current = shown;
    const pane = paneRef.current;
    if (!pane || observeRef.current || fixedGridRef.current || keepingWidth() || chatViewRef.current) return;
    if (!shown) {
      socketRef.current?.keepSize(pane);
      const hidden = termRef.current;
      if (hidden && takeKeptCoreGrid(hidden, socketRef.current, pane, sharedGridRef.current)) followCursorRef.current();
      return;
    }
    // A cached tab returning from released state runs fit() + attach() inside presence.resume()
    // in the same commit; skip the duplicate synchronous reflow and resize round-trip here.
    if (releasedRef?.current === true || keyboardHoldsRef.current(true) || keptUndriven()) return;
    const term = termRef.current;
    try {
      fitRef.current?.fit();
      fittedRef.current();
    } catch {
      return;
    }
    if (term && sizesPty() && inUse()) socketRef.current?.resize(pane, term.cols, term.rows, true);
  }, [shown]);

  const wasFollowing = useRef(follow);
  useEffect(() => {
    if (wasFollowing.current === follow) return;
    wasFollowing.current = follow;
    const pane = paneRef.current;
    const term = termRef.current;
    if (!pane || !term || observeRef.current || fixedGridRef.current || keepingWidth()) {
      if (fixedGridRef.current || observeRef.current || keepingWidth()) followCursorRef.current();
      return;
    }
    if (follow) {
      socketRef.current?.keepSize(pane);
      const shared = sharedGridRef.current;
      if (shared && (term.cols !== shared.cols || term.rows !== shared.rows)) term.resize(shared.cols, shared.rows);
      followCursorRef.current();
      return;
    }
    followCursorRef.current();
    if (chatViewRef.current || keyboardHoldsRef.current(true) || keptUndriven()) return;
    try {
      fitRef.current?.fit();
      fittedRef.current();
    } catch {
      return;
    }
    if (sizesPty() && inUse()) socketRef.current?.resize(pane, term.cols, term.rows, true);
  }, [follow]);

  const wasKeepingWidth = useRef(keepWidth);
  useEffect(() => {
    if (wasKeepingWidth.current === keepWidth) return;
    wasKeepingWidth.current = keepWidth;
    const pane = paneRef.current;
    const term = termRef.current;
    if (!pane || !term || observeRef.current) {
      if (observeRef.current) followCursorRef.current();
      return;
    }
    if (keepWidth) {
      const socket = socketRef.current;
      const drove = socket !== null && !socket.keepsSize(pane);
      socket?.keepSize(pane);
      if (drove && !fixedGridRef.current && !releasedRef?.current && !chatViewRef.current
        && !socket.hasTerminalHistory() && !socket.offersWindowsFit(pane) && reattachRef?.current) {
        // herdr's TUI keeps a pane at the attach's width until the attach ends; detaching and
        // reattaching with keep_size lets herdr give the pane its own width back, and announces it.
        socket.detach(pane);
        retireOutputRef?.current();
        reattachRef.current();
      } else {
        const shared = sharedGridRef.current;
        if (shared && (term.cols !== shared.cols || term.rows !== shared.rows)) term.resize(shared.cols, shared.rows);
      }
      followCursorRef.current();
      return;
    }
    followCursorRef.current();
    const reclaim = Boolean(socketRef.current?.canRequestWindowsFit(pane));
    if ((fixedGridRef.current && !reclaim) || chatViewRef.current || keyboardHoldsRef.current(true) || keptUndriven()) return;
    try {
      fitRef.current?.fit();
      fittedRef.current();
    } catch {
      return;
    }
    if (sizesPty() && inUse()) socketRef.current?.resize(pane, term.cols, term.rows, true);
  }, [keepWidth]);
}
