import schema from "./harness-contract.schema.json";
import { AGENT_DESCRIPTIONS, acpWire, modeHeld, terminalWire } from "./agent-descriptions.ts";

/** The FAP calls: discovery plus the five session calls. */
export const TOOL_SCHEMAS = schema.tools;
/** The `ovis-harness/0` verbs, still answered for children started before fap/1 (server/agent-tools/verbs.ts). */
export const LEGACY_TOOL_SCHEMAS = schema.legacy_tools;
/** Calls answered by a stream of lines on the hub's socket, not offered over MCP (one request, one answer there). */
export const STREAM_SCHEMAS = schema.streams;
/**
 * The FAP calls as the Sisyphus Labs FAP spec names them (docs/fap.md), answered `{kind: "ok"}` or `{kind: "error"}` by
 * Ovis's own calls (server/agent-tools/fap-face.ts); `ovis_report` and `ovis_claim` are Ovis's extensions.
 */
const contentDefs = { FapContentBlock: schema.$defs.FapContentBlock };
export const FAP_CALL_SCHEMAS = {
  ...schema.fap_calls,
  thread_create: { ...schema.fap_calls.thread_create, $defs: contentDefs },
  thread_send: { ...schema.fap_calls.thread_send, $defs: contentDefs },
};
/** The face's event stream: `events`, on the hub's socket only. */
export const FAP_STREAM_SCHEMAS = schema.fap_streams;
export const FAP_FACE = "fap";
export const FAP_CONTRACT = "fap/1";
export const LEGACY_CONTRACT = "ovis-harness/0";
/** `fap` is the spec's face; `fap/1` and `ovis-harness/0`, Ovis's earlier names, still answer for one release. */
export type Contract = typeof FAP_FACE | typeof FAP_CONTRACT | typeof LEGACY_CONTRACT;
export type FapCallName = keyof typeof FAP_CALL_SCHEMAS;
export const fapCallName = (value: unknown): value is FapCallName => typeof value === "string" && Object.hasOwn(FAP_CALL_SCHEMAS, value);
/** The browser calls (`ovis_browser_*`, server/agent-tools/browser-calls.ts): Ovis's extensions that drive the Ovis browser. */
export const BROWSER_CALLS = (Object.keys(FAP_CALL_SCHEMAS) as FapCallName[]).filter(name => name.startsWith("ovis_browser_"));
export const browserCall = (value: unknown): value is FapCallName => fapCallName(value) && value.startsWith("ovis_browser_");
export const harnessStopReason = (value: string): string => schema.$defs.TurnResult.properties.stop_reason.enum.includes(value) ? value : "unknown";
export type HarnessVerb = keyof typeof TOOL_SCHEMAS;
export type LegacyVerb = keyof typeof LEGACY_TOOL_SCHEMAS;
export const VIEW_VERBS = ["machines", "harnesses", "ls", "read"] as const;
export const HARNESS_LIMITS = { child_minutes: 60, lead_child_hours: 24, lead_children: 32, calls_per_minute: 30, wait_seconds: 45 } as const;

export interface HarnessToolSetting {
  readonly level: "off" | "view" | "start";
  readonly depth: 1 | 2 | 3;
  readonly harnesses: readonly string[];
  /**
   * Lead agents (FAP design 11): an agent a person started on this PC may open children that edit and run commands, run
   * for hours, take its own variables and their own workspace, report back to it and stay its own across its restart.
   * Off unless the person turns it on; absent means off.
   */
  readonly lead?: boolean;
}
/** Harness kinds with an ACP launch: the description files with an `acp` wire (shared/agents, resolveHarness). */
export const ACP_LAUNCH_HARNESSES: readonly string[] = AGENT_DESCRIPTIONS.filter(d => acpWire(d.id) !== null).map(d => d.id);
/**
 * Harness kinds an agent may open as their real TUI: the description files with a `terminal` wire whose ordinary mode
 * the launch pins, a hook tells, or which has none (FAP open decision 4). A wire with neither is a person's TUI only.
 */
export const TERMINAL_HARNESSES: readonly string[] = AGENT_DESCRIPTIONS.map(d => d.id).filter(id => { const wire = terminalWire(id); return wire !== null && modeHeld(wire); });
const nativeHarnesses = AGENT_DESCRIPTIONS.filter(d => d.wires.some(w => w.wire === "fap")).map(d => d.id);
/** All first-class kinds a person can grant. User-installed native specs are resolved locally by the hub. */
export const CALLABLE_HARNESSES: readonly string[] = [...new Set([...ACP_LAUNCH_HARNESSES, ...TERMINAL_HARNESSES, ...nativeHarnesses])];
/**
 * The ones whose first wire has no permission modes and runs every action without asking: never callable by default,
 * only once a person grants them in Settings.
 */
export const UNASKED_HARNESSES: readonly string[] = CALLABLE_HARNESSES.filter(id => (acpWire(id)?.modes.none ?? terminalWire(id)?.mode.none) === true);
export const HARNESS_TOOL_DEFAULT: HarnessToolSetting = { level: "start", depth: 1, harnesses: CALLABLE_HARNESSES.filter(id => !UNASKED_HARNESSES.includes(id) && !nativeHarnesses.includes(id)) };
export const HARNESS_TOOL_OFF: HarnessToolSetting = { level: "off", depth: 1, harnesses: [] };
export function parseHarnessSetting(stored: unknown): HarnessToolSetting | null {
  if (!isRecord(stored) || !Object.keys(stored).every(k => ["level","depth","harnesses","lead"].includes(k))) return null;
  const { level, depth, harnesses, lead } = stored;
  if (lead !== undefined && typeof lead !== "boolean") return null;
  if (level === "off" && depth === undefined && harnesses === undefined) return HARNESS_TOOL_OFF;
  if (!(level === "view" || level === "start" || level === "off") || !(depth === 1 || depth === 2 || depth === 3)
    || !Array.isArray(harnesses) || !harnesses.every((id): id is string => typeof id === "string" && /^[a-z][a-z0-9-]*$/.test(id))) return null;
  return { level, depth, harnesses: [...new Set(harnesses)], ...(lead === true && { lead }) };
}
export function harnessToolSetting(stored: unknown): HarnessToolSetting {
  return stored === undefined ? HARNESS_TOOL_DEFAULT : parseHarnessSetting(stored) ?? HARNESS_TOOL_OFF;
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export const harnessVerb = (value: unknown): value is HarnessVerb => typeof value === "string" && Object.hasOwn(TOOL_SCHEMAS, value);
export const legacyVerb = (value: unknown): value is LegacyVerb => typeof value === "string" && Object.hasOwn(LEGACY_TOOL_SCHEMAS, value);
export const isView = (verb: string) => VIEW_VERBS.some(v => v === verb);
export const answer = <K extends string, B extends object>(kind: K, body: B) => ({ contract: FAP_CONTRACT, kind, ...body });
/** `reason` is the FAP spec's `details.reason` for a refusal the face tells apart (`no_turn`, `driver_changed`). */
export const refuse = (code: string, message: string, reason?: string) => answer("refusal", { error: { code, message, ...(reason && { reason }) } });
