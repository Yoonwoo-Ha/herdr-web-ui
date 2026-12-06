import type { ReactNode } from "react";

const PRIMARY_ANGLES = [0, 72, 144, 216, 288] as const;
const SECONDARY_ANGLES = [36, 108, 180, 252, 324] as const;

const PRIMARY_RAY = "M 11.15 10.2 Q 11.42 6.8 10.96 2.4 A 1.04 1.04 0 0 1 13.04 2.4 Q 12.58 6.8 12.85 10.2 Z";
const SECONDARY_RAY = "M 11.25 10.2 Q 11.46 7.5 11.10 4.45 A 0.90 0.90 0 0 1 12.90 4.45 Q 12.54 7.5 12.75 10.2 Z";

function WoolPart({ children }: { children: ReactNode }) {
  return <svg className="work-wool-part" viewBox="0 0 24 24" fill="currentColor" focusable="false">{children}</svg>;
}

/**
 * Crisp solid cloud-like Ovis sheep-wool tuft whose four outer puffs swell and billow
 * sequentially in a stepped wave, with zero blurry shadow layers. The body and each puff are
 * drawings of their own over one 24-unit square (ChatView.css), and what moves is the span a
 * puff's drawing stands in: Chrome moves a box by itself, but an SVG element only on a page that
 * is not zoomed, and every screen with a pixel ratio above 1 zooms the page.
 */
export function WorkingWool({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      <WoolPart>
        <circle cx="12.0" cy="14.2" r="4.4" />
        <rect x="6.4" y="13.8" width="11.4" height="4.8" rx="2.4" />
      </WoolPart>
      <span className="work-wool-p1"><WoolPart><circle cx="6.4" cy="14.6" r="3.9" /></WoolPart></span>
      <span className="work-wool-p2"><WoolPart><circle cx="9.6" cy="10.2" r="4.3" /></WoolPart></span>
      <span className="work-wool-p3"><WoolPart><circle cx="14.8" cy="10.5" r="4.2" /></WoolPart></span>
      <span className="work-wool-p4"><WoolPart><circle cx="17.8" cy="14.5" r="3.7" /></WoolPart></span>
    </span>
  );
}

/**
 * Sculpted 10-ray organic sunburst with 5-fold rotational symmetry (72 deg),
 * allowing seamless stepped turn-and-breathe motion without loop jumps. The span turns and the
 * drawing stands still in it, for the reason the Wool's puffs stand in spans.
 */
export function WorkingSpark({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      <svg className="work-spark-rays" viewBox="0 0 24 24" fill="currentColor" focusable="false">
        <circle cx="12" cy="12" r="2.75" />
        {PRIMARY_ANGLES.map((angle) => (
          <path key={`p-${angle}`} d={PRIMARY_RAY} transform={angle === 0 ? undefined : `rotate(${angle} 12 12)`} />
        ))}
        {SECONDARY_ANGLES.map((angle) => (
          <path key={`s-${angle}`} d={SECONDARY_RAY} transform={`rotate(${angle} 12 12)`} />
        ))}
      </svg>
    </span>
  );
}

/** Renders the CSS-selected working indicator glyph (Wool by default, Spark on the spark preset). */
export function WorkingMark({ prefix }: { prefix: "work-block" | "chat-activity" }) {
  return (
    <>
      <WorkingWool className={`${prefix}-wool`} />
      <WorkingSpark className={`${prefix}-spark`} />
    </>
  );
}
