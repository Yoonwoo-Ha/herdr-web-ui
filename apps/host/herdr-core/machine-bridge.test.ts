import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrame, FRAME_DATA, type HcTransport, makeFrameReader } from "../../../packages/hc/connection.ts";
import type { MachineView } from "../../../packages/hc/hc-api.generated.ts";
import { callableId, listHcMachines, startMachineBridge } from "./machine-bridge.ts";
import { MachineScopedConnection } from "./machine-scope.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-machine-bridge-"));
  dirs.push(dir);
  return dir;
}

function machineView(overrides: Partial<MachineView> & Pick<MachineView, "id" | "name">): MachineView {
  return {
    host: overrides.name,
    state: "connected",
    target: overrides.name,
    version: "0.1.23",
    ...overrides,
  };
}

class StubTransport implements HcTransport {
  readonly readable: ReadableStream<Uint8Array>;
  readonly exited: Promise<unknown>;
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private endExited!: () => void;
  private plain = true;
  private readonly frames = makeFrameReader((frame) => {
    if (frame.channel !== 0) return;
    const message = JSON.parse(new TextDecoder().decode(frame.payload)) as { id?: number; method: string; params: Record<string, unknown> };
    this.calls.push({ method: message.method, params: message.params });
    if (message.id === undefined) return;
    const handler = this.handlers[message.method];
    const reply = handler ? { result: handler(message.params) } : { error: { code: -32601, message: `no ${message.method}`, data: { kind: "unknown_method" } } };
    this.controller.enqueue(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply })));
  }, () => {});

  constructor(private readonly handlers: Record<string, (params: Record<string, unknown>) => unknown>) {
    this.readable = new ReadableStream({ start: (controller) => { this.controller = controller; } });
    const { promise, resolve } = Promise.withResolvers<unknown>();
    this.exited = promise;
    this.endExited = () => resolve(null);
  }

  write(bytes: Uint8Array): void {
    if (this.plain) {
      this.plain = false;
      this.controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
        id: 0,
        jsonrpc: "2.0",
        result: { generation: 1, framed: true, version: "0.1.23", core: { id: "hub-1", name: "hub" }, methods: Object.keys(this.handlers), features: [] },
      })}\n`));
      return;
    }
    this.frames(bytes);
  }

  kill(): void {
    try { this.controller.close(); } catch { }
    this.endExited();
  }
}

describe("callableId and listHcMachines", () => {
  const netKey = `net:${"a".repeat(64)}`;

  it("accepts permanent core ids and rejects net:<key> and unsafe folder names", () => {
    for (const ok of ["c1", "core-abc_123", "m1.local", "0194f3a8-7d6c-7c1b-8b2a-9a0b1c2d3e4f"]) {
      expect(callableId(ok)).toBe(true);
    }
    for (const bad of ["", ".", "..", netKey, "net:peer", "a:b", "a/b", "a\\b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "bad\0id", "bad\nid", "trailing.", "trailing "]) {
      expect(callableId(bad)).toBe(false);
    }
  });

  it("filters out temporary, blocked, inbound_only and unready net:<key> members", async () => {
    const hc = {
      call: async () => ({
        machines: [
          machineView({ id: "core-ok", name: "lab", state: "connected", version: "0.1.23" }),
          machineView({ id: "core-down", name: "vps", state: "disconnected", why: "ssh timeout", version: "0.1.23" }),
          machineView({ id: "core-tmp", name: "sandbox", temporary: true, state: "connected" }),
          machineView({ id: "core-blocked", name: "denied-peer", state: "blocked" }),
          machineView({ id: "core-inbound", name: "phone", state: "inbound_only" }),
          machineView({ id: netKey, name: "unseen-peer", state: "disconnected" }),
          machineView({ id: "bad:id", name: "colon-peer", state: "connected" }),
        ],
      }),
    };
    const listed = await listHcMachines(hc as never);
    expect(listed).toEqual([
      { id: "core-ok", name: "lab", connected: true, why: null },
      { id: "core-down", name: "vps", connected: false, why: "ssh timeout" },
    ]);
  });

  it("refuses to start a machine bridge for net:<key> or unsafe ids without creating state folders", async () => {
    const stateDir = scratch();
    for (const id of [netKey, "bad:id", "../escape", "a/b", "trailing."]) {
      await expect(startMachineBridge({ id, name: "peer" }, stateDir)).rejects.toThrow("was not started");
    }
    expect(readdirSync(stateDir)).toEqual([]);
  });
});

describe("MachineScopedConnection", () => {
  it("scopes terminal.list with on: this.id and still filters mixed responses from older hubs", async () => {
    let transport!: StubTransport;
    const machines = [
      machineView({ id: "lab-id", name: "lab", version: "0.1.23" }),
      machineView({ id: "vps-id", name: "vps", version: "0.1.20" }),
    ];
    const hc = new MachineScopedConnection(() => {
      transport = new StubTransport({
        "machine.list": () => ({ machines }),
        "terminal.list": () => ({
          terminals: [
            { address: "t1", cols: 80, rows: 24, cwd: "/local", state: "live" },
            { address: "lab/t2", cols: 80, rows: 24, cwd: "/lab", state: "live", parent: "lab/t1" },
            { address: "vps/t3", cols: 80, rows: 24, cwd: "/vps", state: "live" },
          ],
          hidden_finished: 0,
        }),
      });
      return transport;
    }, "lab", "lab-id");
    try {
      const result = await hc.call("terminal.list", {});
      expect(result.terminals.map((t) => [t.address, t.parent])).toEqual([["t2", "t1"]]);
      const listCall = transport.calls.find((call) => call.method === "terminal.list");
      expect(listCall?.params).toEqual({ on: "lab-id" });
    } finally {
      hc.close();
    }
  });
});
