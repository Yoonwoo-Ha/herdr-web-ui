import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import { validMachineExec } from "../../../packages/protocol/machine-exec.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as caps from "../runtime/capabilities.ts";
import { machineRoute, forwardKind } from "../services/machines/machine-routing.ts";
import { machineExecRoute } from "./machine-exec.ts";

afterEach(() => mock.restore());

const command = { cwd: process.cwd(), argv: ["git", "log", "--", "a; echo hello"] };
function fixture() {
  const state = { owner: true, readOnly: false, drive: true, live: true, bridge: false, breakOnWrite: false, lose: false };
  const sent: unknown[] = [];
  spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
  spyOn(runtime, "coreConnection").mockReturnValue({
    hello: async () => ({ methods: ["machine.exec"] }),
    call: async (method: string, params: unknown, timeout: number, _signal: AbortSignal, guard: () => void) => {
      if (state.breakOnWrite) state.live = false;
      guard();
      sent.push({ method, params, timeout });
      if (state.lose) throw new Error("connection dropped");
      return { code: 1, stdout: Buffer.from("출력").toString("base64"), stderr: "ZXJy", ms: 7, timed_out: false, truncated: true };
    },
  } as never);
  const client = createOvisClient({ transport: {
    openSocket() { throw new Error("no agent socket"); },
    async fetch(path, init) {
      const url = new URL(path, "http://localhost");
      const request = new Request(url, init);
      const response = await machineExecRoute({ pathname: path, request, readOnly: state.readOnly, bridgeAuthorized: state.bridge,
        permissions: { owner: state.owner, terminalGrant: () => ({ deviceId: "d", readOnly: state.readOnly }) },
        ctx: { services: { core: { sessions: { captureLifetime: () => () => state.live } }, devices: { canDrive: () => state.drive } }, timeout() {} },
      } as never);
      if (!(response instanceof Response)) throw new Error("missing handler");
      return response;
    },
  } });
  return { state, sent, client };
}

describe("machine commands", () => {
  it("sends only argv and cwd, preserves a nonzero code and decodes the two streams", async () => {
    const { sent, client } = fixture();
    expect(await invokeSurface(client, "machines.exec", command)).toEqual({
      code: 1, stdout: "출력", stderr: "err", durationMs: 7, signal: null, truncated: true, timedOut: false,
    });
    expect(sent).toEqual([{ method: "machine.exec", params: { ...command, timeout: 30 }, timeout: 35000 }]);
  });

  it("requires drive and owner access, rejects unscoped options, and checks runtime at the write", async () => {
    const { sent, client, state } = fixture();
    for (const input of [{ argv: [] }, { argv: ["a\0"] }, { env: {} }, { on: "elsewhere" }, { timeoutSeconds: 61 }]) {
      expect(validMachineExec({ ...command, ...input })).toBe(false);
    }
    await expect(invokeSurface(client, "machines.exec", command, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    state.owner = false;
    await expect(client.exec(command)).rejects.toMatchObject({ code: "owner_only" });
    state.bridge = true;
    state.readOnly = true;
    await expect(client.exec(command)).rejects.toMatchObject({ code: "owner_only" });
    state.readOnly = false;
    state.drive = false;
    await expect(client.exec(command)).rejects.toMatchObject({ code: "owner_only" });
    state.drive = true;
    state.breakOnWrite = true;
    await expect(client.exec(command)).rejects.toMatchObject({ kind: "outcome_unknown" });
    expect(sent).toEqual([]);
  });

  it("checks command grants and validates keyed jobs before contacting a core", async () => {
    const { client, state, sent } = fixture();
    await expect(client.jobs.start({ ...command, key: "" })).rejects.toMatchObject({ code: "invalid_job" });
    await expect(client.jobs.get("abc").wait({ waitMs: 61_000 })).rejects.toMatchObject({ code: "invalid_job" });
    state.readOnly = true;
    await expect(client.jobs.list()).rejects.toMatchObject({ code: "owner_only" });
    state.readOnly = false;
    state.owner = false;
    await expect(client.jobs.get("abc").cancel()).rejects.toMatchObject({ code: "owner_only" });
    expect(sent).toEqual([]);
  });

  it("does not retry after a lost reply", async () => {
    const { state, client, sent } = fixture();
    state.lose = true;
    await expect(client.exec(command)).rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
    expect(sent).toHaveLength(1);
  });

  it("routes fanout to each exact machine and carries its abort signal", async () => {
    const paths: string[] = [];
    const client = createOvisClient({ transport: {
      openSocket() { throw new Error("unexpected socket"); },
      async fetch(path, init) {
        expect(init?.signal).toBeDefined();
        if (typeof init?.body !== "string") throw new Error("expected a JSON request body");
        expect(JSON.parse(init.body)).toEqual(command);
        paths.push(path);
        return Response.json({ code: 0 });
      },
    } });
    const all = await client.machines.fanout(["mac", "linux"], (machine, _id, signal) => machine.exec({ ...command, signal }));
    expect(all.fulfilled).toHaveLength(2);
    expect(paths.sort()).toEqual(["/api/machines/linux/commands/exec", "/api/machines/mac/commands/exec"]);
    for (const path of paths) expect(forwardKind(machineRoute(path), "POST", { ownWindowDrives: () => false }, false, false)).toBe("api");
  });
});
