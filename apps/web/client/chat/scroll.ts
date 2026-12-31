import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { offBy } from "../moves.ts";

/**
 * Whether the box hangs on its lower end (`flex-direction: column-reverse`), so that the browser holds that, and what is read where
 * something comes in above. In Chrome it stands, and this script holds both: a wheel moves a box by an animation there, and what
 * changes the height of one that hangs throws it by as much. In Safari one that stands is thrown where a script scrolls it.
 */
export const HANGS = !navigator.userAgent.includes("Chrome/");
/** So near the end, a reader has seen what stands there. */
const NEAR = 32;
/** What comes in is followed only from the very end: whoever has gone up a little reads there. The browser rounds. */
const AT_END = 4;
/** So far below the upper edge stands what somebody looked for. */
const UPPER = 80;
/** By less than this it stands off that: where it was the first row that is drawn there was less room above it, and browsers round. */
const OFF = 24;
/** So much further up what it opened stands clear of the button that leads to the end. */
const CLEAR = 40;
/** So long after one of its sizes a phone that is turned may tell of the other one. */
const TURNS_MS = 1_000;
/** By less no keyboard changes it. */
const KEYBOARD = 100;
/** So long after a finger is lifted its tap may still be on the way to what it was on. */
const TAPS_MS = 300;
/** So long after the PC answered older rows are read for the place that was left: later somebody reads at the end already. */
const LEFT_MS = 5_000;

/** Where somebody left a chat above its end: the first row on the screen, and how far below the edge its words stood. `out`: it stood out of a turn that was closed. `next`: that is the row after it, which was still written and has no name that holds. `sized`: how it stood after the chat had become lower or higher, for whoever comes back while it is as high as that. */
interface Place { row: string; below: number; out?: true; next?: true; at?: Spot; sized?: Omit<Place, "sized"> & { height: number } }
/** The block in that row that stood at the edge (`Block`), by its place among the elements and what is written in it: until the page's letters are here a long answer is higher or lower, and other words stand so far below its beginning. */
interface Spot { path: number[]; until?: number; words: number; offset: number; part: number }
/** Those that were left last, also over a reload of this window. */
const PLACES = "ovis:next-places", MOST = 100, SAVE_MS = 300;
const places = new Map<string, Place>(kept());
function kept(): [string, Place][] {
  try {
    const all = JSON.parse(sessionStorage.getItem(PLACES) ?? "[]") as [string, Place][];
    return all.filter(([key, { row, below }]) => typeof key === "string" && typeof row === "string" && typeof below === "number");
  } catch { return []; /* what is there is not from here */ }
}
let saving: ReturnType<typeof setTimeout> | undefined;
function save(): void {
  clearTimeout(saving);
  try { sessionStorage.setItem(PLACES, JSON.stringify([...places].slice(-MOST))); } catch { /* until the page is closed */ }
}
// a phone may end a page that is out of sight without another word
for (const over of ["pagehide", "visibilitychange"]) window.addEventListener(over, save, true);
/** The row at which somebody left this chat above its end, unless its turn was closed there. */
export const leftAt = (key: string): string | undefined => { const place = places.get(key); return place?.out ? undefined : place?.row; };
/** The row at which somebody left this chat above its end, also where its turn was closed there; undefined at the end. */
export const isLeft = (key: string): string | undefined => places.get(key)?.row;
/** Keeps it as the last one that was left, or forgets it: whoever is at the end left none. */
function leave(key: string, place?: Place): void {
  places.delete(key);
  if (place) places.set(key, place);
  // Safari keeps nothing that is written as somebody goes on to an address they have typed
  clearTimeout(saving);
  saving = setTimeout(save, SAVE_MS);
}

/**
 * Keeps what is read where it is, and by `key` where it was, until the window is closed. The first row on the screen is
 * remembered, and put back where it was; at the end that is held. Where the chat hangs on it (`HANGS`), only what grows below
 * a reader has to be made up for. `settle` does so at once, for whoever is about to change the rows. `round`: another one where
 * all rows may be others. `sees`: called as somebody goes on from the end. They saw what stands there, also where the place they had left was looked for until then.
 */
