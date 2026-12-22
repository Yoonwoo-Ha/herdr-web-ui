import { describe, expect, it } from "bun:test";
import { translate } from "../lib/i18n.ts";
import { reachFailure, relayFailureText } from "./relayFailureText.ts";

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

  it("says that the PC is open in too many windows, and lets the person take it here", () => {
    expect(relayFailureText(t, "too-many-windows", "pc-a")).toEqual({
      title: t("Open in too many windows"), copy: t("Too many windows on this device have {name} open, so this one is paused.", { name: "pc-a" }), detail: null, retry: true,
    });
  });

  it("says how to re-pair after a removal", () => {
    const paired = relayFailureText(t, "revoked", "pc-a");
    expect([paired.title, paired.copy]).toEqual([
      t("This device was removed from {name}", { name: "pc-a" }),
      t("Its pairing was revoked on the PC, so this device's key for it is gone. To pair again, scan a new QR code on the PC."),
    ]);
  });

  it("names the PC in what to do next where the PC is the cause", () => {
    expect((["pc-offline", "pc-unresponsive"] as const).map((failure) => relayFailureText(t, failure, "pc-a").copy.includes("pc-a"))).toEqual([true, true]);
  });
});

// #7322: "update the PC" is said only of a PC known to be older than this app
describe.each(["en", "ko", "ja", "zh"] as const)("a PC whose Ovis and this app do not fit, or that takes no account sign-in (%s)", (language) => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(language, key, vars);
  const said = (failure: Parameters<typeof relayFailureText>[1]) => relayFailureText(t, failure, "pc-a");
  const update = t("Update needed|pc state");
  it.each([
    ["pc-older", update, "{name} runs an older Ovis than this app. Update Ovis on the PC, then try again."],
    ["app-older", update, "{name} runs a newer Ovis than this app. Update this app, then try again."],
    ["needs-update", update, "{name} and this app speak different versions of the relay protocol. Make sure both run the newest Ovis, then try again."],
    ["not-in-account", t("{name} is not in your account yet", { name: "pc-a" }), "Add {name} to your account on the PC itself, under Settings → Account, then try again. Or scan the PC's QR code."],
    ["account-refused", t("{name} did not accept your account", { name: "pc-a" }), "It may not be in your account yet. Check on the PC, under Settings → Account, then try again. Or scan the PC's QR code."],
  ] as const)("%s", (failure, title, copy) => {
    expect(said(failure)).toEqual({ title, copy: t(copy, { name: "pc-a" }), detail: null, retry: true });
    if (language !== "en") expect(said(failure).copy).not.toBe(translate("en", copy, { name: "pc-a" }));
  });

  it("tells no one to update a PC that is in no account, or whose reason is not known", () => {
    const words = { en: /update|newer|older/i, ko: /업데이트|버전/, ja: /更新|バージョン/, zh: /更新|版本/ }[language];
    for (const failure of ["not-in-account", "account-refused"] as const) expect(Object.values(said(failure)).join(" ")).not.toMatch(words);
  });
});

// each says what is wrong and what the person can do: the title alone ("not ready to connect") said neither
describe.each(["en", "ko", "ja", "zh"] as const)("a PC that is reached and takes no connection now (%s)", (language) => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(language, key, vars);
  it.each([
    ["account-unreachable", "{name} is not ready to connect", "The Ovis account service did not answer {name}. Try again in a moment."],
    ["account-readd", "{name} is not ready to connect", "Add {name} to your account again: on {name}, open Settings → Account."],
    ["account-silent", "Your Ovis account did not answer", "Check this device's connection, then try again."],
    ["pc-full", "{name} is not ready to connect", "{name} has too many open connections. Close Ovis in a window or on a device you do not use, then try again."],
  ] as const)("%s", (failure, title, copy) => {
    expect(relayFailureText(t, failure, "pc-a")).toEqual({ title: t(title, { name: "pc-a" }), copy: t(copy, { name: "pc-a" }), detail: null, retry: true });
    expect(reachFailure(failure)).toBe(false);
    if (language === "en") expect(t(copy, { name: "pc-a" })).toBe(copy.replaceAll("{name}", "pc-a"));
    else for (const text of [title, copy]) expect([text, t(text, { name: "pc-a" })]).not.toEqual([text, translate("en", text, { name: "pc-a" })]);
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
