import { panesIn, putAt } from "../../../packages/wire/shape.ts";
import type { Change, Pc, Shape, Tab, Workspace } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";

const without = (shape: Shape, gone: readonly string[]): Shape | null => {
  if ("pane" in shape) return gone.includes(shape.pane) ? null : shape;
  const first = without(shape.first, gone), second = without(shape.second, gone);
  return first && second ? { ...shape, first, second } : first ?? second;
};
const partOf = (shape: Shape, panes: readonly string[]): Shape => panes.reduce<Shape | null>((all, id) => all ?? without(shape, panesIn(shape).filter((one) => !panes.includes(one) && one !== id)), null)!;

/** From now on this PC knows how to put a pane at any side, and does it, as a real one does. */
export function movesOn(pc: ScriptedPc): (change: Change) => string | null {
  pc.put({ ...pc.entities.get("pc") as Pc, puts: true });
  const spaces = (): Workspace[] => [...pc.entities.values()].filter((one) => one.kind === "workspace"), tab = (id: string): Tab => pc.entities.get(`tab:${id}`) as Tab, tabOf = (pane: string): Tab => [...pc.entities.values()].find((one): one is Tab => one.kind === "tab" && panesIn(one.shape).includes(pane))!;
  let made = 0;
  /** All that stands in the workspaces, told at once. */
  const tell = (tabs: ReadonlyMap<string, Tab | null>, orders: ReadonlyMap<string, readonly string[]>): void => {
    const gone: string[] = [], put: (Tab | Workspace)[] = [];
    for (const [id, one] of tabs) if (one) put.push(one); else gone.push(`tab:${id}`);
    for (const space of spaces()) {
      const order = (orders.get(space.id) ?? space.tabs).filter((id) => tabs.get(id) !== null);
      if (order.length === 0) gone.push(`workspace:${space.id}`); else put.push({ ...space, tabs: [...order], panes: order.flatMap((id) => panesIn((tabs.get(id) ?? tab(id)).shape)) });
    }
    pc.put(...put);
    if (gone.length > 0) pc.gone(...gone);
  };
  const does = (change: Change): string | null => {
    if (change.do === "to_workspace") return does({ do: "own_tab", pane: change.pane, workspace: change.workspace, before: null, from: tabOf(change.pane).id });
    if (change.do === "swap") {
      const at = tabOf(change.pane), other = (shape: Shape): Shape => "pane" in shape ? { pane: shape.pane === change.pane ? change.with : shape.pane === change.with ? change.pane : shape.pane } : { ...shape, first: other(shape.first), second: other(shape.second) };
      tell(new Map([[at.id, { ...at, shape: other(at.shape) }]]), new Map());
    } else if (change.do === "put" || change.do === "own_tab") {
      const from = tab(change.from), ids = change.all ? panesIn(from.shape) : [change.pane], part = change.all ? from.shape : partOf(from.shape, ids), left = without(from.shape, ids);
      if (change.do === "put") {
        const into = tab(change.in), rest = change.in === change.from ? left! : into.shape;
        tell(new Map([[from.id, left && { ...from, shape: left }], [into.id, { ...into, shape: putAt(rest, change.beside, part, change.side, change.share ?? .5) }]]), new Map());
      } else {
        const id = `made${++made}-tab`, order = [...(pc.entities.get(`workspace:${change.workspace}`) as Workspace).tabs], at = change.before === null ? order.length : order.indexOf(change.before);
        order.splice(at < 0 ? order.length : at, 0, id);
        tell(new Map([[from.id, left && { ...from, shape: left }], [id, { kind: "tab", id, name: change.all || !left ? from.name : null, shape: part, alone: null }]]), new Map([[change.workspace, order]]));
      }
    } else if (change.do === "name_tab") pc.put({ ...tab(change.tab), name: change.name });
    else if (change.do === "name") { if (change.name) pc.change(change.pane, { title: change.name, named: true }); else pc.change(change.pane, { named: undefined }); }
    return null;
  };
  pc.onChange = does;
  return does;
}