export function useReading(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, key: string | null, round?: number, sees?: RefObject<() => void>): { atEnd: boolean; /** Says whether somebody scrolled, and not only this. */ onScroll: () => boolean; toEnd: () => void; settle: () => boolean; /** The same before older rows come in. */ halt: () => void; /** What was pressed may open: its line stays where it is, and what it opens comes into sight. */ onPress: (target: Element) => void; /** Brings a row to the reader; false where it is not here. `below`: how far under the upper edge it is to stand, where that is not where a found one does. */ toRow: (id: string, below?: (row: HTMLElement) => number | undefined) => boolean; /** Whether it begins above what was brought to the reader last. */ isAbove: (row: Element) => boolean; /** Asked once the PC has told what is new: whether older rows are to be read, where there are `more`, for the place that was left. */ seeks: (more: boolean) => boolean; /** Somebody is on the way back to where they left it: all that is here is drawn at once, or their row is not there. */ returns: () => boolean; under: RefObject<boolean>; /** What is held: with something, what comes now is not read yet, also near the end. */ held: RefObject<object | null> } {
  const [now, setNow] = useState<{ key: string | null; end: boolean }>({ key: null, end: true });
  /** Where it was left holds from the first moment on. */
  const atEnd = now.key === key ? now.end : key === null || !places.has(key);
  const setAtEnd = useCallback((end: boolean): void => setNow((now) => now.key === key && now.end === end ? now : { key, end }), [key]);
  /**
   * The first row on the screen, and where it stood while the box ended at `foot`, was scrolled to `at`, and could be as far
   * as `last`. `nameless`: it was still written, and the place could not be noted by it.
   */
  const held = useRef<Holding | null>(null);
  /** What was held as the box began to get another size, until no more is told of that or somebody goes elsewhere. `wide`: it got another width, which no keyboard does. `words`: what stood last in the chat then (`wordsAt`). */
  const turns = useRef<{ from: Holding; wide: boolean; until: number; words: string } | null>(null);
  /** What was read in each size that the box has stood in since somebody went elsewhere last (`sizeOf`): once it has that one again, it stands there as it did, whatever came between. */
  const stood = useRef(new Map<string, Holding & { below: number }>());
  /** The size it has, and since when: always, where somebody scrolled in it or came back to it. What a phone only passes on its way is no size to come back to. */
  const sized = useRef({ size: "", since: -Infinity });
  /** Where a box that stands was at its end last. While a row is held nobody asks for it. */
  const ended = useRef<End>({ at: 0, last: 0, rest: 0, width: 0, height: 0 });

  /** The line that somebody pressed to open something, until that is there: `within` what it opens in, and so far below its beginning. */
  const pressed = useRef<{ line: Element; within: Element; below: number } | null>(null);
  /** The first line that somebody pressed at the end of the chat, until they scroll: what it opened may lead above the end, and they belong there all the same. */
  const fromEnd = useRef<Element | null>(null);
  /** The place somebody left whose row is not here yet, or has too little above it: the PC may tell of it in a moment. `since`: when it was first asked for more, or the row was there. */
  const left = useRef<Place & { since: number | null } | null>(null);
  /** What stands open in that row is still fetched, and the line that was read in it is not there yet. */
  const loads = useRef(false);

  /** Whether somebody reads after what is left out, and comes to it from there. While it is on the screen that stays as it was. */
  const under = useRef(true);

  /** Words are being marked: also at the end they stay under the finger. `follows`: how much was left below then, until somebody scrolls away from the end. `passed`: whoever has gone on to the end is done with those words. */
  const marking = useRef(false), follows = useRef<number | null>(null), passed = useRef(false);

  /** Whether letters of the page were still on their way at the last look. */
  const letters = useRef(false);

  /** The height that the box had last. */
  const high = useRef(0);

  /** Where this script put the box last to hold what is read, which the browser tells as a scroll, too. */
  const byScript = useRef<number | null>(null);
  const put = useCallback((box: HTMLElement, at: number): void => { box.scrollTop = at; byScript.current = box.scrollTop; }, []);
  /** `rest`: whoever has begun to go up slowly is left so far from it. */
  const toFoot = useCallback((rest = 0): void => {
    const box = scroller.current;
    if (!box) return;
    put(box, HANGS ? -rest : lastOf(box) - rest);
    ended.current = endOf(box, rest);
  }, [scroller, put]);

  const toEnd = useCallback((): void => {
    held.current = left.current = pressed.current = fromEnd.current = follows.current = turns.current = null;
    stood.current.clear();
    marking.current = false;
    passed.current = true;
    if (key !== null) leave(key);
    setAtEnd(true);
    toFoot();
  }, [key, setAtEnd, toFoot]);

  /** `scrolled`: by somebody, who left it here. Where only the window or a line in it became another size they did not. */
  const hold = useCallback((scrolled = true): void => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    const edge = box.getBoundingClientRect().top, gap = gapIn(rows), at = gap?.getBoundingClientRect();
    if (at && at.top <= edge) under.current = true; else if (at && at.top >= edge + box.clientHeight) under.current = false;
    const near = restIn(box) < NEAR, end = restIn(box) < AT_END && !marking.current && !pressed.current;
    if (!held.current) sees?.current();
    left.current = null;
    if (scrolled) { turns.current = null; stood.current.clear(); sized.current.since = -Infinity; }
    if (end) fromEnd.current = null;
    // where nobody scrolled, what was wanted holds, and not what the browser made of it
    if (end && (held.current || box.scrollTop !== ended.current.at)) ended.current = endOf(box);
    setAtEnd(near);
    // more comes in between it and the rows after it, where those are read, and so below the line of a turn that is open
    const row = end ? undefined : readFrom(at && at.bottom > edge && under.current ? gap!.nextElementSibling ?? undefined : drawnFrom(firstBelow(rows.children, edge), box));
    held.current = row ? heldIn(box, row) : null;
    // whoever follows the end is there again when they come back
    const place = row && follows.current === null && !fromEnd.current ? placeOf(row, topOf(row) - topOf(box), held.current?.block) : undefined, was = key === null || scrolled ? undefined : places.get(key);
    // a keyboard goes again, and with it what it did to the place where they had scrolled to
    if (key !== null) leave(key, was && place ? { ...was, sized: { ...place, height: box.clientHeight } } : place);
  }, [scroller, content, key, setAtEnd, sees]);

  const rowOf = useCallback((id: string) => Array.from(content.current?.children ?? []).find((one) => idOf(one) === id) as HTMLElement | undefined, [content]);
  /** Brings a row to its place. "short": what is read so far begins before it gets so far down; null: it is not here. */
  const stand = useCallback(({ sized, ...place }: Place): "there" | "short" | null => {
    // the turn that the row of another height is in may be closed again
    const box = scroller.current, { row: id, below: words, next, at } = sized && sized.height === box?.clientHeight && rowOf(sized.row) ? sized : place, named = rowOf(id), row = next ? named?.nextElementSibling as HTMLElement | null : named;
    // below the last row stands only the line that says how the agent stands
    if (!box || !row || !idOf(row)) return null;
    const gap = gapIn(content.current!);
    under.current = !gap || (gap.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    // before it is drawn: a row that was as high as the browser guessed may have been left where all of it is out of sight by now
    const height = (): number => row.getBoundingClientRect().bottom - offBy(row) - topOf(row), below = words - roomIn(row), isLower = below < -height();
    // of what was not on the screen yet the browser only guesses how high it is, and where the row stands by that
    drawFrom(row, box.clientHeight - below);
    // what was open in it when it was left may not be any more
    const to = isLower && below < -height() ? NEAR - height() : below;
    const block = at && !isBusy(row) && !isWritten(row) ? spotIn(row, at) : undefined, off = (): number => block ? offOf(box, block) : topOf(row) - topOf(box) - to;
    box.scrollTop += off();
    held.current = restIn(box) < AT_END ? null : { ...heldIn(box, row), ...!block && { byRow: true } };
    ended.current = endOf(box);
    setAtEnd(restIn(box) < NEAR);
    loads.current = isLower && isBusy(row);
    return loads.current || off() < -1 ? "short" : "there";
  }, [scroller, content, rowOf, setAtEnd]);
  /** Goes to the place that was left once its row is here. `over`: it is waited for no longer. */
  const isBack = useCallback((over = false): boolean => {
    const { current } = left;
    if (!current) return false;
    const late = current.since !== null && Date.now() - current.since > LEFT_MS, stands = late ? null : stand(current);
    // older ones are read also for the room above it, and what is still written the PC tells beside them
    if (stands === "there" || late || (over && !current.next && !loads.current)) { left.current = null; setNow((now) => ({ ...now })); }
    // where it stands by now is where they read it
    if (late && held.current) hold();
    // whoever has come so far without it is at the end now
    if (!stands && !left.current && !held.current && key !== null) leave(key);
    return stands !== null;
  }, [key, stand, hold]);

  /** What a press opened further down than the chat is seen comes up, as far as its line has room. */
  const reveal = useCallback((): void => {
    const box = scroller.current, rows = content.current, press = pressed.current;
    if (!box || !rows || !press?.within.isConnected) return;
    const all = press.within.getBoundingClientRect(), { top } = press.line.isConnected ? press.line.getBoundingClientRect() : all, turn = (press.within as HTMLElement).dataset["turn"];
    // what the line of a turn stands for are rows of their own, below it
    const { bottom } = (turn === undefined ? undefined : Array.from(rows.children).findLast((row) => turnOf(row) === turn)?.getBoundingClientRect()) ?? all;
    // a line that stands after what came was the end of what is read, and that goes on where it stood
    if (top - all.top > press.below + 1) return;
    const rest = restIn(box), hidden = bottom - rows.getBoundingClientRect().bottom + rest, up = hidden + CLEAR, room = top - box.getBoundingClientRect().top;
    if (hidden < 1) return;
    // all the way to the end, which is followed, where little is left below and the line is still seen from there
    const by = rest - up < UPPER && rest <= room ? rest : Math.min(up, room - UPPER);
    if (by < 1) return;
    box.scrollTop += by;
    hold();
  }, [scroller, content, hold]);

  /** Whatever the held row moved beyond what was scrolled, something grew or shrank: below it where the box hangs, above it where it stands. Says whether anybody scrolled. */
  const keep = useCallback((): boolean => {
    const box = scroller.current;
    if (!box) return true;
    const turned = turns.current;
    // a phone that tells of its width first is for a moment so large that all that is left fits: that was no end that somebody went to.
    // Where words have come there since, it is one that they follow
    if (!held.current && turned?.wide && performance.now() < turned.until && turned.from.row.isConnected && pageSize().height !== turned.from.page.height && wordsAt(content.current) === turned.words) {
      held.current = turned.from;
      if (key !== null) leave(key, placeOf(turned.from.row, turned.from.top - topOf(box), turned.from.block));
    }
    const now = held.current;
    if (loads.current && !(left.current && now && isBusy(now.row))) {
      loads.current = false;
      // that it could not be read may make nothing higher, and then only the scroll of somebody who goes on tells of it: they read from there. Elsewhere each change is told
      if (HANGS && now && Math.abs(box.scrollTop - now.at) >= 1) left.current = null;
      if (isBack()) return false;
    }
    // as a keyboard comes, by which the box becomes lower. Not as it goes, which a finger does that reads back: that one is not to be let go
    if (now && box.clientHeight < high.current - KEYBOARD && box.clientWidth === now.width) stopRoll(box);
    high.current = box.clientHeight;
    const page = pageSize(), size = sizeOf(box.clientWidth, page), { size: before, since } = sized.current, isOther = size !== before, was = isOther ? stood.current.get(size) : undefined;
    if (isOther) {
      sized.current = { size, since: was ? -Infinity : performance.now() };
      const isKnown = performance.now() - since > TURNS_MS;
      if (isKnown && !now) stood.current.delete(before);
      if (isKnown && now && sizeOf(now.width, now.page) === before) stood.current.set(before, { ...now, below: now.top - topOf(box) });
    }
    // at the end somebody may have followed what came meanwhile: they go on there
    if (was?.row.isConnected && (now || Math.abs(lastOf(box) - was.last) < NEAR)) {
      turns.current = null;
      const { row, block, below } = was, moved = row.contains(block.element) ? spanOf(block).top - box.getBoundingClientRect().top - block.offset : topOf(row) - topOf(box) - below;
      if (Math.abs(moved) >= 1) put(box, box.scrollTop + moved);
      held.current = heldIn(box, row);
      if (key !== null) leave(key, placeOf(row, topOf(row) - topOf(box), held.current.block));
      setAtEnd(restIn(box) < NEAR);
      return false;
    }
    if (!now) {
      if (isBack() || HANGS) return true;
      const { at, last, rest, width, height } = ended.current, end = lastOf(box), to = box.scrollTop, isSame = width === box.clientWidth && height === box.clientHeight;
      // whoever has gone up in this very moment reads there. From the end of a box that became higher the browser goes back by itself
      if (isSame && to < Math.min(at, end) - 2) hold(); else if (!isSame || end !== last) toFoot(rest);
      return true;
    }
    const isWide = now.width > 0 && box.clientWidth > 0 && box.clientWidth !== now.width, isHigh = page.height !== now.page.height, isBeside = isWide && !isHigh && page.width === now.page.width;
    if (isWide || isHigh) {
      const turn = turns.current && performance.now() < turns.current.until && turns.current.from.row.isConnected ? turns.current : null;
      // a phone that is turned may tell of its height and its width one after the other: what was read before both is what is read.
      // Where they come at once, a height from before them was that of a keyboard. And once a width has come, what is held stands right, and goes on with what grows
      const from = turn && !turn.wide && !isBeside && !(isWide && isHigh) ? turn.from : { ...now }, wide = isWide || turn?.wide === true;
      // and once both are told, the next one is that of a keyboard again. What only stands beside the chat has turned nothing
      if (!isBeside) turns.current = wide && isHigh ? null : { from, wide, until: performance.now() + TURNS_MS, words: wordsAt(content.current) };
      now.page = page;
      // width changed (turned phone, narrower window, box opened beside): hold the block at the upper edge instead of shifting with the foot
      if (wide && from.row.isConnected) {
        const { row, top, block } = from, moved = row.contains(block.element) ? offOf(box, block) : topOf(row) - top;
        if (Math.abs(moved) >= 1) put(box, box.scrollTop + moved);
        const nextTop = topOf(row);
        held.current = { ...from, went: now.went, top: nextTop, foot: footOf(box), at: box.scrollTop, last: lastOf(box), width: box.clientWidth, page };
        left.current = null;
        const place = placeOf(row, nextTop - topOf(box), block);
        if (place && key !== null && places.has(key)) leave(key, place);
        setAtEnd(restIn(box) < NEAR);
        return now.went;
      }
    }
    const { row, top, foot, at, last, nameless } = now, end = lastOf(box), to = box.scrollTop, side = HANGS ? 1 : -1, off = (from: number): number => side * (to - from);
    // whoever has come down to where the end was as they set out is at the end, also where something has come below that by now
    if (to - at >= 1 && restAt(to, last) < AT_END && !marking.current) { toEnd(); return true; }
    // rows are taken for higher than they are until they come near. Where they turn out lower there can be less to scroll
    // than up to here, and the browser goes back to where that ends: nobody scrolled so far, but for a bounce past the end.
    // From the end of a box that stands it may have gone on by now, as for whoever marks words over the upper edge
    const ends = HANGS ? to : end, taken = HANGS && off(end) > 1 ? 0 : side * Math.max(0, Math.min(side * (ends - at), side * (ends - last)));
    // what was written and never said leaves nothing to read there
    if (!row.isConnected && nameless) { toEnd(); return false; }
    // it became another one, as a stretch of work that goes on further up. That is above what is read, which stays as far from the end as it was
    if (!row.isConnected) { if (!HANGS) put(box, end - restAt(to - taken, last)); hold(); return false; }
    // and all of it goes with the lower end of the box, as where a keyboard comes, or what is pressed to answer
    const scrolled = to - at - taken, wanted = top - scrolled + footOf(box) - foot, moved = topOf(row) - wanted, grew = HANGS ? -moved : end - last - moved;
    // where the rows changed in the same moment, the browser tells of a scroll only after this saw it
    const went = now.went || Math.abs(scrolled) >= 1;
    // the page's letters take the place of others, and all that is written gets another height: also what stands in the row above the words that are read
    const isLoading = document.fonts.status === "loading", isLettered = isLoading || letters.current;
    letters.current = isLoading;
    if (isLettered && !went && !nameless && !now.byRow && row.contains(now.block.element)) {
      const off = offOf(box, now.block);
      if (Math.abs(off) >= 1) {
        put(box, to + off);
        held.current = { ...now, top: topOf(row), foot: footOf(box), at: box.scrollTop, last: lastOf(box) };
        setAtEnd(restIn(box) < NEAR);
        return false;
      }
    }
    if (nameless && !isWritten(row)) {
      now.nameless = false;
      if (key !== null) leave(key, placeOf(row, wanted - topOf(box)));
    }
    // what somebody opened there moved the end so little out of sight that no button tells of it: they go on with it
    if (grew >= 2 && fromEnd.current && !pressed.current && !marking.current && Math.abs(scrolled) < 1 && restAt(at, last) < NEAR) { toFoot(); hold(false); return false; }
    if (Math.abs(moved) < 2 && taken === 0) { if (!went && end !== last) now.block = blockIn(box, row); now.last = end; setAtEnd(restIn(box) < NEAR); return went; }
    if (Math.abs(moved) >= 2) put(box, to + moved);
    // the wanted place and not the one it got: WebKit scrolls by whole pixels, and what it drops would add up. And what
    // cannot be reached at the very beginning can be once older ones have come in
    held.current = { ...now, top: wanted, foot: footOf(box), at: box.scrollTop, last: lastOf(box), went, block: went ? now.block : blockIn(box, row) };
    setAtEnd(restIn(box) < NEAR);
    return went;
  }, [scroller, key, hold, isBack, setAtEnd, put, toFoot, toEnd]);
  const settle = useCallback((): boolean => { const scrolled = keep(); if (scrolled && held.current) pressed.current = fromEnd.current = null; reveal(); return scrolled; }, [keep, reveal]);
  // Safari counts a wheel or a PageUp that is still on its way from the top, and would go on by as much as the rows are high that come in there. Under a finger it goes by itself
  const halt = useCallback((): void => { const box = scroller.current; if (HANGS && box && !matchMedia("(pointer: coarse)").matches) box.scrollTo(0, box.scrollTop); settle(); }, [scroller, settle]);

  // a scroll can be told before the growth of the same moment is: to hold the row where it is now would lose its place
  const onScroll = useCallback((): boolean => {
    const box = scroller.current, row = held.current, isOurs = box?.scrollTop === byScript.current;
    // a box that gets another size may have less to scroll, and the browser takes it back to where that ends. Anywhere else somebody scrolled in the same moment
    const isTaken = !!box && !!row && (row.width !== box.clientWidth || row.page.height !== pageSize().height) && Math.abs(box.scrollTop - lastOf(box)) < 2;
    // where only `settle` or the browser scrolled, the place that is wanted stays the same, also one out of reach for now.
    // The rows that this brought near have their own height only by now
    const scrolled = settle(), rest = scroller.current ? restIn(scroller.current) : 0;
    if (scrolled && marking.current) follows.current = rest < AT_END ? rest : null;
    // the end is only where the place that was left is waited for
    if (left.current && !held.current ? rest >= AT_END : scrolled || rest < AT_END) hold(stood.current.size === 0 || !(isOurs || isTaken || (!row && rest < AT_END)));
    return !isOurs;
  }, [scroller, settle, hold]);

  useLayoutEffect(() => {
    const box = scroller.current, rows = content.current;
    if (!box || !rows) return;
    // also for what grows by itself, as a picture that has loaded or a line that was opened, and for what stands above the rows
    let told = false, width = box.clientWidth;
    const sizes = new ResizeObserver((changed) => {
      // the box itself: a keyboard came or went, and what is on the screen then is the new place. At first it tells of both, and nothing came
      const isNew = told && changed.some(({ target }) => target === box), wider = isNew && width > 0 && box.clientWidth > 0 && box.clientWidth !== width;
      if (box.clientWidth > 0) width = box.clientWidth;
      if (!isNew || held.current || stood.current.size > 0 || !HANGS) settle();
      if (isNew && !left.current && (!wider || restIn(box) < AT_END)) hold(false);
      told = true;
    });
    sizes.observe(rows.parentElement!, { box: "border-box" });
    sizes.observe(box);
    // and at each change, also of what stands around the box: where there is less for a moment and as much again before anybody
    // looks, the browser has taken the box back meanwhile, and it seems that somebody has gone up
    const changes = new MutationObserver(() => { settle(); }), around = box.closest(".chat")!.parentElement!, heard = new AbortController(), { signal } = heard;
    // whoever writes already goes on with what they see: the place that was left does not come under their eyes any more. Where its row is not here yet it still does
    around.addEventListener("beforeinput", () => { if (!held.current) turns.current = null; if (left.current && held.current) { settle(); hold(); } }, { signal });
    if (!HANGS) {
      changes.observe(around, { childList: true, characterData: true, subtree: true });
      // so it is within an edit, which takes out the words that it replaces first. Nobody scrolls meanwhile. A file that is chosen is no edit
      let at: number | null = null;
      around.addEventListener("beforeinput", () => { at = box.scrollTop; }, { signal });
      around.addEventListener("input", (event) => { if (at !== null && event instanceof InputEvent) put(box, at); at = null; }, { signal, capture: true });
    }
    return () => { sizes.disconnect(); changes.disconnect(); heard.abort(); };
  }, [scroller, content, hold, settle, put]);

  useEffect(() => {
    let down = false, lifted: ReturnType<typeof setTimeout> | undefined;
    const look = (still = false): void => {
      const box = scroller.current, rows = content.current, chosen = getSelection(), now = down || !!document.activeElement?.closest("[data-holds]") || (!passed.current && !!rows && !!chosen && !chosen.isCollapsed && chosen.getRangeAt(0).intersectsNode(rows));
      if (!box || marking.current === now) return;
      // what grew since the last look moves nothing. Where the box hangs what stands below that has not moved yet, and to make up for it would move
      // it between the two ends of a quick tap, which then finds something else: under a finger that has just come down it stays as it is
      if (still && HANGS) hold(false); else settle();
      marking.current = now;
      const from = follows.current;
      if (now) {
        // above the end a row is held anyway, and nobody is led back but who belongs there
        if (held.current && restIn(box) >= (fromEnd.current ? NEAR : AT_END)) return;
        follows.current = restIn(box);
        hold();
      } else if (from !== null) {
        follows.current = null;
        // what came meanwhile is followed again
        if (restIn(box) > from + 1) toEnd(); else hold();
      }
    };
    const anew = (): void => { passed.current = false; look(); };
    const press = ({ target, pointerType, button }: PointerEvent): void => {
      // whoever goes on from the end, as to the message box and its keyboard, is there by now, and not where they were before a turn
      if (!held.current) turns.current = null;
      if (!content.current?.contains(target as Node)) return;
      // whoever is at something here is led nowhere else, and it stays under their finger
      if (left.current) { settle(); hold(); }
      if (pointerType === "mouse" && button === 0) { down = true; anew(); }
    };
    const release = (): void => { clearTimeout(lifted); lifted = undefined; down = false; look(); };
    const heard = new AbortController(), { signal } = heard;
    const lift = (): void => { lifted = setTimeout(release, TAPS_MS); };
    // a finger that rests there may be about to read back, and nothing that comes in takes along what it is on. That it scrolls is no end of it,
    // and its end is told to what it began on, also where that is gone by then
    const touched = ({ target, touches }: TouchEvent): void => {
      if (touches.length > 1 || !scroller.current?.contains(target as Node)) return;
      clearTimeout(lifted);
      lifted = undefined;
      down = true;
      look(true);
      for (const over of ["touchend", "touchcancel"]) target!.addEventListener(over, lift, { once: true, signal });
    };
    document.addEventListener("selectionchange", anew, { signal });
    document.addEventListener("pointerdown", press, { signal });
    document.addEventListener("touchstart", touched, { signal, passive: true });
    window.addEventListener("click", () => { if (lifted !== undefined) release(); }, { signal, capture: true });
    // a press that opens the menu of the browser may not be told to end
    for (const over of ["pointerup", "pointercancel", "contextmenu"] as const) window.addEventListener(over, ({ pointerType }) => { if (pointerType !== "touch" || over === "contextmenu") release(); }, { signal });
    return () => { heard.abort(); clearTimeout(lifted); marking.current = false; };
  }, [scroller, content, hold, settle, toEnd]);
  const begin = useCallback((): void => {
    const place = key === null ? undefined : places.get(key), stands = place ? stand(place) : null;
    left.current = pressed.current = fromEnd.current = null;
    stood.current.clear();
    if (stands === "there") return;
    if (stands === null) {
      drawFrom(content.current?.lastElementChild, scroller.current?.clientHeight ?? 0, true);
      toEnd();
    }
    // it holds until it is known that it is gone, or somebody goes on: the page may be loaded anew before
    if (key !== null && place) { left.current = { ...place, since: stands && Date.now() }; leave(key, place); }
  }, [scroller, content, key, stand, toEnd]);
  // another conversation begins where it was left, or at its end, whatever was read in the one before
  useLayoutEffect(begin, [begin]);
  // and what is read is looked for again where the PC has told a newest page that begins further down
  useLayoutEffect(() => { if (held.current && !held.current.row.isConnected) begin(); }, [begin, round]);
  const toRow = useCallback((id: string, below?: (row: HTMLElement) => number | undefined): boolean => {
    const row = rowOf(id);
    if (!row || !scroller.current) return false;
    stopRoll(scroller.current);
    if (stand({ row: id, below: (below?.(row) ?? UPPER) + roomIn(row) }) === null) return false;
    left.current = pressed.current = fromEnd.current = follows.current = turns.current = null;
    stood.current.clear();
    if (key !== null && held.current) leave(key, placeOf(held.current.row, held.current.top - topOf(scroller.current!)));
    return true;
  }, [scroller, key, rowOf, stand]);
  const isAbove = useCallback((row: Element): boolean => topOf(row) < topOf(scroller.current!) + UPPER - OFF, [scroller]);
  const onPress = useCallback((target: Element): void => {
    const line = target.closest("[aria-expanded], details > summary"), within = line?.closest("figure, li, .work, .me, .row"), box = scroller.current;
    if (!line || !within || !box) return;
    // what grew since the last look moves nothing
    settle();
    if (line.matches("[aria-expanded=true], [open] > summary")) {
      const own = line.closest("[data-id]"), turn = (within as HTMLElement).dataset["turn"], last = turn === undefined ? undefined : Array.from(content.current!.children).findLast((row) => turnOf(row) === turn);
      if (last) { drawFrom(last.nextElementSibling, box.clientHeight); settle(); }
      // the rows that it stands for go, and it stays under the finger
      if (held.current && own && readFrom(own) !== own) held.current = heldIn(box, own);
      // whoever closes again what they opened at the end is there again, also where more has come since, as long as the line is still seen from there
      if (line === fromEnd.current) requestAnimationFrame(() => { settle(); if (line === fromEnd.current && restIn(box) <= topOf(line) - topOf(box)) toEnd(); });
      return;
    }
    const press = pressed.current = { line, within, below: line.getBoundingClientRect().top - within.getBoundingClientRect().top };
    if (!held.current) fromEnd.current ??= line;
    // also at the end, where what grows goes up
    hold();
    // what the line of a turn stands for are rows of their own
    const turn = (within as HTMLElement).dataset["turn"], loads = (): boolean => within.isConnected && (isBusy(within) || (turn !== undefined && Array.from(content.current?.children ?? []).some((row) => turnOf(row) === turn && isBusy(row))));
    const look = (): void => {
      if (pressed.current !== press) return;
      // it is still fetched
      if (loads()) { requestAnimationFrame(look); return; }
      settle();
      pressed.current = null;
      // where nothing had to go down for it, the end is followed again. And older steps of a turn come in above those that it opened
      if (restIn(box) < AT_END) hold(false); else if (held.current && readFrom(held.current.row) !== held.current.row) hold();
    };
    requestAnimationFrame(look);
  }, [scroller, content, hold, settle, toEnd]);
  const seeks = useCallback((more: boolean): boolean => {
    if (left.current) left.current.since ??= Date.now();
    isBack(!more);
    return more && left.current !== null && !loads.current;
  }, [isBack]);
  const returns = (): boolean => key !== null && (left.current !== null || (now.key !== key && places.has(key)));
  return { atEnd, onScroll, toEnd, settle, halt, onPress, toRow, isAbove, seeks, returns, under, held };
}

