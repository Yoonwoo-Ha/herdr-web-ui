/**
 * Regression: live actionable prompts (UnconfirmedPcNotices, RelayPairingPrompt, PendingKeys)
 * rendered in `.pane-column` must never sit underneath a fixed relay pairing card at phone or
 * desktop viewports, regardless of whether passive notices (e.g. DevicePairedNotice) are
 * present or dismissed inside NoticeSlot.
 */
import { fileURLToPath } from "node:url";
import { act, createElement as h } from "react";
import { DevicePairedNotice } from "../apps/web/src/components/DevicePairedNotice.tsx";
import { NoticeSlot } from "../apps/web/src/components/NoticeSlot.tsx";
import { PendingKeys } from "../apps/web/src/components/PendingKeys.tsx";
import { RelayPairingPrompt } from "../apps/web/src/components/RelayPairingPrompt.tsx";
import { UnconfirmedPcNotices } from "../apps/web/src/components/UnconfirmedPcNotices.tsx";
import { openPage } from "../apps/web/src/lib/page.fixture.ts";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";
import { withBrowser, withBrowserPage } from "./browser-page.ts";
import { buildFixtureCss } from "./fixture-css.ts";

const CSS_FILES = [
  "styles.css",
  "components/SettingsControls.css",
  "components/UpdateControls.css",
  "components/DevicePairedNotice.css",
  "components/PendingKeys.css",
  "components/RelayPairingPrompt.css",
  "components/NoticeSlot.css",
];

const UTILITY_FILES = [
  "components/DevicePairedNotice.tsx",
  "components/PendingKeys.tsx",
  "components/RelayPairingPrompt.tsx",
  "components/UnconfirmedPcNotices.tsx",
];

const webPath = (file: string): string => fileURLToPath(new URL(`../apps/web/src/${file}`, import.meta.url));
const styles = await buildFixtureCss({
  legacyCssFiles: CSS_FILES.map(webPath),
  files: UTILITY_FILES.map(webPath),
});

interface Combo {
  readonly label: string;
  readonly paired: boolean;
  readonly pcCount: 0 | 1 | 2;
  readonly relayCount: 0 | 1;
  readonly pendingKeys: boolean;
}

const COMBOS: readonly Combo[] = [
  // Full 2 x 3 x 2 matrix: paired (dismissed/undismissed) x 0-2 live PCs x 0-1 relay prompts
  ...[false, true].flatMap((paired) =>
    ([0, 1, 2] as const).flatMap((pcCount) =>
      ([0, 1] as const)
        .filter((relayCount) => pcCount > 0 || relayCount > 0)
        .map((relayCount) => ({
          label: `paired=${paired ? 1 : 0},pcs=${pcCount},relay=${relayCount},keys=0`,
          paired,
          pcCount,
          relayCount,
          pendingKeys: false,
        })),
    ),
  ),
  // Plus PendingKeys alongside live PC + relay prompt + paired notice
  { label: "paired=1,pcs=1,relay=1,keys=1", paired: true, pcCount: 1, relayCount: 1, pendingKeys: true },
  { label: "paired=0,pcs=0,relay=1,keys=1", paired: false, pcCount: 0, relayCount: 1, pendingKeys: true },
];

const VIEWPORTS: readonly { readonly width: number; readonly height: number; readonly phone: boolean }[] = [
  { width: 390, height: 610, phone: true },
  { width: 390, height: 844, phone: true },
  { width: 1280, height: 800, phone: false },
];

