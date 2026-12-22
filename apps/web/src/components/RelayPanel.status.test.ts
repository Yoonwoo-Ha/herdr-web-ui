import { describe, expect, it } from "bun:test";
import type { RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { RELAY_IDENTITY_SHARED } from "../../../../packages/protocol/relay-pass.ts";
import { translate } from "../lib/i18n.ts";
import { statusText } from "./RelayPanel.tsx";

const WORDS = "Another Ovis uses this PC's relay identity, so the two keep disconnecting each other. On the copy, reset it under More settings in PCs & devices.";

describe.each(["en", "ko", "ja", "zh"] as const)("the relay's state on its PC (%s)", (language) => {
  const t = (key: string, vars?: Record<string, string | number>) => translate(language, key, vars);
  const down = (error: string): RelayStatus => ({ phase: "error", relay: "wss://relay.example", app: "https://app.example", sessions: 0, blocked: null, error, error_code: "relay_unreachable" });

  it("says that another Ovis holds this PC's relay identity, and what to do", () => {
    const said = statusText(t, down(RELAY_IDENTITY_SHARED));
    expect(said).toBe(t(WORDS));
    if (language === "en") expect(said).toBe(WORDS);
    else expect(said).not.toBe(WORDS);
  });

  it("keeps the server's own words for any other loss", () => {
    expect(statusText(t, down("Relay connection lost; reconnecting."))).toBe(t("Error: {message}", { message: "Relay connection lost; reconnecting." }));
  });
});