/** Something that is open in it has not come yet. */
const isBusy = (row: Element): boolean => row.querySelector("[aria-busy=true]") !== null;
const isWritten = (row: Element): boolean => row.getAttribute("aria-busy") === "true";
const idOf = (row: Element): string | undefined => (row as HTMLElement).dataset["id"];
/** Stops what still rolls after a finger: an iPhone goes on with it from where the box was, whatever a script has made of that meanwhile. */
export function stopRoll(box: HTMLElement): void {
  if (!HANGS || !matchMedia("(pointer: coarse)").matches) return;
  box.style.overflowY = "hidden";
  requestAnimationFrame(() => requestAnimationFrame(() => { box.style.overflowY = ""; }));
}
/** The line of the turn that it belongs to, which is open. */
const turnOf = (row: Element): string | undefined => (row as HTMLElement).dataset["within"];
/** The first row that is read from there on: of a turn that is open its first step, and not the line above that. */
function readFrom(row: Element): Element;
function readFrom(row: Element | undefined): Element | undefined;
function readFrom(row: Element | undefined): Element | undefined { const next = row?.nextElementSibling; return next && turnOf(next) !== undefined && turnOf(next) === idOf(row!) ? next : row; }
/** The room over its words, which it has within itself in a turn that is open and outside otherwise: the turn may have ended when somebody comes back. */
const roomIn = (row: Element): number => turnOf(row) === undefined ? 0 : parseFloat(getComputedStyle(row).paddingTop) || 0;
/** Of a row that stands so far below the edge; nothing where no row says where that is. A `block` may have been drawn anew since it was held. */
function placeOf(row: Element, below: number, block?: Block): Place | undefined {
  const next = isWritten(row), named = next ? row.previousElementSibling : row, id = named && idOf(named);
  return id ? { row: id, below: below + roomIn(row), ...(named as HTMLElement).dataset["out"] !== undefined && { out: true }, ...next && { next }, ...block && !next && block.element !== row && row.contains(block.element) && { at: spotOf(row, block) } } : undefined;
}

