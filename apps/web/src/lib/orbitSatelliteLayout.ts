import type { OrbitCounts } from "./orbitInventory.ts";
import { satelliteFold, SATELLITES_SHOWN, type OrbitSatellite, type OrbitSatelliteLine, type OrbitTie } from "./orbitSatellites.ts";
import { orbitBoxGap, orbitCenterBox, orbitEdge, orbitHubBox, orbitLine, orbitNodeBox, type OrbitBox, type OrbitLayout, type OrbitModel, type OrbitPoint } from "./relayOrbitLayout.ts";

export interface PlacedSatellite extends OrbitPoint { readonly satellite: OrbitSatellite }
/** A PC's +N (`more` behind it), or once opened, the mark that folds its satellites again (`more` 0). */
export interface PlacedChip extends OrbitPoint { readonly owner: string; readonly more: number; readonly expanded: boolean }
export interface PlacedTie { readonly tie: OrbitTie; readonly from: OrbitPoint; readonly to: OrbitPoint }

/** The path of a line in #5713's grammar: an SSH tunnel straight, a direct route the curve every direct line draws. */
export const satelliteEdge = (line: OrbitSatelliteLine, from: OrbitPoint, to: OrbitPoint): string =>
  line === "ssh" ? orbitLine(from, to) : orbitEdge(from, to);

/** A device and a peer can sit opposite each other. Curve their line around the host
 * so it never looks like two separate connections to the host. */
export function viewerEdge(from: OrbitPoint, to: OrbitPoint, center: OrbitPoint): string {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) return orbitLine(from, to);
  const nx = -dy / length, ny = dx / length;
  const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
  const distance = (mx - center.x) * nx + (my - center.y) * ny;
  const side = Math.abs(distance) < 15 ? (ny > 0 ? -1 : 1) : Math.sign(distance);
  const clearance = Math.abs(nx) * 66 + Math.max(-ny * side * 40, ny * side * 70);
  // A cubic leaves both icons sideways when stacked on a narrow screen, clear of their labels.
  const bend = side * Math.max(16, (clearance - distance * side) / 0.75);
  const control = (p: OrbitPoint) => `${Math.round(p.x + nx * bend)} ${Math.round(p.y + ny * bend)}`;
  return `M${from.x} ${from.y} C${control(from)} ${control(to)} ${to.x} ${to.y}`;
}

/** A satellite's mark and its name and word below it (OrbitSatelliteMarks: 9 or 11 characters, 3 more for the word). */
export const orbitSatelliteBox = (at: OrbitPoint, compact: boolean): OrbitBox => ({ ...at, halfW: compact ? 32 : 38, top: 11, bottom: 38 });
/** A +N chip. */
export const orbitChipBox = (at: OrbitPoint): OrbitBox => ({ ...at, halfW: 16, top: 10, bottom: 10 });

/**
 * Each drawn PC's satellites on a short fan pointing away from the middle; this PC's own around itself, toward the
 * emptiest side and never over its name below it. Each takes the first spot of its fan, nearest the middle of it first,
 * where its mark and words clear every other mark (the center PC, the nodes, the relay hub, the satellites placed
 * before it) and stay inside the drawing; with no such spot, the one that overlaps least. A PC the drawing has no room
 * for draws none: they are in the list.
 */
