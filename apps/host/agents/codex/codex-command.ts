/**
 * Codex commands Chat finishes on the app server Ovis started for the pane, by the request Codex's own TUI makes
 * for each (codex-rs/tui/src/chatwidget/slash_dispatch.rs at rust-v0.177.4): Codex has no request that runs a slash
 * command by name. The requests and their answers are as `codex app-server generate-ts --experimental` writes them
 * on 0.177.4 and 0.178.0.
 *
 * Left to the terminal: `/compact` (`thread/compact/start` takes a thread id alone, so it cannot be made to refuse a
 * turn that started meanwhile), and `/new`, `/resume` and `/fork`, which change the thread the TUI shows, where no
 * request can move the TUI.
 */
import { isAbsolute } from "node:path";
import { isObject, text, type Json, type Refused, type ServedTurn, type TurnShape } from "../../approvals/codex-server-wire.ts";
import type { CodexCommand, CodexReadCommand } from "../common/command-driver.ts";

/** The commands that only read: Chat lists them where the pane's own server answers them (codex-send.ts). */
export const readCommands: Readonly<Record<CodexReadCommand, string>> = {
  status: "Show this conversation's model, folder and state",
  usage: "Show this conversation's usage and your limits",
  mcp: "List MCP servers and their tools",
  skills: "List the skills this conversation can use",
};

/** Codex's MAX_THREAD_GOAL_OBJECTIVE_CHARS, counted here in UTF-16 units, which are never fewer: its TUI writes a longer objective to a file first. */
const GOAL_OBJECTIVE_CHARS = 4000;
const MCP_PAGES = 8;

/**
 * The request for a chat send that is one command, or null for the forms the TUI answers on its own screen: `/rename`
 * with no name (a prompt), `/goal edit` (an editor), `/mcp login`, `/usage daily`.
 */
export function codexCommand(name: string, input: string): CodexCommand | null {
  if (input.split(/\s/u, 1)[0] === `$${name}`) return { agent: "codex", kind: "skill", name, input };
  if (/[\r\n]/u.test(input)) return null;
  const line = input.trimEnd();
  if (line !== `/${name}` && !line.startsWith(`/${name} `)) return null;
  const argument = line.slice(name.length + 1).trim();
  switch (name) {
    case "status": case "usage": case "mcp": case "skills":
      return argument === "" ? { agent: "codex", kind: name } : null;
    case "review": return { agent: "codex", kind: "review", instructions: argument };
    case "rename": return argument === "" ? null : { agent: "codex", kind: "rename", name: argument };
    case "goal": return argument.toLowerCase() === "edit" ? null : { agent: "codex", kind: "goal", argument };
    default: return null;
  }
}

/**
 * Why a command did not end: `unsent`, nothing it would change reached Codex, so the terminal takes it as before;
 * `changed`, the pane no longer shows the thread it was sent for; `unknown`, a request that changes something went
 * and its answer is not known, so it is never typed as well.
 */
type Failure = "unsent" | "changed" | "unknown";

/**
 * `text`: what Chat shows as the command's answer. `over`: the end of the turn it started, for the pane's queue.
 * `refused`: Codex refused a review before it ran, for the reason it gave, so nothing is typed and Chat says why.
 */
export type CommandAnswer = { readonly text?: string; readonly over?: Promise<boolean> } | Failure | Refused;

export interface CommandIo {
  /** One request of the thread's server. `write`: it changes something, so a lost answer is `unknown`, not `unsent`. */
  ask(method: string, params: Json, write?: true): Promise<Json | Failure>;
  turn(input: string, shape: TurnShape): Promise<Failure | ServedTurn | Refused>;
}

/** A thread that runs a turn takes the command in its terminal, as it did before. */
function started(turn: Failure | ServedTurn | Refused): CommandAnswer {
  if (typeof turn === "string" || "refused" in turn) return turn;
  return turn.turn === "started" ? { over: turn.over } : "unsent";
}

async function readThread(threadId: string, io: CommandIo): Promise<Json | Failure> {
  const read = await io.ask("thread/read", { threadId, includeTurns: false });
  if (typeof read === "string") return read;
  const thread = read["thread"];
  return isObject(thread) && thread["id"] === threadId ? thread : "unsent";
}

