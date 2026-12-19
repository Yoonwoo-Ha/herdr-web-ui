import { ownerAccess, type Access } from "./access.ts";
import type { DeviceStore } from "./devices.ts";
import type { HostTarget } from "../machines/machine-routing.ts";
import { textEditAllowed } from "../files/file-edit.ts";

export const ACCOUNT_PC_OWNER_ONLY = "Add PCs of your account on this PC itself, or from a device paired with it.";
export const ACCOUNT_OWNER_ONLY = "Manage the account from this PC itself, or from a paired device.";

const DIRECT_PC_ACTIONS = new Map([
  ["/api/machines/tailnet", "Add PCs from your Tailscale on this PC itself, or from a device paired with it directly."],
  ["/api/machines/address", "Add a PC by its address on this PC itself, or from a device paired with it directly."],
  ["/api/machines/ssh-candidates", "See the PCs this PC knows on this PC itself, or from a device paired with it directly."],
]);

export const mutatingMethod = (method: string): boolean => !["GET", "HEAD", "OPTIONS"].includes(method);

// History includes first prompts. Command rows, document paths, worktrees and plugin logs expose repository data.
// The PC proxy checks these again when borrowing the other PC's credential.
const PRIVATE_READS = new Set([
  "native-tasks", "sessions/history", "agent/commands", "pane/commands", "pane/files", "pane/docs",
  "plugin/action", "worktree/list", "worktree/inventory",
]);

export const proxyReadNeedsDrive = (path: string): boolean => path === "account/status" || PRIVATE_READS.has(path);

function readNeedsDrive(path: string): boolean {
  return PRIVATE_READS.has(path) || path === "agents/models" || path.startsWith("fs/") || path === "workspace/directories"
    || /^workspace\/(?:diff|git|github)\//.test(path) || /^workspace\/pr(?:\/|$)/.test(path);
}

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
  /** A Portal visitor reconnects through sign-in after this many milliseconds. */
  recheckMs?: number;
  /** A grant subject to later refusal ends when that refusal fires. */
  untilLock?: EndSubscription;
}

