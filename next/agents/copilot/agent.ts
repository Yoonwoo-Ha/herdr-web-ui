import type { Agent } from "../agent.ts";
import { UNSEEN } from "../pi/records.ts";
import { limits } from "./limits.ts";

export const copilot: Agent = { id: "copilot", name: "GitHub Copilot", shell: UNSEEN, limits };
