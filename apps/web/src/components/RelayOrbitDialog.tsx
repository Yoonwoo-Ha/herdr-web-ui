/**
 * The connection map's drawing: in the place RelayOrbitMap keeps for it at the top of PCs & devices (RelayOrbitStage)
 * and over the app (RelayOrbitDialog). A chunk of its own with its layout (relayOrbitLayout) and its styles, so none of
 * it loads with Settings.
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { Laptop, X } from "lucide-react";

import "./RelayOrbitDialog.css";

import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { orbitDrawnCounts, placeSatellites } from "../lib/orbitSatelliteLayout.ts";
import type { OrbitCounts } from "../lib/orbitInventory.ts";
import type { PcLinksRead } from "../lib/relay/pcLinksCache.ts";
import { NodeGlyph, OrbitSatelliteEdges, OrbitSatelliteMarks, OrbitStatusGlyph, type OrbitPick } from "./OrbitMarks.tsx";
import { useMachineRow, usePagePcs } from "./PagePcs.tsx";
import {
  buildOrbitModel,
  drawnRoutes,
  type OrbitRouteKind,
  INLINE_ORBIT_NODES,
  isDirectOrbitRoute,
  isSshOrbitRoute,
  layoutOrbit,
  orbitEdge,
  orbitLine,
  orbitRelayLeg,
  orbitSize,
  PULL_REACH,
  rubberBand,
  stepSpring,
  truncateOrbitLabel,
  truncateTailedLabel,
  ZERO_VECTOR,
  type OrbitModel,
  type OrbitNode,
  type OrbitPoint,
  type OrbitSpring,
} from "../lib/relayOrbitLayout.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { SLOW_MS } from "./ConnectionLine.tsx";
import type { DeviceListStore, OrbitTarget } from "./RelayOrbitMap.tsx";
import { OrbitLegend, orbitNothing, orbitSummary, useOrbitLinks } from "./RelayOrbitParts.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { UiDialog } from "./ui/Dialog.tsx";

const CLICK_SLOP = 4;
const DEFAULT_WIDTH = 680;
/** Half a finger's target (--touch-target): what a press on a node reaches, whatever the size of its ring and its name. */
const NODE_REACH = 22;
const NO_DEVICES: readonly PairedDevice[] = [];
const NO_NODES: readonly OrbitNode[] = [];
const NO_MOONS: Pick<OrbitModel, "satellites" | "ties"> = { satellites: [], ties: [] };

function addOffset(point: OrbitPoint, offset: OrbitPoint | undefined): OrbitPoint {
  return offset === undefined ? point : { x: point.x + offset.x, y: point.y + offset.y };
}

function useContainerBox() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: DEFAULT_WIDTH, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = rect.width > 0 ? Math.floor(rect.width) : DEFAULT_WIDTH;
      const height = rect.height > 0 ? Math.floor(rect.height) : 0;
      setBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

