import { homedir } from "node:os";
import type { AgentModelChoice, AgentModels, AgentModelsMissing } from "../shared/agent-models.ts";
import { record } from "./acp/messages.ts";
import { modelPage } from "./approvals/codex-models.ts";
import { cliModelList, type CliModelList } from "./agent-model-cli.ts";
import { hcMachine } from "./herdr-core/runtime.ts";

/**
 * The models an installed agent lists, asked without opening a session, so nothing is left in the agent's own state:
 * Codex through its app server's `model/list`, others through their CLI's own model list (agent-model-cli.ts). Each runs
 * from the user's home folder (a folder of its own would be recorded by a CLI that remembers where it ran), within
 * AGENT_MODEL_PROBE_MS, its process group killed after. Not on Windows, where an npm shim and its children cannot be run
 * and stopped this way. `locate` finds a binary as the agent catalog does (login shell PATH, install folders). An agent
 * that is not found, or whose CLI fails or lists nothing while asking for a sign-in, answers why (AgentModelsMissing).
 */
export const AGENT_MODEL_PROBE_MS = 15_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
/** what the CLIs say when they list nothing for want of an account: "Use /login" (pi), "Please sign in" (agy), "You are not authenticated" (Grok) */
const SIGNED_OUT = /log ?in\b|sign ?in\b|authenticat/i;
const ownGroup = process.platform !== "win32";

export type LocateAgentBinary = (agent: string, binary: string) => Promise<string | null>;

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
  const send = (message: Json) => {
    if (signal.aborted) return;
    child.stdin.write(`${JSON.stringify(message)}\n`);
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

export async function probeAgentModels(agent: string, locate: LocateAgentBinary): Promise<AgentModels | AgentModelsMissing | null> {
  // a core that serves another machine runs its agents there: this PC's binaries would answer for the wrong one
  if (!ownGroup || hcMachine() !== null) return null;
  const signal = AbortSignal.timeout(AGENT_MODEL_PROBE_MS);
  if (agent === "codex") {
    const codex = await locate(agent, "codex");
    return codex === null ? "not_installed" : probeCodex(codex, signal);
  }
  const list = cliModelList(agent);
  if (list === undefined) return null;
  const executable = await locate(agent, list.args[0]);
  return executable === null ? "not_installed" : probeCli(executable, list, signal);
}
