import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute } from "node:path";
import { FapConversation, fapEnvironment, type FapContext } from "./fap-conversation.ts";
import type { NativeSpec } from "../fap-specs.ts";

/** Only the person's environment for finding programs, configuration and temporary files is implicit.
 * Credentials or other variables a driver needs belong in its own spec, not in the Ovis server environment. */
function environment(spec: NativeSpec, ctx: FapContext, tools: Record<string, string>) {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, spec.env);
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith("FAP_")) delete env[name];
  return Object.assign(env, tools, fapEnvironment(ctx));
}
/** The agent's program as a launch finds it: an absolute path, or a name on the absolute entries of PATH. */
export function findProgram(binary: string, path = process.env["PATH"] ?? ""): string | null {
  // A caller chooses cwd, not which interpreter a trusted spec will run.
  if (isAbsolute(binary)) return existsSync(binary) ? binary : null;
  return Bun.which(binary, { PATH: path.split(delimiter).filter(isAbsolute).join(delimiter) });
}
export function spawnFap(spec: NativeSpec, ctx: FapContext, cwd: string, tools: Record<string, string>) {
  const [binary, ...args] = spec.command;
  const env = environment(spec, ctx, tools);
  const program = findProgram(binary, env.PATH ?? "");
  // a key the spec hands its agent goes to the agent only: never back in an error a caller reads
  const secrets = Object.values(spec.env ?? {}).filter(value => value.length >= 4).sort((a, b) => b.length - a.length);
  const redact = (text: string) => secrets.reduce((out, value) => out.replaceAll(value, "[redacted]"), text);
  if (!program) throw new Error(`Cannot find the agent executable: ${binary}`);
  const proc = spawn(program, args, { cwd, env, stdio: "pipe", windowsHide: true });
  const core = new FapConversation(line => { proc.stdin.write(line); });
  let stderr = "", tail = "", spawnError = "";
  const closed = Promise.withResolvers<void>();
  proc.stderr.setEncoding("utf8").on("data", (text: string) => { stderr = (stderr + text).slice(-8192); });
  proc.stdout.setEncoding("utf8").on("data", (text: string) => {
    const lines = (tail + text).split("\n");
    tail = lines.pop() ?? "";
    if (tail.length > 4 * 1024 * 1024) { core.exit("Agent frame exceeded 4 MiB."); void stop(); return; }
    for (const line of lines) core.line(line);
  });
  proc.on("error", error => { spawnError = error.message; });
  proc.stdin.on("error", error => { spawnError = error.message; });
  let drain: ReturnType<typeof setTimeout> | undefined;
  proc.once("exit", () => {
    // A grandchild can inherit the pipes. Give buffered output a chance to drain, but never wait for that grandchild.
    drain = setTimeout(() => { proc.stdout.destroy(); proc.stderr.destroy(); }, 1000);
  });
  proc.once("close", (code, signal) => {
    clearTimeout(drain);
    if (tail) core.line(tail);
    core.exit(`Agent exited (${code ?? signal ?? "unknown"}): ${redact(stderr.trim()) || spawnError || "no diagnostic"}`);
    closed.resolve();
  });
  let stopping: Promise<void> | undefined;
  function stop(): Promise<void> {
    if (!stopping) {
      proc.stdin.end();
      const kill = setTimeout(() => { proc.kill("SIGKILL"); }, 1000);
      stopping = closed.promise.finally(() => clearTimeout(kill));
    }
    return stopping;
  }
  return { core, stop };
}
