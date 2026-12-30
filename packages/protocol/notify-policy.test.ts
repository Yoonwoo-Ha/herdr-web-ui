import { describe, expect, it } from "bun:test";

import { alertBodyIn, ENDED_NOTIFICATION_BODY, ERROR_NOTIFICATION_BODY, finishDue, parseAlerts, pushPaneTitle, PERMISSION_NOTIFICATION_BODY, statusNotificationBody, TERMINALS_LOST_NOTIFICATION_BODY, type AlertLanguage } from "./notify-policy.ts";

const BODIES = [statusNotificationBody("blocked"), statusNotificationBody("done"), PERMISSION_NOTIFICATION_BODY, ENDED_NOTIFICATION_BODY, ERROR_NOTIFICATION_BODY, TERMINALS_LOST_NOTIFICATION_BODY];

describe("an alert's words", () => {
  it.each(["ko", "ja", "zh"] as const)("are written in %s for every alert the server sends", (language) => {
    const written = BODIES.map((body) => alertBodyIn(body, language));
    for (const [index, body] of BODIES.entries()) expect(written[index]).not.toBe(body);
    expect(new Set(written).size).toBe(BODIES.length);
  });

  it("stay as sent in English, for a device that names no language, and for a body this file does not name", () => {
    for (const body of BODIES) {
      expect(alertBodyIn(body, "en")).toBe(body);
      expect(alertBodyIn(body, undefined)).toBe(body);
    }
    expect(alertBodyIn("A new device was paired", "ko")).toBe("A new device was paired");
  });

  it.each(["ko", "ja", "zh"] as const)("do not read inherited Object.prototype names in %s", (language) => {
    for (const name of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      expect(alertBodyIn(name, language)).toBe(name);
    }
  });

  it("say a waiting agent and a finish in the words the Korean lists use", () => {
    expect(alertBodyIn(statusNotificationBody("blocked"), "ko")).toBe("응답 필요");
    expect(alertBodyIn(ERROR_NOTIFICATION_BODY, "ko")).toBe("오류로 멈춤");
  });

  it("keep a device's language when it is one of the app's, and drop anything else", () => {
    for (const language of ["en", "ko", "ja", "zh"] satisfies AlertLanguage[]) expect(parseAlerts({ language }).language).toBe(language);
    expect(parseAlerts({ language: "fr" })).toEqual({ input: true, done: "long" });
    expect(parseAlerts({ language: 7 })).toEqual({ input: true, done: "long" });
    expect(parseAlerts({})).toEqual({ input: true, done: "long" });
  });
});

describe("what an alert calls a pane", () => {
  const agy = { pane_id: "t1", cwd: "/work/shop", agent: "agy" };
  it.each([
    [{ title: "Fix the login", terminal_title: "" }, "Fix the login"],
    [{ title: "Fix the login", terminal_title: "sam@desk: ~/shop" }, "Fix the login"],
    [{ terminal_title: "Antigravity CLI · Fix the login" }, "Fix the login"],
    [{ terminal_title: "⚑ 1 needs you · Fix the login" }, "Fix the login"],
    [{ terminal_title: "2 need you · Antigravity CLI · Fix the login" }, "Fix the login"],
    [{ terminal_title: "2 needs in the shop" }, "2 needs in the shop"],
    // nothing of that names a conversation, and its folder says more than its number
    [{ terminal_title: "⚑ 1 needs you" }, "shop"],
    [{ terminal_title: "Antigravity CLI" }, "shop"],
    [{ title: "Fix the login", terminal_title: "", label: "Payments" }, "Payments"],
  ])("of Antigravity is its conversation: %o", (pane, name) => { expect(pushPaneTitle({ ...agy, label: null, ...pane })).toBe(name); });

  it("leaves such words to whoever else writes them", () => {
    expect(pushPaneTitle({ ...agy, agent: "claude", label: null, terminal_title: "1 needs you · Fix the login" })).toBe("1 needs you · Fix the login");
  });
});

describe("the finish of an agent that works for another one", () => {
  it.each([["told", "never"], ["held", "wait"], ["long", "now"], [undefined, "now"], ["a word of a later version", "now"]] as const)("of which its pane says %s is due %s", (alert, due) => {
    expect(finishDue({}, alert)).toBe(due);
    expect(finishDue({ workers: false }, alert)).toBe(due);
    expect(finishDue({ workers: true }, alert)).toBe("now");
  });

  it("is a choice a device's registration keeps, and none in one from before there was the choice", () => {
    expect(parseAlerts({ workers: true })).toEqual({ input: true, done: "long", workers: true });
    expect(parseAlerts({ workers: "yes" })).toEqual({ input: true, done: "long" });
  });
});
