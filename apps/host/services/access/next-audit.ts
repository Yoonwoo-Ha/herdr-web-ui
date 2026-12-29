import { Again, Answer, Change, ChromeChange, Later, LockChange, Mute, type Pin, PinChange, RunAgentUpdate } from "../../../../packages/wire/v1.ts";

/**
 * What the remote action log (./audit-log.ts) writes of a request to the new Ovis (packages/wire/v1.ts), of this PC or,
 * behind `/pc/:id`, of another one: which action it was and on what. What somebody wrote, or named something, is never
 * among it.
 */
interface NextAction {
  /** Its body says in JSON what is to be done. Any other may be a file. */
  readonly says: boolean;
  /** `fields` has the names of today's requests, which the log knows. `handled`: the answer may still be a refusal. */
  line(body: unknown): { what: string; fields: Record<string, unknown>; outcome: "ok" | "handled" };
}

const ASKED = /^(?:\/pc\/([^/]+))?\/v1\/(?:panes\/([^/]+)\/)?(.+)$/;
/** The page's own bookkeeping, and where a pane's view is scrolled to. */
const QUIET = new Set(["look", "here", "counts", "late", "alerts/opened", "seen", "find", "lines", "pages", "access/ended"]);
/** Read as the route reads them: what else somebody puts there means nothing, and is not to stand in the log as if it did. */
const SAYS = new Map<string, typeof Change | typeof Again | typeof Answer | typeof Mute | typeof LockChange | typeof PinChange | typeof Later | typeof RunAgentUpdate | typeof ChromeChange>([["layout", Change], ["chromes", ChromeChange], ["stopped", Again], ["answer", Answer], ["later", Later], ["mute", Mute], ["lock", LockChange], ["pin", PinChange], ["updates", RunAgentUpdate]]);
const HANDLED = new Set(["answer", "message", "stop", "now", "later", "model", "allows", "conversation", "stopped", "aside"]);

/** null for one that leaves no line, and undefined for one that is none of the new Ovis. */
export function nextAction(method: string, { pathname, searchParams }: URL): NextAction | null | undefined {
  const [found, pc, pane, at] = ASKED.exec(pathname) ?? [];
  if (found === undefined || at === undefined) return undefined;
  const opens = at === (pane === undefined ? "files" : "changes") && searchParams.has("path");
  // what a file or a change of one says is an action, as today; what is open, or was said, is none
  if (method === "GET" || method === "HEAD" ? !opens : QUIET.has(at)) return null;
  // of a file that comes in pieces the first one is the action, by its place as the route reads it. Without a place it only asks
  if (/^(?:browser\/)?pieces$/.test(at) && !(searchParams.has("at") && Number(searchParams.get("at")) === 0)) return null;
  const says = SAYS.get(at);
  return {
    says: says !== undefined,
    line(body) {
      const said = says?.safeParse(body).data as { agent?: string; do?: string; on?: boolean; off?: true; pin?: Pin; pc?: string; pane?: string; panes?: string[]; beside?: string; with?: string; workspace?: string; tab?: string; folder?: string; path?: unknown; start?: { agent: string }; options?: string[]; screen?: string } | undefined;
      // in a dialog that Ovis cannot read they are the keys that were pressed there, maybe for a number nobody is to know
      const keys = said?.screen !== undefined, chosen = keys ? [] : said?.options ?? [];
      return {
        // one that the route may have understood all the same, as a body that is too long for the log, says that it is not known
        what: `${pc === undefined ? "" : "/pc/:id"}/v1/${pane === undefined ? "" : "panes/:id/"}${at.slice(0, 256)}${says && !said ? " (unread)" : said?.do ? ` ${said.do}` : keys ? " keys" : said?.off || said?.on === false ? " off" : said?.on ? " on" : ""}`,
        fields: {
          machine_id: decoded(pc) ?? said?.pc ?? said?.pin?.pc, pane_id: decoded(pane) ?? said?.pane ?? (said?.pin?.kind === "pane" ? said.pin.id : undefined) ?? said?.panes?.join(",") ?? (opens ? searchParams.get("pane") : undefined),
          target_pane_id: said?.beside ?? said?.with, workspace_id: said?.workspace ?? (said?.pin?.kind === "workspace" ? said.pin.id : undefined), tab_id: said?.tab, cwd: said?.folder,
          path: opens ? searchParams.get("path") : said?.path, command: said?.start?.agent ?? said?.agent,
          ...chosen.every((id) => /^\d+$/.test(id)) ? { option_indices: chosen.map(Number) } : { option_id: chosen.join("/") },
        },
        outcome: HANDLED.has(at) ? "handled" : "ok",
      };
    },
  };
}

/** A part of a path as the route reads it, or as it came where it does not decode. */
export function decoded<Part extends string | undefined>(part: Part): string | Part {
  try { return part && decodeURIComponent(part); } catch { return part; }
}
