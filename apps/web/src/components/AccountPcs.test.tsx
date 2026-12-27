import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openPage, reactProps, type Page } from "../lib/page.fixture.ts";

import type { MyPc } from "../../../../next/bridge/lib/account/myPcs.ts";
import type { PcStatus } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AccountPcList, AccountSignIn, CheckPcsButton, accountPcStateText, listedPcStateText } from "./AccountPcs.tsx";

const render = (node: ReturnType<typeof createElement>): string => {
  const saved = Object.getOwnPropertyDescriptor(navigator, "languages");
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
  try {
    return renderToStaticMarkup(createElement(SettingsProvider, { children: node }));
  } finally {
    if (saved) Object.defineProperty(navigator, "languages", saved);
    else Reflect.deleteProperty(navigator, "languages");
  }
};

describe("AccountSignIn", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  it("renders only the configured providers in order and marks the busy provider without unmounting the stack", () => {
    const idle = render(
      createElement(AccountSignIn, {
        onSignIn: () => {},
        error: null,
        providers: ["github", "google", "apple"],
      }),
    );
    expect(idle).toContain('data-provider="github"');
    expect(idle).toContain('data-provider="google"');
    expect(idle).toContain('data-provider="apple"');
    expect(idle).not.toContain('aria-busy="true"');

    const busy = render(
      createElement(AccountSignIn, {
        onSignIn: () => {},
        error: null,
        providers: ["github", "google", "apple"],
        busy: true,
        busyProvider: "google",
      }),
    );
    expect(busy).toContain('data-provider="google" aria-busy="true" disabled=""');
    expect(busy).toContain("account-provider-spinner");
    expect(busy).toContain("Continue with GitHub");
    expect(busy).toContain("Continue with Google");
    expect(busy).toContain("Continue with Apple");
    expect(busy.match(/disabled=""/g)).toHaveLength(3);
  });

  it("ignores a second provider click while busy", async () => {
    const tapped: string[] = [];
    await page.render(
      createElement(SettingsProvider, {
        children: createElement(AccountSignIn, {
          onSignIn: (p) => tapped.push(p),
          error: null,
          providers: ["github", "google"],
          busy: true,
          busyProvider: "github",
        }),
      }),
    );
    const buttons = page.container.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    for (const btn of buttons) {
      expect(btn.disabled).toBe(true);
      await act(async () => { btn.click(); });
      const { onClick } = reactProps(btn);
      if (typeof onClick !== "function") throw new Error("Missing provider click handler");
      await act(async () => { onClick(); });
    }
    expect(tapped).toEqual([]);
    await page.render(null);
  });

  it("renders an explicit Try again action and saved-pairings reassurance when sign-in fails", async () => {
    const html = render(
      createElement(AccountSignIn, {
        onSignIn: () => {},
        error: "The sign-in did not finish.",
        providers: ["github", "google"],
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("The PCs this device is paired with still work.");
    expect(html).toContain(">Try again</button>");

    const retried: string[] = [];
    await page.render(
      createElement(SettingsProvider, {
        children: createElement(AccountSignIn, {
          onSignIn: (p) => retried.push(p),
          error: "The sign-in did not finish.",
          providers: ["github", "google"],
        }),
      }),
    );
    const googleBtn = page.one('button[data-provider="google"]');
    await act(async () => { googleBtn.click(); });
    const retryBtn = page.one('button[data-action="retry-signin"]');
    await act(async () => { retryBtn.click(); });
    expect(retried).toEqual(["google", "google"]);
    await page.render(null);

    const redirectRetried: string[] = [];
    await page.render(
      createElement(SettingsProvider, {
        children: createElement(AccountSignIn, {
          onSignIn: (p) => redirectRetried.push(p),
          error: "The sign-in did not finish. Try again.",
          providers: ["github", "google"],
          failedProvider: "google",
        }),
      }),
    );
    const redirectRetryBtn = page.one('button[data-action="retry-signin"]');
    await act(async () => { redirectRetryBtn.click(); });
    expect(redirectRetried).toEqual(["google"]);
    await page.render(null);
  });

});

describe("CheckPcsButton", () => {
  it("uses the ghost button primitive and marks aria-busy while checking", () => {
    const idle = render(createElement(CheckPcsButton, { status: new Map(), onCheck: () => {} }));
    expect(idle).toMatch(/class="[^"]*\bbtn\b[^"]*\bbtn-ghost\b[^"]*\brelay-shell-check-btn\b[^"]*"/);
    expect(idle).not.toContain("aria-busy");

    const checkingStatus = new Map<string, PcStatus>([["a".repeat(32), { kind: "checking" }]]);
    const busy = render(createElement(CheckPcsButton, { status: checkingStatus, onCheck: () => {} }));
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain("disabled");
  });
});

const pc = (facts: Partial<MyPc> = {}): MyPc => ({
  server_id: "a".repeat(32), name: "Desk", last_seen_at: null, added_at: null,
  listed: true, paired: false, linked: false, outdated: false, offline: false, ...facts,
});

describe("AccountPcList", () => {
  it("says a paired PC this device saw too old needs an update though a check answers", () => {
    const desk = pc({ paired: true, outdated: true });
    const status = new Map<string, PcStatus>([[desk.server_id, { kind: "answered", route: "lan", rttMs: 8 }]]);
    const html = render(createElement(AccountPcList, { pcs: [desk], status }));
    expect(html).toContain('data-pc-state="update"');
    expect(html).not.toContain('data-connection="answered"');
  });

  it("renders the shared StatusDot inline glyph for each PC state instead of a custom dot span", () => {
    const html = render(
      createElement(AccountPcList, {
        pcs: [
          pc({ paired: true, linked: true }),
          pc({ server_id: "b".repeat(32) }),
          pc({ server_id: "c".repeat(32), outdated: true, paired: true }),
          pc({ server_id: "d".repeat(32), offline: true }),
        ],
      }),
    );
    expect(html).not.toContain("account-pc-dot");
    expect(html).toMatch(/<svg class="status-dot(?:\s[^"]*)?" data-state="ready" data-size="inline"/);
    expect(html).toMatch(/<svg class="status-dot(?:\s[^"]*)?" data-state="needs-you" data-size="inline"/);
    expect(html).toMatch(/<svg class="status-dot(?:\s[^"]*)?" data-state="offline" data-size="inline"/);
  });
});

describe("listedPcStateText", () => {
  const t = (key: string) => key;

  it("says a listed PC is in the account where no pairing can tell whether it waits for an approval", () => {
    // joined but never checked in: Checking… until its first check, as every list says it, then the pairing fact
    expect(listedPcStateText(pc({ joined: true }), t as never)).toBe("Checking… · In your account");
    expect(accountPcStateText(pc({ joined: true }), t as never)).toBe("Checking… · Needs approval");
  });

  // r14b: an add refused for an old sign-in left the PC listed, and this list already said it was in the account
  it("never says in your account for a PC that is only listed or admitted: it has not taken its place there", () => {
    expect(listedPcStateText(pc(), t as never)).toBe("Waiting to be added");
  });

  it("keeps what the directory itself knows", () => {
    expect(listedPcStateText(pc({ outdated: true }), t as never)).toBe("Update needed|pc state");
    expect(listedPcStateText(pc({ offline: true }), t as never)).toBe(accountPcStateText(pc({ offline: true }), t as never));
    expect(listedPcStateText(pc({ paired: true, linked: true }), t as never)).toBe("Ready");
  });
});
