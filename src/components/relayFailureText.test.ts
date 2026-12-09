import { describe, expect, it } from "bun:test";
import { translate } from "../lib/i18n.ts";
import { relayFailureText } from "./relayFailureText.ts";

describe.each(["en", "ko", "ja", "zh"] as const)("a PC that could not be opened (%s)", (language) => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(language, key, vars);
  it("calls a PC the relay had nobody for Off, and a relay or a PC that did not answer this device Could not reach this machine", () => {
    const said = (["pc-offline", "pc-unresponsive", "relay-unreachable"] as const).map((failure) => {
      const text = relayFailureText(t, failure, "pc-a");
      return [text.title, text.retry];
    });
    expect(said).toEqual([[t("Off|pc state"), true], [t("Could not reach this machine"), true], [t("Could not reach this machine"), true]]);
  });

  // the relay says only that the PC is not there: its relay turned off looks the same as the PC turned off, so both are named
  it("explains each cause by its own sentence: only a relay this device could not reach sends the person to its network", () => {
    const copy = (failure: "pc-offline" | "pc-unresponsive" | "relay-unreachable" | "relay-refused") => relayFailureText(t, failure, "pc-a");
    expect((["pc-offline", "pc-unresponsive", "relay-unreachable", "relay-refused"] as const).map((failure) => [copy(failure).title, copy(failure).copy])).toEqual([
      [t("Off|pc state"), t("Could not connect to {name} through the relay. Check that {name} is on and running Ovis, then check again.", { name: "pc-a" })],
      [t("Could not reach this machine"), t("{name} answered but did not finish connecting in time. It may be busy or restarting. Check again in a moment; if it keeps happening, restart Ovis on {name}.", { name: "pc-a" })],
      [t("Could not reach this machine"), t("This device could not reach the relay. Check this device's network.")],
      [t("Could not reach this machine"), t("The relay turned this device away. Wait a minute, then try again.")],
    ]);
  });

  it("says the way back after a removal by how this device came: a join the PC approves for its account's key, a new QR code for a pairing", () => {
    const byAccount = relayFailureText(t, "revoked", "pc-a", null, "account-key"), paired = relayFailureText(t, "revoked", "pc-a");
    expect([byAccount.title, byAccount.copy, paired.title, paired.copy]).toEqual([
      t("This device was removed from {name}", { name: "pc-a" }), t("Ask again, then press [Approve] on {name}.", { name: "pc-a" }),
      t("This device was removed from {name}", { name: "pc-a" }), t("Its pairing was revoked on the PC, so this device's key for it is gone. To pair again, scan a new QR code on the PC."),
    ]);
  });

  it("names the PC in what to do next where the PC is the cause", () => {
    expect((["pc-offline", "pc-unresponsive"] as const).map((failure) => relayFailureText(t, failure, "pc-a").copy.includes("pc-a"))).toEqual([true, true]);
  });

  it("on the join sheet, a PC that could not reach the account says the PC is on and cannot take the device now, never that it is off", () => {
    const text = relayFailureText(t, "account-unreachable", "pc-a", null, "join");
    expect([text.title, text.copy, text.retry]).toEqual([
      t("{name} could not reach your Ovis account", { name: "pc-a" }),
      t("{name} is on, but it could not reach your Ovis account, so it cannot take this device right now. Try again in a moment.", { name: "pc-a" }),
      true,
    ]);
    expect(text.copy).not.toBe(t("Off|pc state"));
  });
});

describe("a join temporarily refused by an older PC", () => {
  const t = (key: string, vars?: Record<string, string | number>) => translate("en", key, vars);
  it("gives one neutral line and the retry action, not the old block or recovery advice", () => {
    const text = relayFailureText(t, "list-pc-held", "pc-a", "list_held_here");
    expect(text).toEqual({ title: "pc-a is not ready to connect", copy: "", detail: null, retry: true });
  });

  it("says it in every language the app keeps", () => {
    for (const language of ["ko", "ja", "zh"] as const) {
      const local = (key: string, vars?: Record<string, string | number>) => translate(language, key, vars);
      const text = relayFailureText(local, "list-pc-held", "pc-a");
      expect([language, text.title === relayFailureText(t, "list-pc-held", "pc-a").title, text.title.includes("pc-a")]).toEqual([language, false, true]);
    }
  });
});
