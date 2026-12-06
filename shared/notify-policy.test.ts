import { describe, expect, it } from "bun:test";

import { alertBodyIn, ENDED_NOTIFICATION_BODY, ERROR_NOTIFICATION_BODY, parseAlerts, PERMISSION_NOTIFICATION_BODY, statusNotificationBody, TERMINALS_LOST_NOTIFICATION_BODY, type AlertLanguage } from "./notify-policy.ts";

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
