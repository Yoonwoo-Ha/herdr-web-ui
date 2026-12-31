import { agentOf } from "../agents/index.ts";
import type { Change, Cuts, Pane, Workspace } from "../wire/v1.ts";
import { Refusal } from "./ask.ts";
import type { Chats } from "./chats.ts";
import type { List } from "./list.ts";
import type { Locks } from "./locks.ts";
import type { Runtime } from "./runtime.ts";
import type { Turns } from "./turns.ts";
import { isFoundAgain } from "./work.ts";

const WHY: Readonly<Record<Cuts, string>> = {
  works: "An agent works there", asks: "An agent waits for an answer there", unknown: "Nobody can say what the agent there does",
  goes_on: "Something the agent there started goes on, or it is to go on by itself", not_found_again: "The conversation there is not among the earlier ones",
};
const CUTS = Object.keys(WHY) as Cuts[];
/** The kind of a refusal, as its device is told it. */
export const cutsOf = (kind: string | undefined): Cuts | undefined => CUTS.find((cuts) => kind === `cuts ${cuts}`);

/** Refuses what would cut off or lose something, though nobody was asked: as it is now, which the device that asks for it may not know yet. */
export async function mayClose(wanted: Change, runtime: Pick<Runtime, "elsewhere">, list: Pick<List, "news" | "pane" | "panesOf" | "isStale">, chats: Pick<Chats, "closes">, turns: Pick<Turns, "isTaken">): Promise<void> {
  if (!("resting" in wanted) || !wanted.resting) return;
  const agentsNow = (): Pane[] => (wanted.do === "close" ? [list.pane(wanted.pane)].flatMap((pane) => pane ?? []) : list.panesOf(wanted.tab)).filter(({ agent }) => agent);
  // a message or an answer goes in: until the list was read after it, nothing tells that the agent works on it
  const isWritten = agentsNow().some(({ id }) => turns.isTaken(id));
  await list.news();
  const agents = agentsNow();
  const cuts = await Promise.all(agents.map(async (pane) => list.isStale ? "unknown" : await cutOff(pane, runtime, chats).catch(() => "unknown" as const)));
  // meanwhile somebody may have said something to one of them, or it handed a page over
  if (agents.some(({ id, status, handed, backgroundCount }) => { const now = list.pane(id); return now?.status !== status || now?.backgroundCount !== backgroundCount || now.handed?.at !== handed?.at; })) cuts.push("unknown");
  if (isWritten || agents.some(({ id }) => turns.isTaken(id))) cuts.push("works");
  const worst = CUTS.find((one) => cuts.includes(one));
  if (worst) throw new Refusal(`${WHY[worst]}.`, `cuts ${worst}`);
}

type Guarded = Pick<List, "news" | "pane" | "panesOf" | "all" | "isStale" | "isPlaced"> & { locks: Pick<Locks, "none" | "guards" | "misses"> };
/** Refuses to close along with a repository what works in another one: a runtime that was started anew gives an id to another workspace, and the device that asks for it may not have heard of that yet. */
function goesAlong(id: string, repo: string, list: Pick<Guarded, "all" | "isStale" | "isPlaced">): void {
  if (list.isStale) throw new Refusal("The terminals did not answer");
  const one = list.all().entities.find((one) => one.kind === "workspace" && one.id === id) as Workspace | undefined;
  if (!one) throw new Refusal(`There is no workspace ${id}`);
  if (!list.isPlaced(id)) throw new Refusal(`Where ${one.name} works could not be read just now. Try again`);
  if (one.repo?.id !== repo) throw new Refusal(`${one.name} works in another repository by now, and stays open`);
}

/** Refuses to end `ends` where one of them is locked, or is not among the panes that the list has: a runtime that has just been started may name some of its terminals only later. `places`: the tabs and workspaces that end with them. */
function guard({ locks }: Pick<Guarded, "locks">, ends: readonly (Pick<Pane, "id" | "own"> & { isKnown: boolean })[], places: readonly string[]): void {
  if (ends.some((one) => locks.guards(one))) throw new Refusal(LOCKED);
  if (ends.length === 0 || ends.some(({ isKnown }) => !isKnown) || places.some((place) => locks.misses(place))) throw new Refusal(UNREAD);
}

/** Refuses what would end an agent that somebody locked, or close a workspace along with a repository that it does not work in: a device that asks for it may not have heard of that yet. herdr itself still can. */
export async function mayEnd(wanted: Change, list: Guarded): Promise<void> {
  const repo = wanted.do === "close_workspace" ? wanted.repo : undefined;
  if (!/^(?:close|delete_worktree)/.test(wanted.do) || (repo === undefined && list.locks.none)) return;
  // another may have been moved there a moment ago. For one that is closed only at rest `mayClose` has just looked
  if (!("resting" in wanted && wanted.resting)) await list.news();
  // all below is of this one reading, and nothing is waited for between it and the end
  if (repo !== undefined && "workspace" in wanted) goesAlong(wanted.workspace, repo, list);
  if (list.locks.none) return;
  if (list.isStale) throw new Refusal(UNREAD);
  const spaces = (id: string): readonly string[] => list.all().entities.flatMap((one) => one.kind === "workspace" && one.id === id ? one.panes : []);
  const ends = wanted.do === "close" ? [wanted.pane] : wanted.do === "close_tab" ? list.panesOf(wanted.tab).map(({ id }) => id) : wanted.do === "close_workspace" || wanted.do === "delete_worktree" ? spaces(wanted.workspace) : [];
  guard(list, ends.map((id) => { const pane = list.pane(id); return { ...pane ?? { id }, isKnown: pane !== undefined }; }), wanted.do === "close_tab" ? [wanted.tab] : "workspace" in wanted ? [wanted.workspace] : []);
}

/** The same for the earlier screens and the SDK, which have the panes by the ids of the runtime itself: why not, or null. */
export async function refusesEnd(look: () => Promise<{ panes: readonly string[]; places: readonly string[] }>, list: Guarded): Promise<string | null> {
  try {
    if (list.locks.none) return null;
    await list.news();
    if (list.isStale) return UNREAD;
    const { panes, places } = await look(), here = list.all().entities.filter((one) => one.kind === "pane");
    // what is there no more is refused by the runtime, in words of its own
    if (panes.length === 0 && !places.some((place) => list.locks.misses(place))) return null;
    guard(list, panes.map((own) => { const pane = here.find((one) => (one.own ?? one.id) === own); return { ...pane ?? { id: own }, isKnown: pane !== undefined }; }), places);
    return null;
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}
/** What ends cannot be told, and one of them may be locked. */
export const UNREAD = "The terminals of this PC could not be read just now, and an agent there may be locked. Try again.";
export const LOCKED = "An agent there is locked. Unlock it in its menu first.";

async function cutOff({ id, agent, status, background, backgroundCount, handed }: Pane, runtime: Pick<Runtime, "elsewhere">, chats: Pick<Chats, "closes">): Promise<Cuts | null> {
  if (handed) return "asks";
  if (background) return "goes_on";
  if (status !== "idle" && status !== "done") return status === "working" ? "works" : status === "blocked" ? "asks" : "unknown";
  if (backgroundCount) return "goes_on";
  const { goesOn, record, unsaid } = await chats.closes(id);
  if (goesOn) return goesOn === true ? "goes_on" : "unknown";
  // where nobody has said anything there is nothing to go on with
  if (unsaid) return null;
  return !runtime.elsewhere && record !== undefined && await isFoundAgain(agentOf(agent!.id), record) ? null : "not_found_again";
}
