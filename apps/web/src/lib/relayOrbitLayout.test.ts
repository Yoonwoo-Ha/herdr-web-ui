import { describe, expect, it } from "bun:test";

import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../../packages/protocol/relay-regions.ts";
import { machineStatusDot } from "../components/machineStatusDot.ts";
import { orbitCounts, orbitInventory } from "./orbitInventory.ts";
import { pcLinksDeviceKey } from "../../../../packages/protocol/pc-links.ts";
import { pcWordText } from "../components/relayPcState.tsx";
import { pcRow } from "./relay/pcRow.ts";
import { pcSession } from "./relay/pcSession.ts";
import { translate } from "./i18n.ts";
import {
  buildOrbitModel,
  drawnRoutes,
  COMPACT_NODE_LIMIT,
  INLINE_ORBIT_NODES,
  isDirectOrbitRoute,
  isSshOrbitRoute,
  layoutOrbit,
  MAX_ORBIT_NODES,
  orbitRelayHub,
  orbitSize,
  PULL_REACH,
  rubberBand,
  stepSpring,
  truncateTailedLabel,
  ZERO_VECTOR,
} from "./relayOrbitLayout.ts";

/** A PC's row from its session alone: what the list says of a PC this page has no check of. */
const sessionRow = (machine: Machine) => pcRow({ session: pcSession(machine) });
const t = (key: string, vars?: Record<string, string | number>) => translate("en", key, vars);

function makeMachine(partial: Partial<Machine> & Pick<Machine, "id" | "name" | "kind">): Machine {
  return {
    enabled: true,
    state: "connected",
    error: null,
    snapshot: null,
    ...partial,
  };
}

function makeDevice(partial: Partial<PairedDevice> & Pick<PairedDevice, "id" | "label">): PairedDevice {
  return {
    role: "drive",
    created_at: "2026-12-01T00:00:00Z",
    last_seen_at: "2026-12-01T00:00:00Z",
    current: false,
    ...partial,
  };
}

const onlineRelay: RelayStatus = {
  phase: "online",
  relay: SEOUL_RELAY,
  app: "https://app.ovis.sh",
  sessions: 2,
  blocked: null,
  error: null,
};

describe("relayOrbitLayout physics", () => {
  it("rubberBand keeps pulls strictly below reach and preserves zero", () => {
    expect(rubberBand(ZERO_VECTOR)).toEqual(ZERO_VECTOR);
    const far = rubberBand({ x: 500, y: 0 }, PULL_REACH);
    expect(far.x).toBeGreaterThan(PULL_REACH * 0.9);
    expect(far.x).toBeLessThan(PULL_REACH);
    expect(far.y).toBe(0);
  });

  it("stepSpring settles back to rest within bounded steps", () => {
    let spring: ReturnType<typeof stepSpring> = { offset: { x: 60, y: -40 }, velocity: ZERO_VECTOR };
    let steps = 0;
    while (spring !== null && steps < 300) {
      spring = stepSpring(spring, 1 / 60);
      steps += 1;
    }
    expect(spring).toBeNull();
    expect(steps).toBeGreaterThan(10);
    expect(steps).toBeLessThan(300);
  });
});