/** What stands at the upper edge: a block, or `until` the one nested in it only its own words above that, as of a list item with a list in it. */
interface Span { element: Element; until?: Element | undefined }
/** One inside a held row standing at the upper edge of the box: `offset` below that edge, or `part` of its own height where it begins above it. */
interface Block extends Span { offset: number; part: number }
/** `went`: somebody has scrolled since, and it is not noted yet where to. `page`: the size that all of the page had. `byRow`: it was put there by its row alone, and what is read stands at the edge only once the page's letters are here. */
interface Holding { row: Element; top: number; foot: number; at: number; last: number; nameless: boolean; went: boolean; width: number; page: { width: number; height: number }; block: Block; byRow?: true }
const isInline = (element: Element): boolean => /^(?:inline|contents)/.test(getComputedStyle(element).display);
/** What inside `root` stands at `edge`: descends into containers and stops at leaf blocks (paragraphs, headings, table rows, code figures), and at a container's own words. */
function blockAt(root: Element, edge: number): Span {
  const who = root.firstElementChild;
  let element = who?.hasAttribute("data-who") ? who.nextElementSibling ?? root : root;
  for (;;) {
    const style = getComputedStyle(element), next = style.display === "flex" && !style.flexDirection.startsWith("column")
      ? Array.from(element.children).find((child) => child.getBoundingClientRect().bottom > edge + 1)
      : firstBelow(element.children, edge + 1);
    if (!next) return { element };
    let until: Element | null = next;
    while (until && isInline(until)) until = until.nextElementSibling;
    if (until !== next || endOfWords(next.previousSibling) > edge + 1) return { element, until: until ?? undefined };
    if (next.matches("p, h1, h2, h3, h4, h5, h6, pre, figure, tr, hr")) return { element: next };
    element = next;
  }
}
/** How far down the words go that stand right in a container, and not in a block of their own. */
function endOfWords(node: Node | null): number {
  if (node?.nodeType !== Node.TEXT_NODE || !node.nodeValue!.trim()) return -Infinity;
  const words = document.createRange();
  words.selectNode(node);
  return words.getBoundingClientRect().bottom;
}
const spanOf = ({ element, until }: Span): { top: number; height: number } => {
  const { top, height } = element.getBoundingClientRect();
  return { top, height: until?.parentElement === element ? until.getBoundingClientRect().top - top : height };
};
const blockIn = (box: HTMLElement, row: Element): Block => {
  const edge = box.getBoundingClientRect().top, span = blockAt(row, edge), { top, height } = spanOf(span), offset = top - edge;
  return { ...span, offset, part: offset < 0 && height > 0 ? Math.min(1, -offset / height) : 0 };
};
/** How far a block stands from where it was: one that began above the edge had as much of its height there. */
const offOf = (box: HTMLElement, block: Block): number => { const { top, height } = spanOf(block); return top - box.getBoundingClientRect().top - (block.offset < 0 ? -block.part * height : block.offset); };
/** What is written there as a number: the words themselves are not kept beside the chat. */
function markOf(element: Element): number {
  let mark = 0;
  for (const sign of element.textContent) mark = Math.imul(mark, 31) + sign.codePointAt(0)! | 0;
  return mark;
}
function spotOf(row: Element, { element, until, offset, part }: Block): Spot {
  // from the last one: the name of who speaks comes in over the others later
  const path: number[] = [], nth = (one: Element): number => { const all = one.parentElement!.children; return all.length - Array.from(all).indexOf(one); };
  for (let one = element; one !== row; one = one.parentElement!) path.unshift(nth(one));
  return { path, ...until?.parentElement === element && { until: nth(until) }, words: markOf(element), offset, part };
}
/** Nothing where something else is written there by now. */
function spotIn(row: Element, { path, until, words, offset, part }: Spot): Block | undefined {
  let element: Element | undefined = row;
  for (const nth of path) element = element?.children[element.children.length - nth];
  return element && markOf(element) === words ? { element, until: until === undefined ? undefined : element.children[element.children.length - until], offset, part } : undefined;
}
/** A row as it stands there now. */
const heldIn = (box: HTMLElement, row: Element): Holding => ({ row, top: topOf(row), foot: footOf(box), at: box.scrollTop, last: lastOf(box), nameless: isWritten(row), went: false, width: box.clientWidth, page: pageSize(), block: blockIn(box, row) });

