import type { MyPc } from "../account/myPcs.ts";
import type { ProbeTarget } from "./pcStatus.ts";

export interface PcOpenHere {
  readonly keyed: boolean;
}

/**
 * `off`: the account has not heard from it lately (myPcs `offline`), so it is off until a check answers. `lastSeenAt`: a
 * joined PC's last check-in, null before its first, so its link row says what the account's own row says (accountRowFacts).
 */
export type AccountTarget = ProbeTarget & { readonly off?: true; readonly lastSeenAt?: string | null };
export type PcOpenReason = "no_key" | "not_trusted";
export type PcOpenability = { readonly open: true; readonly target: AccountTarget } | { readonly open: false; readonly reason: PcOpenReason };

/** Keep the launch hint used by older directories: an update observation took precedence over a stale heartbeat. */
export function accountLaunchOff(pc: Pick<MyPc, "offline" | "outdated">): boolean {
  return pc.offline && !pc.outdated;
}

/** The registered key can try a verified account route. Only the PC decides whether to admit it. */
export function pcOpenability(pc: MyPc, here: PcOpenHere): PcOpenability {
  if (!here.keyed) return { open: false, reason: "no_key" };
  // myPcs keeps a route only when its key is the one the PC's id names.
  const route = pc.accountOpen === true ? pc.join ?? pc.accountRoute : undefined;
  if (route === undefined) return { open: false, reason: "not_trusted" };
  return { open: true, target: { server_id: pc.server_id, server_public_key: route.server_public_key, relay: route.relay, name: pc.name, ...(accountLaunchOff(pc) ? { off: true as const } : {}),
    ...(pc.joined === true ? { lastSeenAt: pc.last_seen_at } : {}) } };
}
