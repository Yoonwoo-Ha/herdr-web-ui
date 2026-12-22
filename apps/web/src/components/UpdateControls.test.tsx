import { describe, expect, it, spyOn } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED, MIN_HC_VERSION } from "../../../../packages/protocol/hc-version.ts";
import { DESKTOP_APP_UPDATES, type InstalledNotes, type UpdateNotes, type UpdateStatus } from "../../../../packages/protocol/update.ts";
import * as desktopUpdate from "../lib/desktopUpdate.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { withGlobals, withLanguages } from "../lib/test-helpers.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import * as herdrUpdate from "../lib/herdrUpdate.ts";
import { SettingsBare } from "./SettingsControls.tsx";
import { DesktopUpdateNotice, HerdrUpdateControls, UpdateControls, UpdateNotice } from "./UpdateControls.tsx";

Object.assign(globalThis, { __APP_VERSION__: "0.4.22" });

const blocked: UpdateStatus = {
  managed: true, auto_update: false, phase: "idle", current_revision: "c4418bca", latest_revision: "c4418bca",
  current_version: "0.4.22", latest_version: "0.4.22", available: false, checked_at: null,
  blocked_reason: "Switch the source checkout to main to update.", error: null,
};

const updates = (status: UpdateStatus): UpdatesModel => ({
  status, error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null,
  request: async () => undefined, failure: null, offered: null,
} as unknown as UpdatesModel);

const render = (bare: boolean, model = updates(blocked)): string => withLanguages(["en"], () =>
  renderToStaticMarkup(createElement(SettingsProvider, null,
    createElement(SettingsBare.Provider, { value: bare }, createElement(UpdateControls, { updates: model })))));

const heading = (html: string): string => /<h3 id="settings-updates-title"[^>]*>/.exec(html)?.[0] ?? "";

describe("the Updates section's heading", () => {
  it("is out of sight inside About's joined card", () => {
    expect(heading(render(true))).toContain('class="visually-hidden"');
  });

  it("stays a visible caption on a page with captions", () => {
    const shown = heading(render(false));
    expect(shown).not.toBe("");
    expect(shown).not.toContain("visually-hidden");
  });
});

describe("the update offer line", () => {
  const offer = (revision: string, closed: string | null, model?: Partial<UpdatesModel>): string => withLanguages(["en"], () => withGlobals(
    { window: { localStorage: { getItem: (key: string) => key === "ovis:update-offer-closed" ? closed : null } } },
    () => {
      const status = { ...blocked, blocked_reason: null, available: true, latest_version: "0.4.23", latest_revision: revision };
      return renderToStaticMarkup(createElement(SettingsProvider, null,
        createElement(UpdateNotice, { updates: { ...updates(status), ...model }, onOpen: () => undefined })));
    },
  ));

  it("can be closed, and stays closed for that release only", () => {
    expect(offer("aaaa111", null)).toContain('aria-label="Dismiss"');
    expect(offer("aaaa111", "aaaa111")).toBe("");
    expect(offer("bbbb222", "aaaa111")).toContain("Ovis v0.4.23 is available.");
  });

  it("keeps a failed install on the line, with no Close", () => {
    const html = offer("aaaa111", "aaaa111", { error: "The release server could not be reached." });
    expect(html).toContain("The update could not be installed.");
    expect(html).not.toContain('aria-label="Dismiss"');
  });
});