function usePullableNodes(svgRef: RefObject<SVGSVGElement | null>, reduced: boolean) {
  const [offsets, setOffsets] = useState<ReadonlyMap<string, OrbitPoint>>(() => new Map());
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const held = useRef<{
    key: string;
    pointerId: number;
    startX: number;
    startY: number;
    base: OrbitPoint;
    moved: boolean;
  } | null>(null);
  const springs = useRef(new Map<string, OrbitSpring>());
  const frame = useRef<number | null>(null);
  const lastTick = useRef(0);
  const suppressClick = useRef<string | null>(null);
  const suppressTimer = useRef<number | null>(null);

  const clearSuppressedClick = useCallback(() => {
    suppressClick.current = null;
    if (suppressTimer.current !== null) {
      window.clearTimeout(suppressTimer.current);
      suppressTimer.current = null;
    }
  }, []);

  const tick = useCallback((now: number) => {
    const seconds = lastTick.current === 0 ? 1 / 60 : (now - lastTick.current) / 1000;
    lastTick.current = now;
    const settled = new Map<string, OrbitPoint>();
    for (const [key, spring] of springs.current) {
      const next = stepSpring(spring, seconds);
      if (next === null) springs.current.delete(key);
      else {
        springs.current.set(key, next);
        settled.set(key, next.offset);
      }
    }
    setOffsets((current) => {
      const merged = new Map<string, OrbitPoint>();
      for (const [key, value] of current) {
        if (key === held.current?.key) merged.set(key, value);
      }
      for (const [key, value] of settled) merged.set(key, value);
      offsetsRef.current = merged;
      return merged;
    });
    if (springs.current.size > 0) {
      frame.current = window.requestAnimationFrame(tick);
    } else {
      frame.current = null;
      lastTick.current = 0;
    }
  }, []);

  useEffect(() => () => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    clearSuppressedClick();
  }, [clearSuppressedClick]);

  const press = (key: string, event: ReactPointerEvent<SVGGElement>) => {
    if (event.button !== 0 || held.current !== null) return;
    clearSuppressedClick();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    springs.current.delete(key);
    held.current = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      base: offsetsRef.current.get(key) ?? ZERO_VECTOR,
      moved: false,
    };
  };

  const move = (event: ReactPointerEvent<SVGGElement>) => {
    const current = held.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // the drawing's own units per pixel: its box can be wider than the drawing, which then sits in the middle unscaled
    const drawn = svgRef.current?.getScreenCTM?.()?.a ?? 1;
    const scale = drawn > 0 ? 1 / drawn : 1;
    const dx = (event.clientX - current.startX) * scale;
    const dy = (event.clientY - current.startY) * scale;
    if (!current.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
    current.moved = true;
    const pulled = rubberBand({ x: current.base.x + dx, y: current.base.y + dy }, PULL_REACH);
    const next = new Map(offsetsRef.current).set(current.key, pulled);
    offsetsRef.current = next;
    setOffsets(next);
  };

  const release = (event: ReactPointerEvent<SVGGElement>, canceled = false): void => {
    const current = held.current;
    if (!current || current.pointerId !== event.pointerId) return;
    held.current = null;
    const offset = offsetsRef.current.get(current.key) ?? ZERO_VECTOR;
    const displaced = Math.hypot(offset.x, offset.y) > 0;
    if (!current.moved && !displaced) return;
    if (current.moved && !canceled) {
      // Suppress the synthetic click that follows pointerup after a drag, without leaking to later clicks.
      clearSuppressedClick();
      const draggedKey = current.key;
      suppressClick.current = draggedKey;
      suppressTimer.current = window.setTimeout(() => {
        if (suppressClick.current === draggedKey) suppressClick.current = null;
        suppressTimer.current = null;
      }, 0);
    }
    if (reduced) {
      const next = new Map(offsetsRef.current);
      next.delete(current.key);
      offsetsRef.current = next;
      setOffsets(next);
      return;
    }
    springs.current.set(current.key, { offset, velocity: ZERO_VECTOR });
    if (frame.current === null) frame.current = window.requestAnimationFrame(tick);
  };

  const consumeDragClick = (key: string): boolean => {
    if (suppressClick.current !== key) return false;
    clearSuppressedClick();
    return true;
  };

  return { offsets, press, move, release, consumeDragClick };
}

function edgeToneClass(node: OrbitNode, route: OrbitRouteKind): string {
  if (node.hostRoutes === undefined) {
    if (node.offline) return "is-offline";
    if (node.status === "checking") return "is-checking";
    if (node.status === "needs-you" || node.status === "failed") return "is-offline";
  }
  if (route === "relay") return (node.hostRoutes === undefined || node.kind !== "pc") && node.rttMs !== null && node.rttMs > SLOW_MS ? "is-slow" : "is-relay";
  if (isSshOrbitRoute(route)) return "is-ssh";
  if (isDirectOrbitRoute(route)) return "is-direct";
  return "is-unknown";
}

function ringToneClass(node: OrbitNode, selected: boolean): string {
  if (selected) return "is-selected";
  if (node.offline) return "is-offline";
  if (node.status === "needs-you" || node.status === "failed" || (node.rttMs !== null && node.rttMs > SLOW_MS)) return "is-attention";
  if (node.status === "checking") return "is-checking";
  if (!node.connected) return "is-unknown";
  if (node.route === "relay") return "is-relay";
  if (isSshOrbitRoute(node.route)) return "is-ssh";
  if (isDirectOrbitRoute(node.route)) return "is-direct";
  return "is-unknown";
}

