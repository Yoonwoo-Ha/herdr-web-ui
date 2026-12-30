import { recall, remember } from "./remember.ts";

/** The agent that was started last on this device, by its id, here or in today's Ovis; "" for a plain terminal. */
const AGENT = "ovis:new-session-agent";
/** Where these screens kept it when they had a name of their own for it. */
const AGENT_BEFORE = "ovis:next-agent";
export const lastAgent = (): string => recall(AGENT) ?? recall(AGENT_BEFORE) ?? "";
export const keepAgent = (agent: string): void => { remember(AGENT, agent); };
