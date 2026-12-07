import { expect, it } from "bun:test";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import { openPage } from "../lib/page.fixture.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RelayShell } from "./RelayShell.tsx";
import { ShellPcs } from "./ShellPcs.tsx";

it("the accountless saved-PC list and the sidebar both keep the last answer during a recheck", async () => {
  const { publicKey } = generateKeyPair();
  const server_id = deriveServerId(publicKey);
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const device = { server_id, server_public_key: exportPublicKey(publicKey), name: "Desk", relay: "wss://relay.example",
    device_id: "paired", private_key: key.privateKey, public_spki: "fixture", label: "Phone" };
  const status = new Map<string, PcStatus>([[server_id, { kind: "checking", previous: { kind: "answered", route: "lan", rttMs: 8 } }]]);
  const noop = () => {};
  const page = openPage("https://app.ovis.sh/");
  try {
    await page.render(<SettingsProvider><RelayShell state={{ kind: "list", devices: [device] }} scoped={false} iosTab={false} pcStatus={status}
      onPair={noop} onRetry={noop} onCancel={noop} onBack={noop} onForget={noop} onUpdate={noop} onMatch={noop}
      onCodeStart={noop} onCodeSubmit={noop} onCodeMatch={noop} /></SettingsProvider>);
    const glyph = `a[href="/s/${server_id}/"] .status-dot`;
    const saved = page.one(glyph).getAttribute("data-state");
    await page.render(<SettingsProvider><ShellPcs pcs={[{ server_id, name: device.name }]} status={status} accountOff={new Set()} recheck={noop} /></SettingsProvider>);
    expect({ saved, sidebar: page.one(glyph).getAttribute("data-state") }).toEqual({ saved: "ready", sidebar: "ready" });
  } finally {
    await page.close();
  }
});
