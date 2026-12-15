import { HerdrError } from "../../herdr/client.ts";
import type { CommandDataRoute, DataSent } from "../common/command-driver.ts";
import { omoControlCall } from "./omo-control.ts";

// herdr names an OmO pane pi. A plain pi has no control socket and falls back to typing.
export function omoCommand(name: string, text: string): CommandDataRoute | null {
  const level = /^\/efforts +(\S+) *$/u.exec(text)?.[1];
  return name === "efforts" && level !== undefined ? { agent: "omo", kind: "effort", level } : null;
}

/**
 * `/efforts <level>`: a level the model offers, never `off` (that is `/reasoning off`'s), through `set_thinking_level`
 * on the pane's control socket, for this session only (`scope: "turn"`). Without a scope the socket would also make it
 * the default of every later session, which the typed command never does; the typed one also remembers it as the
 * model's own level, which this does not (interactive-mode.js applyThinkingLevel at senpi 2026.11.19-5). Anything OmO
 * would refuse is typed, so it says why.
 */
export async function sendOmoCommand({ mayWrite, omoSocket, confirm }: { mayWrite: () => boolean; omoSocket: () => Promise<string | null>; confirm?: (() => Promise<boolean>) | undefined }, route: CommandDataRoute): Promise<DataSent | null> {
  if (route.agent !== "omo") return null;
  const { level } = route;
  if (level === "off") return null;
  const socket = await omoSocket();
  if (socket === null) return null;
  // last before the write: the levels the model offers now (OmO clamps an unoffered level rather than refusing it)
  const offered = await omoControlCall(socket, { type: "get_available_thinking_levels" });
  const levels = typeof offered === "object" && typeof offered["data"] === "object" && offered["data"] !== null ? (offered["data"] as { levels?: unknown }).levels : undefined;
  if (!Array.isArray(levels)) return null;
  // OmO's /efforts refuses a model without reasoning or with one level besides off (thinking-levels.js
  // classifyReasoningCapability): those are typed, so OmO says why
  const graded = levels.filter((offered) => offered !== "off");
  if (!graded.includes(level) || (levels.includes("off") && graded.length < 2)) return null;
  if (confirm && !await confirm()) return null;
  const at = Date.now();
  const answer = await omoControlCall(socket, { type: "set_thinking_level", level, scope: "turn" }, mayWrite, undefined, confirm);
  if (answer === "unsent") return null;
  if (answer === "unknown" || typeof answer["success"] !== "boolean") throw new HerdrError("timeout", "OmO did not answer the effort sent to its terminal; check the terminal before sending it again");
  return answer["success"] ? { at, ran: true } : null;
}
