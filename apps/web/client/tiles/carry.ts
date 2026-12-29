import type { Edge } from "../../../../packages/wire/v1.ts";
import { change } from "../layout.ts";
import type { PcView } from "../pc.ts";
import { ownOf, paneOf } from "../pcs.ts";
import type { Onto } from "../screens/draw.ts";
import { isPinned, pinsOf } from "../tab-pins.ts";
import { follow, likeness } from "./likeness.ts";
import { words } from "./move-words.ts";
import { type After, standOf, tellMoved } from "./moved.ts";
import { lamp, screenNow } from "./show.ts";
import { drop, type Held, type Move, tabWith, type Where } from "./targets.ts";

/** No pane is cut narrower or lower than that, the outer quarter of a pane is its side, and one goes over to the next side only so far past the line between them (aim.ts). */
const LEAST = { width: 240, height: 120 }, BAND = 0.25, STAYS = 0.05;
const SIDES: readonly Edge[] = ["left", "right", "up", "down"];
/** Which side of a pane a point of it means, or its middle, where that is a place. Undefined where no half of it is large enough. */
export function sideAt({ left, top, width, height }: DOMRect, x: number, y: number, middle: boolean, was?: string): Edge | "middle" | undefined {
  const u = (x - left) / width, v = (y - top) / height, far: Record<Edge, number> = { left: u, right: 1 - u, up: v, down: 1 - v };
  if (was !== undefined && was in far) far[was as Edge] -= STAYS;
  const [near] = SIDES.filter((side) => side === "left" || side === "right" ? width / 2 >= LEAST.width : height / 2 >= LEAST.height).sort((a, b) => far[a] - far[b]);
  return middle && (near === undefined || far[near] >= BAND) ? "middle" : near;
}

/** What is under the mouse: a place for a program, and what of the page is lit for it. */
interface Aimed { where: Where; on: HTMLElement; /** Of a pane, the part that it would get. */ area?: { left: number; top: number; width: number; height: number } }
const half = ({ left, top, width, height }: DOMRect, at: Edge | "middle") => at === "middle" ? { left, top, width, height } : at === "left" || at === "right" ? { left: at === "right" ? left + width / 2 : left, top, width: width / 2, height } : { left, top: at === "down" ? top + height / 2 : top, width, height: height / 2 };

/** The row of the list under the mouse that stands for a workspace, or for an agent in one. */
function rowAt(on: Element | undefined, pcs: readonly PcView[]): Aimed | undefined {
  const [, kind, address, id] = /^(workspace|agent):([^|]*)\|(.+)$/s.exec(on?.closest<HTMLElement>("[data-menu]")?.dataset["menu"] ?? "") ?? [], pc = pcs.find((one) => one.address === address);
  const workspace = kind === "workspace" ? id : pc && tabWith(pc, id!)?.workspace.id;
  if (workspace === undefined) return undefined;
  const its = document.querySelector<HTMLElement>(`[data-menu="${CSS.escape(`workspace:${address}|${workspace}`)}"]`);
  // the row of an agent stands for its workspace only where it is under that: in the list of all agents it is one among others
  if (kind === "agent" && !its?.closest("li")?.contains(on!)) return undefined;
  return { where: { on: "row", address: address!, workspace }, on: its ?? on!.closest<HTMLElement>("[data-menu]")! };
}

/** One that carries a program by its head or its row. `at` also says whether what is there is for a move at all: over what is only shown it is not. */
export interface Carries extends Omit<Onto, "off"> { off: () => void; /** It is let go of between two tabs, or behind the last. */ between: (before: string | null) => void }
/**
 * `what` is held goes to the place under the mouse, for everybody who looks at that PC: that is lit before, and stays so
 * until the PC has answered, so that the picture is never ahead of it. `rows`: only into a workspace of the list, as from
 * there. `name` is what goes with the mouse, and `rowOf` the tabs, `among` which it stands itself: there a line shows where, and nothing goes with the mouse.
 */
