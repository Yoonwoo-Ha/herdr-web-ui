/**
 * The parts of Codex on its own app server (codex.ts) that need no connection: the versions measured, the card and the
 * answer of an approval, a launch's arguments and its launcher, and the checks on the server's socket and folders.
 */
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { meetsMinVersion, parseVersion } from "../../../packages/protocol/agent-catalog.ts";
import { terminalWire } from "../../../packages/protocol/agent-descriptions.ts";
import { codexArgsAt } from "../herdr-core/codex-executable.ts";
import type { HarnessTask } from "../agents/common/command-driver.ts";
import { shellCommandLine } from "../platform/shell-quote.ts";
import type { ApprovalDecision, ApprovalRequest, ApprovalSource } from "./hub.ts";

/** The Codex versions measured with a TUI on its own server: its description's `tested.sdk` (shared/agents/codex.json). */
const MEASURED = terminalWire("codex")!.tested.sdk!;
/** The same range in words, for a person. */
export const CODEX_SERVER_RANGE = `${MEASURED.from} or later, below ${MEASURED.below}`;

/**
 * Whether `version` is one measured, read as the server's `initialize` names it (its first dotted number): a suffix such
 * as `-alpha.1` or `+vendor` neither lets a version through at launch that the server's own answer then refuses, nor
 * keeps one out.
 */
export function supportsCodexServer(version: string): boolean {
  const numeric = parseVersion(version);
  return numeric !== null && meetsMinVersion(numeric, MEASURED.from) && !meetsMinVersion(numeric, MEASURED.below);
}

const toldOutside = new Set<string>();

/** Says once per version, in the server's log, that a Codex not measured runs as before, on the screen reader. */
export function tellOutside(version: string): void {
  if (toldOutside.has(version)) return;
  toldOutside.add(version);
  console.warn(`codex server: Codex ${version} is outside the versions measured (${MEASURED.from} and later, below ${MEASURED.below}); its approvals and turn ends are read from the screen`);
}

/** How long the server may take to come up before Ovis stops waiting for it (the launcher waits 8 s). */
export const CONNECT_MS = 30_000;
/** How long a command sent as data waits for the server's answer before it counts as unknown. */
export const COMMAND_MS = 5_000;
/** How often a socket that is there but not yet up is looked at again. */
export const SOCKET_LOOK_MS = 50;
/** How many ended turns of a pane's own thread are remembered, for a turn/start answered after its turn was over. */
export const COMPLETED_KEPT = 32;
export const SOCKET_NAME = "codex.sock";
export const LAUNCH_PREFIX = "ovis-codex-";
/** A path a `unix://` address and a `ws+unix://` URL both take as it is, and under the shortest limit on one. */
export const PLAIN_PATH = /^[A-Za-z0-9._/-]{1,100}$/;

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * The words of a POSIX shell line, as `sh` splits them (quotes, backslashes, white space), or null for one it would read
 * otherwise (an unclosed quote, or anything that would expand).
 */
