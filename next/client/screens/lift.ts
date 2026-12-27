import { goes, type There } from "./draw.ts";

/** So far beside where it can go it still goes there, and so near to an end of the list that goes along, by so many pixels for each ms at most. */
const SLACK = 28, EDGE = 44, FASTEST = 0.7;
/** How long what is let go of takes to its place, and the others to theirs. A change is waited for so long before it goes there all the same. */
const LANDS = { duration: 190, easing: "cubic-bezier(.2,0,0,1)" }, WAITS_MS = 120;
const still = matchMedia("(prefers-reduced-motion: reduce)");
/** The last one is on its way to its place: whoever lifts another one sees it there at once. */
let settles: (() => void) | undefined;

/** What stands in it: `scrolls` the rows, among `peers`, asked for anew at each look, and `put` gives it another place, and says when that is over. */
interface Among { /** A finger has it, which would cover it. */ finger: boolean; scrolls: HTMLElement; peers: () => { peers: readonly HTMLElement[]; last: HTMLElement | undefined }; put: (there: There) => Promise<unknown>; /** The row is not in the list any more, and with it nothing is drawn. */ gone: () => void }
export interface Lifted { move: (x: number, y: number) => void; /** It is let go of where it is. */ drop: () => void; /** It goes back to where it was; `at once` without being seen. */ back: (atOnce?: boolean) => void }

/** The row itself, without those under it. */
function rowOf(line: HTMLElement): HTMLElement {
  const row = line.querySelector<HTMLElement>("[data-menu^='workspace:']")!;
  return row.parentElement === line ? row : row.parentElement!;
}

/** Its sign and its name, with how many stand under it: small, so that the line beside which it goes is seen. Nobody can press or read it. */
function likeness(line: HTMLElement, row: HTMLElement): HTMLElement {
  const box = document.body.appendChild(document.createElement("div")), link = row.matches("a") ? row : row.querySelector("a")!, fold = row.querySelector("button[aria-expanded]")?.firstElementChild, under = line.querySelectorAll("li").length;
  // where the sign folds what is under it, that is a button beside the link
  const sign = (fold ?? link.firstElementChild)?.cloneNode(true), name = link.querySelector(".title")!.cloneNode(true) as HTMLElement;
  box.className = "pointer-events-none fixed top-0 left-0 z-50 flex h-7.5 max-w-56 items-center gap-2 rounded-md border border-hair-strong bg-raised px-2 text-sm font-medium text-strong shadow-menu transition-opacity touch:h-10 touch:text-base";
  box.inert = true;
  box.ariaHidden = "true";
  box.dataset["lifted"] = "";
  box.append(...sign ? [sign] : [], name);
  if (under > 0) box.append(Object.assign(document.createElement("small"), { className: "flex-none text-xs text-dim tabular-nums", textContent: `+${under}` }));
  return box;
}

/**
 * `line`, a row of the list with what stands under it, is lifted at a point: what is seen of it goes with `move`, small,
 * and it stays where it is, faint, so that nothing in the list goes from under anybody. A line shows where it would
 * come (`data-line` at the one beside that), and where there is none it cannot go. It is `drawn` until it is let go of.
 */
