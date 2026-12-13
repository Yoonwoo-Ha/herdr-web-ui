import { expect, it } from "bun:test";
import { machineVisibility } from "./machine-events.ts";
import { forwardKind, hostTarget, machineRoute, nonCanonicalPath } from "./machine-routing.ts";

const target = (path: string) => hostTarget(new URL(path, "http://localhost"));

it("selects local aliases and socket destinations independently of unrelated query parameters", () => {
  expect(target("/api/session?machine_id=desk")).toEqual({ kind: "host" });
  expect(target("/ws?machine_id=desk")).toEqual({ kind: "socket", id: "desk" });
  for (const path of ["/ws", "/ws?machine_id=", "/ws?machine_id=local"]) {
    expect(target(path)).toEqual({ kind: "socket", id: null });
  }
  expect(target("/api/machines/local/session?machine_id=desk")).toMatchObject({ localAlias: true, localPath: "/api/session" });
  expect(target("/api/machines/local/unknown")).toMatchObject({ localAlias: true, localPath: null });
  expect(target("/api/machines/desk/session?machine_id=local")).toMatchObject({ id: "desk", path: "session", localAlias: false });
  expect(target("/api/machines/lo%63al/session")).toMatchObject({ id: "lo%63al", localAlias: false });
  for (const path of ["desk//session", "desk/session/", "desk%2Fsession", "desk%5csession"]) {
    expect(nonCanonicalPath("/api/machines/" + path)).toBe(true);
  }
});

it("forwards only registered operations and keeps the timeout of each hop", () => {
  const manager = { ownWindowDrives: (id: string) => id === "window" };
  const forward = (path: string, method = "GET", account = false, ownWindow = false) =>
    forwardKind(machineRoute("/api/machines/" + path), method, manager, account, ownWindow);
  expect(forward("desk/session")).toBe("api");
  expect(forward("desk/unknown")).toBeNull();
  expect(forward("desk/account/records", "POST")).toBeNull();
  expect(forward("desk/account/records", "POST", true)).toBe("account-records");
  expect(forward("desk/machines/relay/account/pair", "POST")).toBe("account-pc");
  expect(forward("window/pc-links")).toBeNull();
  expect(forward("desk/pc-links", "GET", false, true)).toBeNull();
  expect(forward("window/pc-links", "GET", false, true)).toBe("window-links");
  for (const [path, timeoutSeconds] of [
    ["events", 0], ["relay/account/signs", 0], ["desk/session", 80], ["desk/sessions/resume", 180],
    ["relay/account/pair", 180], ["desk/machines/relay/account/pair", 210], ["desk/runtime/move/install", 210],
  ] as const) {
    expect(machineRoute("/api/machines/" + path).timeoutSeconds).toBe(timeoutSeconds);
  }
});

it("checks window-only machines again as a device's roster changes", () => {
  const open = new Set<string>();
  const registry = { ownWindowDrives: (id: string) => open.has(id) };
  const device = machineVisibility(registry, false);
  const ownerWindow = machineVisibility(registry, true);
  expect(device.hidden?.("desk")).toBe(false);
  open.add("desk");
  expect(device.hidden?.("desk")).toBe(true);
  expect(ownerWindow.hidden).toBeUndefined();
  open.delete("desk");
  expect(device.hidden?.("desk")).toBe(false);
});