async function renderFixtureHtml(width: number, height: number, combo: Combo): Promise<string> {
  const page = openPage();
  const globals = [
    "Event", "CustomEvent", "MouseEvent", "HTMLElement", "Node", "Element",
    "MutationObserver", "localStorage", "sessionStorage", "history", "location",
    "requestAnimationFrame", "cancelAnimationFrame",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  try {
    for (const key of globals) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      const val = (page.window as unknown as Record<string, unknown>)[key];
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value: typeof val === "function" && key.endsWith("Frame") ? (val as Function).bind(page.window) : val,
      });
    }
    page.window.happyDOM.setViewport({ width, height });

    const now = Date.now();
    const iso = (deltaMs: number) => new Date(now + deltaMs).toISOString();
    const pcs = Array.from({ length: combo.pcCount }, (_, i) => {
      const ch = String.fromCharCode(97 + i);
      const deltaMs = i === 0 ? 180_000 : 30_000;
      return {
        server_id: ch.repeat(32),
        listing_id: ch.repeat(32),
        label: `Workstation ${ch.toUpperCase()}`,
        unconfirmed: true,
        added_at: iso(deltaMs - 600_000),
        asking_until: iso(deltaMs),
      };
    });
    const loaded = Promise.withResolvers<void>();
    const service = {
      session: async () => ({ account: "fixture", provider: "github" as const }),
      forSignIn: () => ({
        ownSignIn: async () => true,
        listUnconfirmedPcs: async () => { loaded.resolve(); return pcs; },
      }),
    };
    const pairings = Array.from({ length: combo.relayCount }, (_, i) => ({
      id: `relay-${i}`,
      label: `Phone ${i + 1}`,
      digits: "482910",
      left_ms: 120_000,
      expires_at: iso(120_000),
    }));
    const pairedEvents = combo.paired
      ? [{ type: "device-paired" as const, device_id: "dev-y", label: "Yesterday's phone", event_id: "y", enrolled_at: iso(-120_000) }]
      : [];
    const pendingKeys = combo.pendingKeys
      ? [{ id: "key-1", label: "Tablet", fingerprint: "F1-1234", via: "relay" as const, redeemed_at: iso(-10_000), slots: { used: 1, of: 5 } }]
      : [];

    await page.render(h(
      SettingsProvider,
      null,
      h(
        "div",
        { className: "app" },
        h("header", { className: "app-header" }),
        h(
          "div",
          { className: "app-body" },
          h(
            "div",
            { className: "pane-column" },
            combo.relayCount > 0 ? h(RelayPairingPrompt, { pairings }) : null,
            combo.pcCount > 0 ? h(UnconfirmedPcNotices, { service: service as never, enabled: true, now: () => now }) : null,
            combo.pendingKeys ? h(PendingKeys, { pending: pendingKeys, onDecline: () => {} }) : null,
            h("div", { className: "pane-split" }, h("div", { className: "pane-slot is-active" })),
            h(
              NoticeSlot,
              null,
              pairedEvents.length > 0 ? h(DevicePairedNotice, { events: pairedEvents, onOpen: () => {}, onDismiss: () => {} }) : null,
            ),
          ),
        ),
      ),
    ));
    if (combo.pcCount > 0) await act(async () => { await loaded.promise; });
    return page.window.document.body.innerHTML;
  } finally {
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

interface TargetCheck {
  readonly kind: string;
  readonly text: string;
  readonly visiblePct: number;
  readonly centerOk: boolean;
  readonly blocker: string | null;
  readonly rect: readonly [number, number, number, number];
}

const rendered = new Map<string, string>();
for (const vp of VIEWPORTS) {
  for (const combo of COMBOS) {
    rendered.set(`${vp.width}x${vp.height}:${combo.label}`, await renderFixtureHtml(vp.width, vp.height, combo));
  }
}

const failures: string[] = [];

await withBrowser(undefined, async (browser) => {
  for (const vp of VIEWPORTS) {
    await withBrowserPage(browser, { width: vp.width, height: vp.height, phone: vp.phone }, async ({ page }) => {
      for (const combo of COMBOS) {
        const html = rendered.get(`${vp.width}x${vp.height}:${combo.label}`)!;
        await page.setContent(`<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style>${html}`);
        const checks = await page.evaluate((): TargetCheck[] => {
          const selectors = [
            { kind: "pc-question", selector: "[data-unconfirmed-pc] .device-notice-text > span:first-child" },
            { kind: "pc-name", selector: "[data-unconfirmed-pc] .device-notice-text > span:nth-child(2)" },
            { kind: "pc-action", selector: "[data-unconfirmed-pc] button" },
            { kind: "relay-text", selector: '[data-testid="relay-pairing-prompt"] .device-notice-text' },
            { kind: "relay-action", selector: '[data-testid="relay-pairing-prompt"] button' },
            { kind: "pending-key-name", selector: ".pending-keys .connect-found-name" },
            { kind: "pending-key-action", selector: ".pending-keys li button" },
          ];
          const results: TargetCheck[] = [];
          for (const { kind, selector } of selectors) {
            for (const el of document.querySelectorAll<HTMLElement>(selector)) {
              el.scrollIntoView({ block: "nearest", inline: "nearest" });
              const r = el.getBoundingClientRect();
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              const hit = document.elementFromPoint(cx, cy);
              const centerOk = hit !== null && (el.contains(hit) || hit.contains(el));
              let visible = 0;
              let total = 0;
              for (let x = Math.ceil(r.left) + 1; x < Math.floor(r.right); x += 4) {
                for (let y = Math.ceil(r.top) + 1; y < Math.floor(r.bottom); y += 4) {
                  total += 1;
                  const sample = document.elementFromPoint(x, y);
                  if (sample !== null && (el.contains(sample) || sample.contains(el))) visible += 1;
                }
              }
              const visiblePct = total === 0 ? 0 : Math.round((100 * visible) / total);
              const blocker = centerOk
                ? null
                : hit === null
                  ? "outside-viewport"
                  : hit.closest(".relay-pairing-prompt")
                    ? "relay-pairing-prompt"
                    : hit.className || hit.tagName;
              results.push({
                kind,
                text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40),
                visiblePct,
                centerOk,
                blocker,
                rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
              });
            }
          }
          return results;
        });

        for (const check of checks) {
          if (!check.centerOk || check.visiblePct < 90) {
            failures.push(
              `${vp.width}x${vp.height} [${combo.label}] ${check.kind} "${check.text}": ${check.visiblePct}% visible, centerOk=${check.centerOk}, blocker=${check.blocker}, rect=${check.rect.join(",")}`,
            );
          }
        }
      }
    });
  }
});

if (failures.length > 0) {
  console.error(`FAIL notice-prompt-geometry (${failures.length} occluded controls):`);
  for (const line of failures.slice(0, 15)) console.error(`  - ${line}`);
  process.exit(1);
}

console.log(`PASS notice-prompt-geometry: ${VIEWPORTS.length * COMBOS.length} viewport/combination matrices verified with zero overlap`);