describe("an update the PC's Bun is too old for", () => {
  const sentence = "Ovis 0.5.19 needs Bun 1.5 or newer; this PC has 1.4.2. Run `bun upgrade` on the PC, then press Update and restart.";
  const failed = (error: string): UpdatesModel => updates({ ...blocked, blocked_reason: null, phase: "error", available: true, latest_version: "0.5.19", latest_revision: "aaaa111", revision_bound_install: true, error });
  const shown = (language: "en" | "ko" | "ja" | "zh", error: string) => withLanguages([language], () => [
    renderToStaticMarkup(createElement(SettingsProvider, null, createElement(UpdateControls, { updates: failed(error) }))),
    renderToStaticMarkup(createElement(SettingsProvider, null, createElement(UpdateNotice, { updates: failed(error), onOpen: () => undefined }))),
  ]);

  it.each([
    ["en", sentence],
    ["ko", "Ovis 0.5.19에는 Bun 1.5 이상이 필요한데 이 PC의 Bun은 1.4.2입니다."],
    ["ja", "Ovis 0.5.19 には Bun 1.5 以降が必要ですが、この PC の Bun は 1.4.2 です。"],
    ["zh", "Ovis 0.5.19 需要 Bun 1.5 或更高版本，而此 PC 上是 1.4.2。"],
  ] as const)("says what the PC needs in Settings and on the line, in %s", (language, words) => {
    for (const html of shown(language, sentence)) {
      expect(html).toContain(words);
      expect(html).toContain("`bun upgrade`");
    }
  });

  it("finds it behind the command an older updater puts in front, and leaves that out", () => {
    for (const html of shown("en", `/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${sentence}`)) {
      expect(html).toContain(sentence);
      expect(html).not.toContain("typecheck.ts");
    }
  });

  it.each([
    ["en", "Ovis needs herdr-core 0.1.23 or newer. Run `herdr-core update` on the PC, then press Update and restart."],
    ["ko", "Ovis에는 herdr-core 0.1.23 이상이 필요합니다. PC에서 `herdr-core update`를 실행한 뒤"],
    ["ja", "Ovis には herdr-core 0.1.23 以降が必要です。PC で `herdr-core update` を実行してから"],
    ["zh", "Ovis 需要 herdr-core 0.1.23 或更高版本。请在 PC 上运行 `herdr-core update`，"],
  ] as const)("says the PC's herdr-core is too old, whichever way the update learned it, in %s", (language, words) => {
    const before = `/home/u/.bun/bin/bun --bun run failed: $ bun scripts/typecheck.ts\n${HC_UPDATE_FIRST}`;
    const atStart = `${HC_UPDATE_REQUIRED} Previous version restored.`;
    for (const error of [before, atStart]) for (const html of shown(language, error.replaceAll(MIN_HC_VERSION, "0.1.23"))) expect(html).toContain(words);
  });

  it("wraps on the line, where any other failure is one line and a Details button", () => {
    expect(shown("en", sentence)[1]).toContain('class="update-notice is-line is-warning"');
    expect(shown("en", "bun run build failed: 1")[1]).toContain("The update could not be installed.");
  });

  it("asks for a restart where Bun was replaced under Ovis", () => {
    for (const html of shown("ko", "Bun was replaced on this PC after Ovis started. Restart Ovis there, then press Update and restart.")) expect(html).toContain("PC에서 Ovis를 다시 시작한 뒤");
  });
});

describe("update failure announcements", () => {
  it.each(["request", "server", "offer"] as const)("announces a %s failure beside its recovery controls", (source) => {
    const model = updates({ ...blocked, blocked_reason: null });
    if (source === "request") model.error = "The release server could not be reached.";
    if (source === "server") model.status = { ...blocked, error: "The downloaded release could not be verified." };
    if (source === "offer") model.failure = "offer-changed";
    const html = render(true, model);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Check for updates");
  });

  it("keeps an offer this server can install only after a restart polite, as the header's line does", () => {
    const model = { ...updates({ ...blocked, blocked_reason: null, available: true, latest_version: "0.4.23", latest_revision: "bbbb222" }), failure: "restart" } as unknown as UpdatesModel;
    const html = render(true, model);
    expect(html).not.toContain('role="alert"');
    expect(html).toContain("Restart Ovis on this PC to update from here");
  });

  it("keeps an ordinary update check polite", () => {
    const html = render(true, { ...updates({ ...blocked, blocked_reason: null }), busy: true });
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('role="status"');
  });

  it.each(["request", "output"] as const)("announces a runtime update %s failure", (source) => {
    using _hook = spyOn(herdrUpdate, "useHerdrUpdate").mockReturnValue({
      status: { supported: true, phase: source === "output" ? "error" : "idle", server_version: "1.0", binary_version: "1.0", stale: false, output: source === "output" ? "Download failed" : null, finished_at: null },
      error: source === "request" ? "The update request was refused" : null,
      busy: false, request: async () => undefined,
    });
    const html = withLanguages(["en"], () => renderToStaticMarkup(createElement(SettingsProvider, null,
      createElement(HerdrUpdateControls, { enabled: true, herdrVersion: "1.0" }))));
    expect(html).toContain('role="alert"');
    expect(html).toContain(source === "request" ? "The update request was refused" : "Download failed");
  });

  it.each(["Download failed", ""])("announces a refused retry once, not again with the failed update's output (%p) still shown", (output) => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    const hook = spyOn(herdrUpdate, "useHerdrUpdate").mockReturnValue({
      status: { supported: true, phase: "error", server_version: "1.0", binary_version: "1.0", stale: false, output, finished_at: null },
      error: "The update request was refused", busy: false, request: async () => undefined,
    });
    try {
      const html = renderToStaticMarkup(createElement(SettingsProvider, null,
        createElement(HerdrUpdateControls, { enabled: true, herdrVersion: "1.0" })));
      expect(html.match(/role="alert"/g)).toHaveLength(1);
      expect(html).toMatch(/role="alert">The update request was refused/);
      expect(html).toContain(output || "printed nothing");
    } finally {
      hook.mockRestore();
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });

  it.each([true, false])("announces a runtime update that failed without output (bare %p)", (bare) => {
    using _hook = spyOn(herdrUpdate, "useHerdrUpdate").mockReturnValue({
      status: { supported: true, phase: "error", server_version: "1.0", binary_version: "1.0", stale: false, output: null, finished_at: null },
      error: null, busy: false, request: async () => undefined,
    });
    const html = withLanguages(["en"], () => renderToStaticMarkup(createElement(SettingsProvider, null,
      createElement(SettingsBare.Provider, { value: bare }, createElement(HerdrUpdateControls, { enabled: true, herdrVersion: "1.0" })))));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Update herdr");
  });
});