/**
 * Transport-specific packet flow on active edges: fast direct pulse for Tailscale/LAN,
 * synchronized 2-hop baton pass through the relay hub, and bidirectional terminal stream inside SSH tunnels.
 * Rendered only when motion is allowed and the page is visible.
 */
function OrbitFlow({
  kind,
  path,
  reversePath,
  slow = false,
}: {
  readonly kind: "direct" | "lan" | "relay-trunk" | "relay-leg" | "ssh";
  readonly path: string;
  readonly reversePath?: string;
  readonly slow?: boolean;
}) {
  if (kind === "relay-trunk") {
    const dur = slow ? "3.6s" : "2.2s";
    return (
      <circle r={2.5} className={`relay-orbit-flow ${slow ? "is-slow" : "is-relay"}`} data-orbit-flow="relay-trunk" aria-hidden="true">
        <animateMotion dur={dur} repeatCount="indefinite" keyPoints="0;1;1" keyTimes="0;0.48;1" calcMode="linear" path={path} />
        <animate attributeName="opacity" dur={dur} repeatCount="indefinite" values="0;1;1;0;0" keyTimes="0;0.06;0.46;0.50;1" />
      </circle>
    );
  }
  if (kind === "relay-leg") {
    const dur = slow ? "3.6s" : "2.2s";
    return (
      <circle r={2.3} className={`relay-orbit-flow ${slow ? "is-slow" : "is-relay"}`} data-orbit-flow="relay-leg" aria-hidden="true">
        <animateMotion dur={dur} repeatCount="indefinite" keyPoints="0;0;1" keyTimes="0;0.50;1" calcMode="linear" path={path} />
        <animate attributeName="opacity" dur={dur} repeatCount="indefinite" values="0;0;1;1;0" keyTimes="0;0.48;0.53;0.94;1" />
      </circle>
    );
  }
  if (kind === "ssh") {
    return (
      <g className="relay-orbit-flow is-ssh" data-orbit-flow="ssh" aria-hidden="true">
        <rect x={-3} y={-1.5} width={6} height={3} rx={1.5}>
          <animateMotion dur="2.1s" repeatCount="indefinite" rotate="auto" path={path} />
        </rect>
        {reversePath !== undefined && (
          <rect x={-2.4} y={-1.2} width={4.8} height={2.4} rx={1.2} opacity={0.58}>
            <animateMotion dur="2.1s" begin="1.05s" repeatCount="indefinite" rotate="auto" path={reversePath} />
          </rect>
        )}
      </g>
    );
  }
  const dur = kind === "lan" ? "0.95s" : "1.25s";
  return (
    <circle r={2.4} className="relay-orbit-flow is-direct" data-orbit-flow="direct" aria-hidden="true">
      <animateMotion dur={dur} repeatCount="indefinite" path={path} />
      <animate attributeName="opacity" dur={dur} repeatCount="indefinite" values="0.2;1;1;0.2" keyTimes="0;0.1;0.9;1" />
    </circle>
  );
}

interface OrbitCanvasProps {
  readonly model: OrbitModel;
  /** the devices are not read yet: this PC is drawn alone, and nothing is counted */
  readonly pending: boolean;
  /** nothing is around this PC: what the list says of that (RelayOrbitParts `orbitNothing`), said at the foot of the drawing */
  readonly nothing: string | null;
  readonly selectedId: string | null;
  readonly onSelect: (node: OrbitPick | null) => void;
  readonly onShowList: (() => void) | undefined;
  /** the most nodes drawn where the box is not the whole screen: the rest are in the list, and in the map opened over the app */
  readonly limit?: number;
  /** told what this drawing draws (orbitDrawnCounts), which the head of its card says */
  readonly onDrawn?: ((counts: OrbitCounts) => void) | undefined;
}

