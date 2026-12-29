import { type Entity, keyOf, type Shape } from "../../../packages/wire/v1-first.ts";

/**
 * What somebody closed here and its PC says is done. The PC tells it to everybody with its next look at all its
 * terminals, which may take a second or two; until then it is not shown here.
 */
type Closed = (address: string, panes: readonly string[], tabs: readonly string[]) => void;
const hears = new Set<Closed>();
export const onClosed = (hear: Closed): void => { hears.add(hear); };
export const tellClosed: Closed = (...closed) => { for (const hear of hears) hear(...closed); };

/** What is left of a shape; null where nothing is. */
function left(shape: Shape, gone: ReadonlySet<string>): Shape | null {
  if ("pane" in shape) return gone.has(`pane:${shape.pane}`) ? null : shape;
  const first = left(shape.first, gone), second = left(shape.second, gone);
  return !first || !second ? first ?? second : first === shape.first && second === shape.second ? shape : { ...shape, first, second };
}

/** `entities` as they are once the PC tells no more of what is `gone`, by their keys. */
export function without(entities: ReadonlyMap<string, Entity>, gone: ReadonlySet<string>): ReadonlyMap<string, Entity> {
  if (![...gone].some((key) => entities.has(key))) return entities;
  return new Map([...entities.values()].flatMap((entity): [string, Entity][] => {
    const key = keyOf(entity);
    if (gone.has(key) || entity.kind === "question" && gone.has(`pane:${entity.pane}`)) return [];
    if (entity.kind === "workspace") return [[key, { ...entity, panes: entity.panes.filter((id) => !gone.has(`pane:${id}`)), tabs: entity.tabs.filter((id) => !gone.has(`tab:${id}`)) }]];
    if (entity.kind !== "tab") return [[key, entity]];
    const shape = left(entity.shape, gone);
    return shape ? [[key, { ...entity, shape, alone: entity.alone !== null && gone.has(`pane:${entity.alone}`) ? null : entity.alone }]] : [];
  }));
}
