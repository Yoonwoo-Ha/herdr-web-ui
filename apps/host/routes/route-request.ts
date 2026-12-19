import type { PermissionManager } from "../services/access/permission-manager.ts";
import type { HostTarget } from "../services/machines/machine-routing.ts";
import type { ObservedIngress } from "../../../packages/protocol/protocol.ts";
import type { DeviceMatch } from "../services/access/devices.ts";
import type { JoinViewer } from "../services/access/join-notices.ts";
import { tailscaleBinary } from "../services/access/tailscale.ts";
import type { AuditActor } from "../services/access/audit-log.ts";
import type { ServerContext } from "./dispatch.ts";

/** A route group's answer when none of its routes is the one asked: the dispatcher asks the next group. */
export const NO_ROUTE: unique symbol = Symbol("no route");
/** A response, undefined for a socket upgraded, or NO_ROUTE. */
export type RouteAnswer = Response | undefined | typeof NO_ROUTE;

/**
 * An admitted request (request-admission.ts), handed to each route group in turn. `pathname` is the one
 * field a group changes: a PC's own route (/api/machines/local/...) is asked again under the path it names.
 */
export interface RouteRequest extends Pick<PermissionManager, "access" | "ownWindow" | "readOnly" | "loginOwner"> {
  readonly request: Request;
  readonly url: URL;
  pathname: string;
  /** the response headers of an upgrade, which the request log also reads */
  readonly headers: Headers;
  readonly ctx: ServerContext;
  readonly relayPeer: DeviceMatch | undefined;
  readonly target: HostTarget;
  readonly permissions: PermissionManager;
  readonly bridgeAuthorized: boolean;
  readonly bridgeUpdatePath: boolean;
  readonly loopback: boolean;
  readonly forwarded: boolean;
  readonly funnel: boolean;
  readonly requestHost: string | null;
  readonly client: string | null;
  readonly pairedDevice: DeviceMatch | null;
  readonly requestIngress: (portalShape: boolean) => ObservedIngress;
  readonly windowCredential: boolean;
  readonly joinViewer: JoinViewer;
  readonly tailscaleControl: boolean;
  readonly authenticated: boolean;
  readonly profileRoster: boolean;
  readonly engineRefusal: string | null | undefined;
  readonly vouchedPeerDevice: DeviceMatch | null;
  /** who the remote action log names for this request; null for the owner at this PC's own screen */
  readonly actor: AuditActor | null;
}

/** Whether the caller may still drive this PC now: its device not revoked nor made watch only, the LAN gate not closed. */
export function stillDrives({ permissions, ctx }: RouteRequest): boolean {
  const grant = permissions.terminalGrant(false);
  if (grant.readOnly) return false;
  if (grant.deviceId !== undefined && !ctx.services.devices.canDrive(grant.deviceId)) return false;
  return !(grant.open === true && ctx.services.devices.gated);
}

/** the tailscale CLI this server reads and, for its own window, runs: the one it was handed (tests), else this PC's */
export const tailscaleCli = (ctx: ServerContext): string | null => ctx.services.tailscaleBinary !== undefined ? ctx.services.tailscaleBinary : tailscaleBinary();