describe("About's row for the desktop app itself", () => {
  const desktopServer = updates({ ...blocked, managed: false, blocked_reason: DESKTOP_APP_UPDATES });
  const idle: desktopUpdate.AppUpdate = { version: "0.5.8", phase: "idle", update: null, percent: null, error: null, channel: null };
  const row = (state: desktopUpdate.AppUpdate | null, model = desktopServer): string => {
    using _hook = spyOn(desktopUpdate, "useDesktopAppUpdate").mockReturnValue(state && { state, installing: false, check: () => undefined, install: () => undefined, setChannel: null });
    return render(true, model);
  };

  it("puts the app's version and Check for updates where the sentence said updates come with the app", () => {
    const html = row(idle);
    expect(html).toContain("Running v0.5.8");
    expect(html).toMatch(/<button type="button" class="btn">Check for updates<\/button>/);
    expect(html).not.toContain("updates come with the app");
  });

  it("keeps the sentence in a browser, where there is no app to check", () => {
    expect(row(null)).toContain("updates come with the app");
  });

  it("is the server's own row on a server that is not the app's", () => {
    const html = row(idle, updates({ ...blocked, blocked_reason: null }));
    expect(html).toContain("Running v0.4.22");
    expect(html).not.toContain("Running v0.5.8");
  });

  it("holds Check for updates while it checks and downloads, with the download's progress", () => {
    expect(row({ ...idle, phase: "checking" })).toMatch(/Checking for updates…<\/span><button type="button" class="btn" disabled="">Check for updates<\/button>/);
    const downloading = row({ ...idle, phase: "downloading", update: "0.5.9", percent: 42 });
    expect(downloading).toContain("Downloading Ovis 0.5.9… 42%");
    expect(downloading).toContain('disabled="">Check for updates');
    expect(row({ ...idle, phase: "downloading", update: "0.5.9" })).toContain("Downloading Ovis 0.5.9…<");
  });

  it("offers Restart to Update once the app holds the update", () => {
    const html = row({ ...idle, phase: "ready", update: "0.5.9" });
    expect(html).toContain("Ovis 0.5.9 is ready.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary">Restart to Update<\/button>/);
    expect(html).not.toContain(">Check for updates<");
  });

  it("says a failed check in one line, the whole error in its title, and offers the check again", () => {
    const html = row({ ...idle, phase: "failed", error: "net::ERR_INTERNET_DISCONNECTED\n    at SimpleURLLoaderWrapper" });
    expect(html).toContain('role="alert"');
    expect(html).toContain(">The update did not go through: net::ERR_INTERNET_DISCONNECTED<");
    expect(html).toContain('title="net::ERR_INTERNET_DISCONNECTED');
    expect(html).toContain(">Check for updates<");
  });

  it("offers no check from a build that does not update itself", () => {
    const html = row({ ...idle, phase: "off" });
    expect(html).toContain("This build of the app does not update itself.");
    expect(html).not.toContain("<button");
  });
});

