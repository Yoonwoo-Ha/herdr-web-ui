import type { ReactNode } from "react";

const Drawn = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" fill="currentColor" className="absolute inset-0 size-full">{children}</svg>;
const PUFFS = [[6.4, 14.6, 3.9], [9.6, 10.2, 4.3], [14.8, 10.5, 4.2], [17.8, 14.5, 3.7]] as const;
const LEVELS = ["translateY(2.08%) scale(.86)", "translateY(-1.88%) scale(1.01)", "translateY(-5.83%) scale(1.16)", "translateY(-1.88%) scale(1.01)"];
/** Each puff is a quarter of the way ahead of the one before it, and they end together: the page is told of every end. */
const from = (level: number): Record<string, string> => Object.fromEntries(LEVELS.map((_, i) => [`--at-${i}`, LEVELS[(level + i) % LEVELS.length]!]));
/** A cloud whose puffs rise and fall one after another. Each is a box with its own drawing: a browser moves a box without the page's work, and no part of a drawing. */
export const WorkingMark = () => (<>
  <i aria-hidden className="work-spark size-4 flex-none animate-spin text-accent"><svg viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">{Array.from({ length: 10 }, (_, i) => <path key={i} d="M12 2v5" transform={`rotate(${i * 36} 12 12)`} />)}</svg></i>
  <i aria-hidden className="work-dot size-2 flex-none animate-pulse rounded-full bg-working" />
  <span className="work-wool relative size-4 flex-none text-accent" aria-hidden>
    <Drawn><circle cx="12" cy="14.2" r="4.4" /><rect x="6.4" y="13.8" width="11.4" height="4.8" rx="2.4" /></Drawn>
    {PUFFS.map(([x, y, r], i) => <i key={i} className="absolute inset-0 animate-billow" style={{ transformOrigin: `${x / .24}% ${y / .24}%`, ...from(i) }}><Drawn><circle cx={x} cy={y} r={r} /></Drawn></i>)}
  </span>
</>);
