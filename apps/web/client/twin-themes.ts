const PAIRS = [["catppuccin", "catppuccin-latte"], ["tokyo-night", "tokyo-night-day"]] as const;
const twinOf = (id: string, side: "dark" | "light"): string | undefined => { const pair = PAIRS.find(([dark, light]) => (side === "dark" ? dark : light) === id); return pair?.[side === "dark" ? 1 : 0]; };
/** The theme that the other side gets along with `id`, chosen for `side`: its twin, unless somebody chose one for the other side by itself. `now` and `other`: what stands on the two sides. */
export const alongWith = (id: string, side: "dark" | "light", now: string, other: string): string | undefined => ["codex", "amber", twinOf(now, side)].includes(other) ? twinOf(id, side) : undefined;
