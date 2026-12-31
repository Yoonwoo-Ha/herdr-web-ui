import { Menu } from "@base-ui/react/menu";
import { Fragment, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useRef, useState } from "react";
import { handy, useBack } from "./back.ts";
import { type Choice, countsAs, partsOf, useKeeps, usePressed } from "./more.tsx";
import { useStood } from "./rows-of.ts";
import { useWhose } from "./used.ts";

const POPUP = "max-h-(--available-height) max-w-96 min-w-52 overflow-y-auto rounded-lg border border-hair-strong bg-pop p-1 shadow-menu outline-none";

interface Rows { choices: readonly Choice[]; row: string; inside: (choice: Choice) => ReactNode }
/** The rows, which stand still for as long as one is pressed: "Lock agent" may become "Unlock agent" meanwhile, as somebody locks it elsewhere, and a click does what was read as it began. */
function useRead(choices: readonly Choice[]): [rows: ReturnType<typeof useStood>, press: (event: PointerEvent) => void] {
  const [pressed, press] = usePressed(60_000), still = useRef(choices);
  if (!pressed) still.current = choices;
  return [useStood(still.current), press];
}
const Items = ({ choices, row, inside }: Rows) => { const [rows, press] = useRead(choices); return partsOf(rows).map((those, at) => {
  const name = those[0].part, Part = name ? Menu.Group : Fragment;
  return <Fragment key={at}>
    {at > 0 && <Menu.Separator className="-mx-1 my-1 h-px bg-hair" />}
    <Part>
      {name && <Menu.GroupLabel className="px-2 pt-1.5 pb-1 text-xs text-dim">{name}</Menu.GroupLabel>}
      {those.map((choice) => <Menu.Item key={choice.id} onPointerDown={press} disabled={choice.off} closeOnClick={!choice.into} className={`${row} min-h-8.5 cursor-pointer touch:min-h-11 gap-2 text-sm data-highlighted:bg-hover data-disabled:opacity-50`} {...countsAs(choice)} onClick={choice.act} {...choice.href && { nativeButton: false, render: <a href={choice.href} data-replace={choice.replace} /> }}>{inside(choice)}</Menu.Item>)}
    </Part>
  </Fragment>;
}); };

/** A moment later: Base UI looks first what had the focus, and what the menu began gives it back to that. */
const first = (menu: HTMLElement | null): void => { requestAnimationFrame(() => menu?.querySelector<HTMLElement>("[role=menuitem]")?.focus()); };

/** The menu of a right click, with its corner where the pointer is. Asked for by a key, it stands on its first entry. */
export function PointMenu({ x, y, title, place, keys, headed = true, onClose, onClickCapture, ...rows }: Rows & { onClickCapture: (event: MouseEvent) => void; x: number; y: number; title: string; place: ReactNode; keys: boolean; headed?: boolean; onClose: () => void }) {
  const [anchor] = useState(() => ({ getBoundingClientRect: () => new DOMRect(x, y) })), whose = useWhose();
  useBack(onClose, handy());
  return (
    <Menu.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Menu.Portal {...whose}>
        <Menu.Positioner anchor={anchor} align="start" collisionAvoidance={{ side: "shift", align: "shift" }}>
          <Menu.Popup className={POPUP} aria-label={title} ref={keys ? first : undefined} finalFocus={false} onClickCapture={onClickCapture} onContextMenu={(event) => event.preventDefault()}>
            {headed && <div className="-mx-1 mb-1 border-b border-hair px-3 pt-1 pb-2 text-xs"><p className="truncate font-medium text-strong">{title}</p>{place && <p className="truncate text-dim">{place}</p>}</div>}
            <Items {...rows} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The menu of `More` at its button, for a mouse. */
export function PcMenu({ button, head, tapped, align = "end", ...rows }: Rows & { tapped: boolean; align?: "start" | "end" | undefined; button: ReactElement; head?: ReactNode }) {
  const [open, setOpen] = useState(tapped), whose = useWhose();
  useKeeps(open);
  useBack(() => setOpen(false), open && handy());
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger render={button} />
      <Menu.Portal {...whose}>
        <Menu.Positioner align={align} sideOffset={1}>
          <Menu.Popup className={POPUP}>{head && <p className="-mx-1 mb-1 border-b border-hair px-3 pt-1 pb-2 font-mono text-xs text-dim wrap-anywhere">{head}</p>}<Items {...rows} /></Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