export function placeSatellites(layout: OrbitLayout, model: Pick<OrbitModel, "satellites" | "ties">, expanded: ReadonlySet<string>) {
  const at = new Map<string, OrbitPoint>([["center", layout.center], ...layout.nodes.map(placed => [placed.node.id, placed] as const)]);
  const owners = new Map<string, OrbitSatellite[]>();
  for (const satellite of model.satellites) owners.set(satellite.owner, [...owners.get(satellite.owner) ?? [], satellite]);
  const satellites: PlacedSatellite[] = [];
  const chips: PlacedChip[] = [];
  const taken: OrbitBox[] = [orbitCenterBox(layout.center, layout.compact), ...layout.nodes.map(placed => orbitNodeBox(placed, layout.compact)),
    ...(layout.relayHub === null ? [] : [orbitHubBox(layout.relayHub, layout.compact)])];
  const inside = (box: OrbitBox) => box.x - box.halfW >= 0 && box.x + box.halfW <= layout.width && box.y - box.top >= 0 && box.y + box.bottom <= layout.height;
  const clamped = (box: OrbitBox): OrbitBox => ({ ...box,
    x: Math.round(clamp(box.x, box.halfW, layout.width - box.halfW)), y: Math.round(clamp(box.y, box.top, layout.height - box.bottom)) });
  // where no spot of a fan is clear: the clear spots of the whole drawing, nearest its PC first
  const anywhere = (from: OrbitPoint): OrbitPoint[] => {
    const grid: OrbitPoint[] = [];
    for (let x = 4; x < layout.width; x += 8) for (let y = 4; y < layout.height; y += 8) grid.push({ x, y });
    return grid.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y));
  };
  const settle = (spots: readonly OrbitPoint[], from: OrbitPoint, boxOf: (at: OrbitPoint) => OrbitBox): OrbitPoint => {
    const clear = (spot: OrbitPoint) => { const box = boxOf(spot); return inside(box) && taken.every(other => orbitBoxGap(box, other) >= 0) ? box : null; };
    const firstClear = (list: readonly OrbitPoint[]) => { for (const spot of list) { const box = clear(spot); if (box !== null) return box; } return null; };
    const found = firstClear(spots) ?? firstClear(anywhere(from))
      // no room anywhere: the spot of its fan that overlaps least
      ?? clamped(spots.map(boxOf).reduce((best, box) => Math.min(...taken.map(o => orbitBoxGap(box, o))) > Math.min(...taken.map(o => orbitBoxGap(best, o))) ? box : best));
    taken.push(found);
    return { x: found.x, y: found.y };
  };
  for (const [owner, list] of [...owners].sort(([a], [b]) => Number(b === "center") - Number(a === "center"))) {
    const from = at.get(owner);
    if (from === undefined) continue;
    const open = expanded.has(owner);
    const { shown, more } = satelliteFold(list, open);
    const chip = more > 0 || (open && satelliteFold(list, false).more > 0);
    const count = shown.length + (chip ? 1 : 0);
    const middle = owner === "center";
    const reach = layout.compact ? (middle ? 64 : 46) : (middle ? 76 : 56);
    const step = (layout.compact ? 0.92 : 0.78) * (open && list.length > SATELLITES_SHOWN ? 0.72 : 1);
    const base = middle ? emptiestSide(layout) : Math.atan2(from.y - layout.center.y, from.x - layout.center.x);
    // the fan's own spots first, in its order, then farther out and wider on either side
    const spots = (index: number): OrbitPoint[] => {
      const angle = base + (index - (count - 1) / 2) * step;
      return [1, 1.35, 1.7].flatMap(far => [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 2.5, -2.5].map(turn => ({
        x: Math.round(from.x + reach * far * Math.cos(angle + turn * step)), y: Math.round(from.y + reach * far * Math.sin(angle + turn * step)) })));
    };
    shown.forEach((satellite, index) => satellites.push({ satellite, ...settle(spots(index), from, at => orbitSatelliteBox(at, layout.compact)) }));
    if (chip) chips.push({ owner, more, expanded: open, ...settle(spots(shown.length), from, orbitChipBox) });
  }
  const ties: PlacedTie[] = [];
  for (const tie of model.ties) {
    const from = at.get(tie.from), to = at.get(tie.to);
    if (from !== undefined && to !== undefined) ties.push({ tie, from, to });
  }
  /** where each node drawn is, `center` this PC: where a satellite's lines and a tie start */
  return { satellites, chips, ties, at };
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The direction from the middle farthest from every drawn node and the relay hub, away from this PC's name below it. */
function emptiestSide(layout: OrbitLayout): number {
  const taken = [...layout.nodes, ...(layout.relayHub === null ? [] : [layout.relayHub])]
    .map(point => Math.atan2(point.y - layout.center.y, point.x - layout.center.x));
  const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  let best = -Math.PI / 2, bestGap = -1;
  for (let i = 0; i < 24; i++) {
    const angle = -Math.PI + (i * Math.PI) / 12;
    if (gap(angle, Math.PI / 2) < Math.PI / 3) continue;
    const clear = taken.length === 0 ? Math.PI : Math.min(...taken.map(other => gap(angle, other)));
    if (clear > bestGap) { best = angle; bestGap = clear; }
  }
  return best;
}

/**
 * What a card's head says: the dots that card draws, and nothing else. Its ring nodes and satellites, each counted on by
 * the very status its dot is drawn from; the nodes it folds are said by its "N of M shown", never here. `signedIn`: the
 * account's map, which counts PCs and devices apart (OrbitModel `center.deviceCount`).
 */
export function orbitDrawnCounts(layout: Pick<OrbitLayout, "nodes">, satellites: readonly Pick<PlacedSatellite, "satellite">[], signedIn: boolean): OrbitCounts {
  const marks = [...layout.nodes.map(({ node }) => node), ...satellites.map(({ satellite }) => satellite)];
  const pcs = marks.filter(mark => mark.kind === "pc"), devices = marks.filter(mark => mark.kind !== "pc");
  const on = (list: readonly { readonly status: string | null }[]) => list.filter(mark => mark.status === "ready").length;
  return signedIn ? { connected: on(pcs), total: marks.length, devices: devices.length, devicesOn: on(devices) } : { connected: on(marks), total: marks.length };
}