async function enabledSkills(threadId: string, io: CommandIo): Promise<{ skills: { name: string; path: string }[]; failed: number } | Failure> {
  const thread = await readThread(threadId, io);
  if (typeof thread === "string") return thread;
  const cwd = text(thread["cwd"]);
  if (!cwd || !isAbsolute(cwd)) return "unsent";
  const list = await io.ask("skills/list", { cwds: [cwd], forceReload: true });
  if (typeof list === "string") return list;
  const entry = Array.isArray(list["data"]) && list["data"].length === 1 ? list["data"][0] : null;
  if (!isObject(entry) || entry["cwd"] !== cwd || !Array.isArray(entry["skills"])) return "unsent";
  const skills: { name: string; path: string }[] = [];
  for (const skill of entry["skills"]) {
    if (!isObject(skill)) return "unsent";
    const name = text(skill["name"]), path = text(skill["path"]);
    if (skill["enabled"] === true && name && path && isAbsolute(path)) skills.push({ name, path });
  }
  return { skills, failed: Array.isArray(entry["errors"]) ? entry["errors"].length : 0 };
}

const GOAL_STATUS: Readonly<Record<string, string>> = {
  active: "active", paused: "paused", blocked: "stalled", usageLimited: "usage limited", budgetLimited: "limited by budget", complete: "complete",
};

function goalText(goal: unknown, threadId: string): string | null {
  if (!isObject(goal) || goal["threadId"] !== threadId) return null;
  const status = text(goal["status"]), objective = text(goal["objective"]);
  return status && objective ? `Goal ${GOAL_STATUS[status] ?? status}\nObjective: ${objective}` : null;
}

async function goal(argument: string, threadId: string, io: CommandIo): Promise<CommandAnswer> {
  const control = argument.toLowerCase();
  if (argument === "") {
    const read = await io.ask("thread/goal/get", { threadId });
    if (typeof read === "string") return read;
    if (read["goal"] === null) return { text: "No goal is set" };
    const shown = goalText(read["goal"], threadId);
    return shown === null ? "unsent" : { text: shown };
  }
  if (control === "clear") {
    const cleared = await io.ask("thread/goal/clear", { threadId, origin: "user" }, true);
    if (typeof cleared === "string") return cleared;
    return typeof cleared["cleared"] === "boolean" ? { text: cleared["cleared"] ? "Goal cleared" : "No goal is set" } : "unknown";
  }
  let change: Json;
  if (control === "pause" || control === "resume") change = { status: control === "pause" ? "paused" : "active" };
  else {
    if (argument.length > GOAL_OBJECTIVE_CHARS) return "unsent";
    const read = await io.ask("thread/goal/get", { threadId });
    if (typeof read === "string") return read;
    const existing = read["goal"];
    if (existing !== null) {
      // the TUI asks before it replaces a goal that is not complete, and starts anew from a complete one
      if (!isObject(existing) || existing["threadId"] !== threadId || existing["status"] !== "complete") return "unsent";
      const cleared = await io.ask("thread/goal/clear", { threadId, origin: "user" }, true);
      if (typeof cleared === "string") return cleared;
      const set = await io.ask("thread/goal/set", { threadId, origin: "user", objective: argument, status: "active" }, true);
      // the old goal is gone by now: nothing here is the terminal's to do again
      if (typeof set === "string") return "unknown";
      const shown = goalText(set["goal"], threadId);
      return shown === null ? "unknown" : { text: shown };
    }
    change = { objective: argument, status: "active" };
  }
  const set = await io.ask("thread/goal/set", { threadId, origin: "user", ...change }, true);
  if (typeof set === "string") return set;
  const shown = goalText(set["goal"], threadId);
  return shown === null ? "unknown" : { text: shown };
}

function window(label: string, value: unknown): string | null {
  if (!isObject(value) || typeof value["usedPercent"] !== "number") return null;
  const minutes = value["windowDurationMins"];
  const span = typeof minutes !== "number" ? label : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
  const resets = typeof value["resetsAt"] === "number" ? `, resets ${new Date(value["resetsAt"] * 1000).toISOString().slice(0, 16)}Z` : "";
  return `Limit (${span}): ${Math.round(value["usedPercent"])}% used${resets}`;
}