function shellWords(line: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (char === "'") {
      const end = line.indexOf("'", at + 1);
      if (end < 0) return null;
      word = (word ?? "") + line.slice(at + 1, end);
      at = end;
    } else if (char === '"') {
      let inner = "";
      for (at++; at < line.length && line[at] !== '"'; at++) {
        if (line[at] === "\\" && line[at + 1] === "\n") at++;
        else if (line[at] === "\\" && at + 1 < line.length && '$`"\\'.includes(line[at + 1]!)) inner += line[++at];
        else if (line[at] === "$" || line[at] === "`") return null;
        else inner += line[at];
      }
      if (at >= line.length) return null;
      word = (word ?? "") + inner;
    } else if (char === "\\") {
      if (at + 1 >= line.length) return null;
      if (line[at + 1] === "\n") at++;
      else word = (word ?? "") + line[++at];
    } else if (char === " " || char === "\t" || char === "\n") {
      if (word !== null) words.push(word);
      word = null;
    } else if (/[$`;&|<>(){}*?[\]~#]/.test(char)) {
      return null;
    } else {
      word = (word ?? "") + char;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh)$/;

/** The script a `/bin/bash -lc '<script>'` command runs, as the shell gets it; any other command as it is. */
export function shellScript(command: string): string {
  const words = shellWords(command);
  return words !== null && words.length === 3 && SHELL.test(words[0]!) && (words[1] === "-lc" || words[1] === "-c") ? words[2]! : command;
}

export const APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);

/** A file change Codex announced (item/started), for the card of its approval. */
export interface FileChange { path: string; kind: string; diff: string; movePath?: string }

/** The permissions spelled out, one line each (none for an empty profile), or null for any the card could not spell out. */
const permissionLines = (permissions: unknown): string[] | null => {
  if (!isObject(permissions)) return null;
  const lines: string[] = [];
  const network = permissions["network"];
  if (isObject(network) && network["enabled"] === true) lines.push("network: on");
  const files = permissions["fileSystem"];
  if (isObject(files)) {
    for (const access of ["read", "write"] as const) {
      const paths = files[access];
      if (Array.isArray(paths) && paths.every((path) => typeof path === "string") && paths.length) lines.push(`${access}: ${paths.join(", ")}`);
    }
    if (Array.isArray(files["entries"]) && files["entries"].length) return null;
  }
  return lines;
};

/**
 * The card of an approval Codex asks (`method` and its params), or null for one Ovis leaves to the TUI's own dialog and
 * the screen reader: a command of another kind than a plain one (writing to a running command's input, a network
 * approval), a file change whose edits were not announced, and permissions it cannot spell out. An MCP server's
 * elicitation is no approval here: Codex's TUI draws it as a form of its own, which stays the TUI's.
 */
export function codexCard(method: string, params: unknown, changes?: ReadonlyMap<string, FileChange[]>): ApprovalRequest | null {
  if (!isObject(params)) return null;
  const reason = text(params["reason"]);
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const command = text(params["command"]);
      if (command === null || (params["kind"] !== undefined && params["kind"] !== "command") || params["networkApprovalContext"] != null) return null;
      const extra = params["additionalPermissions"] == null ? [] : permissionLines(params["additionalPermissions"]);
      // permissions the card cannot spell out are the terminal's to show
      if (extra === null) return null;
      const where = [
        ...(typeof params["cwd"] === "string" ? [`in ${params["cwd"]}`] : []),
        ...(typeof params["environmentId"] === "string" && params["environmentId"] !== "local" ? [`environment: ${params["environmentId"]}`] : []),
        ...extra.map((line) => `with ${line}`),
      ];
      const description = [reason, ...where].filter((line): line is string => line !== null).join("\n");
      return { command: shellScript(command), description: description === "" ? null : description, dialog: "command" };
    }
    case "item/fileChange/requestApproval": {
      const edits = typeof params["itemId"] === "string" ? changes?.get(params["itemId"]) : undefined;
      if (edits === undefined || edits.length === 0) return null;
      return { command: edits.map((edit) => `${edit.kind} ${edit.path}${edit.movePath === undefined ? "" : ` -> ${edit.movePath}`}\n${edit.diff}`.trimEnd()).join("\n"), description: reason, dialog: "edit" };
    }
    case "item/permissions/requestApproval": {
      const lines = permissionLines(params["permissions"]);
      return lines === null || lines.length === 0 ? null : { command: lines.join("\n"), description: reason, dialog: "grant" };
    }
    default:
      return null;
  }
}

/** What Codex takes as the answer to `method` for a card's decision, as its TUI answers: No stops the turn (cancel). */
export function codexAnswer(method: string, params: unknown, decision: ApprovalDecision): Json | null {
  const input = isObject(params) ? params : {};
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": {
      if (decision === "allow") return { decision: "accept" };
      const offered = Array.isArray(input["availableDecisions"]) ? input["availableDecisions"] : null;
      return { decision: offered === null || offered.includes("cancel") || !offered.includes("decline") ? "cancel" : "decline" };
    }
    case "item/permissions/requestApproval": {
      const asked = isObject(input["permissions"]) ? input["permissions"] : {};
      const granted = Object.fromEntries(Object.entries(asked).filter(([, value]) => value !== null));
      return { permissions: decision === "allow" ? granted : {}, scope: "turn" };
    }
    default:
      return null;
  }
}

/**
 * Yes allows once (for a grant, `Yes, grant these permissions for this turn`, the answer codexAnswer sends), No stops
 * the turn; any other option (don't ask again, a grant for the session or with strict auto review) goes to the TUI's
 * dialog as its keys. The labels are Codex 0.171.0's.
 */
export function codexDecision(label: string): ApprovalDecision | null {
  return /^Yes, proceed\b/.test(label) || /^Yes, grant these permissions for this turn\b/.test(label) ? "allow" : /^No\b/.test(label) ? "deny" : null;
}

export const SOURCE: ApprovalSource = { kind: "codex", decision: codexDecision };

/** The flags the server takes as they are; the TUI gets them too. */
const SHARED_FLAGS = new Set(["-c", "--config", "--enable", "--disable"]);
/** The TUI's own flags that take a value. */
const TUI_FLAGS = new Set(["-m", "--model", "-s", "--sandbox", "-a", "--ask-for-approval"]);

/**
 * A Codex launch's arguments split for its server and its TUI, or null for arguments the launcher does not know (a
 * subcommand, a flag it has not seen, an address of its own): that launch runs as before.
 */
export function serverArgs(args: readonly string[]): { server: string[]; tui: string[] } | null {
  const server: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") break;
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (!SHARED_FLAGS.has(flag) && !TUI_FLAGS.has(flag)) return null;
    const value = inline ?? args[++at];
    if (value === undefined) return null;
    if (SHARED_FLAGS.has(flag)) server.push(flag, value);
  }
  return { server, tui: [...args] };
}

/** What `codex resume` picks a session by, besides its id. */
const RESUME_PICKS = new Set(["--last", "--all", "--include-non-interactive"]);
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The command that brings a running Codex TUI back on `thread`: `codex resume [flags] <thread>`, its flags the ones
 * `codex resume` takes as the launch gave them (0.171.0's `codex resume --help`). Its server address goes: that server
 * ends with the terminal, and the plain TUI is what the launcher falls back to too. A prompt after `--` was the first
 * message, sent once. Null for arguments read any other way (a subcommand, a flag not known here), which then resume
 * as before: not at all.
 */
export function codexResumeArgv(argv: readonly string[], thread: string): string[] | null {
  const at = codexArgsAt(argv);
  if (at === null || !THREAD_ID.test(thread)) return null;
  // a Codex resumed before: what it picked (an id, `--last`) and a prompt with it go, `thread` is what it shows now
  const resumed = argv[at] === "resume";
  const args = argv.slice(resumed ? at + 1 : at);
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") break;
    if (resumed && (!arg.startsWith("-") || RESUME_PICKS.has(arg))) continue;
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (flag === "--remote") { if (inline === undefined) index++; continue; }
    if (!SHARED_FLAGS.has(flag) && !TUI_FLAGS.has(flag)) return null;
    const value = inline ?? args[++index];
    if (value === undefined) return null;
    kept.push(flag, value);
  }
  return ["codex", "resume", ...kept, thread.toLowerCase()];
}

/** The launcher the pane runs: the server, then the real TUI on it, or plain `codex` when the server does not come up. */
export function launcherScript(dir: string, server: readonly string[], tui: readonly string[], plain: readonly string[], viewer?: readonly string[]): string {
  const words = (args: readonly string[]) => args.length ? ` ${shellCommandLine("posix", args[0]!, args.slice(1))}` : "";
  return [
    "#!/bin/sh",
    "# Written by Ovis for one Codex launch (server/approvals/codex.ts); removed with its folder when Codex ends.",
    `dir=${shellCommandLine("posix", dir, [])}`,
    `socket="$dir/${SOCKET_NAME}"`,
    "server= viewer=",
    // a viewer told to stop still writes its last choice in the folder, and rm then finds it not empty: again until it is gone
    'stop() { if [ -n "$viewer" ]; then kill "$viewer" 2>/dev/null; viewer=; fi; if [ -n "$server" ]; then kill "$server" 2>/dev/null; server=; fi; tries=0; until rm -rf "$dir" 2>/dev/null || [ "$tries" -ge 40 ]; do sleep 0.05; tries=$((tries + 1)); done; }',
    "trap stop EXIT",
    "trap 'stop; exit 129' HUP",
    "trap 'stop; exit 143' TERM",
    // job control: the server in a process group of its own, the TUI in front of the terminal alone
    "set -m",
    `codex${words(["app-server", ...server])} --listen "unix://$socket" </dev/null >/dev/null 2>&1 &`,
    "server=$!",
    "tries=0",
    'while [ ! -S "$socket" ] && kill -0 "$server" 2>/dev/null && [ "$tries" -lt 160 ]; do sleep 0.05; tries=$((tries + 1)); done',
    'if [ ! -S "$socket" ]; then',
    "  stop",
    "  trap - EXIT HUP TERM",
    `  exec codex${words(plain)}`,
    "fi",
    ...(viewer ? [
      `BUN_OPTIONS=${words(viewer)} "$dir" </dev/null >/dev/null 2>&1 &`,
      'viewer=$!',
      'tries=0',
      'while [ ! -S "$dir/view.sock" ] && kill -0 "$viewer" 2>/dev/null && [ "$tries" -lt 60 ]; do sleep 0.05; tries=$((tries + 1)); done',
      'if [ -S "$dir/view.sock" ] && kill -0 "$viewer" 2>/dev/null; then socket="$dir/view.sock"; fi',
    ] : []),
    `codex --remote "unix://$socket"${words(tui)}`,
    "",
  ].join("\n");
}

/**
 * Whether `path` is the server's socket, of this account: the socket itself (0.169), or as 0.171 makes it, a link to
 * `<dir>/<sha256 of path>` in a folder of this account only (Codex's own rendezvous, as for its daemon: codex-daemon.ts).
 */
export function serverSocket(path: string): boolean {
  const uid = process.getuid?.();
  try {
    let entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      const target = resolve(dirname(path), readlinkSync(path));
      const folder = lstatSync(dirname(target));
      if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700) return false;
      if (basename(target) !== createHash("sha256").update(path).digest("hex")) return false;
      entry = lstatSync(target);
    }
    return entry.isSocket() && entry.uid === uid;
  } catch {
    return false;
  }
}

/**
 * Whether only `uid` can rename what is in the last of `folders`, each given from the root down with its owner and
 * mode. Each is that account's or root's. One another account can reach (every folder above it lets others pass) and
 * write in, by its group or by all, must be sticky (as /tmp), where only an entry's owner may rename it; whose group
 * it is does not matter, as another account may share it.
 */
export function privateChain(folders: readonly { uid: number; mode: number }[], uid: number | undefined): boolean {
  let reachable = true;
  for (const entry of folders) {
    if (entry.uid !== uid && entry.uid !== 0) return false;
    if (reachable && (entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) return false;
    reachable &&= (entry.mode & 0o011) !== 0;
  }
  return true;
}

/**
 * Whether `dir` is a folder Ovis wrote for one Codex launch (CodexServers.launch): its name, this account's alone, with
 * the launcher in it. It outlives an Ovis restart while that launch's Codex runs; the launcher removes it when it ends.
 */
export function launchFolder(dir: string): boolean {
  const uid = process.getuid?.();
  try {
    const folder = lstatSync(dir);
    const program = lstatSync(join(dir, "launch"));
    return basename(dir).startsWith(LAUNCH_PREFIX) && folder.isDirectory() && folder.uid === uid && (folder.mode & 0o777) === 0o700
      && program.isFile() && program.uid === uid;
  } catch {
    return false;
  }
}

/** `folder` as the kernel resolves it, when only this account can rename what is in it (privateChain), else null. */
export function privateFolder(folder: string): string | null {
  try {
    const resolved = realpathSync(folder);
    const up: string[] = [];
    for (let at = resolved; ; at = dirname(at)) {
      up.unshift(at);
      if (at === dirname(at)) break;
    }
    return privateChain(up.map((at) => statSync(at)), process.getuid?.()) ? resolved : null;
  } catch {
    return null;
  }
}

export type TurnEnd = "running" | "answered" | "failed";

export interface ThreadBinding { readonly threadId: string }

/**
 * A turn of the pane's own thread a chat message met (Connection.startTurn). `started`: Codex took the message as this
 * turn. `running`: nothing went, as the thread runs this turn. `over`: true once the server said the turn ended, however
 * it ended; false once the server can no longer tell (the connection ended, or the pane runs another thread).
 * `task`: the started turn's id, and how it ended as its own turn/completed said.
 */
export type ServedTurn = { readonly turn: "started"; readonly over: Promise<boolean>; readonly task?: HarnessTask }
  | { readonly turn: "running"; readonly over: Promise<boolean> };

/**
 * What a new turn is beside a plain message (Connection.startTurn): a skill Codex lists, named with the message that
 * calls it as its TUI names it (`UserInput::Skill`), or a review in place of a message (`review/start`'s target).
 */
export type TurnShape = { readonly skill: { readonly name: string; readonly path: string } } | { readonly review: Json };

/** A review Codex answered with an error, which its review/start gives only before the review starts: `refused` is its message. */
export type Refused = { readonly refused: string };

/**
 * Whether a thread runs a turn, as its status says: null for one that says neither. A turn that failed leaves
 * `systemError` until its own turn/completed (measured on 0.171.0, codex-app-server-turn-ends-0.171.0.json).
 */
export const runsTurn = (status: unknown): boolean | null =>
  !isObject(status) ? null : status["type"] === "active" ? true : status["type"] === "idle" ? false : null;