describe("buildOrbitModel", () => {
  const peerId = "b".repeat(32);
  const viewerPc = makeMachine({ id: `shell-pc-${peerId}`, name: "Studio", kind: "relay", route: "relay",
    relay: { server_id: peerId, relay: SEOUL_RELAY }, server_id: peerId });
  const viewerInput = { rowOf: sessionRow, links: [], devices: [], relayStatus: null, watching: false, guest: false, t };

  it("shows a Tailscale viewer even before a sidebar PC opens and without a device pairing", () => {
    const model = buildOrbitModel({ ...viewerInput, machines: [], viaTailscale: true });
    expect(model.nodes).toHaveLength(1);
    expect(model.nodes[0]).toMatchObject({ viewer: true, route: "tailscale", hostRoutes: ["tailscale"] });
    expect(model.ties).toEqual([]);
  });

  it("routes a browser's live sidebar session from this device without a host session or a registered device", () => {
    const model = buildOrbitModel({ ...viewerInput, machines: [viewerPc], latencies: new Map([[viewerPc.id, 37]]) });
    expect(model.nodes.filter(node => node.viewer)).toHaveLength(1);
    expect(model.nodes.find(node => node.viewer)?.label).toBe("This device");
    const peer = model.nodes.find(node => node.kind === "pc")!;
    expect(peer).toMatchObject({ route: "relay", rttMs: 37, status: "ready", subtitle: "Relay · 37 ms", routeLabel: "Seoul relay" });
    expect(drawnRoutes(peer)).toEqual([]);
    expect(model.ties).toMatchObject([{ from: "viewer", to: peer.id, route: "relay" }]);
    expect(model.center).toMatchObject({ connectedCount: 1, deviceCount: 1, totalCount: 2 });
    const tailnet = buildOrbitModel({ ...viewerInput, machines: [viewerPc], viaTailscale: true });
    expect(drawnRoutes(tailnet.nodes.find(node => node.viewer)!)).toEqual(["tailscale"]);
    expect(drawnRoutes(tailnet.nodes.find(node => node.kind === "pc")!)).toEqual([]);
    expect(tailnet.ties).toEqual(model.ties);
  });

  it("uses the signed-in viewer once and preserves a separate SSH registration for the same PC", () => {
    const accountDevices = [{ key: "me", no: 1, label: "iPhone", current: true, lastUse: null, os: null }];
    const links = [{ kind: "account" as const, server_id: peerId, name: "Studio", row: sessionRow(viewerPc) }];
    const model = buildOrbitModel({ ...viewerInput, links, accountDevices, devices: [makeDevice({ id: "local-pair", label: "iPhone", current: true })],
      machines: [makeMachine({ id: "work", kind: "ssh", name: "Alias", server_id: peerId }), { ...viewerPc, route: "direct", direct_via: "tailscale" }] });
    expect(model.center).toMatchObject({ connectedCount: 1, deviceCount: 1, totalCount: 2 });
    expect(model.nodes.filter(node => node.viewer)).toHaveLength(1);
    expect(model.satellites).toEqual([]);
    expect(model.nodes.find(node => node.kind === "pc")).toMatchObject({
      id: `account:${peerId}`, targetId: viewerPc.id, route: "tailscale", hostRoutes: ["ssh"], rttMs: null,
    });
    expect(model.ties).toMatchObject([{ from: "account-device:me", to: `account:${peerId}`, route: "direct" }]);
  });

  it("keeps an open session and its paired viewer on a crowded compact map", () => {
    const busy = Array.from({ length: 10 }, (_, i) => makeMachine({ id: `ssh-${i}`, name: "Desk", kind: "ssh" }));
    const model = buildOrbitModel({ ...viewerInput, devices: [makeDevice({ id: "browser", label: "Chrome", current: true })],
      machines: [...busy, viewerPc] });
    const ids = layoutOrbit(model.nodes, 324, 320, { compact: true }).nodes.map(entry => entry.node.id);
    expect(ids).toContain("device:browser");
    expect(ids).toContain(`machine:${viewerPc.id}`);
    expect(model.ties[0]?.from).toBe("device:browser");
  });

  it("a parked or reconnecting tree never borrows its old path or its last measured latency", () => {
    for (const state of ["disconnected", "reconnecting"] as const) {
      const model = buildOrbitModel({ ...viewerInput, machines: [{ ...viewerPc, state }], latencies: new Map([[viewerPc.id, 37]]) });
      expect(model.ties).toEqual([]);
      expect(model.nodes).toHaveLength(1);
      expect(model.nodes[0]?.rttMs).toBeNull();
      expect(drawnRoutes(model.nodes[0]!)).toEqual([]);
    }
  });

  it("prefers the live RTT and never shows another route's measurement during a handoff", () => {
    const rowOf = (machine: Machine) => pcRow({ session: pcSession(machine), probe: { kind: "answered" as const, route: "relay" as const, relay: SEOUL_RELAY, rttMs: 48 } });
    const draw = (machine: Machine, latencies?: Map<string, number>) =>
      buildOrbitModel({ ...viewerInput, rowOf, machines: [machine], latencies }).nodes.find(node => node.kind === "pc")?.rttMs;
    expect(draw(viewerPc)).toBe(48);
    expect(draw(viewerPc, new Map([[viewerPc.id, 19]]))).toBe(19);
    expect(draw({ ...viewerPc, route: "direct", direct_via: "lan" })).toBeNull();
    expect(draw({ ...viewerPc, relay: { server_id: peerId, relay: "wss://relay.ovis.sh" } })).toBeNull();
  });

  it("keeps account peers and device identities stable while only the host's routes change", () => {
    const links = ["C", "B", "A"].map(server_id => ({ kind: "account" as const, server_id, name: server_id,
      row: pcRow({ probe: { kind: "answered", route: "lan", rttMs: 4 } }) }));
    const accountDevices = [{ key: "viewer", no: 2, label: "Viewer", os: null, lastUse: null, current: true },
      { key: "phone", no: 1, label: "Phone", os: null, lastUse: "2026-12-08", current: false }];
    const draw = (host: string, roster: Machine[], devices: PairedDevice[], connectedDevices: readonly string[] = []) => buildOrbitModel({
      machines: [makeMachine({ id: "local", kind: "local", name: host, server_id: host }), ...roster],
      links, accountDevices, devices, rowOf: sessionRow, relayStatus: null, watching: false, guest: false, t,
      pcLinks: { byPc: new Map(), connectedDevices: new Set(connectedDevices), deviceDays: new Map() },
    });
    const a = draw("A", [makeMachine({ id: "ssh-b", kind: "ssh", name: "Alias", server_id: "B" })],
      [makeDevice({ id: "local-phone", label: "Alias", account_device_key: "phone", through_account: true,
        connection: { route: "relay", rtt_ms: 5, since: "2026-12-09T00:00:00Z" } })]);
    // B reads A's live pc-links answer, which has the phone connected (devices have dots now, lead 2026-12-09)
    const b = draw("B", [], [], [pcLinksDeviceKey("phone")]);
    for (const [model, peer] of [[a, "B"], [b, "A"]] as const) {
      expect(model.nodes.map(n => [n.id, n.state, n.status])).toEqual([
        [`account:${peer}`, "On", "ready"], ["account:C", "On", "ready"],
        ["account-device:phone", "Last used 2026-12-08", "ready"], ["account-device:viewer", "In use now", "ready"],
      ]);
      expect(model.center.connectedCount).toBe(model.nodes.filter(n => n.kind === "pc" && n.status === "ready").length);
    }
    expect(a.nodes.map(n => n.hostRoutes)).toEqual([["ssh"], [], ["relay"], []]);
    expect(b.nodes.map(n => n.hostRoutes)).toEqual([[], [], [], []]);
    expect(a.nodes.map(n => n.targetId)).toEqual(["ssh-b", "C", "local-phone", null]);
  });

  it("keeps same-name registrations separate and draws no route for a reconnect or viewer-opened tree", () => {
    const machine = makeMachine({ id: "ssh", kind: "ssh", name: "Twin", state: "reconnecting" });
    const tree = makeMachine({ id: `shell-pc-${"b".repeat(32)}`, kind: "relay", name: "Phone tree" });
    const model = buildOrbitModel({ machines: [machine, tree], links: [{ kind: "account", server_id: "other", name: "Twin", row: pcRow({}) }],
      accountDevices: [], devices: [], rowOf: sessionRow, relayStatus: null, watching: false, guest: false, t });
    // this PC's own SSH PC is its satellite on an account's map (spec c2), with its word and no line while it reconnects
    expect(model.nodes.map(n => [n.id, n.state, n.hostRoutes])).toEqual([
      [`machine:${tree.id}`, "On", []], ["account:other", "Unknown", []],
    ]);
    expect(model.satellites.map(s => [s.id, s.state, s.lines])).toEqual([[":link:ssh", "Reconnecting…", []]]);
  });

  it("builds nodes for paired devices and remote PCs, the hosted app's trees too, never this PC", () => {
    const machines: Machine[] = [
      makeMachine({ id: "local", name: "home-server", kind: "local" }),
      makeMachine({
        id: "gpu",
        name: "gpu-box",
        kind: "relay",
        route: "relay",
        relay: { server_id: "a".repeat(32), relay: SEOUL_RELAY },
      }),
      makeMachine({
        id: "mbp",
        name: "macbook",
        kind: "relay",
        route: "direct",
        direct_via: "tailscale",
      }),
      // a tree the hosted app opens on its own session (otherPcServer) is a PC the sidebar lists, so the map draws it
      makeMachine({ id: `shell-pc-${"b".repeat(32)}`, name: "elsewhere", kind: "relay" }),
    ];
    const devices: PairedDevice[] = [
      makeDevice({
        id: "d-phone",
        label: "iPhone · Safari",
        via_relay: true,
        current: true,
        connection: { route: "relay", relay: SEOUL_RELAY, rtt_ms: 22, since: "2026-12-06T00:00:00Z" },
      }),
      makeDevice({
        id: "d-off",
        label: "iPad · Safari",
        via_relay: true,
        last_seen_at: "2026-12-01T00:00:00Z",
      }),
    ];

    const model = buildOrbitModel({
      rowOf: sessionRow, links: [],
      machines,
      devices,
      relayStatus: onlineRelay,
      watching: false,
      guest: false,
      t,
      now: Date.parse("2026-12-06T01:00:00Z"),
    });

    expect(model.center.label).toBe("home-server");
    expect(model.center.relayLabel).toBe("Seoul relay");
    expect(model.center.connectedCount).toBe(4);
    expect(model.center.totalCount).toBe(5);
    expect(model.nodes.some((node) => node.id === `machine:shell-pc-${"b".repeat(32)}`)).toBe(true);
    expect(model.nodes.some((node) => node.targetId === "local")).toBe(false);

    const gpu = model.nodes.find((node) => node.targetId === "gpu")!;
    expect(gpu.connected).toBe(true);
    expect(gpu.route).toBe("relay");

    const phone = model.nodes.find((node) => node.targetId === "d-phone")!;
    expect(phone.connected).toBe(true);
    expect(phone.kind).toBe("phone");
    expect(phone.subtitle).toBe("Seoul relay · 22 ms");

    const oldIpad = model.nodes.find((node) => node.targetId === "d-off")!;
    expect(oldIpad.connected).toBe(false);
    expect(oldIpad.offline).toBe(true);
    expect(oldIpad.status).toBe("offline");
    expect(oldIpad.kind).toBe("tablet");
    expect(oldIpad.routeLabel).toContain("Offline · last seen");
  });

  it("keeps a relay's address out of everything the map can draw", () => {
    const own = "wss://relay.example.org:8443";
    const model = buildOrbitModel({
      rowOf: sessionRow, links: [],
      machines: [
        makeMachine({ id: "local", name: "Desk", kind: "local" }),
        makeMachine({ id: "far", name: "far-box", kind: "relay", route: "relay", relay: { server_id: "c".repeat(32), relay: own } }),
      ],
      devices: [makeDevice({ id: "d-own", label: "Pixel", via_relay: true, connection: { route: "relay", relay: own, rtt_ms: 31, since: "2026-12-06T00:00:00Z" } })],
      relayStatus: { ...onlineRelay, relay: own },
      watching: false,
      guest: false,
      t,
    });
    expect(model.nodes).toHaveLength(2);
    expect(JSON.stringify(model)).not.toMatch(/relay\.example\.org|wss:/);
  });

  it("does not count unverified devices or reconnecting PCs as connected, and preserves last-seen state", () => {
    const now = Date.parse("2026-12-06T01:00:00Z");
    const machines: Machine[] = [
      makeMachine({ id: "local", name: "Desk", kind: "local" }),
      makeMachine({ id: "ssh-1", name: "build-box", kind: "ssh", state: "reconnecting" }),
    ];
    const devices: PairedDevice[] = [
      // Month-old browser cookie pairing: no live session.
      makeDevice({ id: "d-browser", label: "Chrome", last_seen_at: "2026-11-01T00:00:00Z" }),
      // Phone whose live route is withheld from a Watch caller.
      makeDevice({ id: "d-phone", label: "iPhone · Safari", via_relay: true, last_seen_at: "2026-12-06T00:30:00Z" }),
    ];

    const watched = buildOrbitModel({
      rowOf: sessionRow, links: [],
      machines,
      devices,
      relayStatus: { ...onlineRelay, relay: GLOBAL_RELAY },
      watching: true,
      guest: false,
      t,
      now,
    });

    expect(watched.center.connectedCount).toBe(0);
    expect(watched.center.totalCount).toBe(3);

    const browser = watched.nodes.find((node) => node.targetId === "d-browser")!;
    expect(browser.connected).toBe(false);
    expect(browser.offline).toBe(false);
    expect(browser.status).toBeNull();
    expect(browser.route).toBe("unknown");
    expect(isDirectOrbitRoute(browser.route)).toBe(false);
    expect(browser.subtitle).toMatch(/^Last seen /);
    expect(browser.routeLabel).toBe(browser.subtitle);

    const phone = watched.nodes.find((node) => node.targetId === "d-phone")!;
    expect(phone.connected).toBe(false);
    expect(phone.offline).toBe(false);
    expect(phone.status).toBeNull();
    expect(phone.route).toBe("unknown");
    expect(phone.subtitle).toBe("Last seen 30 min ago");

    const ssh = watched.nodes.find((node) => node.targetId === "ssh-1")!;
    expect(ssh.connected).toBe(false);
    expect(ssh.offline).toBe(false);
    expect(ssh.status).toBe("checking");
    expect(ssh.route).toBe("unknown");
    expect(ssh.subtitle).toBe("Reconnecting…");
  });

  it("counts the device that asks as connected while keeping its route unknown", () => {
    const now = Date.parse("2026-12-06T01:00:00Z");
    for (const [device, watching] of [
      [makeDevice({ id: "d-cur-browser", label: "Chrome", current: true, last_seen_at: "2026-12-06T00:59:30Z" }), false],
      [makeDevice({ id: "d-cur-watch", label: "iPhone · Safari", current: true, via_relay: true, last_seen_at: "2026-12-06T00:59:30Z" }), true],
    ] as const) {
      const model = buildOrbitModel({ rowOf: sessionRow, links: [], machines: [makeMachine({ id: "local", name: "Desk", kind: "local" })], devices: [device], relayStatus: onlineRelay, watching, guest: false, t, now });
      expect(model.center.connectedCount).toBe(1);
      expect(model.nodes[0]!.connected).toBe(true);
      expect(model.nodes[0]!.status).toBe("ready");
      expect(model.nodes[0]!.route).toBe("unknown");
      expect(isDirectOrbitRoute(model.nodes[0]!.route)).toBe(false);
      expect(model.nodes[0]!.subtitle).toBe("Connected");
    }
  });

  it("gives every PC the dot and the words its row of the list has", () => {
    const pcs: Machine[] = [
      makeMachine({ id: "ok", name: "ok", kind: "ssh" }),
      makeMachine({ id: "core", name: "core", kind: "hc" }),
      makeMachine({ id: "legacy", name: "legacy", kind: "relay", route: "direct" }),
      makeMachine({ id: "starting", name: "starting", kind: "ssh", state: "connecting" }),
      makeMachine({ id: "retry", name: "retry", kind: "ssh", state: "reconnecting" }),
      makeMachine({ id: "refused", name: "refused", kind: "ssh", state: "reconnecting", error: "ssh: connect to host 10.0.0.9 port 22: Connection refused" }),
      makeMachine({ id: "no-name", name: "no-name", kind: "ssh", state: "reconnecting", error: "ssh: Could not resolve hostname macbook: Name or service not known" }),
      makeMachine({ id: "key-refused", name: "key-refused", kind: "ssh", state: "reconnecting", error: "devswha@macbook: Permission denied (publickey)." }),
      // ssh got in and what came after kept failing: failing once the server's tries failed for 10 s, never Reconnecting for good
      makeMachine({ id: "herdr-away", name: "herdr-away", kind: "ssh", state: "reconnecting", failing_ms: 10_000, error: "Remote herdr unavailable (503)" }),
      makeMachine({ id: "herdr-restarting", name: "herdr-restarting", kind: "ssh", state: "reconnecting", failing_ms: 4_000, error: "Remote herdr unavailable (503)" }),
      // this app's own words after ssh got in are no ssh refusal: waited for as any failure after it
      makeMachine({ id: "slow-forward", name: "slow-forward", kind: "ssh", state: "reconnecting", failing_ms: 2_000, error: "SSH port forward timed out" }),
      makeMachine({ id: "lost", name: "lost", kind: "ssh", state: "reconnecting", error: "SSH connection ended" }),
      makeMachine({ id: "broken", name: "broken", kind: "ssh", state: "error" }),
      makeMachine({ id: "off", name: "off", kind: "ssh", state: "disconnected" }),
      makeMachine({ id: "old-bridge", name: "old-bridge", kind: "ssh", state: "disconnected", action_required: "update_bridge" }),
      makeMachine({ id: "signin", name: "signin", kind: "ssh", state: "reconnecting", action_required: "windows_login" }),
      makeMachine({ id: "conflict", name: "conflict", kind: "ssh", state: "disconnected", action_required: "bridge_conflict" }),
      makeMachine({ id: "saved", name: "saved", kind: "ssh", state: "disconnected", action_required: "connect" }),
      makeMachine({ id: "setup", name: "setup", kind: "ssh", state: "disconnected", action_required: "setup" }),
    ];
    const model = buildOrbitModel({ rowOf: sessionRow, links: [], machines: [makeMachine({ id: "local", name: "Desk", kind: "local" }), ...pcs], devices: [], relayStatus: onlineRelay, watching: false, guest: false, t });
    const drawn = Object.fromEntries(model.nodes.map((node) => [node.targetId, node.status]));
    expect(drawn).toEqual(Object.fromEntries(pcs.map((pc) => [pc.id, machineStatusDot(pc)])));
    // the table reaches every dot the list can draw for a PC, so the comparison above is not about one state
    expect(new Set(Object.values(drawn))).toEqual(new Set(["ready", "checking", "failed", "offline", "needs-you"]));

    const words = Object.fromEntries(model.nodes.map((node) => [node.targetId, node.subtitle]));
    expect(words).toMatchObject({ starting: "Connecting…", retry: "Reconnecting…", refused: "Could not reach this machine",
      "no-name": "Could not reach this machine", "key-refused": "Could not reach this machine", "herdr-away": "Could not reach this machine",
      "herdr-restarting": "Reconnecting…", "slow-forward": "Reconnecting…", lost: "Reconnecting…",
      // a session that merely ended says nothing of the PC: Disconnected, as its list row says, never Off
      broken: "Could not reach this machine", off: "Disconnected", "old-bridge": "Update needed", signin: "Reconnecting…", conflict: "Disconnected", saved: "Disconnected", setup: "Disconnected" });
    expect([words["ok"], words["core"], words["legacy"]]).toEqual(["SSH", "On", "On"]);
    expect(Object.fromEntries(model.nodes.map((node) => [node.targetId, node.state]))).toEqual(
      Object.fromEntries(pcs.map((pc) => [pc.id, pcWordText(sessionRow(pc).word, t)])),
    );

    const byId = (id: string) => model.nodes.find((node) => node.targetId === id)!;
    expect([byId("core").route, byId("legacy").route]).toEqual(["hc", "direct"]);
    expect(isDirectOrbitRoute(byId("legacy").route)).toBe(true);
    expect([byId("broken").offline, byId("retry").offline, byId("setup").offline]).toEqual([true, false, false]);
    expect(model.center.connectedCount).toBe(3);
  });

  it("counts in the map's head, before anything is drawn, what the map then draws as connected", () => {
    const machines: Machine[] = [
      makeMachine({ id: "local", name: "Desk", kind: "local" }),
      makeMachine({ id: "up", name: "up", kind: "ssh" }),
      makeMachine({ id: "retry", name: "retry", kind: "ssh", state: "reconnecting" }),
      makeMachine({ id: `shell-pc-${"b".repeat(32)}`, name: "elsewhere", kind: "relay" }),
    ];
    const devices: PairedDevice[] = [
      makeDevice({ id: "d-live", label: "Pixel", via_relay: true, connection: { route: "lan", rtt_ms: 4, since: "2026-12-06T00:00:00Z" } }),
      makeDevice({ id: "d-asks", label: "Chrome", current: true }),
      makeDevice({ id: "d-off", label: "iPad · Safari", via_relay: true }),
    ];
    // two PCs the sidebar lists as link rows: one a check found on, one it found off
    const links = [
      { server_id: "c".repeat(32), name: "Lab", row: pcRow({ probe: { kind: "answered", route: "relay", rttMs: 20 } }) },
      { server_id: "d".repeat(32), name: "Office", row: pcRow({ probe: { kind: "offline", reason: "pc", at: 1 } }) },
    ];
    const model = buildOrbitModel({ rowOf: sessionRow, links, machines, devices, relayStatus: onlineRelay, watching: false, guest: false, t, now: Date.parse("2026-12-06T01:00:00Z") });
    const counts = orbitCounts(orbitInventory(machines, devices, links), sessionRow);
    expect(counts).toEqual({ connected: model.nodes.filter((node) => node.connected).length, total: model.nodes.length });
    // every kind is on both sides of the count, so the line above is not about an empty roster
    expect(counts).toEqual({ connected: 5, total: 8 });
    // a link row's PC says a time only while it is on, as its row in the sidebar says none otherwise
    const answered = { kind: "answered", route: "relay", rttMs: 20 } as const;
    const timed = buildOrbitModel({ rowOf: sessionRow, machines, devices: [], relayStatus: onlineRelay, watching: false, guest: false, t,
      links: [{ server_id: "e".repeat(32), name: "Hung", row: pcRow({ probe: answered, failure: "pc-unresponsive" }) }, { server_id: "c".repeat(32), name: "Lab", row: pcRow({ probe: answered }) }] });
    expect(timed.nodes.filter((node) => node.targetKind === "link").map((node) => [node.label, node.rttMs])).toEqual([["Hung", null], ["Lab", 20]]);
  });

  it("draws a folded tree a check found on by its row alone: dot, ring, line and count say one thing", () => {
    // another PC this page opens itself, folded: its session is closed on purpose, and the page's check found it on
    const folded = makeMachine({ id: `shell-pc-${"f".repeat(32)}`, name: "Thin", kind: "relay", state: "disconnected" });
    const machines = [makeMachine({ id: "local", name: "Desk", kind: "local" }), folded, makeMachine({ id: "retry", name: "retry", kind: "ssh", state: "reconnecting" })];
    const rowOf = (machine: Machine) => machine.id === folded.id
      ? pcRow({ session: pcSession(machine), probe: { kind: "answered", route: "relay", rttMs: 20 } })
      : sessionRow(machine);
    const links = [{ kind: "account" as const, server_id: "a".repeat(32), name: "Mac", row: pcRow({ probe: { kind: "answered", route: "relay", rttMs: 9 } }) }];
    const model = buildOrbitModel({ rowOf, links, machines, devices: [], relayStatus: onlineRelay, watching: false, guest: false, t });

    const node = model.nodes.find((drawn) => drawn.targetId === folded.id)!;
    expect(rowOf(folded).word).toBe("on");
    expect({ status: node.status, subtitle: node.subtitle, connected: node.connected, offline: node.offline, route: node.route })
      .toEqual({ status: "ready", subtitle: "Relay", connected: true, offline: false, route: "relay" });
    // the head counts exactly the green dots it draws
    const green = model.nodes.filter((drawn) => drawn.status === "ready").length;
    expect(orbitCounts(orbitInventory(machines, [], links), rowOf)).toEqual({ connected: green, total: model.nodes.length });
    expect([model.center.connectedCount, green]).toEqual([2, 2]);
  });

  it("leaves a device the account let in, seen by a Portal visitor, neither connected nor offline", () => {
    const model = buildOrbitModel({
      rowOf: sessionRow, links: [],
      machines: [makeMachine({ id: "local", name: "Desk", kind: "local" })],
      devices: [makeDevice({ id: "acct", label: "iPhone · Safari", through_account: true, via_relay: true, last_seen_at: "2026-12-01T15:45:00Z" })],
      relayStatus: onlineRelay,
      watching: false,
      guest: true,
      t,
      now: Date.parse("2026-12-06T01:00:00Z"),
    });
    const acct = model.nodes[0]!;
    expect([acct.connected, acct.offline, acct.status]).toEqual([false, false, null]);
    expect(acct.subtitle).toMatch(/^Last seen /);
  });
});

