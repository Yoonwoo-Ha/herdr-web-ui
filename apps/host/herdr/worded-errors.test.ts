import { describe, expect, it, spyOn } from "bun:test";
import { FileBusyError } from "../platform/file-pool.ts";
import { HerdrError } from "./channel.ts";
import { requestIdContext } from "../platform/http.ts";
import { errorResponse, wordHerdrFailures } from "./worded-errors.ts";

describe("errorResponse", () => {
  it.each([
    ["invalid_params", 400],
    ["invalid_request", 400],
    ["agent_blocked", 409],
    ["cancelled", 409],
    ["stale_content", 409],
    ["connect_failed", 502],
    ["timeout", 502],
    ["closed", 502],
    ["socket_error", 502],
    ["bad_frame", 502],
    ["server_unavailable", 503],
    ["server_stopped", 503],
    ["pane_not_found", 404],
    ["workspace_not_found", 404],
    ["tab_not_found", 404],
    ["socket_missing", 404],
    ["unknown_herdr_code", 404],
  ] as const)("maps HerdrError(%s) to HTTP %i", async (code, expectedStatus) => {
    const response = errorResponse(new HerdrError(code, `failed: ${code}`));
    expect(response.status).toBe(expectedStatus);
    expect(await response.json()).toEqual({ error: { code, message: `failed: ${code}` } });
  });

  it("keeps the mapped HTTP status when a request words failed herdr calls", async () => {
    const response = requestIdContext.run({ id: "req-1", route: "/api/pane/input" }, () => {
      wordHerdrFailures(() => ({ code: "herdr_error", message: "worded" }), (reason) => reason);
      return errorResponse(new HerdrError("socket_error", "private socket text", false, true));
    });
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: { code: "herdr_error", message: "worded" } });
  });

  it("maps FileBusyError to 503 with Retry-After and unexpected errors to 500 internal_error", async () => {
    const busy = errorResponse(new FileBusyError("busy right now"));
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("1");
    expect(await busy.json()).toEqual({ error: { code: "file_busy", message: "busy right now" } });

    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const internal = requestIdContext.run({ id: "abc123", route: "/api/pane/input" }, () =>
        errorResponse(new Error("/private/path leaked")));
      expect(internal.status).toBe(500);
      expect(await internal.json()).toEqual({ error: { code: "internal_error", message: "internal error (abc123)" } });
    } finally {
      logged.mockRestore();
    }
  });

  it("scrubs absolute POSIX and Windows paths from HerdrError responses", async () => {
    const posix = errorResponse(new HerdrError("connect_failed", "cannot reach herdr at /home/alice/.config/herdr/herdr.sock: ENOENT"));
    const posixBody = await posix.json() as { error: { code: string; message: string } };
    expect(posix.status).toBe(502);
    expect(posixBody.error.message).not.toContain("/home/alice");

    const win = errorResponse(new HerdrError("socket_error", "pipe C:\\Users\\alice\\AppData\\Roaming\\herdr\\herdr.sock closed"));
    const winBody = await win.json() as { error: { code: string; message: string } };
    expect(win.status).toBe(502);
    expect(winBody.error.message).not.toContain("C:\\Users\\alice");
  });
});
