/**
 * The connection map's drawing: in the place RelayOrbitMap keeps for it at the top of PCs & devices (RelayOrbitStage)
 * and over the app (RelayOrbitDialog). A chunk of its own with its layout (relayOrbitLayout) and its styles, so none of
 * it loads with Settings.
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Globe, Laptop, Smartphone, Tablet, X } from "lucide-react";

import "./RelayOrbitDialog.css";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import type { RelayStatus } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineRow } from "./PagePcs.tsx";
import {
  AGENT_FOLLOW,
  buildOrbitModel,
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
  type OrbitNodeKind,
  type OrbitPoint,
  type OrbitSpring,
} from "../lib/relayOrbitLayout.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { SLOW_MS } from "./ConnectionLine.tsx";
import { OrbitLegend, orbitNothing, orbitSummary, useOrbitLinks, type DeviceListStore, type OrbitTarget } from "./RelayOrbitMap.tsx";
import { Toggle } from "./SettingsControls.tsx";
import { StatusDot, type StatusDotState } from "./StatusDot.tsx";

const CLICK_SLOP = 4;
const DEFAULT_WIDTH = 680;
/** Half a finger's target (--touch-target): what a press on a node reaches, whatever the size of its ring and its name. */
const NODE_REACH = 22;
const NO_DEVICES: readonly PairedDevice[] = [];
const NO_NODES: readonly OrbitNode[] = [];

function addOffset(point: OrbitPoint, offset: OrbitPoint | undefined, share = 1): OrbitPoint {
  return offset === undefined ? point : { x: point.x + offset.x * share, y: point.y + offset.y * share };
}

function NodeGlyph({ kind, size = 14 }: { readonly kind: OrbitNodeKind; readonly size?: number }) {
  const half = -size / 2;
  switch (kind) {
    case "phone":
      return <Smartphone x={half} y={half} width={size} height={size} aria-hidden="true" />;
    case "tablet":
      return <Tablet x={half} y={half} width={size} height={size} aria-hidden="true" />;
    case "browser":
      return <Globe x={half} y={half} width={size} height={size} aria-hidden="true" />;
    default:
      return <Laptop x={half} y={half} width={size} height={size} aria-hidden="true" />;
  }
}