describe("truncateTailedLabel", () => {
  it("shortens a long name before its tail, so two PCs of one long name still read apart in a node's room", () => {
    const drawn = ["81e6", "6008"].map((tail) => truncateTailedLabel(`devswha-desktop · ${tail}`, tail, 13));
    expect(drawn).toEqual(["devsw… · 81e6", "devsw… · 6008"]);
    // a name with no twin is shortened as any label is
    expect(truncateTailedLabel("devswha-desktop", undefined, 13)).toBe("devswha-desk…");
  });
});

describe("orbitSize", () => {
  it("is one unit a pixel in any box up to its widest, so no word is drawn below its type size", () => {
    expect(orbitSize(390, 725)).toEqual({ width: 390, height: 725, compact: true });
    expect(orbitSize(500, 700)).toEqual({ width: 500, height: 700, compact: false });
    expect(orbitSize(960, 812)).toEqual({ width: 960, height: 812, compact: false });
    expect(orbitSize(1440, 812)).toEqual({ width: 960, height: 812, compact: false });
  });
});

describe("layoutOrbit", () => {
  const disconnected = (count: number) => Array.from({ length: count }, (_, index) =>
    makeMachine({
      id: `pc-${index}`,
      name: `pc-${index}`,
      kind: "ssh",
      state: index === count - 1 ? "connected" : "disconnected",
    }),
  );
  const modelOf = (machines: Machine[]) => buildOrbitModel({
    rowOf: sessionRow, links: [],
    machines: [makeMachine({ id: "local", name: "Host", kind: "local" }), ...machines],
    devices: [],
    relayStatus: onlineRelay,
    watching: false,
    guest: false,
    t,
  });

  it.each([{ width: 700, compact: false }, { width: 390, compact: true }])("gives unknown and off PCs slots before stale devices at $width px", ({ width, compact }) => {
    const pcs = Array.from({ length: 6 }, (_, index) =>
      makeMachine({ id: `pc-${index}`, name: `PC ${index}`, kind: "ssh", state: "disconnected" }),
    );
    const stale = Array.from({ length: 18 }, (_, index) =>
      makeDevice({ id: `stale-${index}`, label: "Chrome", via_relay: true, through_account: true }),
    );
    const current = makeDevice({ id: "current", label: "Chrome", current: true });
    const model = buildOrbitModel({
      machines: pcs, devices: [...stale, current], links: [], relayStatus: onlineRelay, watching: false, guest: false, t,
      rowOf: (pc) => pc.id === "pc-1" || pc.id === "pc-3" || pc.id === "pc-5"
        ? pcRow({ probe: { kind: "offline", reason: "pc" } }) : pcRow({}),
    });

    const drawn = layoutOrbit(model.nodes, width, 320, { compact, limit: INLINE_ORBIT_NODES });

    expect(drawn.nodes.map(({ node }) => node.targetId)).toEqual(compact
      ? ["current", "pc-0", "pc-1", "pc-2", "pc-3", "pc-4"]
      : ["current", "pc-0", "pc-1", "pc-2", "pc-3", "pc-4", "pc-5", "stale-0"]);
  });

  it("draws only as many nodes as fit, the connected PC first, and says how many it left to the list", () => {
    const compact = layoutOrbit(modelOf(disconnected(9)).nodes, 360, 600, { compact: true });
    expect(compact.nodes).toHaveLength(COMPACT_NODE_LIMIT);
    expect(compact.foldedCount).toBe(9 - COMPACT_NODE_LIMIT);
    expect(compact.nodes[0]?.node.targetId).toBe("pc-8");

    const wide = layoutOrbit(modelOf(disconnected(45)).nodes, 960, 800, { compact: false });
    expect(wide.nodes).toHaveLength(MAX_ORBIT_NODES);
    expect(wide.foldedCount).toBe(5);
    expect(wide.nodes.some((placed) => placed.node.targetId === "pc-44")).toBe(true);

    expect(layoutOrbit(modelOf(disconnected(5)).nodes, 360, 600, { compact: true }).foldedCount).toBe(0);
  });

  it("keeps the device it is looked at on and every On node on a phone's map, folding Off and failed nodes first, its head the dots it draws", () => {
    const answered = { kind: "answered", route: "relay", rttMs: 9 } as const;
    const account = (name: string, row: ReturnType<typeof pcRow>) => ({ kind: "account" as const, server_id: name.padEnd(32, "0"), name, row });
    const links = [account("A-off", pcRow({ probe: { kind: "offline", reason: "pc", at: 1 } })), account("B-off", pcRow({ probe: { kind: "offline", reason: "pc", at: 1 } })),
      account("C-failed", pcRow({ probe: answered, failure: "pc-unresponsive" })), account("D-unknown", pcRow({})),
      account("E-on", pcRow({ probe: answered })), account("F-on", pcRow({ probe: answered })), account("G-on", pcRow({ probe: answered }))];
    const accountDevices = ["viewer", "laptop", "phone", "tablet"].map((key, i) => ({ key, no: i + 1, label: key, os: null, lastUse: "2026-12-08", current: key === "viewer" }));
    const devices = [makeDevice({ id: "laptop-row", label: "laptop", through_account: true, account_device_key: "laptop", connection: { route: "relay", rtt_ms: 5, since: "2026-12-09T00:00:00Z" } })];
    const machines = [makeMachine({ id: "local", kind: "local", name: "Phone host", server_id: "h".repeat(32) })];
    const model = buildOrbitModel({ machines, devices, links, accountDevices, rowOf: sessionRow, relayStatus: null, watching: false, guest: false, t });
    expect(model.nodes).toHaveLength(11);
    const placed = layoutOrbit(model.nodes, 390, 600, { compact: true }).nodes.map(({ node }) => node);
    const ids = placed.map(node => node.id);
    expect(ids).toEqual(expect.arrayContaining(["account-device:viewer", "account-device:laptop", ...["E-on", "F-on", "G-on"].map(name => `account:${name.padEnd(32, "0")}`)]));
    expect(placed.filter(node => node.status === "offline" || node.status === "failed")).toEqual([]);
    // the head counts the green dots, every one of which the phone's map draws
    const green = placed.filter(node => node.status === "ready").length;
    expect([model.center.connectedCount, model.center.devicesOnCount, green]).toEqual([3, 2, 5]);
  });

  it("keeps On PCs on a compact map before the rest, folding a failed open first, breaking twin ties by list order", () => {
    const pc = (id: string, fields: Partial<Machine> = {}) => makeMachine({ id, name: id, kind: "ssh", ...fields });
    const machines = [
      pc("off-first", { state: "disconnected" }),
      pc("plain"),
      pc("another"),
      pc("also-on"),
      pc("twin-z", { name: "Twin", server_id: "a".repeat(32) }),
      pc("twin-a", { name: "Twin", server_id: "b".repeat(32) }),
      pc("checking", { state: "reconnecting" }),
      pc("off-last", { state: "disconnected" }),
      pc("needs-you", { state: "disconnected", action_required: "setup" }),
      pc("failed-open"),
    ];
    const draw = (order: readonly Machine[]) => {
      const model = buildOrbitModel({
        machines: order, devices: [], links: [], relayStatus: null, watching: false, guest: false, t,
        rowOf: (machine) => machine.id === "failed-open"
          ? pcRow({ session: pcSession(machine), failure: "pc-unresponsive" })
          : sessionRow(machine),
      });
      return layoutOrbit(model.nodes, 390, 600, { compact: true }).nodes.map(({ node }) => node.targetId);
    };

    // On PCs win a place first and a failed open folds first (lead, close-qa 2026-12-09); the rest keep the list's order
    const expected = ["plain", "another", "also-on", "twin-z", "twin-a", "checking"];
    expect(draw(machines)).toEqual(expected);
    expect(draw(machines.map((machine) => ({ ...machine })))).toEqual(expected);
  });

  it("draws one ring where the map's place on the page is as tall whatever it holds, and no more than a phone's width holds", () => {
    const nodes = modelOf(disconnected(15)).nodes;
    const placed = layoutOrbit(nodes, 700, 320, { compact: false, limit: INLINE_ORBIT_NODES });
    expect([placed.nodes.length, placed.foldedCount]).toEqual([INLINE_ORBIT_NODES, 15 - INLINE_ORBIT_NODES]);
    expect(placed.nodes.some((drawn) => drawn.node.targetId === "pc-14")).toBe(true);
    // every node drawn lies on the one ring: none is pushed out to a second band, which the box has no room for
    for (const drawn of placed.nodes) {
      expect(Math.hypot((drawn.x - placed.center.x) / placed.inner.rx, (drawn.y - placed.center.y) / placed.inner.ry)).toBeCloseTo(1, 2);
    }

    expect(layoutOrbit(nodes, 360, 320, { compact: true, limit: INLINE_ORBIT_NODES }).nodes).toHaveLength(COMPACT_NODE_LIMIT);
  });

  it("places a shared 1-hop relay hub only for connected relay nodes, clear of center and its label", () => {
    expect(isSshOrbitRoute("ssh")).toBe(true);
    expect(isSshOrbitRoute("tailscale")).toBe(false);
    expect(isSshOrbitRoute("relay")).toBe(false);

    const directOnly = modelOf([
      makeMachine({ id: "ts", name: "ts", kind: "relay", route: "direct", direct_via: "tailscale" }),
      makeMachine({ id: "ssh", name: "ssh", kind: "ssh" }),
      makeMachine({ id: "off", name: "off", kind: "relay", route: "relay", state: "disconnected" }),
    ]);
    expect(layoutOrbit(directOnly.nodes, 680, 400, { compact: false }).relayHub).toBeNull();

    // Two connected relay nodes on opposite sides cancel out to center; hub parks cleanly above center, clear of the label below.
    const center = { x: 340, y: 200 };
    const inner = { rx: 210, ry: 120 };
    const opposite = orbitRelayHub(center, [{ x: 130, y: 200 }, { x: 550, y: 200 }], inner, false);
    expect(opposite).not.toBeNull();
    expect(opposite!.y).toBeLessThan(center.y - 40);

    // A relay node directly below center nudges the hub out of the center label band.
    const bottom = orbitRelayHub(center, [{ x: 340, y: 320 }], inner, false);
    expect(bottom).not.toBeNull();
    expect(Math.abs(bottom!.x - center.x)).toBeGreaterThan(25);
  });
});