/** Either read may be refused (an API key has no account usage): what the other says still shows. */
async function usage(threadId: string, io: CommandIo): Promise<CommandAnswer> {
  const lines: string[] = [];
  const used = await io.ask("account/usage/read", { threadId });
  if (used === "changed") return used;
  if (typeof used !== "string") {
    const thread = used["threadUsage"];
    if (isObject(thread) && thread["threadId"] === threadId && typeof thread["estimatedUsageCreditsMicros"] === "number") {
      lines.push(`This conversation: ${thread["estimatedUsageCreditsMicros"] / 1_000_000} credits (estimated)`);
    }
    const summary = used["summary"];
    if (isObject(summary) && typeof summary["lifetimeTokens"] === "number") lines.push(`Account: ${summary["lifetimeTokens"]} tokens in all`);
  }
  const limits = await io.ask("account/rateLimits/read", { threadId, excludeResetCreditDetails: true });
  if (limits === "changed") return limits;
  if (typeof limits !== "string" && isObject(limits["rateLimits"])) {
    for (const line of [window("primary", limits["rateLimits"]["primary"]), window("secondary", limits["rateLimits"]["secondary"])]) {
      if (line !== null) lines.push(line);
    }
  }
  return lines.length > 0 ? { text: lines.join("\n") } : "unsent";
}

async function mcp(threadId: string, io: CommandIo): Promise<CommandAnswer> {
  const lines: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MCP_PAGES; page++) {
    const listed: Json | Failure = await io.ask("mcpServerStatus/list", { threadId, cursor, detail: "toolsAndAuthOnly" });
    if (typeof listed === "string") return listed;
    if (!Array.isArray(listed["data"])) return "unsent";
    for (const server of listed["data"]) {
      const name = isObject(server) ? text(server["name"]) : null;
      if (!isObject(server) || !name || !isObject(server["tools"])) return "unsent";
      const state = server["authStatus"] === "notLoggedIn" ? "not logged in" : text(server["runtimeStatus"]);
      lines.push([name, ...(state ? [state] : []), `${Object.keys(server["tools"]).length} tools`].join(" · "));
    }
    if (listed["nextCursor"] === null) return { text: lines.join("\n") || "No MCP servers" };
    cursor = text(listed["nextCursor"]);
    if (!cursor) return "unsent";
  }
  return "unsent";
}

export async function executeCommand(route: CodexCommand, threadId: string, io: CommandIo): Promise<CommandAnswer> {
  switch (route.kind) {
    case "skill": {
      const listed = await enabledSkills(threadId, io);
      if (typeof listed === "string") return listed;
      // never a path from Chat, and never a guess between two skills of one name: the TUI's own list settles those
      const named = listed.skills.filter((skill) => skill.name === route.name);
      return named.length === 1 ? started(await io.turn(route.input, { skill: named[0]! })) : "unsent";
    }
    case "skills": {
      const listed = await enabledSkills(threadId, io);
      if (typeof listed === "string") return listed;
      const lines = listed.skills.map((skill) => `$${skill.name}`);
      if (listed.failed > 0) lines.push(`${listed.failed} could not be loaded`);
      return { text: lines.join("\n") || "No skills" };
    }
    case "review":
      return started(await io.turn("", { review: route.instructions ? { type: "custom", instructions: route.instructions } : { type: "uncommittedChanges" } }));
    case "rename": {
      const set = await io.ask("thread/name/set", { threadId, name: route.name }, true);
      if (typeof set === "string") return set;
      // the name as Codex keeps it; its answer to the request is what says the rename ran
      const thread = await readThread(threadId, io);
      return { text: `Name: ${(typeof thread === "string" ? null : text(thread["name"])) ?? route.name}` };
    }
    case "goal": return goal(route.argument, threadId, io);
    case "status": {
      const thread = await readThread(threadId, io);
      if (typeof thread === "string") return thread;
      const state = isObject(thread["status"]) ? text(thread["status"]["type"]) : null;
      if (!state) return "unsent";
      const model = text(thread["model"]), effort = text(thread["reasoningEffort"]), name = text(thread["name"]), cwd = text(thread["cwd"]);
      return { text: [
        ...(name ? [`Name: ${name}`] : []), `State: ${state}`,
        ...(model ? [`Model: ${model}${effort ? ` (${effort})` : ""}`] : []),
        ...(cwd ? [`Directory: ${cwd}`] : []), `Session: ${threadId}`,
      ].join("\n") };
    }
    case "usage": return usage(threadId, io);
    case "mcp": return mcp(threadId, io);
  }
}
