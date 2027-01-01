import { afterAll, expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { SETTINGS, type Setting } from "../../../packages/wire/counted.ts";
import { settingsPage } from "./settings.fixture.ts";

/** Which keys of the browser's storage were read. */
const asked = new Set<string>();
const page = settingsPage(), read = localStorage.getItem.bind(localStorage);
localStorage.getItem = (key) => { asked.add(key); return read(key); };
const { all, notifySettings } = await import("./settings.ts"), { changed } = await import("./settings-told.ts");
afterAll(() => { page.restore(); });

/** What a device has kept: in the record of the settings, and under keys of their own. */
function keeps(record: Record<string, unknown>, others: Record<string, unknown> = {}): Record<string, string | null> {
  page.store.clear();
  for (const key of Object.keys(all)) Reflect.deleteProperty(all, key);
  Object.assign(all, record);
  if (Object.keys(record).length > 0) page.store.set("ovis:settings", JSON.stringify(record));
  for (const [key, value] of Object.entries(others)) page.store.set(key, JSON.stringify(value));
  notifySettings();
  return changed();
}

it("tells nothing of a device whose settings are as they came, also where a client wrote those down", () => {
  expect(keeps({})).toEqual({});
  expect(keeps({ density: "comfortable", uiFontSize: 14, terminalFontSize: 13, statusIndicators: "herdr", chatWidth: "default", alertsOn: true, alertInput: true, alertDone: "long", paneClipboard: true, terminalWheelSpeed: 1, terminalFontFamily: "", keepScreenOn: false, herdrPrefixKeys: false }, { "ovis:enter-sends": true, "ovis:pc-load": true, "ovis:sidebar-context": false })).toEqual({});
});

it("tells of a choice the word that the list has for it, and of any other only that there is one", () => {
  expect(keeps({ density: "compact", uiFontSize: 18, chatWidth: "full", terminalWheelSpeed: 5, alertDone: "always", alertInput: false, terminalFontFamily: "Fira Code", terminalInputMode: "line" }, { "ovis:enter-sends": false, "ovis:sidebar-context": true, "ovis:terminal-display-mode": "original", "ovis:ui-font": "Papyrus" })).toEqual({
    density: null, uiFontSize: "larger", chatWidth: "full", terminalWheelSpeed: "4_to_6", alertDone: "always", alertInput: null, terminalFontFamily: null, terminalInputMode: null, enterSends: "off", sidebarContext: null, terminalDisplayMode: "original", uiFontFamily: null,
  });
});

it("reports the chosen behaviour of restored options without local font names or addresses", () => {
  expect(keeps({ webLinks: "tab", sidebarBackgroundWorkspaces: true, markdownStyle: "colorful", chatFontFamily: "my local font" }, {
    "ovis:working-style": "minimal", "ovis:fold-helpers": true, "ovis:fold-work": false, "ovis:fold-updates": true,
  })).toEqual({ webLinks: "tab", sidebarBackgroundWorkspaces: null, workingStyle: "minimal", foldHelpers: null, foldWork: "off", chatFontFamily: null });
  expect(keeps({}, { "ovis:fold-work": true, "ovis:fold-updates": false })).toEqual({ foldWork: "commands" });
});

it("lets out no more than the names and the words of the list, whatever a device has kept", () => {
  keeps({});
  const keys = [...asked].filter((key) => key !== "ovis:settings"), value = fc.oneof(fc.boolean(), fc.integer({ min: -5, max: 40 }), fc.constantFrom<unknown>("on", "off", "compact", "line", "wrap", "original", "state", "name", "lean", null, "", [], {}), fc.string({ minLength: 1 }), fc.array(fc.string(), { maxLength: 3 }), fc.dictionary(fc.string(), fc.oneof(fc.string(), fc.boolean()), { maxKeys: 3 }));
  expect(keys.length).toBeGreaterThan(20);
  fc.assert(fc.property(fc.dictionary(fc.constantFrom(...Object.keys(SETTINGS), "keyBarItems", "agentOrder"), value), fc.dictionary(fc.constantFrom(...keys), value), (record, others) => {
    for (const [name, word] of Object.entries(keeps(record, others))) expect([name, word === null || (SETTINGS[name as Setting] as readonly string[] | undefined)?.includes(word)]).toEqual([name, true]);
  }));
});
