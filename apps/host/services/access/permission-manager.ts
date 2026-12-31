import { ownerAccess, type Access } from "./access.ts";
import { nextPath } from "./auth.ts";
import type { DeviceStore } from "./devices.ts";
import type { HostTarget } from "../machines/machine-routing.ts";
import { textEditAllowed } from "../files/file-edit.ts";
import { DRIVE_STARTS, routesWhere } from "./route-table.ts";

export const ACCOUNT_OWNER_ONLY = "Manage the account from this PC itself, or from a paired device.";

const DIRECT_PC_ACTIONS = new Map([
  ["/api/machines/address", "Add a PC by its address on this PC itself, or from a device paired with it directly."],
  ["/api/machines/ssh", "Add a PC over SSH on this PC itself, or from a device paired with it directly."],
  ["/api/machines/ssh-candidates", "See the PCs this PC knows on this PC itself, or from a device paired with it directly."],
]);

export const mutatingMethod = (method: string): boolean => !["GET", "HEAD", "OPTIONS"].includes(method);

// History includes first prompts. Command rows, document paths, worktrees and plugin logs expose repository data. Which
// reads need a driving device is each route's row (route-table.ts), and anything but a known word there refuses.
// The PC proxy checks these again when borrowing the other PC's credential.
const REFUSED_AT_ADMISSION = routesWhere((row) => row.watcher !== "passes" && row.watcher !== "refused-at-hub");
const REFUSED_AT_HUB = routesWhere((row) => row.watcher !== "passes" && row.watcher !== "refused-at-admission");

export const proxyReadNeedsDrive = (path: string): boolean => REFUSED_AT_HUB.test(path);

const readNeedsDrive = (path: string): boolean => REFUSED_AT_ADMISSION.test(path) || DRIVE_STARTS.test(path);

/**
 * What a watching device reads of the new Ovis (next/): what is open, what is said and goes on there, what is left of the accounts, what the PC has to do, what one ought to know, and its own alerts. The files, and whatever comes next, need a driving one.
 * What is open on another PC it hears with the list of this one, which leaves out what is not for a watcher (packages/api): that PC itself would tell all of it, as to this one, which drives it.
 */
const NEXT_WATCHED = /^(?:\/v1\/events$|(?:\/pc\/[^/]+)?\/v1\/(?:(?:look|limits|load|notices|alerts|here|counts)$|panes\/[^/]+\/(?:chat(?:\/|$)|(?:terminal|browser|writing|work)$)))/;

export interface PermissionRefusal {
  route: "watch-refusal" | "drive-refusal" | "owner-refusal" | "open-refusal";
  code: "read_only" | "drive_only" | "owner_only";
  message: string;
}

type EndSubscription = (close: () => void) => () => void;

/** Fields the core needs to recheck the grant when a socket opens and while it stays open. */
export interface SocketGrant {
  deviceId: string | undefined;
  readOnly: boolean;
  /** An open LAN socket ends when the first device is paired or the relay turns on. */
  open?: boolean;
  /** A grant subject to later refusal ends when that refusal fires. */
  untilLock?: EndSubscription;
}

interface GrantSource {
  loopback: boolean;
  forwarded: boolean;
  untilRefused: EndSubscription | undefined;
}

/** One request identity, shared by the HTTP handlers, event streams and socket upgrade. */
export class PermissionManager {
  readonly ownWindow: boolean;
  readonly owner: boolean;
  readonly readOnly: boolean;
  readonly open: boolean;
  readonly deviceId: string | undefined;
  readonly loginOwner: string | null;
  readonly alertOwner: string | null | undefined;

  constructor(readonly access: Access, private readonly source: GrantSource) {
    const { loopback, forwarded } = source;
    this.ownWindow = access.level === "full" && (access.via === "local" || (access.via === "token" && loopback && !forwarded));
    this.owner = ownerAccess(access);
    this.readOnly = access.level === "full" && access.role === "watch";
    this.open = access.level === "full" && access.via === "open";
    this.deviceId = access.level === "full" ? access.device?.id : undefined;
    this.loginOwner = access.level === "full" ? (access.device ? `device:${access.device.id}` : `${access.via}:${access.login ?? ""}`) : null;
    // A paired device owns its own alerts. An open LAN subscription expires with the gate.
    this.alertOwner = this.deviceId ?? (this.open ? undefined : null);
  }

