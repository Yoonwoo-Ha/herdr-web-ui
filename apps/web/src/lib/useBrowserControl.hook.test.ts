import { afterEach, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { act, createElement, useState } from "react";
import type { ControlState } from "../../../../packages/protocol/browser-control.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useBrowserControl, type BrowserControlView } from "./useBrowserControl.ts";

let page: Page | undefined;
afterEach(async () => { await page?.close(); page = undefined; });

const driven = (seq: number): ControlState => ({
  seq, frame: { data: "data:image/jpeg;base64,AA", width: 1280, height: 800 },
  control: { panel_id: "p1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "t1", pane_id: "t1:p1" }, target_id: "x", holder: "agent", url: "https://example.com/", title: "", last_action: null, started_at: 1 },
});

/** a panel's control reads as the server gets them: each waits until the test answers it */
function server() {
  const reads: { after: number | undefined; signal: AbortSignal | undefined; answer: PromiseWithResolvers<ControlState> }[] = [];
  const requests = {
    controlState: (_id: string, after?: number, signal?: AbortSignal) => {
      const answer = Promise.withResolvers<ControlState>();
      reads.push({ after, signal, answer });
      return answer.promise;
    },
    input: async () => { throw new Error("not asked"); },
    handBack: async () => { throw new Error("not asked"); },
  };
  return { reads, requests };
}

async function mount(requests: ReturnType<typeof server>["requests"], pauseHidden = false) {
  page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  let view: BrowserControlView | null = null;
  let show: (panelId: string | null) => void = () => {};
  function Probe() {
    const [panelId, setPanelId] = useState<string | null>("p1");
    show = setPanelId;
    view = useBrowserControl(panelId, requests, pauseHidden);
    return null;
  }
  await page.render(createElement(Probe));
  return {
    get state() { return view?.state ?? null; },
    async show(panelId: string | null) { await act(async () => { show(panelId); }); },
    async hide(now: boolean) { hidden = now; await act(async () => { page!.window.document.dispatchEvent(new page!.window.Event("visibilitychange")); }); },
  };
}

it("forgets the page once it stops reading: back in view, nothing is shown, and nothing taken over, until a new read answers", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  expect(mounted.state?.seq).toBe(1);
  await mounted.show(null);
  await mounted.show("p1");
  expect(mounted.state).toBeNull();
  await act(async () => { reads.at(-1)!.answer.resolve(driven(2)); });
  expect(mounted.state?.seq).toBe(2);
});

it("forgets the page once the panel is closed", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  await act(async () => { reads[1]!.answer.reject(new ApiError("/api/browser-panels/p1/control", 404, "closed", "browser_panel_closed")); });
  expect(mounted.state).toBeNull();
});

it("reads nothing while the window is hidden, where asked to, and reads again once it shows", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests, true);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  expect(reads).toHaveLength(2);
  await mounted.hide(true);
  expect(reads[1]!.signal?.aborted).toBe(true);
  expect(reads).toHaveLength(2);
  await mounted.hide(false);
  expect(reads).toHaveLength(3);
  expect(reads[2]!.after).toBeUndefined();
});

it("keeps reading while the window is hidden where not asked to pause", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  await mounted.hide(true);
  expect(reads[1]!.signal?.aborted).toBe(false);
});
