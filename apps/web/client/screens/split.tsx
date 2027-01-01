import { type CSSProperties, type ReactNode, useRef, useState } from "react";
import { panesIn, shareAt } from "../../../../packages/wire/shape.ts";
import type { Pane, Shape, Tab } from "../../../../packages/wire/v1.ts";
import { BOX_SIZE, boxWidth } from "../box/open.ts";
import { useSize } from "../edge.tsx";
import { go } from "../go.ts";
import { asksMenu } from "../keys.ts";
import { later } from "../later.ts";
import { stands } from "../moves.ts";
import { CARD } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf } from "../pcs.ts";
import { type Area, type Divider, place, TAB } from "../tiles/around.ts";
import type { Layout } from "./tabs.tsx";

/** The lines are not to be seen before somebody comes to them: the panes do not wait for what draws them aside. */
const useHandle = later(() => import("./handle.tsx"));

export const css = ({ left, top, width, height }: Area) => ({ left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });

/**
 * The panes of a tab as they stand in it, each under its `head`. Without heads, as on a phone or over a single pane,
 * the one the address names, `shown`, has all the room. `face` draws what is in a pane. What is `beside` shares the room of its pane and
 * takes nothing from the others: of the last of those it was opened `from` that is in sight, else of the first agent.
 * What is only shown stands `around` all of them, as the places of its shape say, and never between them; `home` is the
 * workspace of the tab, where something may be shown there. `inTab`: somebody is in the tab, and not in that.
 */
export function Panes({ pc, tab, shown, inTab, layout, head, face, beside, around }: { pc: PcView; tab: Tab | undefined; shown: Pane; inTab: boolean; layout: Layout; head: ((pane: Pane) => ReactNode) | undefined; face: (pane: Pane) => ReactNode; beside: { /** None: all of it is out of sight, and goes on there. */ from: readonly string[]; draw: (size: number | null, resize: (size: number | null) => void) => ReactNode } | null; around: { home: string | undefined; shape: Shape; draw: (key: string) => ReactNode; share: (between: Divider["between"], share: number) => void } }) {
  const canvas = useRef<HTMLDivElement>(null);
  // a line that was drawn aside stays there until the PC says where it is now
  const [drawn, setDrawn] = useState<{ of: Shape; path: boolean[]; share: number } | null>(null);
  const alone = !head || !tab || tab.alone !== null;
  const now = (shape: Shape): Shape => drawn?.of === shape ? shareAt(shape, drawn.path, drawn.share) : shape;
  const out = place(now(around.shape)), { panes, dividers } = place(alone ? { pane: shown.id } : now(tab.shape), out.panes.find(({ id }) => id === TAB)!.area);
  // in one order whatever the shape: an element that is moved loses the place of what scrolls in it, and a page begins anew
  for (const those of [panes, out.panes]) those.sort((a, b) => a.id < b.id ? -1 : 1);
  const [size, resize] = useSize(BOX_SIZE);
  const by = beside && beside.from.length > 0 && (beside.from.findLast((id) => panes.some((one) => one.id === id)) ?? (panes.find(({ id }) => paneOf(pc, id)?.agent) ?? panes[0])!.id), room = panes.find(({ id }) => id === by)?.area;
  const lines = [...layout.may && !tab?.fixed ? dividers.map((line) => ({ line, own: true })) : [], ...out.dividers.map((line) => ({ line, own: false }))], handle = useHandle(lines.length > 0);
  const share = async (path: boolean[], share: number): Promise<void> => {
    const mine = { of: tab!.shape, path, share };
    setDrawn(mine);
    if (!await layout.change({ do: "share", tab: tab!.id, path, share })) setDrawn((now) => now === mine ? null : now);
  };
  return (
    <div ref={canvas} data-around={around.home === undefined ? undefined : JSON.stringify(around.shape)} data-home={around.home} data-panes={(tab ? panesIn(tab.shape) : [shown.id]).map((id) => `${pc.address}|${id}`).join("\n")} className="relative min-h-0 flex-1">
      {panes.flatMap(({ id, area }) => {
        const pane = paneOf(pc, id);
        return pane ? [<Frame key={`${pc.address}|${id}`} pc={pc} pane={pane} on={pane === shown} lit={inTab && pane === shown && !((!tab || "pane" in tab.shape) && "pane" in around.shape)} may={layout.may} style={{ ...css(area), ...id === by && { width: `calc(${area.width * 100}% - ${boxWidth(size, `${area.width * 100}%`)})` } }} head={head?.(pane)}>{face(pane)}</Frame>] : [];
      })}
      {/* it stays where another tab is opened, and with it the page and the place in a file */}
      {beside && <div style={room && css(room)} hidden={!room} className="pointer-events-none absolute flex [&[hidden]]:hidden"><div className="min-w-0 flex-1" />{beside.draw(size, resize)}</div>}
      {out.panes.map(({ id, area }) => id !== TAB && <div key={`shown ${id}`} style={css(area)} className="absolute flex">{around.draw(id)}</div>)}
      {handle && lines.map(({ line, own }) => <handle.Handle key={/* one around the tab is known by what it parts, also where something else there leaves while somebody has it */ own ? `${pc.address} ${line.path.map(Number).join("")} ${line.between.join()}` : `shown ${line.between.join()}`} {...line} canvas={canvas} onDraw={(to) => setDrawn(to === null ? null : { of: own ? tab!.shape : around.shape, path: line.path, share: to })} onDone={(to) => { if (own) void share(line.path, to); else around.share(line.between, to); }} />)}
    </div>
  );
}

/** The head itself, and nothing that is pressed in it. */
const isHead = (on: EventTarget): boolean => { const at = on as Element; return at.closest("header")?.parentElement?.parentElement?.matches("[data-pane]") === true && !at.closest("button, input"); };

/** One pane. Whatever in it is pressed or gets the focus makes it the one the address names; to ask for its menu does not, nor does a mouse that takes it by its head, before it lets go of that. */
function Frame({ pc, pane, on, lit, may, style, head, children }: { pc: PcView; pane: Pane; on: boolean; /** Somebody is in it. One that stands there alone is not lit: nobody asks which one is in use. */ lit: boolean; may: boolean; style: CSSProperties; head: ReactNode; children: ReactNode }) {
  const choose = (): void => { if (!on) go(linkTo(pc, pane.id), true); };
  return (
    <section style={style} aria-label={pane.title} data-pane={pane.id} data-in-use={on || undefined} data-menu={may ? `pane:${pane.id}` : undefined} onPointerDownCapture={(event) => { if (!asksMenu(event) && !(event.pointerType === "mouse" && isHead(event.target))) choose(); }} onClick={({ target }) => { if (isHead(target)) choose(); }} onFocus={choose} className="absolute flex flex-col data-drawn:opacity-55 wide:p-0.75">
      <div ref={stands} data-on={(head && lit) || undefined} className={CARD}>{head}{children}</div>
    </section>
  );
}