/** Where a row stands in the window, also while its pane is on its way there. Below the name of who speaks, which comes over it once what was before it is here. */
const topOf = (row: Element): number => { const who = row.firstElementChild; return (who?.hasAttribute("data-who") ? who.nextElementSibling ?? row : row).getBoundingClientRect().top - offBy(row); };

const footOf = (box: Element): number => box.getBoundingClientRect().bottom - offBy(box);

/** A keyboard and a turn change it, and not what stands around the box. */
const pageSize = (): { width: number; height: number } => { const { clientWidth: width, clientHeight: height } = document.getElementById("root")!; return { width, height }; };
/** The box in one size and another, which a keyboard and a turn go back and forth between. */
const sizeOf = (width: number, page: { width: number; height: number }): string => `${width} ${page.width} ${page.height}`;

/** How far the box can be scrolled now: one that hangs back to the beginning, one that stands on to its end. */
const lastOf = (box: HTMLElement): number => HANGS ? box.clientHeight - box.scrollHeight : box.scrollHeight - box.clientHeight;

/** How much is left below what is seen of a box that is scrolled to `at`, and could be as far as `last`. */
const restAt = (at: number, last: number): number => HANGS ? -at : last - at;
/** The last row of a chat and how much stands in it: another one once words have come. */
function wordsAt(rows: HTMLElement | null): string {
  const last = rows && Array.from(rows.children).findLast((row) => idOf(row));
  return last ? `${idOf(last)} ${last.textContent?.length}` : "";
}
const restIn = (box: HTMLElement): number => restAt(box.scrollTop, lastOf(box));
export const isNear = (box: HTMLElement): boolean => restIn(box) < NEAR;

