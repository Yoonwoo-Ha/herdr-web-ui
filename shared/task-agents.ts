/** Agents whose task menu is backed by AgentTaskStatus, not a native OmO,
 * Claude or OpenCode tracker. Only the original three hold the parent turn. */
export type ListOnlyAgent = "kimi" | "muse";
export type TaskAgent = "agy" | "grok" | "pi" | ListOnlyAgent;
export const listOnlyAgent = (agent: unknown): agent is ListOnlyAgent => agent === "kimi" || agent === "muse";
export const holdsTaskTurn = (agent: unknown): agent is Exclude<TaskAgent, ListOnlyAgent> => agent === "agy" || agent === "grok" || agent === "pi";
export const isTaskAgent = (agent: unknown): agent is TaskAgent => holdsTaskTurn(agent) || listOnlyAgent(agent);
