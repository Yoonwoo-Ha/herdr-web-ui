import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { WINDOW_SECRET_ENV } from "../../../../packages/protocol/machines.ts";
import { heldCoreEndpoint } from "../../herdr-core/runtime.ts";
import type { Unavailable } from "../../../../packages/fap-link/socket.ts";
import type { LinePipe } from "./pipe-link.ts";

export type { Unavailable };

export type Command = { readonly argv: readonly string[] } | { readonly reason: Unavailable; readonly detail?: string };

type Env = Readonly<Record<string, string | undefined>>;

/** What the command lookup asks of the disk: a script that is a regular file, a bun that is an executable one. */
export interface Look {
  isFile(path: string): boolean;
  isExecutable(path: string): boolean;
}

const disk: Look = {
  isFile: (path) => { try { return statSync(path).isFile(); } catch { return false; } },
  isExecutable: (path) => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } },
};

/**
 * The command that starts fap-drivers' `link serve`, resolved before anything is spawned: `OVIS_FAP_LINK_COMMAND` (a
 * JSON list of words, run with no shell) when set, else the `bun` on PATH (then `~/.bun/bin`, `~/.local/bin`) running
 * the skill where fap-drivers installs it, or where omo-harness, its name before the rename, did. Never this process's
 * own executable, which is the compiled server in a release. Ovis ships none of fap-drivers: it only starts it.
 */
export function linkServeCommand(env: Env = process.env, home = homedir(), look: Look = disk): Command {
  const configured = env["OVIS_FAP_LINK_COMMAND"];
  if (configured !== undefined) {
    let words: unknown;
    try {
      words = JSON.parse(configured);
    } catch {
      words = undefined;
    }
    if (!Array.isArray(words) || words.length === 0 || !words.every((word) => typeof word === "string" && word !== "")) {
      return { reason: "bad_command", detail: "OVIS_FAP_LINK_COMMAND must be a JSON list of words, such as [\"bun\", \"cli.ts\", \"link\", \"serve\"]" };
    }
    return { argv: words as string[] };
  }
  const installed = join(home, ".agents", "skills", "fap-drivers", "scripts", "cli.ts");
  const script = [installed, join(home, ".agents", "skills", "omo-harness", "scripts", "cli.ts")].find((path) => look.isFile(path));
  if (script === undefined) return { reason: "not_installed", detail: installed };
  const folders = [...(env["PATH"] ?? "").split(delimiter).filter((folder) => isAbsolute(folder)), join(home, ".bun", "bin"), join(home, ".local", "bin")];
  const bun = folders.map((folder) => join(folder, process.platform === "win32" ? "bun.exe" : "bun")).find((path) => look.isExecutable(path));
  if (bun === undefined) return { reason: "runtime_missing" };
  return { argv: [bun, script, "link", "serve"] };
}

/** Pin the built-in local link to the served core. A custom command chooses its own transport. */
export function childEnv(env: Env = process.env, endpoint = heldCoreEndpoint()): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = { ...env };
  if (env["OVIS_FAP_LINK_COMMAND"] === undefined) {
    if (endpoint !== null) clean["HC_SOCKET"] = endpoint;
    delete clean["OVIS_DEVICE_TOKEN"];
    delete clean["OVIS_HC_ENV"];
  }
  delete clean["OVIS_TOKEN"];
  delete clean[WINDOW_SECRET_ENV];
  return clean;
}

/** The longest line the child may send; a longer one ends the pipe. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export interface ChildPipe extends LinePipe {
  readonly exited: Promise<number>;
  kill(signal?: "SIGTERM" | "SIGKILL"): void;
  /** How many bytes the child has written on its stdout, finished lines or not. */
  bytesRead(): number;
}

/** Starts `argv` with its stdin and stdout as the pipe and its stderr into the server's log, or says why it could not. */
export function spawnLinkServe(argv: readonly string[], { env = childEnv(), cwd = homedir() }: { env?: Record<string, string | undefined>; cwd?: string } = {}): ChildPipe | { readonly reason: "start_failed"; readonly detail: string } {
  let child: Bun.Subprocess<"pipe", "pipe", "inherit">;
  try {
    child = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env, cwd });
  } catch (error) {
    return { reason: "start_failed", detail: error instanceof Error ? error.message : String(error) };
  }
  child.unref();
  const kill = (signal: "SIGTERM" | "SIGKILL" = "SIGTERM") => child.kill(signal);
  const read = { bytes: 0 };
  return {
    bytesRead: () => read.bytes,
    exited: child.exited,
    kill,
    async write(line) {
      await child.stdin.write(`${line}\n`);
      await child.stdin.flush();
    },
    lines: readLines(child.stdout, kill, read),
    async close() {
      try {
        await child.stdin.end();
      } catch {
        // the child had already ended its side
      }
    },
  };
}

/** Each line the child writes, measured in bytes: a line, or an unfinished one, past MAX_LINE_BYTES ends the child. */
async function* readLines(stream: ReadableStream<Uint8Array>, kill: () => void, read: { bytes: number }): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  for await (const chunk of stream) {
    read.bytes += chunk.byteLength;
    let start = 0;
    for (let newline = chunk.indexOf(10); newline !== -1; newline = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, newline);
      if (heldBytes + part.byteLength > MAX_LINE_BYTES) { kill(); return; }
      const line = held.length === 0 ? part : Buffer.concat([...held, part]);
      held = []; heldBytes = 0;
      yield decoder.decode(line);
      start = newline + 1;
    }
    const rest = chunk.subarray(start);
    heldBytes += rest.byteLength;
    if (heldBytes > MAX_LINE_BYTES) { kill(); return; }
    if (rest.byteLength > 0) held.push(rest);
  }
}
