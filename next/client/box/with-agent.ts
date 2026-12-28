import { agentAt, type Open, type Place, same } from "./open.ts";

/** So many stand there at most, each once and in a box of its own. */
const MOST_AGENTS = 3;
/** The boxes once an agent, by `address|pane`, stands beside `pane`: the one that was put there last says where they are. Where there are as many as may be it takes the place of the last that is not pinned; where all are, nothing changes. */
export function withAgent(all: readonly Open[], key: string, pane: string, run?: string): readonly Open[] {
  const place: Place = { pane, at: `agent/${encodeURIComponent(key)}`, run }, agents = all.filter(({ at }) => agentAt(at)), there = agents.find((box) => same(box, place));
  if (there) return [...all.filter((box) => box !== there), { ...there, ...place }];
  if (agents.length < MOST_AGENTS) return [...all, { ...place, id: Math.max(0, ...all.map(({ id }) => id)) + 1, was: [] }];
  const into = agents.findLast(({ pinned }) => !pinned);
  return into ? [...all.filter((box) => box !== into), { ...into, ...place, was: [...into.was, { pane: into.pane, at: into.at, run: into.run }].slice(-20) }] : all;
}
