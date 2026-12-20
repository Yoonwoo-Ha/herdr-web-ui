import { expect, it, spyOn } from "bun:test";
import { act } from "react";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { within } from "../../../../packages/mux/relay-carrier.test-helpers.ts";
import { RemoteActionLogRow } from "./SettingsDevicesPage.tsx";

it.each([
  [null, "Always on", "/state/remote-actions.jsonl"],
  [{ code: "EISDIR", at: "2026-12-17T12:00:00.000Z" }, "Not writing", "/state/remote-actions.jsonl Its last write failed (EISDIR), so actions are not being logged."],
] as const)("the remote action log row tells whether the log is written (last error %p)", async (lastError, state, condition) => {
  const page = openPage();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input instanceof Request ? input.url : input), window.location.href);
    if (pathname !== "/api/audit") return new Response(null, { status: 404 });
    return Response.json({ path: "/state/remote-actions.jsonl", files: 1, bytes: 10, limit_bytes: 3 * 1024 * 1024, last_write_at: null, last_error: lastError });
  }, { preconnect: globalThis.fetch.preconnect }));
  try {
    await page.render(<SettingsProvider><RemoteActionLogRow /></SettingsProvider>);
    const shown = () => page.container.querySelector(".settings-condition")?.textContent ?? null;
    await act(() => within(new Promise<void>((resolve) => {
      if (shown() !== null) return resolve();
      const observer = new MutationObserver(() => { if (shown() !== null) { observer.disconnect(); resolve(); } });
      observer.observe(page.container, { subtree: true, childList: true, characterData: true });
    }), "the row's condition", 5_000));
    expect(shown()).toBe(condition);
    expect(page.container.querySelector(".settings-row .text-text-dim")?.textContent).toBe(state);
  } finally {
    fetch.mockRestore();
    await page.close();
  }
});
