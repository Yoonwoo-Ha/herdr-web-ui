import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { AlertWebhookSave, AlertWebhookView } from "../../../../packages/protocol/alert-webhook.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { ResolvedLanguageContext } from "../lib/settings-context.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AlertWebhookGroup } from "./AlertWebhookGroup.tsx";

const VIEW: AlertWebhookView = { configured: true, preset: "slack", target: "hooks.slack.com/…", chat_id: null, alerts: { input: true, done: "long" }, link: true, reachable_link: true, last_success_at: null, last_failure_at: null, last_error: null };

describe("the language of the chat webhook's messages", () => {
  let page: Page;
  let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  const saves: AlertWebhookSave[] = [];

  beforeEach(async () => {
    page = openPage();
    page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
    saves.length = 0;
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== "PUT") return Response.json(VIEW);
      const save = JSON.parse(init.body as string) as AlertWebhookSave;
      saves.push(save);
      return Response.json({ ...VIEW, alerts: save.alerts ?? VIEW.alerts });
    }, { preconnect: globalThis.fetch.preconnect }));
    await page.render(<SettingsProvider><ResolvedLanguageContext value="ko"><AlertWebhookGroup /></ResolvedLanguageContext></SettingsProvider>);
    await act(async () => { await Promise.resolve(); });
  });

  afterEach(async () => {
    try { await page.close(); } finally { fetch.mockRestore(); }
  });

  it("goes along with Save and with a changed choice", async () => {
    await act(async () => { document.querySelector<HTMLButtonElement>("button[type='submit']")!.click(); });
    await act(async () => { document.querySelector<HTMLElement>("[role='switch']")!.click(); });
    expect(saves.map((save) => save.alerts)).toEqual([
      { input: true, done: "long", language: "ko" },
      { input: false, done: "long", language: "ko" },
    ]);
  });
});
