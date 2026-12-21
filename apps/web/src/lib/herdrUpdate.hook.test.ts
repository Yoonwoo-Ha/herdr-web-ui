import { afterEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import * as api from "./api.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useHerdrUpdate } from "./herdrUpdate.ts";

let page: Page | null = null;

afterEach(async () => {
  await page?.close();
  page = null;
});

it("clears Herdr update error and busy state when disabled", async () => {
  let resolve!: () => void;
  const pending = new Promise<void>((done) => { resolve = done; });
  const request = spyOn(api, "requestHerdrUpdate").mockReturnValue(pending);
  const read = spyOn(api, "fetchHerdrUpdate").mockReturnValue(new Promise(() => {}));
  page = openPage();
  let enabled = true;
  let hook!: ReturnType<typeof useHerdrUpdate>;
  const Probe = () => { hook = useHerdrUpdate(enabled); return null; };
  await page.render(createElement(Probe));
  let update!: Promise<void>;
  await act(async () => { update = hook.request(); });
  expect(hook.busy).toBe(true);
  enabled = false;
  await act(async () => { await page!.render(createElement(Probe)); });
  expect(hook.busy).toBe(false);
  expect(hook.error).toBeNull();
  await act(async () => { resolve(); await update; });
  request.mockRestore();
  read.mockRestore();
});