describe("the desktop app's update line", () => {
  const line = (update: Parameters<typeof DesktopUpdateNotice>[0]["update"], language = "en"): string => withLanguages([language], () =>
    renderToStaticMarkup(createElement(SettingsProvider, null, createElement(DesktopUpdateNotice, { update }))));
  const ready = { version: "0.5.3", installing: false, install: () => undefined, close: () => undefined };

  it("names the version, with Restart to Update and a Close", () => {
    const html = line(ready);
    expect(html).toContain('class="update-notice is-line"');
    expect(html).toContain("Ovis 0.5.3 is ready.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary">Restart to Update<\/button>/);
    expect(html).toContain('aria-label="Dismiss"');
  });

  it("holds its button while the app installs", () => {
    expect(line({ ...ready, installing: true })).toMatch(/<button type="button" class="btn btn-primary" disabled="">Restart to Update<\/button>/);
  });

  it("is not drawn with no update, a closed line or in a browser", () => {
    expect(line(null)).toBe("");
  });

  it("names Restart to Update as the app's tray does, in every language", async () => {
    const { desktopText } = await import("../../../desktop/src/text.ts");
    for (const language of ["ko", "ja", "zh"] as const) {
      const html = line(ready, language);
      expect(html).toContain(`>${desktopText(language)("Restart to Update")}</button>`);
      expect(html).toContain(`${desktopText(language)("Ovis {version} is ready", { version: "0.5.3" })}`);
    }
  });
});

describe("release notes Full changelog link", () => {
  const CHANGELOG_HREF = 'href="https://github.com/ovis-sh/ovis/blob/main/CHANGELOG.md"';
  const offered: UpdateNotes = {
    revision: "a".repeat(40),
    releases: [{ version: "0.5.14", date: "2026-12-01", notes: "### Fixed\n- Cut entry.\n\n…" }],
    omitted: 0,
  };
  const brought: InstalledNotes = {
    revision: "a".repeat(40), version: "0.5.14", previous_version: "0.5.13",
    installed_at: "2026-12-01T12:00:00.000Z",
    releases: [{ version: "0.5.14", date: "2026-12-01", notes: "### Fixed\n- Cut entry.\n\n…" }],
    omitted: 0,
  };
  const available = { ...blocked, blocked_reason: null, available: true, latest_version: "0.5.14", latest_revision: "a".repeat(40) };

  it.each([true, false])("shows the Full changelog link when a single release section is cut (bare %p)", (bare) => {
    const notesHtml = render(bare, { ...updates(available), notes: { ...offered, truncated: true } });
    expect(notesHtml).toContain(CHANGELOG_HREF);
    expect(notesHtml).toContain(">Full changelog</a>");
    expect(notesHtml).toContain("Some changes are not shown here.");
    expect(notesHtml).not.toContain("Earlier releases not shown here:");

    const installedHtml = render(bare, { ...updates({ ...blocked, blocked_reason: null }), installed: { ...brought, truncated: true } });
    expect(installedHtml).toContain(CHANGELOG_HREF);
    expect(installedHtml).toContain(">Full changelog</a>");
    expect(installedHtml).toContain("Some changes are not shown here.");
    expect(installedHtml).not.toContain("Earlier releases not shown here:");
  });

  it("omits the Full changelog link when all releases and notes fit", () => {
    const html = render(true, { ...updates(available), notes: offered });
    expect(html).not.toContain(CHANGELOG_HREF);
    expect(html).not.toContain(">Full changelog</a>");
  });

  it("keeps the earlier-releases count beside Full changelog when older releases are omitted", () => {
    const html = render(true, { ...updates(available), notes: { ...offered, omitted: 2, truncated: true } });
    expect(html).toContain(CHANGELOG_HREF);
    expect(html).toContain("Earlier releases not shown here: 2.");
    expect(html).toContain(">Full changelog</a>");
    expect(html).not.toContain("Some changes are not shown here.");
  });
});
