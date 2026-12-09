import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { adoptLegacyEnv, logRenamed } from "./legacy-env.ts";

afterEach(() => { (console.error as unknown as { mockRestore?: () => void }).mockRestore?.(); });

describe("adoptLegacyEnv", () => {
  it("moves the token to its new name for this run and drops the old one, naming it without its value", () => {
    const env: Record<string, string | undefined> = { HERDR_WEB_TOKEN: "s3cret", HOME: "/home/u" };
    const lines: string[] = [];
    spyOn(console, "error").mockImplementation((line: string) => { lines.push(line); });
    logRenamed(adoptLegacyEnv(env));
    expect(env).toEqual({ OVIS_TOKEN: "s3cret", HOME: "/home/u" });
    expect(lines).toEqual(["renamed HERDR_WEB_TOKEN to OVIS_TOKEN"]);
  });

  it("keeps the new name where both are set, and still drops the old one", () => {
    const env: Record<string, string | undefined> = { HERDR_WEB_TOKEN: "old", OVIS_TOKEN: "new" };
    expect(adoptLegacyEnv(env)).toEqual([]);
    expect(env).toEqual({ OVIS_TOKEN: "new" });
  });

  it("moves every setting the old prefix carried that the code reads now, a self-hosted relay among them", () => {
    const env: Record<string, string | undefined> = { HERDR_WEB_RELAY_URL: "wss://relay.example.com", HERDR_WEB_LAN_HTTPS_PORT: "8443", HERDR_WEB_RUNTIME: "herdr-core" };
    adoptLegacyEnv(env);
    expect(env).toEqual({ OVIS_RELAY_URL: "wss://relay.example.com", OVIS_LAN_HTTPS_PORT: "8443", OVIS_RUNTIME: "herdr-core" });
  });

  it("leaves an environment with neither name as it is", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
    expect(adoptLegacyEnv(env)).toEqual([]);
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});