/** A box of this size at its end: scrolled to `at`, where it could be as far as `last`, and `rest` is to be left below. */
interface End { at: number; last: number; rest: number; width: number; height: number }
/** The browser rounds: less than a pixel is none. */
const endOf = (box: HTMLElement, rest = restIn(box)): End => ({ at: box.scrollTop, last: lastOf(box), rest: rest < 1 ? 0 : rest, width: box.clientWidth, height: box.clientHeight });

/** Where something is left out. Each scroll asks for it, and a selector goes through all that stands in the rows. */
const gapIn = (rows: Element): Element | undefined => Array.from(rows.children).find((row) => row.hasAttribute("data-gap"));

/** The first of `rows` that reaches below `top`: they stand in order, so half of them is ruled out at each look. */
function firstBelow(rows: HTMLCollection, top: number): Element | undefined {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > top) high = middle; else low = middle + 1;
  }
  return rows[low];
}

/**
 * The first row below the edge that is drawn, or `first` where none on the screen is: what only just came to the edge stands
 * there as high as it is taken for, and nobody reads it yet. At the very beginning it is `first` too: whatever stands above
 * another row there takes that one along as it turns out lower.
 */
function drawnFrom(first: Element | undefined, box: HTMLElement): Element | undefined {
  const foot = box.getBoundingClientRect().bottom;
  if ((HANGS ? box.scrollTop - lastOf(box) : box.scrollTop) > 1) for (let row = first; row && row.getBoundingClientRect().top < foot; row = row.nextElementSibling ?? undefined) if (row.firstElementChild?.checkVisibility?.({ contentVisibilityAuto: true }) !== false) return row;
  return first;
}

/** Draws the rows from there on that are to come up, or those `above`, as many as fill so much: a browser takes what was never on the screen for as high as it guesses, until the next picture. */
function drawFrom(first: Element | null | undefined, room: number, above = false): void {
  for (let row = first, left = room; row && left > 0; row = above ? row.previousElementSibling : row.nextElementSibling) { row.classList.add("drawn"); left -= (row as HTMLElement).offsetHeight; }
}

/** Back to the beginning of what is being folded, where that has gone out above: once the chat has put its rows where they were. Whoever reads at the end stays there, and goes on with what comes. */
export function upTo(folded: HTMLElement): void {
  const box = folded.closest<HTMLElement>(".scroller");
  if (!box || restIn(box) < AT_END) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (folded.getBoundingClientRect().top < box.getBoundingClientRect().top) folded.scrollIntoView({ block: "start" });
  }));
}