export function lift(line: HTMLElement, at: { x: number; y: number }, { finger, scrolls, peers, put, gone }: Among): Lifted {
  settles?.();
  const row = rowOf(line), from = row.getBoundingClientRect(), box = likeness(line, row), mark = document.body.appendChild(document.createElement("div")), indent = parseFloat(getComputedStyle(row.matches("a") ? row : row.querySelector("a") ?? row).paddingLeft) || 0;
  let { x, y } = at, frame = 0, last = performance.now(), there: There | undefined, lined: HTMLElement | undefined, moved = false, over = false, stood: [x: number, y: number] = [0, 0];
  mark.className = "pointer-events-none fixed top-0 left-0 z-49 h-0.5 rounded-full bg-accent opacity-0 before:absolute before:-top-[3px] before:-left-1 before:size-2 before:rounded-full before:border-2 before:border-accent before:bg-panel";
  mark.ariaHidden = "true";
  line.dataset["drawn"] = "";
  const { width, height } = box.getBoundingClientRect();
  /** Beside the pointer or over the finger, and never out of the window. */
  const stand = (): void => {
    stood = [Math.max(4, Math.min(innerWidth - width - 4, x + (finger ? -width / 2 : 12))), Math.max(4, Math.min(innerHeight - height - 4, y + (finger ? -height - 26 : 8)))];
    box.style.translate = `${stood[0]}px ${stood[1]}px`;
  };
  const clear = (): void => { delete lined?.dataset["line"]; lined = undefined; };
  const done = (): void => { if (settles === done) settles = undefined; if (!box.isConnected) return; box.remove(); delete line.dataset["drawn"]; };
  stand();
  // it comes out of its row
  if (!still.matches) box.animate({ transform: [`translate(${from.left - stood[0]}px, ${from.top - stood[1]}px)`, "none"], opacity: [0.3, 1] }, { duration: 140, easing: "cubic-bezier(.2,0,0,1)" });

  /** Where it would go now, and how the list goes along with who is at its end. */
  const aim = (ms = 0): void => {
    const { left, right, top, bottom } = scrolls.getBoundingClientRect(), beside = x < left - SLACK || x > right + SLACK || y < top - SLACK || y > bottom + SLACK;
    const now = peers(), measured = (): DOMRect[] => now.peers.map((peer) => peer.getBoundingClientRect());
    let boxes = measured();
    // no further than to the first of them, or the last: what comes behind that is not for it
    const near = beside || boxes.length < 2 ? 0 : y < top + EDGE && boxes[0]!.top < y ? (y - top - EDGE) / EDGE : y > bottom - EDGE && boxes.at(-1)!.bottom > y ? (y - bottom + EDGE) / EDGE : 0;
    if (near) { scrolls.scrollTop += Math.max(-1, Math.min(1, near)) * FASTEST * ms; boxes = measured(); }
    const may = !beside && boxes.length > 1 && y > boxes[0]!.top - SLACK && y < boxes.at(-1)!.bottom + SLACK;
    there = may ? goes(line, now.peers, now.last, boxes.filter((one) => one.top + one.height / 2 < y).length) : undefined;
    box.style.opacity = may ? "1" : ".55";
    scrolls.style.cursor = may ? "grabbing" : "not-allowed";
    clear();
    if (!there) { mark.style.opacity = "0"; return; }
    lined = there.before ?? there.last;
    lined.dataset["line"] = there.before ? "before" : "after";
    const its = lined.getBoundingClientRect(), to = (there.before ? its.top : its.bottom) - 1, seen = to > top - 2 && to < bottom + 2, was = mark.style.opacity === "1";
    // it glides from one place to the next, and stays with the rows while those are scrolled
    mark.style.transition = was && !near && !still.matches ? "translate 110ms ease-out" : "none";
    mark.style.translate = `${its.left + indent}px ${to}px`;
    mark.style.width = `${its.width - indent - 6}px`;
    mark.style.opacity = seen ? "1" : "0";
  };
  const look = (now: number): void => {
    if (!line.isConnected) return gone();
    if (moved) aim(Math.min(40, Math.max(0, now - last)));
    last = now;
    frame = requestAnimationFrame(look);
  };
  /** Nobody has it any more. */
  const ends = (): boolean => {
    if (over) return false;
    over = true;
    settles = done;
    cancelAnimationFrame(frame);
    mark.remove();
    clear();
    scrolls.style.cursor = "";
    return true;
  };
  /** What is seen of it goes to where the row stands now. */
  const land = (): void => {
    if (still.matches || !row.isConnected || !box.isConnected) return done();
    const { left, top } = row.getBoundingClientRect();
    box.style.opacity = "1";
    box.animate({ transform: ["none", `translate(${left - stood[0]}px, ${top - stood[1]}px)`], opacity: [1, 1, 0.2] }, { ...LANDS, fill: "forwards" }).finished.then(done, done);
  };
  const back = (atOnce = false): void => { if (ends()) if (atOnce) done(); else land(); };
  const drop = (): void => {
    if (over) return;
    if (moved) aim();
    const to = there, list = line.parentElement;
    if (!to || !list) return back();
    ends();
    // each of the others goes on from where it stood, also when the PC refuses it later and all go back
    const tops = (): Map<Element, number> => new Map([...list.children].map((one) => [one, (one as HTMLElement).offsetTop]));
    let were = tops(), landed = false;
    const lands = (): void => { if (!landed) { landed = true; land(); } };
    const watch = new MutationObserver(() => {
      const now = tops();
      for (const [one, top] of now) {
        const by = (were.get(one) ?? top) - top;
        if (by && !still.matches && (one !== line || landed)) one.animate({ translate: [`0 ${by}px`, "0 0"] }, LANDS);
      }
      were = now;
      lands();
    });
    watch.observe(list, { childList: true });
    setTimeout(lands, WAITS_MS);
    void put(to).finally(() => setTimeout(() => watch.disconnect(), WAITS_MS));
  };
  frame = requestAnimationFrame(look);
  return {
    move: (toX, toY) => {
      if (over) return;
      ({ x, y } = { x: toX, y: toY });
      stand();
      moved = true;
    },
    drop, back,
  };
}
