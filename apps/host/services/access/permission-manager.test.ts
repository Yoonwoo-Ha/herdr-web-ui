import { expect, it } from "bun:test";
import { hostTarget } from "../machines/machine-routing.ts";
import { PermissionManager } from "./permission-manager.ts";
import type { Access } from "./access.ts";

const source = { loopback: true, forwarded: false, portalRecheckMs: 300, untilRefused: undefined };
const device = { id: "d1", label: "Phone", role: "watch" as const };
const watch: Access = { level: "full", role: "watch", via: "device", device };

function refusal(access: Access, pathname: string, method = "GET", extras: { provisional?: boolean; vouchedPeer?: boolean } = {}) {
  const permissions = new PermissionManager(access, source);
  const target = hostTarget(new URL(pathname, "http://localhost"));
  return permissions.refusal(pathname, method, target, {
    bridgeAuthorized: false, funnel: false, provisional: false, vouchedPeer: false, ...extras,
  })?.code;
}

it("applies the same watch policy to this host, its local alias and a different PC", () => {
  for (const prefix of ["/api/", "/api/machines/local/", "/api/machines/desk/"]) {
    for (const path of ["fs/file", "workspace/git/log", "workspace/pr/log", "sessions/history", "worktree/list", "pane/docs", "agents/models"]) {
      expect([prefix + path, refusal(watch, prefix + path)]).toEqual([prefix + path, "read_only"]);
    }
    expect(refusal(watch, prefix + "pane/input", "POST")).toBe("read_only");
    expect(refusal(watch, prefix + "tab/create", "POST")).toBe("read_only");
    expect(refusal(watch, prefix + "pane/split", "POST")).toBe("read_only");
    expect(refusal(watch, prefix + "pane/prompt/answer", "POST")).toBe("read_only");
    expect(refusal(watch, prefix + "session")).toBeUndefined();
    expect(refusal(watch, prefix + "pane/read")).toBeUndefined();
  }
});

it("keeps narrow watch exceptions tied to their own verb, principal and route", () => {
  const relay: Access = { ...watch, via: "relay" };
  expect(refusal(relay, "/api/usage/peer", "POST")).toBe("read_only");
  expect(refusal(relay, "/api/usage/peer", "POST", { vouchedPeer: true })).toBeUndefined();
  expect(refusal(relay, "/api/machines/desk/usage/peer", "POST", { vouchedPeer: true })).toBe("read_only");
  expect(refusal(relay, "/api/account/link", "POST", { provisional: true })).toBeUndefined();
  expect(refusal(relay, "/api/account/link", "PUT", { provisional: true })).toBe("read_only");
  expect(refusal(watch, "/api/push/subscribe", "POST")).toBeUndefined();
  expect(refusal(watch, "/api/push/test", "POST")).toBe("read_only");
});

it("uses the same device, gate and tailnet lifetimes for terminal and stream admission", () => {
  const stops: string[] = [];
  const ends = new Map<string, () => void>();
  const listen = (id: string, close: () => void) => {
    ends.set(id, close);
    return () => { ends.delete(id); stops.push(id); };
  };
  const devices = {
    onRevoke: listen,
    endWithGate: (close: () => void) => listen("gate", close),
  };
  const untilRefused = (close: () => void) => listen("node", close);
  const paired = new PermissionManager(watch, { ...source, untilRefused });
  expect(paired.terminalGrant(false)).toEqual({ deviceId: "d1", readOnly: true, untilLock: untilRefused });
  expect(paired.alertOwner).toBe("d1");
  expect(paired.receiptPrincipal()).toBe(JSON.stringify(["device", "d1"]));
  let closed = 0;
  const stop = paired.streamLifetime(devices)!(() => { closed++; });
  ends.get("d1")!();
  ends.get("node")!();
  expect(closed).toBe(2);
  stop();
  expect(stops).toEqual(["node", "d1"]);
  const open = new PermissionManager({ level: "full", via: "open", role: "drive" }, source);
  expect(open.terminalGrant(false).open).toBe(true);
  expect(open.terminalGrant(true).open).toBeUndefined();
  expect(open.alertOwner).toBeUndefined();
  const unsubscribe = open.streamLifetime(devices)!(() => { closed++; });
  ends.get("gate")!();
  unsubscribe();
  expect(ends.size).toBe(0);
  expect(closed).toBe(3);
});

it("separates a driving visitor, a remote owner and this PC's own window", () => {
  const portal: Access = { level: "full", via: "portal", role: "drive" };
  const token: Access = { level: "full", via: "token", role: "drive" };
  expect(new PermissionManager(portal, source).terminalGrant(false).recheckMs).toBe(300);
  expect(refusal(portal, "/api/devices/pair", "POST")).toBe("owner_only");
  expect(refusal(portal, "/api/machines/desk/fs/text")).toBe("drive_only");
  expect(refusal(portal, "/api/pane/input", "POST")).toBeUndefined();
  const remote = new PermissionManager(token, { ...source, forwarded: true });
  expect([remote.owner, remote.ownWindow]).toEqual([true, false]);
  expect(new PermissionManager(token, source).ownWindow).toBe(true);
});
