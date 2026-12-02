import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import { MachineSessionsProvider } from "./machineSessionContext.tsx";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { useHostsBrowser } from "./desktopBrowser.ts";

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

function Shown({ machineId, sessions }: { machineId: string; sessions?: MachineSessionRegistry }) {
  return createElement("output", null, useHostsBrowser(machineId, sessions) ? "hosts" : "none");
}

test("follows a PC's connection saying it runs a browser after the page first drew", async () => {
  let hosts = false;
  const handlers = new Set<(message: { type: string }) => void>();
  const socket = { hostsBrowser: () => hosts, offersBrowserDownload: () => false, on: (handler: (message: { type: string }) => void) => { handlers.add(handler); return () => handlers.delete(handler); } };
  const sessions = { peek: (id: string) => id === "p620" ? { socket } : undefined, retainMachines: () => {}, closeAll: () => {} } as unknown as MachineSessionRegistry;
  await page.render(createElement(MachineSessionsProvider, { machineIds: [], sessions, children: createElement(Shown, { machineId: "p620" }) }));
  expect(page.one("output").textContent).toBe("none");
  hosts = true;
  await act(async () => { for (const handler of handlers) handler({ type: "features" }); });
  expect(page.one("output").textContent).toBe("hosts");
  await page.render(null);
  expect(handlers.size).toBe(0);
  // App holds the provider it draws: it hands its own registry in, above any provider
  hosts = false;
  await page.render(createElement(Shown, { machineId: "p620", sessions }));
  expect(page.one("output").textContent).toBe("none");
  hosts = true;
  await act(async () => { for (const handler of handlers) handler({ type: "snapshot" }); });
  expect(page.one("output").textContent).toBe("hosts");
});
