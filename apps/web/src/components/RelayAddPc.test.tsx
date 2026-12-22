import { expect, it } from "bun:test";
import { act } from "react";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AddressForm } from "./RelayAddPc.tsx";

it("warns once before a typed public http address, and opens a home, tailnet or https one at once", async () => {
  const page = openPage();
  const opened: unknown[] = [];
  try {
    page.setGlobals({ Capacitor: {
      isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "HerdrShell", methods: [{ name: "open" }] }],
      nativePromise: async (_plugin: string, method: string, options: { url?: string }) => { if (method === "open") opened.push(options.url); return {}; },
    } });
    await page.render(<SettingsProvider><AddressForm label="Address" placeholder="" submit="Connect" /></SettingsProvider>);
    /** what submitting `typed` opened, and what the form said */
    const submit = async (typed: string) => {
      opened.length = 0;
      await page.type(page.one<HTMLInputElement>('input[name="address"]'), typed);
      await act(async () => { page.one<HTMLButtonElement>('button[type="submit"]').click(); });
      return [[...opened], page.container.querySelector('[role="alert"]')?.textContent ?? null];
    };
    for (const [typed, url] of [["192.168.0.10:7317", "http://192.168.0.10:7317/"], ["100.64.0.1:7317", "http://100.64.0.1:7317/"], ["http://studio:7317", "http://studio:7317/"], ["https://ovis.example.com", "https://ovis.example.com/"]]) {
      expect([typed, await submit(typed!)]).toEqual([typed, [[url], null]]);
    }
    const warning = (host: string) => `${host} is not on a tailnet or a home network, so plain http would send everything you type across the internet unencrypted. Use its https address, or open it again to go ahead.`;
    expect(await submit("8.8.8.8:7317")).toEqual([[], warning("8.8.8.8:7317")]);
    // another public address is warned about for itself
    expect(await submit("http://ovis.example.com")).toEqual([[], warning("ovis.example.com")]);
    expect(await submit("http://ovis.example.com")).toEqual([["http://ovis.example.com/"], null]);
  } finally { await page.close(); }
});