/** Drawn again only when what it is given differs: a tick of the roster that changes nothing in the picture stops at the model. */
const OrbitCanvas = memo(function OrbitCanvas({ model, pending, nothing, selectedId, onSelect, onShowList, limit, onDrawn }: OrbitCanvasProps) {
  const t = useT();
  const [stageRef, box] = useContainerBox();
  const svgRef = useRef<SVGSVGElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const visible = usePageVisible();
  // transport packet flow runs whenever motion is allowed and the tab is visible
  const flowing = !reduced && visible;

  const nodes = pending ? NO_NODES : model.nodes;
  const sized = useMemo(() => orbitSize(box.width, box.height), [box.width, box.height]);
  const layout = useMemo(
    () => layoutOrbit(nodes, sized.width, sized.height, { compact: sized.compact, ...(limit === undefined ? {} : { limit }) }),
    [nodes, sized.width, sized.height, sized.compact, limit],
  );
  const { offsets, press, move, release, consumeDragClick } = usePullableNodes(svgRef, reduced);
  // the PCs whose +N is open: all their satellites drawn
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const moons = useMemo(() => placeSatellites(layout, pending ? NO_MOONS : model, expanded), [layout, pending, model, expanded]);
  const countDevicesSeparately = model.center.deviceCount !== undefined;
  const drawnKey = JSON.stringify(orbitDrawnCounts(layout, moons.satellites, countDevicesSeparately));
  const drawnCounts = useMemo(() => JSON.parse(drawnKey) as OrbitCounts, [drawnKey]);
  useEffect(() => { if (!pending) onDrawn?.(drawnCounts); }, [drawnCounts, pending, onDrawn]);
  const toggle = useCallback((owner: string) => setExpanded(open => {
    const next = new Set(open);
    if (!next.delete(owner)) next.add(owner);
    return next;
  }), []);

  const placed = useMemo(() => layout.nodes.map((entry) => {
    const offset = offsets.get(entry.node.id);
    const at = addOffset(entry, offset);
    const edges = drawnRoutes(entry.node).map(route => {
      const tone = edgeToneClass(entry.node, route);
      const edge = route === "relay" && layout.relayHub !== null ? orbitRelayLeg(layout.relayHub, at)
        : tone === "is-ssh" ? orbitLine(layout.center, at) : offset === undefined ? entry.edge : orbitEdge(layout.center, at);
      return { route, edge, tone };
    });
    return { node: entry.node, at, edges };
  }), [layout.nodes, layout.center, layout.relayHub, offsets]);

  const relayNodes = placed.filter(({ edges }) => edges.some(e => e.route === "relay"));
  const relaySlow = relayNodes.some(({ edges }) => edges.some(e => e.tone === "is-slow"));
  const relaySelected = selectedId !== null && relayNodes.some(({ node }) => node.id === selectedId);
  const relayDim = selectedId !== null && !relaySelected;
  const relayTrunk = layout.relayHub !== null ? orbitLine(layout.center, layout.relayHub) : null;
  const relayHubLabel = truncateOrbitLabel(model.center.relayLabel ?? t("Relay"), layout.compact ? 12 : 16);
  const relayHubWidth = Math.max(layout.compact ? 64 : 78, Math.round(relayHubLabel.length * 6.4 + 26));

  const nodeRadius = layout.compact ? 16 : 18;
  const statusOffset = Math.round(nodeRadius * 0.72);
  const folded = layout.foldedCount > 0 ? t("{shown} of {total} shown", { shown: layout.nodes.length, total: nodes.length }) : null;
  const relayOff = model.center.relayPhase === "off";
  // under this PC the count is said only where there is one: with nothing around it, the line at the foot says so
  const centerSub = model.ties.some(tie => tie.viewer) && !relayTrunk ? t("Host") : relayOff
    ? t("Relay off")
    : model.center.relayLabel !== null
      ? model.center.relayLabel
      : pending || model.center.totalCount === 0 || model.center.deviceCount !== undefined
        ? ""
        : t("{connected} of {total} connected", { connected: drawnCounts.connected, total: drawnCounts.total });

  return (
    <div className="relay-orbit-stage relative flex flex-col flex-1 min-w-0 min-h-0 overflow-clip bg-surface-raised before:content-[''] before:absolute before:inset-0 before:pointer-events-none before:[background:radial-gradient(circle_at_50%_50%,color-mix(in_srgb,var(--accent)_6%,transparent),transparent_48%)]">
      <div ref={stageRef} className="relay-orbit-canvas relative flex-1 min-h-0">
        <svg ref={svgRef} viewBox={`0 0 ${layout.width} ${layout.height}`} className="relay-orbit-svg" role="group" aria-label={t("Connection map")}>
          {relayTrunk !== null && (
            <g className={`relay-orbit-trunk${relayDim ? " is-dim" : ""}`}>
              <path
                d={relayTrunk}
                className={`relay-orbit-edge ${relaySlow ? "is-slow" : "is-relay"}${relaySelected ? " is-active" : ""}${relayDim ? " is-dim" : ""}`}
              />
              {flowing && !relayDim && <OrbitFlow kind="relay-trunk" path={relayTrunk} slow={relaySlow} />}
            </g>
          )}

          {placed.map(({ node, edges, at }) => {
            const selected = selectedId === node.id;
            const dim = selectedId !== null && !selected;
            return (
              <g key={`edge:${node.id}`}>
                {edges.map(({ route, edge, tone }) => <g key={route}>
                  {tone === "is-ssh" && <path d={edge} className={`relay-orbit-edge-sleeve is-ssh${selected ? " is-active" : ""}${dim ? " is-dim" : ""}`} />}
                  <path d={edge} className={`relay-orbit-edge ${tone}${selected ? " is-active" : ""}${dim ? " is-dim" : ""}`} />
                  {flowing && !dim && (route === "relay" && layout.relayHub !== null ? <OrbitFlow kind="relay-leg" path={edge} slow={relaySlow} />
                    : tone === "is-ssh" ? <OrbitFlow kind="ssh" path={edge} reversePath={orbitLine(at, layout.center)} />
                    : tone === "is-direct" ? <OrbitFlow kind={route === "lan" ? "lan" : "direct"} path={edge} /> : null)}
                </g>)}
              </g>
            );
          })}

          <OrbitSatelliteEdges moons={moons} offsets={offsets} selectedId={selectedId} />

          {layout.relayHub !== null && (
            <g
              className={`relay-orbit-relay-hub${relaySlow ? " is-slow" : ""}${relaySelected ? " is-active" : ""}${relayDim ? " is-dim" : ""}`}
              data-orbit-relay-hub=""
              transform={`translate(${layout.relayHub.x} ${layout.relayHub.y})`}
              aria-hidden="true"
            >
              {layout.compact ? (
                <>
                  <circle
                    r={11}
                    className={`relay-orbit-relay-hub-box${flowing && !relayDim ? " is-live" : ""}${relaySlow ? " is-slow" : ""}`}
                  />
                  <path
                    d="M-3 2.5h5.8a2.2 2.2 0 0 0 .3-4.35A3.2 3.2 0 0 0 -3.1 -0.6 2 2 0 0 0 -3 2.5z"
                    className="relay-orbit-relay-hub-icon"
                  />
                </>
              ) : (
                <>
                  <rect
                    x={-relayHubWidth / 2}
                    y={-12}
                    width={relayHubWidth}
                    height={24}
                    rx={12}
                    className={`relay-orbit-relay-hub-box${flowing && !relayDim ? " is-live" : ""}${relaySlow ? " is-slow" : ""}`}
                  />
                  <path
                    d="M-3 2.5h5.8a2.2 2.2 0 0 0 .3-4.35A3.2 3.2 0 0 0 -3.1 -0.6 2 2 0 0 0 -3 2.5z"
                    transform={`translate(${-relayHubWidth / 2 + 12} 0)`}
                    className="relay-orbit-relay-hub-icon"
                  />
                  <text x={-relayHubWidth / 2 + 21} y={3.5} className="relay-orbit-relay-hub-label">
                    {relayHubLabel}
                  </text>
                </>
              )}
            </g>
          )}

          {placed.map(({ node, at }) => {
            const selected = selectedId === node.id;
            const selectable = node.targetKind !== null;
            const onActivate = () => { if (selectable) onSelect(selected ? null : node); };
            const onKeyDown = (event: ReactKeyboardEvent<SVGGElement>) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onActivate();
              }
            };
            const isSlow = node.rttMs !== null && node.rttMs > SLOW_MS;
            const subTone = node.route === "relay"
              ? (isSlow ? " is-slow" : " is-relay")
              : isSshOrbitRoute(node.route) && node.connected
                ? " is-ssh"
                : "";
            const words = node.kind === "pc" && node.state !== node.subtitle
              ? [node.label, node.state, node.subtitle]
              : [node.label, node.subtitle];
            return (
              <g
                key={node.id}
                role={selectable ? "button" : "img"}
                tabIndex={selectable ? 0 : undefined}
                aria-pressed={selectable ? selected : undefined}
                aria-label={words.join(", ")}
                data-orbit-node={node.id}
                data-sheet-stroke="own"
                transform={`translate(${at.x} ${at.y})`}
                className={`relay-orbit-node${node.offline ? " is-away" : ""}${selectedId !== null && !selected ? " is-dim" : ""}`}
                onClick={() => { if (!consumeDragClick(node.id)) onActivate(); }}
                onKeyDown={selectable ? onKeyDown : undefined}
                onPointerDown={(event) => press(node.id, event)}
                onPointerMove={move}
                onPointerUp={(event) => { release(event); }}
                onPointerCancel={(event) => { release(event, true); }}
              >
                <title>{words.join("\n")}</title>
                <circle r={NODE_REACH} className="relay-orbit-node-reach" />
                <g className="relay-orbit-node-mark">
                  <circle r={nodeRadius} className={`relay-orbit-node-ring ${ringToneClass(node, selected)}`} />
                  <g className="relay-orbit-node-icon"><NodeGlyph kind={node.kind} size={layout.compact ? 13 : 14} /></g>
                  {node.status !== null && <OrbitStatusGlyph state={node.status} label={node.state} x={statusOffset} y={statusOffset} />}
                </g>
                <text y={nodeRadius + 14} textAnchor="middle" className="relay-orbit-label">
                  {truncateTailedLabel(node.label, node.tail, layout.labelChars)}
                </text>
                {node.subtitle !== "" && (
                  <text y={nodeRadius + 27} textAnchor="middle" className={`relay-orbit-sub${subTone}`}>
                    {truncateOrbitLabel(node.subtitle, layout.labelChars + 4)}
                  </text>
                )}
              </g>
            );
          })}

          <OrbitSatelliteMarks moons={moons} offsets={offsets} compact={layout.compact} selectedId={selectedId} onSelect={onSelect} onToggle={toggle} />

          <g transform={`translate(${layout.center.x} ${layout.center.y})`}>
            <circle r={22} className={`relay-orbit-center-core${relayOff ? " is-off" : ""}`} />
            <g className={`relay-orbit-center-icon${relayOff ? " is-off" : ""}`}>
              <Laptop x={-9} y={-9} width={18} height={18} aria-hidden="true" />
            </g>
            <text y={42} textAnchor="middle" className="relay-orbit-label">
              {truncateTailedLabel(model.center.label, model.center.tail, 18)}
            </text>
            <text y={55} textAnchor="middle" className="relay-orbit-sub">
              {truncateOrbitLabel(centerSub, 22)}
            </text>
          </g>
        </svg>
      </div>
      {/* The corner is clear of the rings, so the count takes no space from the drawing. */}
      {folded !== null && (onShowList === undefined
        ? <p className="relay-orbit-folded absolute top-2 start-3 m-0 text-meta text-text-dim">{folded}</p>
        : <button type="button" className="relay-orbit-folded absolute top-2 start-3 m-0 text-meta min-h-[var(--pointer-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-2 border border-border-hairline rounded-md bg-panel text-text cursor-pointer hover-fine:hover:bg-hover" onClick={onShowList}>{folded}</button>
      )}
      {/* The foot of the box is clear of the rings too, so the line takes no space from the drawing and moves nothing in it. */}
      {nothing !== null && <p className="settings-hint relay-orbit-empty absolute right-0 bottom-3 left-0 px-4 text-center pointer-events-none">{nothing}</p>}
    </div>
  );
});

