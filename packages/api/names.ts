import { agentOf } from "../agents/index.ts";
import { seenOf } from "../agents/legible.ts";
import { panesIn } from "../wire/shape.ts";
import type { Pane, Tab } from "../wire/v1.ts";
import { type Found, folderName, isShells } from "./runtime.ts";
import { pasteFolder } from "./upload.ts";

/**
 * Files a person sent along, by whose message some agents call the conversation: "@/shop/a.png" as today's Ovis writes
 * them, and what either Ovis put into its folder `.ovis`, several pictures with their numbers, in whichever folder. A path may hold blanks after an `@`, and where it is the pane's folder.
 * So may the folder that somebody has named for all of them, which may have files of their own: in it either Ovis' own names tell.
 */
const PATH = String.raw`(?:[\\/]|~[\\/]|[A-Za-z]:[\\/])`, SENT = String.raw`[\\/]\.ovis[\\/]\S+`, OWN = String.raw`[\\/](?:[\da-f]{8}|paste-\d{8}-\d{6})-\S+`;
const attached = (folder: string, all = pasteFolder()): RegExp => new RegExp(String.raw`(?<=^|\s)(?:(?:Image \d+: )?(?:${all === undefined ? "" : `@?${RegExp.escape(all)}${OWN}|`}@?${RegExp.escape(folder)}${SENT}|@${PATH}(?:(?!\s@?${PATH}).)*?${SENT}|@?${PATH}\S*${SENT}|@${PATH}\S*|@"${PATH}[^"]*(?:"|$))|Image \d+: ${PATH}\S*)(?:\s+|$)`, "g");
/** What a message says beside its files; "" where it has only those, or the labels of its pictures. */
export const besideFiles = (text: string, folder: string): string => text.replace(attached(folder), "").trim().replace(/^(?:\[Image #\d+\]\s*)+$/, "");

/**
 * What panes are called: what a person called one, or the tab of an agent, before what the agent calls its conversation,
 * and that before the folder. A person finds their own word again, while a program changes its title as it works.
 */
export class Names {
  /** By pane, the agent there, in which terminal, and what it called its conversation last: at times a title tells only what it does. */
  #topics = new Map<string, { agent: string; terminal: string; topic: string }>();

  /** The agents at the last reading that nobody has named, nor they themselves: each with the terminal it is in. */
  bare: ReadonlyMap<string, string> = new Map();

  of(found: readonly Found[], tabs: readonly Tab[]): Pane[] {
    const topics = new Map(found.flatMap((pane) => {
      const topic = this.#topicOf(pane);
      return pane.agent && topic ? [[pane.id, { agent: pane.agent.id, terminal: pane.terminal, topic }] as const] : [];
    }));
    this.#topics = topics;
    const bare = new Map<string, string>();
    this.bare = bare;
    return found.map(({ given: label, titled: _titled, reported: _reported, terminal, made: _made, shellIn: _shellIn, ...pane }) => {
      const topic = topics.get(pane.id)?.topic, tab = tabs.find(({ shape }) => panesIn(shape).includes(pane.id));
      // beside an agent a terminal is not what its tab was named for
      const byTab = tab && (pane.agent || "pane" in tab.shape) ? seenOf(tab.name ?? "") : null, given = seenOf(label ?? "");
      const title = given || byTab || topic || seenOf(folderName(pane.folder));
      if (pane.agent && !given && !byTab && !topic) bare.set(pane.id, terminal);
      return { ...pane, title, ...topic && topic !== title ? { topic } : {} };
    });
  }

  #topicOf({ id, agent, titled, reported, terminal, folder }: Found): string | null {
    if (agent && reported) return seenOf(besideFiles(reported, folder)) || null;
    if (!agent || !titled || isShells(titled)) return null;
    // many set a sign before it for how they stand ("✳ Fix the login")
    const bare = titled.replace(/^[\p{S}\p{Po}]\s+/u, "").trim(), known = agentOf(agent.id), said = known?.topic ? known.topic(bare) : bare, before = this.#topics.get(id);
    if (said === undefined) return before?.agent === agent.id && before.terminal === terminal ? before.topic : null;
    const topic = said && seenOf(besideFiles(said, folder));
    if (!topic || [folder, folderName(folder), agent.name].includes(topic)) return null;
    // some shells call the terminal by the command they run: `cd /shop && codex resume 1`. What the agent itself has written is in its own form
    const [program = ""] = titled.split("&&").at(-1)!.trim().split(/\s+/);
    return said === titled.trim() && folderName(program) === agent.id ? null : topic;
  }
}
