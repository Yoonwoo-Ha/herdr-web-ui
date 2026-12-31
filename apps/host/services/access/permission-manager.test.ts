import { expect, it } from "bun:test";
import { hostTarget } from "../machines/machine-routing.ts";
import { PermissionManager } from "./permission-manager.ts";
import type { Access } from "./access.ts";

const source = { loopback: true, forwarded: false, untilRefused: undefined };
const device = { id: "d1", label: "Phone", role: "watch" as const };
const watch: Access = { level: "full", role: "watch", via: "device", device };

function refusal(access: Access, pathname: string, method = "GET", extras: { provisional?: boolean } = {}) {
  const permissions = new PermissionManager(access, source);
  const target = hostTarget(new URL(pathname, "http://localhost"));
  return permissions.refusal(pathname, method, target, {
    funnel: false, provisional: false, ...extras,
  })?.code;
}

it("applies the same watch policy to this host, its local alias and a different PC", () => {
  for (const prefix of ["/api/", "/api/machines/local/", "/api/machines/desk/"]) {
    for (const path of ["fs/file", "workspace/diff/file", "workspace/pr", "workspace/pr/log", "workspace/prs", "sessions/history", "worktree/list", "pane/docs", "agents/models"]) {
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

it("shows a watching device the new Ovis's list and chats, and nothing else of the PC", () => {
  for (const path of ["events", "limits", "load", "panes/p/chat", "panes/p/chat/e1", "panes/p/work", "panes/p/terminal", "panes/p/browser"]) expect([path, refusal(watch, `/v1/${path}`)]).toEqual([path, undefined]);
  for (const path of ["files", "pages", "panes/p/commands", "chat", "whatever/comes/next"]) expect([path, refusal(watch, `/v1/${path}`)]).toEqual([path, "read_only"]);
  for (const what of ["answer", "handed"]) expect(refusal(watch, `/v1/panes/p/${what}`, "POST")).toBe("read_only");
  // so it is with another PC behind this one, whose list it hears with the one of this PC: asked by itself that PC tells what is for who drives it
  for (const path of ["limits", "load", "panes/p/chat", "panes/p/terminal"]) expect([path, refusal(watch, `/pc/desk/v1/${path}`)]).toEqual([path, undefined]);
  for (const path of ["events", "files", "panes/p/commands", "pc/desk/v1/events"]) expect([path, refusal(watch, `/pc/desk/v1/${path}`)]).toEqual([path, "read_only"]);
  expect(refusal({ ...watch, role: "drive" }, "/pc/desk/v1/events")).toBeUndefined();
});

it("lets a window nobody signed in to read files of the new Ovis and not write them", () => {
  const open: Access = { level: "full", role: "drive", via: "open" };
  expect([refusal(open, "/v1/files"), refusal(open, "/v1/files", "PUT")]).toEqual([undefined, "drive_only"]);
});

it("keeps narrow watch exceptions tied to their own verb, principal and route", () => {
  const relay: Access = { ...watch, via: "relay" };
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
  expect(paired.terminalGrant()).toEqual({ deviceId: "d1", readOnly: true, untilLock: untilRefused });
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
  expect(open.terminalGrant().open).toBe(true);
  expect(open.alertOwner).toBeUndefined();
  const unsubscribe = open.streamLifetime(devices)!(() => { closed++; });
  ends.get("gate")!();
  unsubscribe();
  expect(ends.size).toBe(0);
  expect(closed).toBe(3);
});

it("separates a remote owner from this PC's own window", () => {
  const token: Access = { level: "full", via: "token", role: "drive" };
  const remote = new PermissionManager(token, { ...source, forwarded: true });
  expect([remote.owner, remote.ownWindow]).toEqual([true, false]);
  expect(new PermissionManager(token, source).ownWindow).toBe(true);
});

it("adds a PC by its address only for this PC itself or a device paired with it directly", () => {
  const as = (via: "local" | "device" | "token" | "open" | "relay") => refusal({ level: "full", via, role: "drive" }, "/api/machines/address", "POST");
  expect([as("local"), as("device"), as("token")]).toEqual([undefined, undefined, undefined]);
  expect([as("open"), as("relay")]).toEqual(["owner_only", "owner_only"]);
});

it("lets a device that may only watch have alerts of the new Ovis, and type nothing there", () => {
  expect(refusal(watch, "/v1/alerts", "PUT")).toBeUndefined();
  expect(refusal(watch, "/v1/here", "POST")).toBeUndefined();
  // that alerts do not reach it, or that anybody could come in, it is to know as well
  expect(refusal(watch, "/v1/notices", "GET")).toBeUndefined();
  // which chats it shows: nothing is typed, and it sees them anyway
  expect(refusal(watch, "/v1/look", "POST")).toBeUndefined();
  // counted as one that opened Ovis, as in today's
  expect(refusal(watch, "/v1/counts", "POST")).toBeUndefined();
  expect(refusal(watch, "/v1/panes/p/answer", "POST")).toBe("read_only");
});