function OrbitInspector({ node, onClear }: { readonly node: Pick<OrbitNode, "status" | "label" | "routeLabel" | "rttMs">; readonly onClear: () => void }) {
  const t = useT();
  return (
    <div className="relay-orbit-inspector flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 px-3 border-t border-border-hairline bg-[color-mix(in_srgb,var(--accent)_7%,var(--bg-panel))] text-meta" data-testid="orbit-inspector">
      <div className="relay-orbit-inspector-meta inline-flex flex-wrap items-center gap-2 text-text-dim min-w-0">
        {node.status !== null && <StatusDot state={node.status} size="inline" />}
        <span className="relay-orbit-inspector-name font-semibold text-text-strong">{node.label}</span>
        <span>·</span>
        <span>{node.routeLabel}</span>
        {node.rttMs !== null && (
          <span>· <span className={node.rttMs > SLOW_MS ? "connection-slow" : undefined}>{t("{n} ms", { n: node.rttMs })}</span></span>
        )}
      </div>
      <button type="button" className="btn" onClick={onClear}>{t("Clear selection")}</button>
    </div>
  );
}

interface OrbitRoster {
  readonly machines: readonly Machine[];
  readonly devices: DeviceListStore;
  readonly accountDevices?: readonly RegisteredDevice[] | undefined;
  /** what each On PC of the account says of its own (RelayOrbitMap `useOrbitPcLinks`) */
  readonly pcLinks?: PcLinksRead | undefined;
  readonly relayStatus: RelayStatus | null;
  readonly viaTailscale?: boolean;
  readonly watching: boolean;
  readonly guest: boolean;
  /** this browser came in through this PC's open gate (RelayOrbitMap `openGate`) */
  readonly openGate: boolean;
  readonly selectedTarget: OrbitTarget | null;
  readonly onSelectTarget: (target: OrbitTarget | null) => void;
}

