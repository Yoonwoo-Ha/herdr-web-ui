import { describe, expect, it } from "bun:test";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { openRefusalOf } from "./openPc.ts";

describe("reading a PC's refusal of the account sign-in", () => {
  const refused = (code: string, hold?: unknown) => Object.assign(new MuxProtocolError(code as never, "refused"), hold === undefined ? {} : { hold });

  it("T34: held, not_listed and admission become the app's refusals, held with its hold", () => {
    expect(openRefusalOf(refused("held", { reason: "catching_up" }), true)).toEqual({ code: "held", hold: { reason: "catching_up" } });
    expect(openRefusalOf(refused("not_listed"), true)).toEqual({ code: "not_listed" });
    expect(openRefusalOf(refused("admission"), true)).toEqual({ code: "admission" });
  });

  it("G5: any other failure, or a held one without its hold, is not an account refusal and keeps today's handling", () => {
    expect(openRefusalOf(refused("auth_failed"), true)).toBeNull();
    expect(openRefusalOf(refused("held"), true)).toBeNull();
    expect(openRefusalOf(new Error("offline"), true)).toBeNull();
  });

  it("does not send a saved pairing down the account key's fallback to pairing", () => {
    expect(openRefusalOf(refused("not_listed"), false)).toBeNull();
    expect(openRefusalOf(refused("admission"), false)).toBeNull();
  });
});