function OrbitStatusGlyph({ state, label, x, y }: { readonly state: StatusDotState; readonly label: string; readonly x: number; readonly y: number }) {
  return (
    <g className="relay-orbit-status" data-state={state} transform={`translate(${x} ${y})`} aria-hidden="true">
      <title>{label}</title>
      <circle r={6} className="relay-orbit-status-halo" />
      {state === "checking" ? (
        <path d="M0 -3.5a3.5 3.5 0 1 1 -3.5 3.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
      ) : (
        <circle r={3.5} fill={state === "ready" ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.5} />
      )}
      {state === "needs-you" && <path d="M0 -3.5a3.5 3.5 0 0 0 0 7z" fill="currentColor" />}
      {state === "failed" && <path d="M-1.8 -1.8L1.8 1.8M1.8 -1.8L-1.8 1.8" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />}
    </g>
  );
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

function edgeToneClass(node: OrbitNode): string {
  if (node.offline) return "is-offline";
  if (node.status === "checking") return "is-checking";
  if (node.status === "needs-you" || node.status === "failed") return "is-offline";
  if (!node.connected) return "is-unknown";
  if (node.route === "relay") return node.rttMs !== null && node.rttMs > SLOW_MS ? "is-slow" : "is-relay";
  if (isSshOrbitRoute(node.route)) return "is-ssh";
  if (isDirectOrbitRoute(node.route)) return "is-direct";
  return "is-unknown";
}

function ringToneClass(node: OrbitNode, selected: boolean): string {
  if (selected) return "is-selected";
  if (node.offline) return "is-offline";
  if (node.status === "needs-you" || node.status === "failed" || node.blocked > 0 || (node.rttMs !== null && node.rttMs > SLOW_MS)) return "is-attention";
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
  /** nothing is around this PC: what the list says of that (RelayOrbitMap `orbitNothing`), said at the foot of the drawing */
  readonly nothing: string | null;
  readonly showAgents: boolean;
  readonly selectedId: string | null;
  readonly onSelect: (node: OrbitNode | null) => void;
  readonly onShowList: (() => void) | undefined;
  /** the most nodes drawn where the box is not the whole screen: the rest are in the list, and in the map opened over the app */
  readonly limit?: number;
}

/** Drawn again only when what it is given differs: a tick of the roster that changes nothing in the picture stops at the model. */
const OrbitCanvas = memo(function OrbitCanvas({ model, pending, nothing, showAgents, selectedId, onSelect, onShowList, limit }: OrbitCanvasProps) {
  const t = useT();
  const [stageRef, box] = useContainerBox();
  const svgRef = useRef<SVGSVGElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const visible = usePageVisible();
  // a working agent and a connecting PC pulse only on request, never under reduced motion or on a hidden page
  const pulsing = showAgents && !reduced && visible;
  // transport packet flow runs whenever motion is allowed and the tab is visible
  const flowing = !reduced && visible;

  const nodes = pending ? NO_NODES : model.nodes;
  const sized = useMemo(() => orbitSize(box.width, box.height), [box.width, box.height]);
  const layout = useMemo(
    () => layoutOrbit(nodes, sized.width, sized.height, { compact: sized.compact, showAgents, ...(limit === undefined ? {} : { limit }) }),
    [nodes, sized.width, sized.height, sized.compact, showAgents, limit],
  );
  const { offsets, press, move, release, consumeDragClick } = usePullableNodes(svgRef, reduced);

  const placed = useMemo(() => layout.nodes.map((entry) => {
    const offset = offsets.get(entry.node.id);
    const at = addOffset(entry, offset);
    const usesRelayHub = layout.relayHub !== null && entry.node.connected && !entry.node.offline && entry.node.route === "relay";
    const usesSsh = entry.node.connected && !entry.node.offline && isSshOrbitRoute(entry.node.route);
    const edge = usesRelayHub
      ? orbitRelayLeg(layout.relayHub!, at)
      : usesSsh
        ? orbitLine(layout.center, at)
        : offset === undefined
          ? entry.edge
          : orbitEdge(layout.center, at);
    return {
      node: entry.node,
      at,
      edge,
      reverseEdge: usesSsh ? orbitLine(at, layout.center) : undefined,
      usesRelayHub,
      agents: entry.agents.map((agent) => ({ agent, at: addOffset(agent, offset, AGENT_FOLLOW) })),
    };
  }), [layout.nodes, layout.center, layout.relayHub, offsets]);

  const relayNodes = placed.filter((item) => item.usesRelayHub);
  const relaySlow = relayNodes.some(({ node }) => node.rttMs !== null && node.rttMs > SLOW_MS);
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
  const centerSub = relayOff
    ? t("Relay off")
    : model.center.relayLabel !== null
      ? model.center.relayLabel
      : pending || model.center.totalCount === 0
        ? ""
        : t("{connected} of {total} connected", { connected: model.center.connectedCount, total: model.center.totalCount });

  return (
    <div className="relay-orbit-stage">
      <div ref={stageRef} className="relay-orbit-canvas">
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

          {placed.map(({ node, edge, reverseEdge, usesRelayHub, at, agents }) => {
            const selected = selectedId === node.id;
            const dim = selectedId !== null && !selected;
            const tone = edgeToneClass(node);
            // A line is how this PC reaches the node now: none to a node it does not reach (off, failing, checking or not
            // known yet), whose own word says why, so a waiting line never reads as the legend's Relay or Direct.
            const drawEdge = node.connected;
            return (
              <g key={`edge:${node.id}`}>
                {drawEdge && tone === "is-ssh" && (
                  <path
                    d={edge}
                    className={`relay-orbit-edge-sleeve is-ssh${selected ? " is-active" : ""}${dim ? " is-dim" : ""}`}
                  />
                )}
                {drawEdge && (
                  <path
                    d={edge}
                    className={`relay-orbit-edge ${tone}${pulsing && tone === "is-checking" ? " is-pulsing" : ""}${selected ? " is-active" : ""}${dim ? " is-dim" : ""}`}
                  />
                )}
                {drawEdge && flowing && !dim && (
                  usesRelayHub
                    ? <OrbitFlow kind="relay-leg" path={edge} slow={relaySlow} />
                    : tone === "is-ssh"
                      ? <OrbitFlow kind="ssh" path={edge} reversePath={reverseEdge} />
                      : tone === "is-direct"
                        ? <OrbitFlow kind={node.route === "lan" ? "lan" : "direct"} path={edge} />
                        : null
                )}
                {agents.map(({ agent, at: agentAt }) => (
                  <line
                    key={`link:${agent.key}`}
                    x1={at.x}
                    y1={at.y}
                    x2={agentAt.x}
                    y2={agentAt.y}
                    className={`relay-orbit-agent-link${agent.agent?.state === "blocked" ? " is-blocked" : agent.agent?.state === "working" ? " is-working" : ""}`}
                  />
                ))}
              </g>
            );
          })}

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

          {showAgents && placed.flatMap(({ agents }) =>
            agents.map(({ agent, at }) => {
              const label = agent.agent ? agent.agent.label : t("+{n} more", { n: agent.foldedCount });
              const state = agent.agent?.state;
              return (
                <g key={agent.key} transform={`translate(${at.x} ${at.y})`}>
                  <title>{label}</title>
                  <circle
                    r={10.5}
                    className={`relay-orbit-agent-circle${state === "blocked" ? " is-blocked" : state === "working" ? ` is-working${pulsing ? " is-pulsing" : ""}` : ""}`}
                  />
                  <text y={4} textAnchor="middle" className="relay-orbit-agent-initial">{agent.agent ? agent.agent.initial : `+${agent.foldedCount}`}</text>
                  <text y={agent.labelBelow ? 24 : -16} textAnchor="middle" className="relay-orbit-agent-label">
                    {truncateOrbitLabel(label, 12)}
                  </text>
                </g>
              );
            }),
          )}

          {placed.map(({ node, at }) => {
            const selected = selectedId === node.id;
            const onActivate = () => onSelect(selected ? null : node);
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
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={words.join(", ")}
                data-orbit-node={node.id}
                data-sheet-stroke="own"
                transform={`translate(${at.x} ${at.y})`}
                className={`relay-orbit-node${node.offline ? " is-away" : ""}${selectedId !== null && !selected ? " is-dim" : ""}`}
                onClick={() => { if (!consumeDragClick(node.id)) onActivate(); }}
                onKeyDown={onKeyDown}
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
        ? <p className="relay-orbit-folded">{folded}</p>
        : <button type="button" className="relay-orbit-folded" onClick={onShowList}>{folded}</button>
      )}
      {/* The foot of the box is clear of the rings too, so the line takes no space from the drawing and moves nothing in it. */}
      {nothing !== null && <p className="settings-hint relay-orbit-empty">{nothing}</p>}
    </div>
  );
});

function OrbitInspector({ node, onClear }: { readonly node: OrbitNode; readonly onClear: () => void }) {
  const t = useT();
  const active = node.working + node.blocked;
  return (
    <div className="relay-orbit-inspector" data-testid="orbit-inspector">
      <div className="relay-orbit-inspector-meta">
        {node.status !== null && <StatusDot state={node.status} size="inline" />}
        <span className="relay-orbit-inspector-name">{node.label}</span>
        <span>·</span>
        <span>{node.routeLabel}</span>
        {node.rttMs !== null && (
          <span>· <span className={node.rttMs > SLOW_MS ? "connection-slow" : undefined}>{t("{n} ms", { n: node.rttMs })}</span></span>
        )}
        {active > 0 && <span>· {t("{n} active agents", { n: active })}</span>}
      </div>
      <button type="button" className="btn" onClick={onClear}>{t("Clear selection")}</button>
    </div>
  );
}

interface OrbitRoster {
  readonly machines: readonly Machine[];
  readonly devices: DeviceListStore;
  readonly relayStatus: RelayStatus | null;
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
function useOrbit({ machines, devices: deviceList, relayStatus, watching, guest, openGate, selectedTarget, onSelectTarget }: OrbitRoster) {
  const t = useT();
  const devices = useSyncExternalStore(deviceList.subscribe, deviceList.get);
  // each PC as the list has it, with this page's check of it: a new reader each draw, so the text below decides
  const rowOf = useMachineRow();
  const links = useOrbitLinks(machines);
  const drawn = useMemo(
    () => JSON.stringify(buildOrbitModel({ machines, devices: devices ?? NO_DEVICES, relayStatus, watching, guest, t, rowOf, links })),
    [machines, devices, relayStatus, watching, guest, t, rowOf, links],
  );
  const model = useMemo(() => JSON.parse(drawn) as OrbitModel, [drawn]);
  const selectedId = selectedTarget ? `${selectedTarget.kind}:${selectedTarget.id}` : null;
  const selected = useMemo(
    () => (selectedId === null ? null : model.nodes.find((node) => node.id === selectedId) ?? null),
    [model.nodes, selectedId],
  );
  const onSelect = useCallback((node: OrbitNode | null) => {
    onSelectTarget(node === null ? null : { kind: node.targetKind, id: node.targetId });
  }, [onSelectTarget]);
  return { model, devices, pending: devices === null, nothing: orbitNothing(t, devices, openGate, model.center.totalCount), selected, onSelect };
}

export interface RelayOrbitStageProps extends OrbitRoster {
  readonly showAgents: boolean;
  /** the map is open over the app: this place is kept as it is, and nothing is drawn in it a second time */
  readonly covered: boolean;
  readonly onShowList: (() => void) | undefined;
}

/**
 * The drawing in the place kept for it at the top of PCs & devices and, under it, what the picked node says. That bar
 * is drawn whether or not the map is open over the app, so the list is where it will be when the picked row is
 * brought into view.
 */
export function RelayOrbitStage({ showAgents, covered, onShowList, ...roster }: RelayOrbitStageProps) {
  const { model, pending, nothing, selected, onSelect } = useOrbit(roster);
  return (
    <>
      {covered
        ? <div className="relay-orbit-stage" />
        : <OrbitCanvas model={model} pending={pending} nothing={nothing} showAgents={showAgents} selectedId={selected?.id ?? null} onSelect={onSelect} onShowList={onShowList} limit={INLINE_ORBIT_NODES} />}
      {selected !== null && <OrbitInspector node={selected} onClear={() => onSelect(null)} />}
    </>
  );
}

export interface RelayOrbitDialogProps extends OrbitRoster {
  readonly showAgents: boolean;
  readonly onToggleAgents: (next: boolean) => void;
  readonly onClose: () => void;
  readonly onShowList: (() => void) | undefined;
}

/** The map over the app, with room for every node the roster has. */
export function RelayOrbitDialog({ showAgents, onToggleAgents, onClose, onShowList, ...roster }: RelayOrbitDialogProps) {
  const t = useT();
  const titleId = useId();
  const surface = useFocusTrap<HTMLDivElement>(true);
  usePhoneSheetBack(onClose, true);
  const { model, devices, pending, nothing, selected, onSelect } = useOrbit(roster);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || nativeModalOver(surface.current)) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, surface]);

  return createPortal(
    <div
      ref={surface}
      className="relay-orbit-fullscreen"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="relay-orbit-fullscreen"
    >
      <div className="relay-orbit-head">
        <div className="relay-orbit-head-text">
          <span id={titleId} className="settings-label">{t("Connection map")}</span>
          <span className="relay-orbit-summary">
            {orbitSummary(t, devices, { connected: model.center.connectedCount, total: model.center.totalCount })}
          </span>
        </div>
        <div className="relay-orbit-actions">
          <label className="relay-orbit-toggle">
            {t("Agents & motion")}
            <Toggle checked={showAgents} label={t("Agents & motion")} onChange={onToggleAgents} />
          </label>
          <button type="button" className="icon-button" aria-label={t("Close")} title={t("Close")} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      <OrbitCanvas model={model} pending={pending} nothing={nothing} showAgents={showAgents} selectedId={selected?.id ?? null} onSelect={onSelect} onShowList={onShowList} />
      {selected !== null && <OrbitInspector node={selected} onClear={() => onSelect(null)} />}
      <div className="relay-orbit-footer">
        <OrbitLegend />
        <span>{t("Click a node to highlight · Esc to close")}</span>
      </div>
    </div>,
    document.body,
  );
}