/**
 * What the map draws of the roster and the devices as they are now, and the node picked in it. The model is the same
 * object for as long as it would draw the same: it is only words, numbers and flags, so its text tells whether it
 * changed, and a tick of the roster that changes nothing the map shows lays out and draws nothing again.
 */
function useOrbit({ machines, devices: deviceList, accountDevices, pcLinks, relayStatus, watching, guest, openGate, viaTailscale, selectedTarget, onSelectTarget }: OrbitRoster) {
  const t = useT();
  const devices = useSyncExternalStore(deviceList.subscribe, deviceList.get);
  const { others, carrierLost } = usePagePcs();
  const latencies = useSyncExternalStore(others?.subscribe ?? noUpdates, others?.latencies ?? noLatency);
  // each PC as the list has it, with this page's check of it: a new reader each draw, so the text below decides
  const rowOf = useMachineRow();
  const links = useOrbitLinks(machines);
  const drawn = useMemo(
    () => JSON.stringify(buildOrbitModel({ machines, accountDevices, pcLinks, latencies, viaTailscale: !!viaTailscale && !carrierLost,
      devices: devices ?? NO_DEVICES, relayStatus, watching, guest, t, rowOf, links })),
    [machines, devices, accountDevices, pcLinks, latencies, viaTailscale, carrierLost, relayStatus, watching, guest, t, rowOf, links],
  );
  const model = useMemo(() => JSON.parse(drawn) as OrbitModel, [drawn]);
  const selected = useMemo(
    () => [...model.nodes, ...model.satellites].find(node => node.targetKind === selectedTarget?.kind && node.targetId === selectedTarget.id) ?? null,
    [model.nodes, model.satellites, selectedTarget],
  );
  const onSelect = useCallback((node: OrbitPick | null) => {
    if (node === null || node.targetKind !== null) onSelectTarget(node === null ? null : { kind: node.targetKind, id: node.targetId });
  }, [onSelectTarget]);
  return { model, devices, pending: devices === null && !model.nodes.some(node => node.viewerSession), nothing: orbitNothing(t, devices, openGate, model.center.totalCount), selected, onSelect };
}