  /** Browser receipt IDs on another PC are scoped to the identity this server verified. */
  receiptPrincipal(): string | undefined {
    const { access, deviceId } = this;
    if (access.level === "none") return undefined;
    if (deviceId !== undefined) return JSON.stringify(["device", deviceId]);
    if (access.login !== undefined) return JSON.stringify(["tailscale", access.login.toLowerCase()]);
    return undefined;
  }

  /** A socket's authority is rechecked by the core on admission, after the upgrade. */
  terminalGrant(): SocketGrant {
    const { untilRefused } = this.source;
    return {
      deviceId: this.deviceId, readOnly: this.readOnly,
      ...(untilRefused ? { untilLock: untilRefused } : {}),
      ...(this.open ? { open: true } : {}),
    };
  }

  /** A stream ends with its grant, and independently when a tailnet node is blocked. */
  streamLifetime(devices: Pick<DeviceStore, "onRevoke" | "endWithGate">): EndSubscription | undefined {
    const { deviceId } = this;
    const { untilRefused } = this.source;
    let endsWith: EndSubscription | undefined;
    if (deviceId) endsWith = (close) => devices.onRevoke(deviceId, close);
    else if (this.open) endsWith = (close) => devices.endWithGate(close);
    if (!untilRefused) return endsWith;
    return (close) => {
      const stopRefusals = untilRefused(close);
      const stopGrant = endsWith?.(close);
      return () => { stopRefusals(); stopGrant?.(); };
    };
  }

  refusal(pathname: string, method: string, target: HostTarget, facts: { funnel: boolean; provisional: boolean }): PermissionRefusal | null {
    const { access, ownWindow } = this;
    const { funnel } = facts;
    const mutating = mutatingMethod(method);
    const path = target.kind === "machines" ? target.path : pathname.startsWith("/api/") ? pathname.slice(5) : "";
    // the new Ovis of this PC or of another one behind it: a watcher here watches there too
    const next = nextPath(pathname);
    // Watchers may change their own alert preferences and report connection metadata.
    const ownPreferences = pathname === "/api/auth" || pathname === "/api/push/subscribe" || pathname === "/api/push/status" || pathname === "/api/connection-diagnostics" || pathname === "/v1/alerts" || pathname === "/v1/here" || pathname === "/v1/look" || pathname === "/v1/counts";
    const ownLink = facts.provisional && method === "POST" && pathname === "/api/account/link";
    if (this.readOnly && (readNeedsDrive(path) || next !== null && !NEXT_WATCHED.test(pathname) || mutating && !ownPreferences && !ownLink)) {
      return { route: "watch-refusal", code: "read_only", message: "this device can only watch" };
    }
    if ((path === "fs/text" || next === "/v1/files" && mutating) && !textEditAllowed(access)) {
      return { route: "drive-refusal", code: "drive_only", message: "Only a device that drives this PC can edit its files" };
    }
    // the account's members are standing access, like devices: never an open LAN window's
    const postingAccountRecords = method === "POST" && pathname === "/api/account/records";
    if (access.level === "full" && pathname.startsWith("/api/account/") &&
        (postingAccountRecords && access.role === "drive" ? !this.owner : access.via === "open")) {
      return { route: "owner-refusal", code: "owner_only", message: ACCOUNT_OWNER_ONLY };
    }
    // Binding this PC to an account requires the local window, and so does its own proof for its listing, which lists it again after `ovis logout` left the account
    if ((pathname === "/api/account/one-press" || pathname === "/api/account/pc-proof") && !ownWindow) {
      return { route: "owner-refusal", code: "owner_only", message: "Add this PC to your account on this PC itself." };
    }
    if (pathname === "/api/account/move" && (!ownWindow || funnel)) {
      return { route: "owner-refusal", code: "owner_only", message: "Move this PC from its own window." };
    }
    // Only a direct client may use this PC's SSH list or keys, or add a PC by address.
    if (access.level === "full" && (access.via === "open" || access.via === "relay")) {
      const message = DIRECT_PC_ACTIONS.get(pathname);
      if (message) return { route: "owner-refusal", code: "owner_only", message };
    }
    return null;
  }
}