interface GrantSource {
  loopback: boolean;
  forwarded: boolean;
  portalRecheckMs: number | undefined;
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
  private readonly recheckMs: number | undefined;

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
    this.recheckMs = access.level === "full" && access.via === "portal" ? source.portalRecheckMs : undefined;
  }

  /** Browser receipt IDs on another PC are scoped to the identity this server verified. */
  receiptPrincipal(): string | undefined {
    const { access, deviceId } = this;
    if (access.level === "none") return undefined;
    if (deviceId !== undefined) return JSON.stringify(["device", deviceId]);
    if (access.portal) return JSON.stringify(["portal", access.portal.method, access.portal.user]);
    if (access.login !== undefined) return JSON.stringify(["tailscale", access.login.toLowerCase()]);
    return undefined;
  }

  /** A socket's authority is rechecked by the core on admission, after the upgrade. */
  socketGrant(readOnly: boolean): SocketGrant {
    const { untilRefused } = this.source;
    return { deviceId: this.deviceId, readOnly, ...(untilRefused ? { untilLock: untilRefused } : {}) };
  }

  terminalGrant(bridge: boolean): SocketGrant {
    return {
      ...this.socketGrant(this.readOnly),
      ...(this.open && !bridge ? { open: true } : {}),
      ...(this.recheckMs === undefined ? {} : { recheckMs: this.recheckMs }),
    };
  }

  /** A stream ends with its grant, and independently when a tailnet node is blocked. */
  streamLifetime(devices: Pick<DeviceStore, "onRevoke" | "endWithGate">): EndSubscription | undefined {
    const { deviceId, recheckMs } = this;
    const { untilRefused } = this.source;
    let endsWith: EndSubscription | undefined;
    if (deviceId) endsWith = (close) => devices.onRevoke(deviceId, close);
    else if (this.open) endsWith = (close) => devices.endWithGate(close);
    else if (recheckMs !== undefined) endsWith = (close) => {
      const timer = setTimeout(close, recheckMs);
      return () => clearTimeout(timer);
    };
    if (!untilRefused) return endsWith;
    return (close) => {
      const stopRefusals = untilRefused(close);
      const stopGrant = endsWith?.(close);
      return () => { stopRefusals(); stopGrant?.(); };
    };
  }

  refusal(pathname: string, method: string, target: HostTarget, facts: {
    bridgeAuthorized: boolean; funnel: boolean; provisional: boolean; vouchedPeer: boolean;
  }): PermissionRefusal | null {
    const { access, ownWindow } = this;
    const { funnel, bridgeAuthorized } = facts;
    const mutating = mutatingMethod(method);
    const path = target.kind === "machines" ? target.path : pathname.startsWith("/api/") ? pathname.slice(5) : "";
    // Watchers may change their own alert preferences and report connection metadata.
    const ownPreferences = pathname === "/api/auth" || pathname === "/api/push/subscribe" || pathname === "/api/push/status" || pathname === "/api/connection-diagnostics";
    const ownLink = facts.provisional && method === "POST" && pathname === "/api/account/link";
    const peerUsageSync = facts.vouchedPeer && method === "POST" && pathname === "/api/usage/peer";
    if (this.readOnly && (readNeedsDrive(path) || pathname === "/api/relay/pairings" || mutating && !ownPreferences && !ownLink && !peerUsageSync)) {
      return { route: "watch-refusal", code: "read_only", message: "this device can only watch" };
    }
    if (path === "fs/text" && !textEditAllowed(access, bridgeAuthorized, target.kind === "machines")) {
      return { route: "drive-refusal", code: "drive_only", message: "Only a device that drives this PC can edit its files" };
    }
    // Portal visitors use the same watch checks above as paired watch devices. Even a Portal
    // identity explicitly given drive in local state cannot use these controls to leave access
    // behind: device changes (including redeeming a pairing code), relay controls (a relay offer
    // carries a pairing code), push subscriptions and their status, and Portal controls require
    // the owner's app credential.
    const standingAccess = mutating && (
      pathname.startsWith("/api/portal/")
      || pathname.startsWith("/api/devices/")
      || pathname === "/api/relay" || pathname.startsWith("/api/relay/")
      || pathname.startsWith("/api/account/")
      || (method === "POST" && (pathname === "/api/push/subscribe" || pathname === "/api/push/status"))
      // a destination keeps getting alerts after the visitor who set it lost access, as a push subscription would
      || pathname === "/api/alerts/webhook" || pathname === "/api/alerts/webhook/test"
    );
    // the account's members are standing access, like devices: never a Portal visitor's or an open LAN window's
    const postingAccountRecords = method === "POST" && pathname === "/api/account/records";
    if (access.level === "full" && pathname.startsWith("/api/account/") &&
        (postingAccountRecords && access.role === "drive" ? !this.owner : access.via === "open" || access.via === "portal")) {
      return { route: "owner-refusal", code: "owner_only", message: ACCOUNT_OWNER_ONLY };
    }
    // Binding this PC to an account and vouching for another PC over SSH require the local window.
    if (pathname === "/api/account/ssh-add" && !ownWindow) {
      return { route: "owner-refusal", code: "owner_only", message: "Add another PC to your account from this PC itself." };
    }
    // so does this PC's own proof for its listing, which lists it again after `ovis logout` left the account
    if ((pathname === "/api/account/one-press" || pathname === "/api/account/pc-proof") && !ownWindow) {
      return { route: "owner-refusal", code: "owner_only", message: "Add this PC to your account on this PC itself." };
    }
    if (pathname === "/api/account/move" && (!ownWindow || funnel)) {
      return { route: "owner-refusal", code: "owner_only", message: "Move this PC from its own window." };
    }
    // the list of waiting pairings shows their digits, so it goes only where the approval may come from
    if (access.level === "full" && (access.via === "open" || access.via === "portal") && pathname === "/api/relay/pairings") {
      return { route: "owner-refusal", code: "owner_only", message: "Approve pairings on this PC itself, or from a paired device." };
    }
    if (access.level === "full" && access.via === "open" && method === "POST"
      && (pathname === "/api/relay/link" || pathname === "/api/relay/pairing")) {
      return { route: "open-refusal", code: "owner_only", message: "Pair without a code from this PC itself, or from a paired device: an open LAN window is not told when a phone waits for approval." };
    }
    // Only a direct client may use this PC's SSH and Tailscale lists or add a PC by address.
    // An account PC can also be added by a paired device over the relay.
    if (access.level === "full" && (access.via === "open" || access.via === "portal" || access.via === "relay")) {
      const message = DIRECT_PC_ACTIONS.get(pathname);
      if (message) return { route: "owner-refusal", code: "owner_only", message };
    }
    if (pathname.startsWith("/api/machines/relay/account/") && access.level === "full" && (access.via === "open" || access.via === "portal")) {
      return { route: "owner-refusal", code: "owner_only", message: ACCOUNT_PC_OWNER_ONLY };
    }
    if (access.level === "full" && access.via === "portal" && standingAccess) {
      return { route: "owner-refusal", code: "owner_only", message: "A visitor signed in through Portal cannot pair devices, subscribe to alerts or control Portal or the relay here. Use the access token or a paired device." };
    }
    return null;
  }
}