const noUpdates = () => () => {};
const noLatency = () => undefined;

export interface RelayOrbitStageProps extends OrbitRoster {
  /** the map is open over the app: this place is kept as it is, and nothing is drawn in it a second time */
  readonly covered: boolean;
  readonly onShowList: (() => void) | undefined;
  /** told what the card's drawing draws, which the card's head says */
  readonly onDrawn?: ((counts: OrbitCounts) => void) | undefined;
}

/**
 * The drawing in the place kept for it at the top of PCs & devices and, under it, what the picked node says. That bar
 * is drawn whether or not the map is open over the app, so the list is where it will be when the picked row is
 * brought into view.
 */
export function RelayOrbitStage({ covered, onShowList, onDrawn, ...roster }: RelayOrbitStageProps) {
  const { model, pending, nothing, selected, onSelect } = useOrbit(roster);
  return (
    <>
      {covered
        ? <div className="relay-orbit-stage relative flex flex-col flex-1 min-w-0 min-h-0 overflow-clip bg-surface-raised before:content-[''] before:absolute before:inset-0 before:pointer-events-none before:[background:radial-gradient(circle_at_50%_50%,color-mix(in_srgb,var(--accent)_6%,transparent),transparent_48%)]" />
        : <OrbitCanvas model={model} pending={pending} nothing={nothing} selectedId={selected?.id ?? null} onSelect={onSelect} onShowList={onShowList} limit={INLINE_ORBIT_NODES} onDrawn={onDrawn} />}
      {selected !== null && <OrbitInspector node={selected} onClear={() => onSelect(null)} />}
    </>
  );
}

