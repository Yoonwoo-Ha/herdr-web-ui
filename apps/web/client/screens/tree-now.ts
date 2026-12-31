import type { Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { saved } from "../settings.ts";
import { keyOf, type Place } from "./rows.tsx";

/** Whether the agents stand under their workspaces on this device: beside the list of all of them, or alone. */
export const treeNow = (): "beside" | "alone" | null => saved("ovis:sidebar-agent-tree") !== true ? null : saved("ovis:sidebar-hide-agents-list") === true ? "alone" : "beside";
export const agentKey = (place: Place): string => `agent:${keyOf(place)}`;
export const workspaceKey = (pc: PcView, { id }: Workspace): string => `workspace:${pc.address}|${id}`;
