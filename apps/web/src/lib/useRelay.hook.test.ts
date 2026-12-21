import { afterEach, expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import * as api from "./api.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useRelay } from "./useRelay.ts";

const ONLINE: RelayStatus = { phase: "online", relay: "wss://relay.ovis.example", app: "https://app.ovis.example", sessions: 0, blocked: null, error: null };

let page: Page | null = null;

afterEach(async () => {
  jest.useRealTimers();
  await page?.close();
  page = null;
});

it("keeps the last relay status after the route is found unsupported", async () => {
  jest.useFakeTimers();
  const read = spyOn(api, "fetchRelay")
    .mockResolvedValueOnce(ONLINE)
    .mockRejectedValueOnce(new ApiError("/api/relay", 404, "missing", "not_found"));
  page = openPage();
  let hook!: ReturnType<typeof useRelay>;
  await page.render(createElement(() => { hook = useRelay(); return null; }));
  await act(async () => {});
  expect(hook.status).toEqual(ONLINE);
  jest.advanceTimersByTime(15_000);
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  expect(hook.unsupported).toBe(true);
  expect(hook.status).toEqual(ONLINE);
  read.mockRestore();
});