export interface RelayOrbitDialogProps extends OrbitRoster {
  readonly onClose: () => void;
  readonly onShowList: (() => void) | undefined;
}

/** The map over the app, with room for every node the roster has. */
export function RelayOrbitDialog({ onClose, onShowList, ...roster }: RelayOrbitDialogProps) {
  const t = useT();
  const titleId = useId();
  const { model, devices, pending, nothing, selected, onSelect } = useOrbit(roster);
  const [drawn, setDrawn] = useState<OrbitCounts | null>(null);

  return (
    <UiDialog
      open
      onClose={onClose}
      zIndex="z-[calc(var(--z-modal)+3)]"
      finalFocus={false}
      aria-labelledby={titleId}
      data-testid="relay-orbit-fullscreen"
      scrimClassName="p-0"
      className="relay-orbit-fullscreen fixed inset-0 w-full h-[var(--app-height,100dvh)] p-[var(--safe-area-top)_var(--safe-area-right)_var(--safe-area-bottom)_var(--safe-area-left)] bg-panel focus:outline-none [&.modal]:max-h-none [&.modal]:rounded-none [&.modal]:border-0 [&.modal]:shadow-none"
    >
      <div className="relay-orbit-head flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 px-3 border-b border-border bg-panel">
        <div className="relay-orbit-head-text flex flex-col min-w-0">
          <span id={titleId} className="settings-label">{t("Connection map")}</span>
          <span className="relay-orbit-summary min-w-0 overflow-hidden text-meta text-text-dim text-ellipsis whitespace-nowrap">
            {orbitSummary(t, devices, drawn ?? { connected: 0, total: 0 })}
          </span>
        </div>
        <div className="relay-orbit-actions inline-flex flex-none items-center gap-2 ml-auto">
          <button type="button" className="icon-button" aria-label={t("Close")} title={t("Close")} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      <OrbitCanvas model={model} pending={pending} nothing={nothing} selectedId={selected?.id ?? null} onSelect={onSelect} onShowList={onShowList} onDrawn={setDrawn} />
      {selected !== null && <OrbitInspector node={selected} onClear={() => onSelect(null)} />}
      <div className="relay-orbit-footer flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 px-3 border-t border-border-hairline bg-panel text-meta text-text-dim">
        <OrbitLegend />
        <span>{t("Click a node to highlight · Esc to close")}</span>
      </div>
    </UiDialog>
  );
}
