import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { AGENT_CATALOG } from "../../shared/agent-catalog.ts";
import { AGENT_DESCRIPTIONS } from "../../shared/agent-descriptions.ts";
import type { FapWire } from "../../shared/harness-contract.generated.ts";
import { isRecord } from "../../shared/harness-tool.ts";

export interface NativeSpec extends FapWire {
  fap: 1; id: string; label: string; command: [string, ...string[]];
}
const reserved = new Set([...AGENT_CATALOG.map(a => a.id), "pc", "hc-pane", "device"]);
const word = (v: unknown): v is string => typeof v === "string" && !v.includes("\0");
const argv = (v: unknown): v is [string, ...string[]] => Array.isArray(v) && v.length > 0 && v.every(word) && !!v[0];
const variables = (v: unknown): v is Record<string, string> => isRecord(v) && Object.entries(v).every(([k, val]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && word(val));
function parse(raw: unknown): NativeSpec | string {
  if (!isRecord(raw)) return "JSON: expected an object";
  const { fap, id, label, wire, command, env, steer, resume, usage, default_model } = raw;
  if (fap !== 1) return "fap: Ovis speaks version 1";
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,31}$/.test(id)) return "id: expected a lowercase agent name of 2 to 32 characters";
  if (!word(label) || !label.trim()) return "label: expected a name";
  if (!argv(command)) return "command: expected argv with an executable first";
  if (wire === "terminal") return "wire: a terminal attachment needs an Ovis description with a verified permission mode";
  if (wire !== "fap") return "wire: unknown agent transport";
  if (env !== undefined && !variables(env)) return "env: expected named string variables";
  if (steer !== undefined && typeof steer !== "boolean") return "steer: expected a boolean";
  if (resume !== undefined && typeof resume !== "boolean") return "resume: expected a boolean";
  if (default_model !== undefined && !word(default_model)) return "default_model: expected a model name";
  if (usage !== undefined && usage !== "tokens" && usage !== "tokens+cost" && usage !== "none") return "usage: unknown reporting mode";
  return { fap, id, label, wire, command, ...(env && { env }), ...(steer !== undefined && { steer }), ...(resume !== undefined && { resume }),
    ...(default_model !== undefined && { default_model }), ...(usage && { usage }) };
}
const INTERPRETER = /^(?:bun|node|deno|python(?:[23](?:\.\d+)?)?|bash|sh)(?:\.exe)?$/i;
/** ways an interpreter loads code by a name it looks up from its working folder, which the caller chooses */
const CODE_BY_NAME = new Set(["-m", "-c", "-e", "-p", "--eval", "--print", "run", "x", "exec", "eval", "task"]);
const fileLike = (arg: string) => !arg.startsWith("-") && (/[\\/]/.test(arg) || /\.(?:[cm]?[jt]sx?|py|sh)$/.test(arg));
/**
 * Attachment paths belong to the spec's directory, never to the workspace selected by an agent caller: an interpreter's
 * script files are resolved there, and an interpreter that would find its code by name from the working folder is refused.
 */
function anchor(spec: NativeSpec, dir: string): NativeSpec | string {
  const [exe, ...args] = spec.command;
  if (INTERPRETER.test(basename(exe))) {
    if (args.some(arg => CODE_BY_NAME.has(arg))) return "command: an interpreter runs a script file of the spec's folder, not a module, inline code or a subcommand";
    if (!args.some(fileLike)) return "command: an interpreter needs the agent's script file";
    return { ...spec, command: [exe, ...args.map(arg => fileLike(arg) ? resolve(dir, arg) : arg)] };
  }
  return { ...spec, command: [/[\\/]/.test(exe) ? resolve(dir, exe) : exe, ...args] };
}
export function loadFapSpecs(dir = join(homedir(), ".config", "ovis", "drivers")) {
  const specs: NativeSpec[] = [], rejected: { file: string; reason: string }[] = [];
  let files;
  try { files = readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) rejected.push({ file: dir, reason: "directory: cannot read drivers" });
    return { specs, rejected };
  }
  for (const entry of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    let parsed: NativeSpec | string;
    try { parsed = entry.isFile() ? parse(JSON.parse(readFileSync(file, "utf8"))) : "file: expected a regular driver file"; }
    catch { parsed = "JSON: cannot read a JSON document"; }
    if (typeof parsed !== "string") parsed = anchor(parsed, dir);
    if (typeof parsed === "string") rejected.push({ file, reason: parsed });
    else if (reserved.has(parsed.id) || specs.some(spec => spec.id === parsed.id)) rejected.push({ file, reason: `id: ${parsed.id} is already in use` });
    else specs.push(parsed);
  }
  return { specs, rejected };
}
export function nativeSpec(id: string, dir?: string): NativeSpec | undefined {
  const description = AGENT_DESCRIPTIONS.find(d => d.id === id);
  if (!description) return loadFapSpecs(dir).specs.find(s => s.id === id);
  const wire = description.wires.find(w => w.wire === "fap");
  if (!wire) return undefined;
  const parsed = parse({ fap: description.fap ?? 1, id, label: description.label ?? id, ...wire });
  return typeof parsed === "string" ? undefined : parsed;
}
