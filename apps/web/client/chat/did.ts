import type { Entry } from "../../../../packages/wire/v1.ts";
import { isPath } from "./paths.ts";

type Tool = Extract<Entry, { type: "tool" }>;
export type Kind = "edit" | "read" | "search" | "web" | "command" | "plan" | "ask" | "other";

/** Of a tool that somebody brought along, `mcp__shop__read_order`, its own name; and that of its server, null of an agent's own tools. A plugin and an account's connector say so before it: `mcp__plugin_playwright_playwright__…`. */
export const ownName = (name: string): string => /^mcp__.+?__(.+)$/.exec(name)?.[1] ?? name.split("__").at(-1)!;
export const serverOf = (name: string): string | null => /^mcp__(.+?)__/.exec(name)?.[1]!.replace(/^claude_ai_(?=.)/, "").replace(/^plugin_(.+)$/, (_, own: string) => /^(.+)_\1$/.exec(own)?.[1] ?? own) ?? null;

/** It hands work to a helper, by the names Claude Code, Oh My Pi and OpenCode give that; and the tool that Collie has for it. */
export const HELPS = /^(?:agent|task|mcp__ovis__hand_on)$/i;
/** It lists a folder. */
export const LISTS = /^(?:ls|list(?:_dir|_directory|_files)?)$/i;
/** With these an agent goes on with a command that runs: it types into it, or waits for what it prints. */
const GOES_ON = /stdin|^wait$|^process_|^(?:bash|task)_?output$|^command_status$|^send_command_input$/i;

/** What sort of work a tool does, by the names the agents give theirs. */
export function kindOf(name: string): Kind {
  const word = ownName(name).toLowerCase();
  if (/todo(?!_?read)|^update_(?:plan|steps)$|^task(?:create|update)$/.test(word)) return "plan";
  // whoever brought a tool along that asks, asks somebody else
  if (/^(?:ask(?:_?user)?(?:_?question)?|question|clarify|request_(?:user_input|permissions)|exit_?plan_?mode)$/i.test(name)) return "ask";
  if (GOES_ON.test(word)) return "command";
  if (/edit|write|patch|replace|create_file/.test(word.replaceAll("dispatch", ""))) return "edit";
  if (/^kill|^tool_?search$/.test(word)) return "other";
  if (/bash|shell|exec|command|terminal|^run/.test(word)) return "command";
  if (/web|url|fetch/.test(word)) return "web";
  if (LISTS.test(word) || /grep|glob|search|find/.test(word)) return "search";
  return /read|view/.test(word) ? "read" : "other";
}

/** The files that a tool works on, or the folder that it lists; none where it looks for something, for what begins there as a path may be a piece of a program. */
export function pathsOf({ name, summary }: Tool): string[] {
  const kind = kindOf(name);
  if (summary === name || (kind !== "edit" && kind !== "read" && !LISTS.test(ownName(name)))) return [];
  // an agent's own tools are given a path, whatever its letters, if they do not say what for; what a tool that somebody brought along is given has to look like one
  const isOne = (path: string): boolean => isPath(path) || (serverOf(name) === null && /^(?:~?[\\/]|[A-Za-z]:|\S*[\\/.]\S*$)/.test(path) && !path.includes("://"));
  // a patch names all of its files at once
  const all = /patch|^edit$/.test(name) ? summary.split(", ") : [summary];
  return all.every(isOne) ? all : [];
}
/** What somebody is told that it did. Of a tool that was brought along its name tells that, where it is no file. */
export const workOf = (tool: Tool): Kind => serverOf(tool.name) !== null && pathsOf(tool).length === 0 ? "other" : kindOf(tool.name);

/** What some steps did, as a person counts it. `others`: how many of the rest there are by each name, for those of a server by that. */
export interface Did { edited: number; read: number; searched: number; looked: number; ran: number; asked: boolean; planned: boolean; helped: number; others: [string, number][] }

/** So many files are among these paths. An agent names one from its folder here, and by its whole path there. */
function filesIn(paths: readonly string[]): number {
  const all = [...new Set(paths.map((path) => path.replace(/^\.\//, "")))], isWhole = (path: string): boolean => /^(?:~?[\\/]|[A-Za-z]:)/.test(path);
  return all.filter((path) => isWhole(path) || !all.some((other) => isWhole(other) && other.endsWith(`/${path}`))).length;
}
/** Files by how many they are, however often one was read or changed, and none that is not yet, or could not be. */
export function didOf(tools: readonly Tool[]): Did {
  const files = { edit: [] as string[], read: [] as string[] }, many = { search: 0, web: 0, command: 0, plan: 0, ask: 0 }, others = new Map<string, number>();
  let waited = false, helped = 0;
  for (const tool of tools) {
    const kind = workOf(tool), paths = pathsOf(tool), own = ownName(tool.name);
    if (kind === "command" && GOES_ON.test(own)) waited = true;
    else if ((kind === "edit" || kind === "read") && paths.length > 0) { if (tool.ok) files[kind].push(...paths); }
    // by its whole name: a server that is called "agent" is no helper
    else if (HELPS.test(tool.name)) helped += 1;
    else if (kind === "edit" || kind === "read" || kind === "other") { const name = serverOf(tool.name) ?? /^browser(?=_)/.exec(own)?.[0] ?? own; others.set(name, (others.get(name) ?? 0) + 1); }
    else many[kind] += 1;
  }
  return { edited: filesIn(files.edit), read: filesIn(files.read), searched: many.search, looked: many.web, ran: many.command || Number(waited), asked: many.ask > 0, planned: many.plan > 0, helped, others: [...others] };
}
/** Whether it wrote into the memory of the Collie whose home is `folder`. One that failed kept nothing. */
export const isNoted = (tool: Tool, folder: string): boolean => tool.ok === true && kindOf(tool.name) === "edit" && pathsOf(tool).length === 1 && ["MEMORY.md", "./MEMORY.md", `${folder}/MEMORY.md`, `${folder}\\MEMORY.md`].includes(pathsOf(tool)[0]!);
