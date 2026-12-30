import type { Pane, Tab, Workspace } from "../wire/v1.ts";
import { panesIn } from "../wire/shape.ts";
import { folderName } from "./runtime.ts";

/** So long a name is in the list of workspaces, as one that is made of the first message in the form of a new worktree. */
const LONG = 40;
/** How a name looks that was only proposed, by Ovis or herdr, as `worktree-clear-valley-41ab`. */
const PROPOSED = /^worktree-[a-z]+-[a-z]+-[0-9a-f]{4}$/;

/** Nobody has named it: it is still called as the folder that was made for it. One that somebody gave may look alike, and stays. */
const isProposed = ({ name, repo, checkout, folder }: Workspace): boolean => repo?.linked === true && PROPOSED.test(name) && folderName(checkout ?? folder ?? "") === name;

function short(title: string): string {
  const line = title.replace(/\s+/g, " ").trim(), letters = Array.from(line);
  if (letters.length <= LONG) return line;
  const cut = letters.slice(0, LONG - 1).join(""), space = cut.lastIndexOf(" ");
  return `${(space > LONG / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** What the conversation in a pane is called; undefined while nothing was said there, and where only the pane, its terminal or its tab was given a name. */
function conversationIn({ id, agent, title, topic, folder }: Pane, tabs: readonly Tab[], given: ReadonlySet<string>): string | undefined {
  if (!agent) return undefined;
  const byHand = given.has(id) || tabs.some(({ name, shape }) => name === title && panesIn(shape).includes(id)), called = topic ?? (byHand ? undefined : title);
  // a command as /effort is no work yet
  return !called?.trim() || [folderName(folder), agent.id, agent.name].includes(called) || /^[/!]/.test(called) ? undefined : called;
}

/**
 * Worktrees that nobody named are called as the conversation of their first agent, as its tab is. Only the list says so: the
 * runtime keeps the proposed name, which is there again once this is turned off.
 */
export class TreeCalled {
  /** By the proposed name, no two of which are the same, the last one of a conversation: it stays when the agent is closed. */
  #known = new Map<string, string>();

  /** `given`: the panes that have a name which is not of their conversation. */
  of(workspaces: readonly Workspace[], panes: readonly Pane[], tabs: readonly Tab[], given: ReadonlySet<string>): Workspace[] {
    const before = this.#known;
    this.#known = new Map();
    return workspaces.map((workspace) => {
      if (!isProposed(workspace)) return workspace;
      const title = workspace.panes.flatMap((id) => { const pane = panes.find((one) => one.id === id); return pane ? [conversationIn(pane, tabs, given)] : []; }).find((one) => one !== undefined);
      const name = title === undefined ? before.get(workspace.name) : short(title);
      if (name === undefined) return workspace;
      this.#known.set(workspace.name, name);
      return { ...workspace, name };
    });
  }
}
