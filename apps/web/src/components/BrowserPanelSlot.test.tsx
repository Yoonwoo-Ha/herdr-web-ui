import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { ControlState } from "../../../../packages/protocol/browser-control.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserPanelSlot } from "./BrowserPanelSlot.tsx";
import { WebPanelTabContext } from "./WebPanel.tsx";

const PAGE = "http://127.0.0.1:5173/shop";

let page: Page;
beforeEach(() => { page = openPage("http://127.0.0.1:7317/"); });
afterEach(() => page.close());

const driven = (seq: number, url: string, window = false): ControlState => ({ seq, frame: null, control: {
  panel_id: "bp_1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "page-1", holder: "agent",
  url, title: "", ...window && { window: true as const }, last_action: null, started_at: 1,
} });

it("says the address of a window in front of the page as long as there is one, for whoever signs in there", async () => {
  let answer = Promise.withResolvers<ControlState>();
  const reads = spyOn(host.browser, "controlState").mockImplementation(() => answer.promise);
  const says = async (state: ControlState): Promise<string | null> => {
    const { resolve } = answer;
    answer = Promise.withResolvers();
    await act(async () => { resolve(state); });
    return page.one(".web-panel-address").textContent;
  };
  try {
    await page.render(<SettingsProvider><WebPanelTabContext.Provider value={{ reloads: 0 }}>
      <BrowserPanelSlot page={PAGE} placed panelId="bp_1" watching={false} live={false} machines={[]} machineId="local" pane={{ pane_id: "w1:p1", tab_id: "w1:t1" }} close={() => undefined} />
    </WebPanelTabContext.Provider></SettingsProvider>);
    expect(await says(driven(1, PAGE))).toBe(PAGE);
    // one that has just come has none yet
    expect(await says(driven(2, "", true))).toBe("about:blank");
    expect(await says(driven(3, "https://accounts.example/sign-in", true))).toBe("https://accounts.example/sign-in");
    // and nothing of it once that has closed, also where the page went on by what was done there
    expect(await says(driven(4, "http://127.0.0.1:5173/account"))).toBe(PAGE);
  } finally { reads.mockRestore(); }
});
