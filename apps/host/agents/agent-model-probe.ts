import { homedir } from "node:os";
import type { ReadableStreamDefaultReader } from "node:stream/web";
import type { AgentModelChoice, AgentModels, AgentModelsMissing } from "../../../packages/protocol/agent-models.ts";
import { modelPage } from "../approvals/codex-models.ts";
import { cliModelLists, record, type CliModelList } from "./agent-model-cli.ts";

const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
/** what the CLIs say when they list nothing for want of an account: "Use /login" (pi), "Please sign in" (agy), "You are not authenticated" (Grok) */
const SIGNED_OUT = /log ?in\b|sign ?in\b|authenticat/i;
const ownGroup = process.platform !== "win32";

type Json = Record<string, unknown>;
interface Rpc {
  readonly request: (method: string, params: Json) => Promise<Json | null>;
  readonly notify: (method: string) => Promise<void>;
}

async function codexModels(rpc: Rpc): Promise<AgentModels | null> {
  if (await rpc.request("initialize", { clientInfo: { name: "ovis", title: "Ovis", version: "0" }, capabilities: { experimentalApi: true } }) === null) return null;
  await rpc.notify("initialized");
  const models: AgentModelChoice[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 8; page++) {
    const result = modelPage(await rpc.request("model/list", cursor === null ? {} : { cursor }));
    if (result === null) return null;
    models.push(...result.models);
    if (result.next === null) return { models, efforts: [] };
    cursor = result.next;
  }
  return null;
}

function parseMessage(line: string): Json | null {
  try {
    return record(JSON.parse(line));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function withinDeadline<T>(signal: AbortSignal, run: () => Promise<T | null>): Promise<T | null> {
  if (signal.aborted) return null;
  const timeout = Promise.withResolvers<null>();
  const expire = () => timeout.resolve(null);
  signal.addEventListener("abort", expire, { once: true });
  try {
    return await Promise.race([run(), timeout.promise]);
  } finally {
    signal.removeEventListener("abort", expire);
  }
}

async function stopProbe(child: Pick<Bun.Subprocess, "pid" | "kill" | "exited">, ...readers: ReadableStreamDefaultReader<Uint8Array>[]) {
  try {
    // Direct argv still allows an npm launcher to start a native child in its process group.
    if (ownGroup) process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  } finally {
    child.kill("SIGKILL");
    await Promise.all([...readers.map((reader) => reader.cancel()), child.exited]);
  }
}

/** the user's home folder, as the agent's CLI sees it */
const probeOptions = (signal: AbortSignal) => ({
  cwd: process.env["HOME"] || homedir(), env: process.env, stdout: "pipe", stderr: "ignore", windowsHide: true, detached: ownGroup, signal, killSignal: "SIGKILL",
} as const);

async function probeCodex(executable: string, signal: AbortSignal): Promise<AgentModels | null> {
  const child = Bun.spawn([executable, "app-server"], { ...probeOptions(signal), stdin: "pipe" });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffered = "", bytes = 0, nextId = 0;
  const send = async (message: Json) => {
    if (signal.aborted) return;
    await child.stdin.write(`${JSON.stringify(message)}\n`);
    return child.stdin.flush();
  };
  const rpc: Rpc = {
    notify: async (method) => { await send({ method }); },
    request: async (method, params) => {
      const id = ++nextId;
      await send({ id, method, params });
      while (!signal.aborted) {
        const end = buffered.indexOf("\n");
        if (end >= 0) {
          const answer = parseMessage(buffered.slice(0, end));
          buffered = buffered.slice(end + 1);
          if (answer?.id === id && !("method" in answer)) return "error" in answer ? null : record(answer.result);
          continue;
        }
        const { done, value } = await reader.read();
        if (done) return null;
        bytes += value.byteLength;
        if (bytes > MAX_STDOUT_BYTES) return null;
        buffered += decoder.decode(value, { stream: true });
      }
      return null;
    },
  };
  try {
    return await withinDeadline(signal, () => codexModels(rpc));
  } finally {
    await stopProbe(child, reader);
  }
}

/** a stream's text, null past `limit` bytes */
async function collect(reader: ReadableStreamDefaultReader<Uint8Array>, limit: number): Promise<string | null> {
  const decoder = new TextDecoder();
  let text = "", bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > limit) return null;
    text += decoder.decode(value, { stream: true });
  }
}

async function probeCli(executable: string, list: CliModelList, signal: AbortSignal): Promise<AgentModels | AgentModelsMissing | null> {
  const [, ...args] = list.args;
  const child = Bun.spawn([executable, ...args], { ...probeOptions(signal), stdin: list.input === undefined ? "ignore" : new Blob([list.input]), stderr: "pipe" });
  const reader = child.stdout.getReader();
  const errorReader = child.stderr.getReader();
  // read from the start, so a CLI that writes much there is not held before it closes its output
  const errors = collect(errorReader, MAX_STDERR_BYTES);
  try {
    return await withinDeadline(signal, async () => {
      const output = await collect(reader, MAX_STDOUT_BYTES);
      if (output === null) return null;
      const models = list.parse(output);
      const status = await child.exited;
      if (signal.aborted) return null;
      if (status === 0 && models.length > 0) return { models, efforts: [] };
      return SIGNED_OUT.test(`${output}\n${await errors ?? ""}`) ? "signed_out" : null;
    });
  } finally {
    await stopProbe(child, reader, errorReader);
    await errors;
  }
}

export interface ModelProbe {
  readonly binary: string;
  read(executable: string, signal: AbortSignal): Promise<AgentModels | AgentModelsMissing | null>;
}

export const codexProbe: ModelProbe = { binary: "codex", read: probeCodex };

export function cliProbe(agent: keyof typeof cliModelLists): ModelProbe {
  const list = cliModelLists[agent];
  return { binary: list.args[0], read: (executable, signal) => probeCli(executable, list, signal) };
}
