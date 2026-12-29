import type { Change, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import { go } from "../go.ts";
import { change, type Outcome } from "../layout.ts";
import type { PcView } from "../pc.ts";
import { linkTo, ownOf, paneOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { t } from "../words.ts";
import { nameOf } from "../workspaces.ts";
import { words } from "./move-words.ts";
import { screenNow, short } from "./show.ts";
import { type Back, type Held, tabWith } from "./targets.ts";

/** What went along with a tab that joined another one: its name, `tabName`, and `names` where its pane is called so now, and its pin, which is gone once `unpinned` is over. `before`: how its tab and its place stood, as the PC may tell of the move before it answers. */
export interface After { before: string; tabName: string | undefined; names: string | undefined; unpinned: Promise<void> | undefined }
/** Whether it is where a change was to bring it: elsewhere somebody else has taken it on. */
const isAt = (asks: Change | Back, { tab, workspace }: { tab: Tab; workspace: Workspace }): boolean => asks.do === "put" ? tab.id === asks.in : asks.do !== "own_tab" ? asks.do !== "to_workspace" || workspace.id === asks.workspace : workspace.id === asks.workspace && (asks.all === true || "pane" in tab.shape);
/** So long the line stands, and so often it is looked whether Undo still leads back to what was. A PC tells of a move a moment after it answered. */
const STANDS_MS = 10_000, LOOKS_MS = 250, TELLS_MS = 5_000;
/** How the tab that it came from stands, and the one that it is in. */
export const standOf = (pc: PcView, from: string, pane: string): string => JSON.stringify([...new Set([from, tabWith(pc, pane)?.tab.id])].map((id) => { const one = pc.entities.get(`tab:${id}`); return one?.kind === "tab" ? [id, one.shape] : null; }));
/** One line at a time: the next move is told in the place of the last. */
let ends = (): void => {};

/** What became of a move, at the head of the screen, where it covers nothing that is typed: where that program is now, with the way back as long as nothing in those tabs stands otherwise, and the way there where it is not seen. */
export function tellMoved(now: () => readonly PcView[], { pc: held, workspace, tab, pane }: Held, asks: Change, outcome: Outcome, back: Back | null, { before, tabName, names, unpinned }: After): void {
  ends();
  const stop = new AbortController(), { signal } = stop, { address } = held, run = runOf(held);
  const line = document.body.appendChild(document.createElement("div")), text = document.createElement("span");
  line.className = "fixed left-1/2 z-40 flex max-w-[min(32rem,calc(100vw-1.5rem))] -translate-x-1/2 items-center gap-1 rounded-lg border border-hair-strong bg-pop py-1 pr-1 pl-3 text-sm text-strong shadow-menu";
  line.dataset["moved"] = "";
  text.className = "min-w-0 flex-1";
  line.append(text);
  const place = (): void => { const box = screenNow()?.getBoundingClientRect(); line.style.top = `${(box?.top ?? 40) + 44}px`; if (box) line.style.left = `${box.left + box.width / 2}px`; };
  place();
  // what is typed goes on where it was
  line.addEventListener("mousedown", (event) => event.preventDefault());
  let shown = 0;
  const looks = setInterval(() => {
    look();
    // whoever is at it reads it still
    if (!line.matches(":hover, :focus-within")) shown += LOOKS_MS;
    if (shown >= STANDS_MS) over();
  }, LOOKS_MS);
  const over = (): void => { stop.abort(); clearInterval(looks); line.remove(); if (ends === over) ends = () => {}; };
  ends = over;
  const button = (label: string, act: () => void): HTMLButtonElement => {
    const one = Object.assign(document.createElement("button"), { type: "button", textContent: label, className: "h-7 flex-none rounded-sm px-2 text-sm font-semibold text-accent hover:bg-hover touch:h-11" });
    one.addEventListener("click", act, { signal });
    return one;
  };
  const says = (words: string, role = "status"): void => { text.setAttribute("role", role); if (text.textContent !== words) text.textContent = words; };
  const failed = (outcome: Outcome): void => { if (!("pane" in outcome)) says("unsure" in outcome ? t.maybeDone : `${t.notDone} ${outcome.failed}`, "alert"); };
  const away = Object.assign(button("✕", over), { ariaLabel: words.dismiss });
  line.append(away);

  const pcNow = (): PcView | undefined => { const pc = now().find((one) => one.address === address); return pc && runOf(pc) === run ? pc : undefined; };
  /** Its workspace, and the tab that it stood before, are there still. */
  const leads = (pc: PcView): boolean => { if (back?.do !== "own_tab") return true; const home = pc.entities.get(`workspace:${back.workspace}`); return home?.kind === "workspace" && (back.before === null || home.tabs.includes(back.before)); };
  let undo: HTMLButtonElement | undefined, there: HTMLButtonElement | undefined, stood: string | undefined, waited = 0;
  const look = (): void => {
    place();
    if (!("pane" in outcome)) return;
    const pc = pcNow(), it = pc && tabWith(pc, pane.id), one = pc && paneOf(pc, pane.id);
    if (!pc || !it || !one) return waited > TELLS_MS ? over() : void (waited += LOOKS_MS);
    const stands = standOf(pc, tab.id, pane.id), seen = screenNow()?.dataset["panes"]?.split("\n").includes(`${address}|${pane.id}`) === true;
    if (stood === undefined) {
      // not told yet: what stands there is what was
      if (stands === before && waited <= TELLS_MS) { waited += LOOKS_MS; return; }
      stood = stands;
      if (back && isAt(asks, it) && leads(pc)) line.insertBefore(undo = button(words.undo, () => void goBack(back)), away);
    } else if (stands !== stood || !leads(pc)) { undo?.remove(); undo = undefined; }
    if (!seen && !there) line.insertBefore(there = button(words.there, () => { over(); go(linkTo(pc, pane.id)); }), away); else if (seen) { there?.remove(); there = undefined; }
    says(it.workspace.id === workspace.id && seen ? words.moved(short(one.title)) : words.isIn(short(one.title), nameOf(it.workspace)));
  };
  const goBack = async (back: Back): Promise<void> => {
    const pc = pcNow(), from = pc && tabWith(pc, pane.id)?.tab.id;
    undo?.remove();
    undo = undefined;
    // also what was moved since the last look
    if (!pc || from === undefined || standOf(pc, tab.id, pane.id) !== stood || !leads(pc)) return over();
    clearInterval(looks);
    const asks: Change = back.do === "swap" ? back : { ...back, from, ...run !== undefined && { run } }, outcome = await change(address, asks);
    if (!("pane" in outcome)) { there?.remove(); if (!signal.aborted) { failed(outcome); setTimeout(over, STANDS_MS); } return; }
    over();
    if (tabName === undefined && !unpinned) return;
    // it has its tab again, which has the name and the pin that it had. What somebody has called it since stays
    for (let left = TELLS_MS; left > 0; left -= LOOKS_MS) {
      const pc = pcNow(), at = pc && tabWith(pc, pane.id), it = at?.tab;
      if (pc && it && it.id !== from) {
        if (!isAt(back, at)) return;
        const called = (): boolean => { const pc = pcNow(); return pc !== undefined && names !== undefined && paneOf(pc, pane.id)?.title === names; };
        if (tabName !== undefined && it.name === null && (names === undefined || called()) && "pane" in await change(address, { do: "name_tab", tab: it.id, name: tabName }) && called()) await change(address, { do: "name", pane: pane.id, name: "" });
        await unpinned;
        if (unpinned) await import("../tab-pins-edit.ts").then(({ pinTab }) => pinTab(ownOf(now()), pc, it, true));
        return;
      }
      await new Promise((go) => { setTimeout(go, LOOKS_MS); });
    }
  };
  if ("pane" in outcome) { says(words.moved(short(pane.title))); look(); } else failed(outcome);
}
