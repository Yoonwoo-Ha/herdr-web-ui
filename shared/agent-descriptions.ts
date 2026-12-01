import type { AcpWire, AgentDescription, PersonOnly, TerminalWire } from "./harness-contract.generated.ts";
import agy from "./agents/agy.json";
import claude from "./agents/claude.json";
import codex from "./agents/codex.json";
import copilot from "./agents/copilot.json";
import gemini from "./agents/gemini.json";
import gjc from "./agents/gjc.json";
import kimi from "./agents/kimi.json";
import kiro from "./agents/kiro.json";
import omo from "./agents/omo.json";
import omp from "./agents/omp.json";
import opencode from "./agents/opencode.json";
import pi from "./agents/pi.json";
import primeAgent from "./agents/prime-agent.json";
import qwen from "./agents/qwen.json";

/**
 * How each first-class agent is driven (FAP design 1.10): one file per agent in shared/agents, keyed by its catalog id,
 * its wires in the order they are tried. What could work; what does work on a PC is that intersected with proof there
 * (server/agent-tools/harnesses.ts). The files are checked against `$defs.AgentDescription` by agent-descriptions.test.ts.
 */
export const AGENT_DESCRIPTIONS: readonly AgentDescription[] = [claude, codex, copilot, opencode, agy, gjc, gemini, kiro, kimi, qwen, primeAgent, omo, omp, pi] as AgentDescription[];

const byId = new Map(AGENT_DESCRIPTIONS.map(description => [description.id, description]));
export const acpWire = (id: string): AcpWire | null => (byId.get(id)?.wires.find(wire => wire.wire === "acp") as AcpWire | undefined) ?? null;
/** Whether a terminal wire holds its ordinary mode: pinned by its launch, told by its hook, or the agent has none (FAP open decision 4). */
export const modeHeld = (wire: TerminalWire): boolean => wire.mode.pinned !== undefined || wire.mode.told_by !== undefined || wire.mode.none === true;
/** Why only a person may prompt this agent (its file's `person_only`), or null where an agent may drive it too. */
export const personOnly = (id: string): PersonOnly | null => byId.get(id)?.person_only ?? null;
export const terminalWire = (id: string): TerminalWire | null => (byId.get(id)?.wires.find(wire => wire.wire === "terminal") as TerminalWire | undefined) ?? null;