export function carry(now: () => readonly PcView[], what: () => Held | undefined, { name, sign, rowOf, among = false, rows = false }: { name?: string; sign?: Element | null | undefined; rowOf?: Element; among?: boolean; rows?: boolean }): Carries {
  // somebody else may take it to another tab meanwhile: that is not what was picked up
  const light = lamp(), its = what()?.tab.id, held = (): Held | undefined => { const one = what(); return one?.tab.id === its ? one : undefined; };
  let like: HTMLElement | undefined, tag: HTMLElement | undefined, aimed: Aimed | undefined, move: Move | undefined, was: string | undefined;
  /** What a place says that is too small for words. */
  const tell = (x: number, y: number, lines: readonly string[]): void => {
    if (lines.length === 0) { tag?.remove(); tag = undefined; return; }
    if (!tag) {
      tag = document.body.appendChild(document.createElement("div"));
      tag.setAttribute("role", "status");
      tag.className = "pointer-events-none fixed top-0 left-0 z-50 max-w-72 rounded-md bg-pop px-2 py-1 text-xs text-dim shadow-menu first-line:font-semibold first-line:text-strong whitespace-pre-line";
    }
    const text = lines.join("\n");
    if (tag.textContent !== text) tag.textContent = text;
    follow(tag, x, y + 36);
  };
  const dark = (): void => { light.off(); aimed = move = undefined; };
  const find = (x: number, y: number, one: Held): Aimed | "small" | undefined => {
    const all = document.elementsFromPoint(x, y), top = all[0], row = rowAt(top, now());
    if (row || rows) return row;
    const tab = top?.closest<HTMLElement>("[data-tab]");
    if (rowOf && top && (rowOf.contains(top) || top === rowOf.parentElement)) {
      if (one.all) return undefined;
      const box = tab?.getBoundingClientRect(), u = box ? (x - box.left) / box.width : 0;
      return tab && u > BAND && u < 1 - BAND ? { where: { on: "tab", tab: tab.dataset["tab"]! }, on: tab } : { where: { on: "between", workspace: one.workspace.id, before: null }, on: tab ?? rowOf as HTMLElement };
    }
    const screen = screenNow(), pane = top?.closest("[data-peek]") ? undefined : all.find((each) => each.matches("[data-pane]") && screen?.contains(each)) as HTMLElement | undefined, id = pane?.dataset["pane"];
    if (!pane || id === undefined || !screen!.dataset["panes"]!.split("\n").includes(`${one.pc.address}|${id}`) || id === one.pane.id) return undefined;
    const box = pane.getBoundingClientRect(), at = sideAt(box, x, y, !one.all && tabWith(one.pc, id)?.tab.id === one.tab.id, was);
    if (!at) return "small";
    was = at;
    return { where: { on: "pane", pane: id, at }, on: pane, area: half(box, at) };
  };
  /** Asks the PC, and says what became of it. The light waits. */
  const go = async (one: Held, { asks, back }: Move): Promise<void> => {
    const { pc, tab, pane } = one, own = ownOf(now()), whole = one.all || "pane" in tab.shape, changesTab = !(asks.do === "swap" || asks.do === "put" && asks.in === tab.id);
    // its pin was one of the tab, which goes on without it, or ends: what it joins is not pinned by that. A tab that goes elsewhere whole takes its own along
    const pinned = isPinned(pc, tab), pins = pinned && changesTab && !(whole && asks.do !== "put") && (whole || pane.term !== undefined) ? pinsOf(pc, whole ? tab : { ...tab, shape: { pane: pane.id } }) : [];
    // what somebody called the tab they called the one pane in it, unless that has a name of its own
    const tabName = "pane" in tab.shape && asks.do === "put" ? tab.name ?? undefined : undefined;
    let names = pane.named ? undefined : tabName;
    const before = standOf(pc, tab.id, pane.id), outcome = await change(pc.address, asks), done = "pane" in outcome;
    if (done && names !== undefined) {
      // or has got one meanwhile
      const pcNow = now().find(({ address }) => address === pc.address);
      if (pcNow && paneOf(pcNow, pane.id)?.named || !("pane" in await change(pc.address, { do: "name", pane: pane.id, name: names }))) names = undefined;
    }
    const unpinned = done && pins.length > 0 ? import("../tab-pins-edit.ts").then(async ({ forget }) => void await forget(own, pins)).catch(() => {}) : undefined;
    tellMoved(now, one, asks, outcome, back, { before, tabName, names, unpinned } satisfies After);
  };
  const lets = (what: Move, one: Held, lit?: Element, mark: [string, string] = ["data-onto", ""]): void => {
    light.waits();
    // the hand takes away what it lit as it lets go
    queueMicrotask(() => lit?.setAttribute(...mark));
    void go(one, what).finally(() => { light.off(); lit?.removeAttribute(mark[0]); });
  };
  return {
    at: (x, y) => {
      const one = held();
      if (name !== undefined) {
        if (x < 0 || among && rowOf!.contains(document.elementFromPoint(x, y))) { like?.remove(); like = undefined; } else {
          like ??= likeness(...sign ? [sign.cloneNode(true)] : [], Object.assign(document.createElement("span"), { className: "min-w-0 truncate", textContent: name }));
          follow(like, x, y);
        }
      }
      const found = one && find(x, y, one), it = found && found !== "small" ? drop(one!, found.where) : null;
      if (!one || !found || found !== "small" && !it) { dark(); tell(x, y, []); return undefined; }
      if (like) like.style.opacity = it && "asks" in it ? "1" : ".55";
      if (found === "small" || !it || "not" in it) { dark(); tell(x, y, [it && "not" in it ? it.not : words.small]); return undefined; }
      [aimed, move] = [found, it];
      if (found.area) { light.at(found.area, y, true, it.says, it.also.map((text) => [text] as const)); tell(x, y, []); } else { light.off(); tell(x, y, [it.says, ...it.also]); }
      // between two tabs a line shows where
      return found.where.on === "between" ? undefined : found.on;
    },
    put: (on) => { const one = held(); if (one && move && aimed) { lets(move, one, aimed.area ? undefined : on); move = undefined; } },
    between: (before) => { const one = held(), it = one && drop(one, { on: "between", workspace: one.workspace.id, before }); if (it && "asks" in it) { const tabs = [...rowOf?.querySelectorAll("[data-tab]") ?? []]; lets(it, one!, before === null ? tabs.at(-1) : tabs.find((tab) => tab.getAttribute("data-tab") === before), ["data-line", before === null ? "after" : "before"]); } },
    off: () => { if (move) dark(); tell(0, 0, []); like?.remove(); },
  };
}
