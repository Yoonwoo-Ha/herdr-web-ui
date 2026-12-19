import { describe, expect, it } from "bun:test";
import type { AccessVia, DeviceRole } from "../../../packages/protocol/access.ts";
import type { Access } from "../services/access/access.ts";
import { fapRefusal, fapSessionMode, handleFapSocket } from "./fap-routes.ts";

const VIAS: readonly AccessVia[] = ["local", "tailscale", "device", "token", "open", "portal", "relay"];
const ROLES: readonly DeviceRole[] = ["drive", "watch"];

describe("fapRefusal and fapSessionMode", () => {
  it("lets in owner and paired watch devices, and refuses open installs and Portal even with drive", () => {
    const decided: Record<string, string> = {};
    for (const via of VIAS) for (const role of ROLES) {
      const access: Access = { level: "full", via, role };
      decided[`${via}/${role}`] = fapRefusal(access)?.code ?? "in";
    }
    expect(decided).toEqual({
      "local/drive": "in", "local/watch": "in",
      "tailscale/drive": "in", "tailscale/watch": "in",
      "device/drive": "in", "device/watch": "in",
      "token/drive": "in", "token/watch": "in",
      "open/drive": "owner_only", "open/watch": "owner_only",
      "portal/drive": "owner_only", "portal/watch": "owner_only",
      "relay/drive": "in", "relay/watch": "in",
    });
  });

  it("answers 401 for nobody known, and 403 owner_only for open/portal", () => {
    expect(fapRefusal({ level: "none", reason: "token_required" })).toMatchObject({ status: 401, code: "unauthorized" });
    expect(fapRefusal({ level: "full", via: "open", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "open", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "drive" })).toMatchObject({ status: 403, code: "owner_only" });
    expect(fapRefusal({ level: "full", via: "portal", role: "watch" })).toMatchObject({ status: 403, code: "owner_only" });
  });

  it("forces read mode for watch devices even when ?mode=operate is requested, and lets owners opt into ?mode=read", () => {
    const operateUrl = new URL("http://127.0.0.1/ws/fap?mode=operate");
    const readUrl = new URL("http://127.0.0.1/ws/fap?mode=read");
    const defaultUrl = new URL("http://127.0.0.1/ws/fap");
    const owner: Access = { level: "full", via: "device", role: "drive" };
    const watch: Access = { level: "full", via: "device", role: "watch" };
    const relayWatch: Access = { level: "full", via: "relay", role: "watch" };

    expect(fapSessionMode(owner, defaultUrl)).toBe("operate");
    expect(fapSessionMode(owner, operateUrl)).toBe("operate");
    expect(fapSessionMode(owner, readUrl)).toBe("read");
    expect(fapSessionMode(watch, defaultUrl)).toBe("read");
    expect(fapSessionMode(watch, operateUrl)).toBe("read");
    expect(fapSessionMode(relayWatch, operateUrl)).toBe("read");
    expect(fapSessionMode({ level: "full", via: "open", role: "drive" }, defaultUrl)).toBeNull();
    expect(fapSessionMode({ level: "full", via: "portal", role: "drive" }, defaultUrl)).toBeNull();
    expect(fapSessionMode({ level: "none", reason: "token_required" }, defaultUrl)).toBeNull();
  });

  it("refuses /ws/fap with 400 unsupported when fapDisabled or localFiles is false without calling bridge or upgrade", async () => {
    let upgraded = false;
    let bridgeTouched = false;
    const fakeBridge = {
      status: () => { bridgeTouched = true; return { state: "none" as const }; },
      hello: () => { bridgeTouched = true; throw new Error("should not call bridge"); },
      call: () => { bridgeTouched = true; throw new Error("should not call bridge"); },
      callOnHost: () => { bridgeTouched = true; throw new Error("should not call bridge"); },
      subscribe: () => { bridgeTouched = true; throw new Error("should not call bridge"); },
      close: async () => { bridgeTouched = true; },
    };
    const owner: Access = { level: "full", via: "token", role: "drive" };
    for (const opts of [{ fapDisabled: true }, { localFiles: false }]) {
      const response = handleFapSocket(
        new Request("http://127.0.0.1/ws/fap", { headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } }),
        owner,
        () => { upgraded = true; return true; },
        { ...opts, bridge: fakeBridge },
      );
      expect(response?.status).toBe(400);
      expect(await response?.json()).toMatchObject({ error: { code: "unsupported" } });
    }
    expect(upgraded).toBe(false);
    expect(bridgeTouched).toBe(false);
  });
});
