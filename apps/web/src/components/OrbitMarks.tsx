/**
 * The marks the connection map's drawing is made of besides its ring: a node's glyph and status, and the satellites each
 * PC of the account hangs off its node (orbitSatellites), their lines, a PC's +N, and the live links between PCs.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Globe, Laptop, Smartphone, Tablet } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { satelliteEdge, viewerEdge, type placeSatellites } from "../lib/orbitSatelliteLayout.ts";
import type { OrbitSatelliteLine } from "../lib/orbitSatellites.ts";
import { truncateOrbitLabel, type OrbitNodeKind, type OrbitPoint } from "../lib/relayOrbitLayout.ts";
import type { OrbitTarget } from "./RelayOrbitMap.tsx";
import type { StatusDotState } from "./StatusDot.tsx";

/** What a press on a node or a satellite picks: its row in the list, if the list draws one. */
export type OrbitPick = { readonly targetKind: OrbitTarget["kind"]; readonly targetId: string } | { readonly targetKind: null; readonly targetId: null };
type Moons = ReturnType<typeof placeSatellites>;
type Offsets = ReadonlyMap<string, OrbitPoint>;

/** A finger's room around a satellite or a +N, wider than its mark (WCAG 2.5.8's 24 px and more). */
const SATELLITE_REACH = 14;

export function NodeGlyph({ kind, size = 14 }: { readonly kind: OrbitNodeKind; readonly size?: number }) {
  const half = -size / 2;
  switch (kind) {
    case "phone":
      return <Smartphone x={half} y={half} width={size} height={size} aria-hidden="true" />;
    case "tablet":
      return <Tablet x={half} y={half} width={size} height={size} aria-hidden="true" />;
    case "browser":
      return <Globe x={half} y={half} width={size} height={size} aria-hidden="true" />;
    case "pc":
    default:
      return <Laptop x={half} y={half} width={size} height={size} aria-hidden="true" />;
  }
}

export function OrbitStatusGlyph({ state, label, x, y }: { readonly state: StatusDotState; readonly label: string; readonly x: number; readonly y: number }) {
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

const shift = (point: OrbitPoint, offset: OrbitPoint | undefined): OrbitPoint =>
  offset === undefined ? point : { x: point.x + offset.x, y: point.y + offset.y };

const pressed = (activate: () => void) => (event: ReactKeyboardEvent<SVGGElement>) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  activate();
};

function Line({ line, from, to, dim, around }: { readonly line: OrbitSatelliteLine; readonly from: OrbitPoint; readonly to: OrbitPoint; readonly dim: boolean; readonly around?: OrbitPoint | undefined }) {
  const path = around ? viewerEdge(from, to, around) : satelliteEdge(line, from, to);
  const faded = dim ? " is-dim" : "";
  return <>
    {line === "ssh" && <path d={path} className={`relay-orbit-edge-sleeve is-ssh${faded}`} />}
    <path d={path} className={`relay-orbit-edge is-${line}${faded}`} />
  </>;
}

/**
 * Under every mark: the live links between two PCs drawn, and a line to each satellite from each PC that has it
 * connected, every end moving with its node.
 */
export function OrbitSatelliteEdges({ moons, offsets, selectedId }: { readonly moons: Moons; readonly offsets: Offsets; readonly selectedId: string | null }) {
  const dim = selectedId !== null;
  return <>
    {moons.ties.map(({ tie, from, to }) => (
      <g key={tie.id} data-orbit-tie={tie.id} data-from={tie.from} data-to={tie.to} data-route={tie.route}>
        <Line line={tie.route} from={shift(from, offsets.get(tie.from))} to={shift(to, offsets.get(tie.to))}
          around={tie.viewer ? moons.at.get("center") : undefined} dim={dim && selectedId !== tie.from && selectedId !== tie.to} />
      </g>
    ))}
    {moons.satellites.map(({ satellite, x, y }) => (
      <g key={satellite.id}>
        {satellite.lines.map(({ from, line }) => {
          const start = moons.at.get(from);
          return start === undefined ? null : <Line key={from} line={line} from={shift(start, offsets.get(from))} to={shift({ x, y }, offsets.get(satellite.owner))} dim={dim && selectedId !== satellite.id} />;
        })}
      </g>
    ))}
  </>;
}

interface MarksProps {
  readonly moons: Moons;
  readonly offsets: Offsets;
  readonly compact: boolean;
  readonly selectedId: string | null;
  readonly onSelect: (pick: OrbitPick | null) => void;
  readonly onToggle: (owner: string) => void;
}

/** Each satellite (its name, and its word or when its PC was last checked) and each PC's +N, which opens its fold. */
export function OrbitSatelliteMarks({ moons, offsets, compact, selectedId, onSelect, onToggle }: MarksProps) {
  const t = useT();
  const chars = compact ? 9 : 11;
  return <>
    {moons.satellites.map(({ satellite, x, y }) => {
      const at = shift({ x, y }, offsets.get(satellite.owner));
      const selectable = satellite.targetKind !== null;
      const selected = selectedId === satellite.id;
      const activate = () => { if (selectable) onSelect(selected ? null : satellite); };
      const words = [satellite.label, satellite.state, ...(satellite.subtitle === satellite.state ? [] : [satellite.subtitle])];
      return (
        <g key={satellite.id} data-orbit-satellite={satellite.id} data-sheet-stroke="own" role={selectable ? "button" : "img"}
          tabIndex={selectable ? 0 : undefined} aria-pressed={selectable ? selected : undefined} aria-label={words.join(", ")}
          transform={`translate(${at.x} ${at.y})`} onClick={activate} onKeyDown={selectable ? pressed(activate) : undefined}
          className={`relay-orbit-satellite${satellite.dimmed ? " is-dimmed" : ""}${selectedId !== null && !selected ? " is-dim" : ""}`}>
          <title>{words.join("\n")}</title>
          <circle r={SATELLITE_REACH} className="relay-orbit-node-reach" />
          <g className="relay-orbit-satellite-mark">
            <circle r={9} className={`relay-orbit-satellite-ring${selected ? " is-selected" : ""}`} />
            <g className="relay-orbit-node-icon"><NodeGlyph kind={satellite.kind} size={10} /></g>
            {satellite.status !== null && <OrbitStatusGlyph state={satellite.status} label={satellite.state} x={7} y={7} />}
          </g>
          <text y={22} textAnchor="middle" className="relay-orbit-label">{truncateOrbitLabel(satellite.label, chars)}</text>
          <text y={34} textAnchor="middle" className="relay-orbit-sub">{truncateOrbitLabel(satellite.subtitle, chars + 3)}</text>
        </g>
      );
    })}
    {moons.chips.map(({ owner, more, expanded, x, y }) => {
      const at = shift({ x, y }, offsets.get(owner));
      const label = expanded ? t("Show fewer") : t("{n} more", { n: more });
      const toggle = () => onToggle(owner);
      return (
        <g key={`chip:${owner}`} data-orbit-chip={owner} data-sheet-stroke="own" role="button" tabIndex={0} aria-expanded={expanded}
          aria-label={label} transform={`translate(${at.x} ${at.y})`} className="relay-orbit-chip" onClick={toggle} onKeyDown={pressed(toggle)}>
          <title>{label}</title>
          <circle r={SATELLITE_REACH} className="relay-orbit-node-reach" />
          <rect x={-15} y={-9} width={30} height={18} rx={9} className="relay-orbit-chip-box" />
          <text y={3.5} textAnchor="middle" className="relay-orbit-chip-label">{expanded ? "\u2212" : `+${more}`}</text>
        </g>
      );
    })}
  </>;
}
