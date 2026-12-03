import assert from "node:assert/strict";
import type { WebSocket } from "playwright-core";
import { paneSendText, tabCreate } from "../server/herdr/client.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRows } from "./shown-rows.ts";
import { pickTab } from "./tab-pick.ts";

declare global {
  interface Window {
    switchResult: Promise<{ contentMs: number; readyMs: number }>;
  }
}

const baseline = process.env["SWITCH_BASELINE"] === "1";

await withLiveBrowser({ tempPrefix: "ovis-terminal-switch-" }, async ({ root, origin, createWorkspace, openPage, shot }) => {
  const made = await createWorkspace({ cwd: root, label: "terminal-switch-fixture" });
  const workspace = made.workspace.workspace_id;
  const panes = [made.root_pane.pane_id];
  const tabs = new Map([[made.root_pane.pane_id, made.root_pane.tab_id]]);
  for (let i = 1; i < 5; i++) {
    const tab = await tabCreate({ workspaceId: workspace, label: `switch-${i}` });
    panes.push(tab.root_pane.pane_id);
    tabs.set(tab.root_pane.pane_id, tab.tab.tab_id);
  }
  for (let i = 0; i < panes.length; i++) {
    await paneSendText(panes[i]!, `printf '\\033[2J\\033[HOVIS-SWITCH-${i}\\n'\\n`.replace(/\\n$/, "\n"));
  }
  const storage = Object.fromEntries(panes.map((id) => [`ovis:view:${id}`, "terminal"]));
  for (const width of [1440, 390]) for (const theme of ["dark", "light"] as const) {
    const frames: { type: string; pane_id?: string; keep_size?: boolean }[] = [];
    const sockets: WebSocket[] = [];
    await openPage({
      viewport: { width, height: 900 },
      contextOptions: { isMobile: width === 390, hasTouch: width === 390 },
      theme,
      language: "en",
      settings: { releasePaneAway: false },
      storage,
      url: `${origin}/?pane=${encodeURIComponent(panes[0]!)}`,
      checkErrors: "no browser errors",
      beforeGoto: async (page) => {
        page.on("websocket", (ws) => {
          sockets.push(ws);
          ws.on("framesent", ({ payload }) => { frames.push(JSON.parse(String(payload))); });
        });
      },
    }, async ({ page }) => {
      const frame = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
      const ready = (id: string) => frame(id).locator("[data-pane-content]").waitFor();
      const select = async (id: string) => {
        await pickTab(page, tabs.get(id)!);
        await ready(id);
      };
      await ready(panes[0]!);
      const cold = frames.length;
      const viewStarted = Promise.withResolvers<void>();
      const viewTimeout = setTimeout(() => viewStarted.reject(new Error("the tab left behind never watched its pane")), 10_000);
      const onViewStart = ({ payload }: { payload: string | Buffer }) => {
        const message = JSON.parse(String(payload));
        if (message.type === "watch" && message.pane_id === panes[0]) viewStarted.resolve();
      };
      for (const socket of sockets) socket.on("framesent", onViewStart);
      try {
        await select(panes[1]!);
        await viewStarted.promise;
      } finally {
        clearTimeout(viewTimeout);
        for (const socket of sockets) socket.off("framesent", onViewStart);
      }
      const order = frames.slice(cold).map((sent) => `${sent.type}:${sent.pane_id}`);
      assert.ok(order.indexOf(`attach:${panes[1]}`) !== -1 && order.indexOf(`attach:${panes[1]}`) < order.indexOf(`watch:${panes[0]}`),
        `a cold switch attaches the selected pane before the left tab watches: ${order.join(", ")}`);
      await select(panes[0]!);
      const start = frames.length;
      const samples: { contentMs: number; readyMs: number }[] = [];
      for (let i = 0; i < 10; i++) {
        const index = i % 2 === 0 ? 1 : 0;
        const id = panes[index]!;
        await page.evaluate(({ id, marker, shown }) => {
          window.switchResult = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("switch did not paint")), 10_000);
            document.addEventListener("pointerdown", () => {
              const start = performance.now();
              let contentMs: number | null = null;
              const check = () => {
                const frame = document.querySelector(`[data-layout-pane="${id}"]`);
                const rows = frame?.querySelector(shown);
                const visible = frame && getComputedStyle(frame).visibility === "visible";
                if (visible && rows?.textContent?.includes(marker)) contentMs ??= performance.now() - start;
                if (contentMs !== null && frame?.querySelector("[data-pane-content]")) {
                  clearTimeout(timeout);
                  resolve({ contentMs, readyMs: performance.now() - start });
                } else requestAnimationFrame(check);
              };
              requestAnimationFrame(check);
            }, { once: true, capture: true });
          });
        }, { id, marker: `OVIS-SWITCH-${index}`, shown: shownRows() });
        await select(id);
        samples.push(await page.evaluate(() => window.switchResult));
      }
      const warm = frames.slice(start);
      console.log(JSON.stringify({ width, theme, baseline, samples, attaches: warm.filter((frame) => frame.type === "attach").length, detaches: warm.filter((frame) => frame.type === "detach").length }));
      if (!baseline) {
        // A hidden tab holds no attach, and so no input: only the tab on screen is attached.
        const attached = new Set<string>();
        for (const sent of frames) {
          if (sent.type === "attach" && sent.pane_id) attached.add(sent.pane_id);
          if (sent.type === "detach" && sent.pane_id) attached.delete(sent.pane_id);
        }
        assert.deepEqual([...attached], [panes[0]], "only the tab on screen holds the pane's attach");
        // its screen stays current through herdr's read-only view instead
        assert.ok(warm.some((sent) => sent.type === "watch" && sent.pane_id === panes[1]), "a hidden recent tab watches its pane");
      }
      await shot(page, `terminal-switch-${width}-${theme}.png`);
      if (!baseline) {
        const hidden = `OVIS-HIDDEN-${width}-${theme}`;
        const delivered = Promise.withResolvers<void>();
        const deliveredTimeout = setTimeout(() => delivered.reject(new Error("the hidden tab's view never received the output")), 10_000);
        const onView = ({ payload }: { payload: string | Buffer }) => {
          const message = JSON.parse(String(payload));
          if (message.type === "watch-data" && message.pane_id === panes[1] && String(message.data).includes(hidden)) delivered.resolve();
        };
        for (const socket of sockets) socket.on("framereceived", onView);
        try {
          await paneSendText(panes[1]!, `printf 'OVIS-HIDDEN-%s\\n' ${width}-${theme}\n`);
          await delivered.promise;
        } finally {
          clearTimeout(deliveredTimeout);
          for (const socket of sockets) socket.off("framereceived", onView);
        }
        assert.equal(await frame(panes[1]!).locator(shownRows(), { hasText: hidden }).count(), 0, "a hidden tab does not parse its view");
        await select(panes[1]!);
        await frame(panes[1]!).locator(shownRows(), { hasText: hidden }).waitFor({ state: "attached" });
        await select(panes[0]!);
        const evicting = frames.length;
        for (const id of panes.slice(2)) await select(id);
        await frame(panes[1]!).waitFor({ state: "detached" });
        assert.ok(frames.slice(evicting).some((frame) => frame.type === "unwatch" && frame.pane_id === panes[1]), "eviction stops the tab's view");
        assert.equal(await page.locator("[data-layout-pane]").count(), 4, "the existing four-tab bound holds");
        const watching = new Set<string>();
        for (const sent of frames) {
          if (sent.type === "watch" && sent.pane_id) watching.add(sent.pane_id);
          if (sent.type === "unwatch" && sent.pane_id) watching.delete(sent.pane_id);
        }
        const phone = width === 390;
        assert.deepEqual([...watching].sort(), (phone ? [panes[3]!] : [panes[0]!, panes[2]!, panes[3]!]).sort(), "only the most recent hidden tabs watch");
        const away = new Set(panes.slice(phone ? 3 : 2, 4));
        const released = Promise.withResolvers<void>();
        const timeout = setTimeout(() => released.reject(new Error("cached views were not stopped")), 5000);
        const observe = ({ payload }: { payload: string | Buffer }) => {
          const message = JSON.parse(String(payload));
          if (message.type === "unwatch") away.delete(message.pane_id);
          if (away.size === 0) released.resolve();
        };
        for (const socket of sockets) socket.on("framesent", observe);
        try {
          await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
            window.dispatchEvent(new Event("blur"));
          });
          await released.promise;
        } finally {
          clearTimeout(timeout);
          for (const socket of sockets) socket.off("framesent", observe);
        }
        const watched = new Set(panes.slice(phone ? 3 : 2, 4));
        const rewatched = Promise.withResolvers<void>();
        const rewatchTimeout = setTimeout(() => rewatched.reject(new Error("cached views did not start again on focus")), 5000);
        const onWatch = ({ payload }: { payload: string | Buffer }) => {
          const message = JSON.parse(String(payload));
          if (message.type === "watch") watched.delete(message.pane_id);
          if (watched.size === 0) rewatched.resolve();
        };
        for (const socket of sockets) socket.on("framesent", onWatch);
        try {
          await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
            window.dispatchEvent(new Event("focus"));
          });
          await rewatched.promise;
        } finally {
          clearTimeout(rewatchTimeout);
          for (const socket of sockets) socket.off("framesent", onWatch);
        }
      }
    });
  }
});
