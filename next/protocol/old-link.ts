import type { Workspace } from "./v1.ts";

/** A workspace's name as the links of the old client have it, behind its id: `w1-shop`. */
export const slug = (name: string): string => {
  const words = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (words.length <= 24) return words;
  const cut = words.slice(0, 25), end = cut.lastIndexOf("-");
  return (end > 12 ? cut.slice(0, end) : words.slice(0, 24)).replace(/-+$/, "");
};

/** The pane that a link of the old client means. herdr gives the numbers of what was closed to others, so it names the workspace, too, by `ws`: the pane counts only in that one, and else the one in front there does. */
export function meant(workspaces: readonly Workspace[], pane: string, ws: string): string {
  const numbered = workspaces.filter(({ id }) => ws === id || ws.startsWith(`${id}-`)).sort((a, b) => b.id.length - a.id.length)[0];
  const name = numbered ? ws.slice(numbered.id.length + 1) : ws.slice(ws.indexOf("-") + 1), named = workspaces.filter((one) => name !== "" && slug(one.name) === name);
  // an id with a hyphen of its own is herdr-core's, and is given once
  const home = numbered && (name === "" || numbered.id.includes("-") || slug(numbered.name) === name || named.length !== 1) ? numbered : named.length === 1 ? named[0] : numbered;
  return !home || home.panes.includes(pane) ? pane : home.front ?? home.panes[0] ?? pane;
}
