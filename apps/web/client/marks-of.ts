/** Drawings by the names of their files: the mark of an agent by its id. */
export const marksOf = (files: Record<string, string>): ReadonlyMap<string, string> =>
  new Map(Object.entries(files).map(([path, svg]) => [path.slice(path.lastIndexOf("/") + 1, -".svg".length), svg.trim()]));

/** One colour, as it is on a light ground and on a dark one. */
export type Tint = Record<string, string>;
export const tint = (light: string, dark: string): Tint => ({ "--light": light, "--dark": dark });
/** A drawing with its colour. */
export interface Sign { svg: string; tint: Tint }
