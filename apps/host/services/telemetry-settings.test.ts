import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { LIST, SETTINGS } from "../../../packages/wire/counted.ts";
import { MAX_SETTINGS_BYTES, telemetrySettingsSide, type TelemetrySettingsReading, type TelemetrySettingsSide, type TelemetrySettingsUse } from "../../../packages/protocol/telemetry-settings.ts";
import { COUNTS_LATE_DAYS } from "../../../packages/protocol/telemetry.ts";
import { changedOnDevice, changedShared, COUNTED_SETTINGS, emptyLedger, isSharedSetting, readSettings, savedLedger, SETTING_NAMES, settingsMessage, settingsOfList, type SettingsLedger } from "./telemetry-settings.ts";
import { Telemetry } from "./telemetry.ts";

const newDir = tempFolders("telemetry-settings-");
afterEach(newDir.removeAll);

const DAY_MS = 86_400_000;
const START = Date.parse("2026-10-01T12:00:00Z");
const dayOf = (index: number) => new Date(START + index * DAY_MS).toISOString().slice(0, 10);
const A = "a".repeat(32);
const B = "b".repeat(32);
type Changed = TelemetrySettingsReading["changed"];
const reading = (changed: Changed, more: Partial<TelemetrySettingsReading> = {}): TelemetrySettingsReading =>
  ({ list: LIST, device: A, kind: "computer", changed, generation: 0, ...more });

describe("the settings that are counted", () => {
  test("are a device's or this PC's, and never both", () => {
    expect(Object.keys(SETTINGS).filter(isSharedSetting)).toEqual([]);
    expect([settingsOfList(0), settingsOfList(LIST)]).toEqual([[], SETTING_NAMES]);
  });

  test("the receiver takes each with each of its words, and all of them on both kinds of device in one message", () => {
    const longest = (words: readonly string[]) => [...words].sort((a, b) => b.length - a.length)[0];
    for (const name of SETTING_NAMES) for (const word of COUNTED_SETTINGS[name]) expect(telemetrySettingsSide({ list: LIST, opened: "under_3", states: { [name]: "new" }, values: { [name]: word }, before: [name] })).toMatchObject({ values: { [name]: word } });
    const full: TelemetrySettingsSide = { list: 9999, opened: "7_or_more", states: Object.fromEntries(SETTING_NAMES.map((name) => [name, "gave_up"])), values: Object.fromEntries(SETTING_NAMES.flatMap((name) => { const word = longest(COUNTED_SETTINGS[name]); return word === undefined ? [] : [[name, word]]; })), before: [...SETTING_NAMES] };
    expect(telemetrySettingsSide(full)).toEqual(full);
    // past this the limit has to grow, and the Worker with it, before a setting is added
    expect(JSON.stringify({ event: "settings", day: "2026-10-07", install_id: crypto.randomUUID(), version: "1000.1000.1000-rc.123456789012345678", phone: full, computer: full }).length).toBeLessThan(MAX_SETTINGS_BYTES * 0.9);
  });
});

describe("where a setting stands", () => {
  /** looks at Ovis with `changed` on each day from `from` up to `to` */
  function live(ledger: SettingsLedger, changed: Changed, from: number, to: number, more: Partial<TelemetrySettingsReading> = {}): void {
    for (let index = from; index <= to; index++) readSettings(ledger, reading(changed, more), dayOf(index), "0.6.0");
  }
  const stands = (ledger: SettingsLedger, day: number) => settingsMessage(ledger, "id", { day: dayOf(day), version: "0.6.0" });

  test("starts the restored settings at list 2, with earlier choices separate from new ones", () => {
    const shared = changedShared({ markdownStyle: "colorful", autoTabNames: false, autoSendQueued: false, sidebarRows: "two", agentMarks: "mono", darkTheme: "gruvbox" });
    expect(shared).toEqual({ markdownStyle: "colorful", autoTabNames: null, autoSendQueued: null, sidebarRows: "two", agentMarks: "mono", darkTheme: "gruvbox" });
    expect(changedShared({ markdownStyle: "editorial", agentMarks: "color", sidebarRows: "one", autoTabNames: true, autoSendQueued: true })).toEqual({});
    const device = changedOnDevice(A, { workingStyle: "spark", foldWork: "commands", foldHelpers: null, sidebarBackgroundWorkspaces: null, chatKeyRow: null, webLinks: "tab", markdownStyle: "plain", chatFontFamily: "private" })!;
    expect(device).toEqual({ workingStyle: "spark", foldWork: "commands", foldHelpers: null, sidebarBackgroundWorkspaces: null, chatKeyRow: null, webLinks: "tab", chatFontFamily: null });
    const ledger = emptyLedger();
    live(ledger, {}, 0, 2, { list: 1 });
    expect(settingsOfList(1)).not.toContain("markdownStyle");
    live(ledger, { ...device, ...shared }, 3, 9);
    const computer = stands(ledger, 9).computer!;
    expect(computer.states["markdownStyle"]).toBe("kept");
    expect(computer.before).toContain("markdownStyle");
    expect(computer.values["workingStyle"]).toBe("spark");
    expect(computer.values["darkTheme"]).toBe("gruvbox");
    expect(JSON.stringify(computer)).not.toContain("private");
  });

  test("a setting never changed is not in the message, and a kind of device never opened is null", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 9);
    expect(stands(ledger, 9)).toEqual({ event: "settings", day: dayOf(9), install_id: "id", version: "0.6.0", phone: null, computer: { list: LIST, opened: "7_or_more", states: {}, values: {}, before: [] } });
  });

  test("is new until Ovis was looked at with it on 7 days, and kept from then on", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    live(ledger, { chatWidth: "wide" }, 1, 6);
    expect(stands(ledger, 6).computer).toMatchObject({ states: { chatWidth: "new" }, values: { chatWidth: "wide" }, before: [] });
    live(ledger, { chatWidth: "wide" }, 7, 7);
    expect(stands(ledger, 7).computer?.states).toEqual({ chatWidth: "kept" });
    // days with the app closed neither add nor take away
    expect(stands(ledger, 20).computer?.states).toEqual({ chatWidth: "kept" });
  });

  test("is tried when it goes back within 2 days, and given up from the third day on", () => {
    const tried = emptyLedger();
    live(tried, {}, 0, 0);
    live(tried, { wrapCode: null }, 1, 2);
    live(tried, {}, 3, 3);
    expect(stands(tried, 3).computer?.states).toEqual({ wrapCode: "tried" });
    const gone = emptyLedger();
    live(gone, {}, 0, 0);
    live(gone, { wrapCode: null }, 1, 3);
    live(gone, {}, 4, 4);
    expect(stands(gone, 4).computer?.states).toEqual({ wrapCode: "gave_up" });
  });

  test("counts a day once, however often it is told, and the one it was changed on with the others", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    for (let times = 0; times < 9; times++) live(ledger, { diffStyle: null }, 0, 0);
    expect(ledger.devices[0]?.entries).toMatchObject({ diffStyle: { days: 1, before: false } });
    live(ledger, { diffStyle: null }, 1, 6);
    expect(stands(ledger, 6).computer).toMatchObject({ opened: "7_or_more", states: { diffStyle: "kept" }, before: [] });
  });

  test("a value that became another away from the default goes on, with the last word", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    live(ledger, { chatWidth: "wide" }, 1, 4);
    live(ledger, { chatWidth: "full" }, 5, 7);
    expect(stands(ledger, 7).computer).toMatchObject({ states: { chatWidth: "kept" }, values: { chatWidth: "full" } });
  });

  test("a choice from before counting began says so, and going back from it is no passing try", () => {
    const ledger = emptyLedger();
    live(ledger, { theme: "light", wrapCode: null }, 0, 0);
    expect(stands(ledger, 0).computer).toMatchObject({ states: { theme: "new", wrapCode: "new" }, before: ["theme", "wrapCode"] });
    live(ledger, { theme: "light" }, 1, 1);
    expect(stands(ledger, 1).computer).toMatchObject({ states: { theme: "new", wrapCode: "gave_up" }, before: ["theme", "wrapCode"] });
  });

  test("everything reset at once is given up or tried, each by its own days", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    live(ledger, { wrapCode: null }, 1, 2);
    live(ledger, { wrapCode: null, diffStyle: null }, 3, 4);
    live(ledger, {}, 5, 5);
    expect(stands(ledger, 5).computer?.states).toEqual({ wrapCode: "gave_up", diffStyle: "tried" });
  });

  test("two devices of a kind are one: kept on either is kept, and a phone is apart from a computer", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    live(ledger, {}, 0, 0, { device: B });
    live(ledger, { wrapCode: null }, 1, 7);
    live(ledger, { wrapCode: null }, 1, 1, { device: B });
    live(ledger, {}, 2, 7, { device: B });
    live(ledger, { wrapCode: null }, 7, 7, { device: "c".repeat(32), kind: "phone" });
    expect(stands(ledger, 7)).toMatchObject({ computer: { states: { wrapCode: "kept" } }, phone: { states: { wrapCode: "new" }, before: ["wrapCode"], opened: "under_3" } });
  });

  test("a setting all browsers share is one choice, counted once per kind of device", () => {
    const ledger = emptyLedger();
    live(ledger, {}, 0, 0);
    live(ledger, {}, 0, 0, { device: B });
    // four days on one browser and three on another are seven days with the theme, but not seven with a width of one device
    live(ledger, { theme: "light", chatWidth: "wide" }, 1, 4);
    live(ledger, { theme: "light", chatWidth: "wide" }, 5, 7, { device: B });
    expect(stands(ledger, 7).computer?.states).toEqual({ theme: "kept", chatWidth: "new" });
  });

  test("a setting that a new list counts for the first time was changed before, as far as anybody knows", () => {
    const ledger = emptyLedger();
    live(ledger, { wrapCode: null }, 0, 7, { list: 0 });
    expect(stands(ledger, 7).computer).toMatchObject({ list: 0, states: {} });
    live(ledger, { wrapCode: null }, 8, 8);
    expect(stands(ledger, 8).computer).toMatchObject({ list: LIST, states: { wrapCode: "new" }, before: ["wrapCode"] });
  });

  test("a device not seen for 30 days is forgotten, and private windows do not pile up", () => {
    const ledger = emptyLedger();
    live(ledger, { wrapCode: null }, 0, 7);
    live(ledger, {}, 38, 38, { device: B });
    expect(stands(ledger, 38).computer?.states).toEqual({});
    expect(ledger.devices.map((slot) => slot.device)).toEqual([B]);
    for (let index = 0; index < 60; index++) live(ledger, {}, 39, 39, { device: index.toString(16).padStart(32, "0") });
    expect(ledger.devices).toHaveLength(32);
  });

  test("a kind of device that nobody looked at for 30 days says nothing any more", () => {
    const ledger = emptyLedger();
    live(ledger, { wrapCode: null }, 0, 7);
    live(ledger, { diffStyle: null }, 8, 37, { device: B, kind: "phone" });
    expect(stands(ledger, 37)).toMatchObject({ computer: { states: { wrapCode: "kept" } }, phone: { states: { diffStyle: "kept" }, before: ["diffStyle"] } });
    expect(stands(ledger, 38).computer).toBeNull();
  });

  test("the file gives back what was kept, without what is not one of its fields", () => {
    const ledger = emptyLedger();
    live(ledger, { theme: "light", wrapCode: null }, 0, 3);
    expect(savedLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
    const spoiled = JSON.parse(JSON.stringify(ledger)) as { devices: { entries: Record<string, unknown> }[] };
    spoiled.devices[0]!.entries["secret"] = { on: true, days: 1, word: "typed" };
    spoiled.devices[0]!.entries["chatWidth"] = { on: true, days: 1, word: "typed", last: null, before: false };
    spoiled.devices.push(null as never);
    expect(JSON.stringify(savedLedger(spoiled))).not.toMatch(/typed|secret/);
    for (const value of [null, 3, [], {}, { version: "1", devices: {}, shared: {} }]) expect(savedLedger(value)).toBeNull();
  });
});

const urls = { settingsUrl: "https://telemetry.test/v1/settings", countsUrl: "https://telemetry.test/v1/counts", activeUrl: "https://telemetry.test/v1/active", url: "https://telemetry.test/v1/events" };

/** a server's telemetry with a receiver that answers what `status` says for the path */
function pc(options: { status?: (path: string) => number; env?: Record<string, string>; seen?: boolean; stateDir?: string } = {}) {
  const stateDir = options.stateDir ?? newDir();
  const sent: { path: string; body: unknown }[] = [];
  const clock = { now: START };
  const telemetry = new Telemetry({
    stateDir, version: "0.6.0", env: options.env ?? {}, ...urls, platform: "linux", arch: "x64", previousVersion: () => null, now: () => clock.now, noticeGraceMs: 0, countsOn: true,
    setTimer: () => ({ clear: () => undefined }),
    fetch: (async (url: string, init: { body: string }) => {
      const path = new URL(url).pathname;
      sent.push({ path, body: JSON.parse(init.body) as unknown });
      return new Response(null, { status: options.status?.(path) ?? 204 });
    }) as unknown as typeof fetch,
  });
  if (options.seen !== false) telemetry.change({ notice_seen: true, notice_version: NOTICE_VERSION });
  const tell = (changed: Changed, more: Partial<TelemetrySettingsReading> = {}) => telemetry.tallySettings(reading(changed, { generation: telemetry.status().counts_generation!, ...more }));
  /** a visit, which is what a finished day waits for */
  const visit = async () => { await telemetry.active([]); await telemetry["countsSending"]; await telemetry["settingsSending"]; };
  const settings = () => sent.filter(({ path }) => path === "/v1/settings").map(({ body }) => body as TelemetrySettingsUse);
  const saved = () => JSON.parse(readFileSync(join(stateDir, "telemetry.json"), "utf8")) as Record<string, unknown>;
  return { telemetry, sent, clock, tell, visit, settings, saved, stateDir };
}

describe("the settings message", () => {
  test("goes once a day has ended, once, and a reading alone sends nothing", async () => {
    const { telemetry, sent, clock, tell, visit, settings } = pc();
    await visit();
    const before = sent.length;
    tell({ theme: "light" });
    // a send reaches the receiver's fetch before the change returns
    expect(telemetry["settingsSending"]).toBeNull();
    expect(sent).toHaveLength(before);
    await visit();
    expect(settings()).toEqual([]);
    clock.now += DAY_MS;
    await visit();
    await visit();
    expect(settings()).toEqual([{
      event: "settings", day: dayOf(0), install_id: telemetry.status().active.install_id, version: "0.6.0", phone: null,
      computer: { list: LIST, opened: "under_3", states: { theme: "new" }, values: { theme: "light" }, before: ["theme"] },
    }]);
  });

  test("What is sent shows it before it goes, with today's settings", () => {
    const { telemetry, tell } = pc();
    expect(telemetry.status()).toMatchObject({ settings_use: { event: "settings", phone: null, computer: null } });
    tell({ chatWidth: "wide" }, { kind: "phone" });
    expect(telemetry.status().settings_use).toMatchObject({ day: dayOf(0), phone: { states: { chatWidth: "new" }, values: { chatWidth: "wide" } }, computer: null });
  });

  test("two servers on one state folder add to one record", () => {
    const first = pc();
    const second = pc({ stateDir: first.stateDir });
    const generation = second.telemetry.status().counts_generation!;
    // recorded after the second one last read the file
    first.tell({ wrapCode: null });
    second.telemetry.tallySettings(reading({ chatWidth: "wide" }, { device: B, kind: "phone", generation }));
    expect(first.telemetry.status().settings_use).toMatchObject({ phone: { states: { chatWidth: "new" } }, computer: { states: { wrapCode: "new" } } });
  });

  test("a day of nobody's visit sends nothing, and the next used day sends where things stand then", async () => {
    const { clock, tell, visit, settings } = pc();
    tell({});
    clock.now += DAY_MS;
    tell({ wrapCode: null });
    clock.now += 4 * DAY_MS;
    await visit();
    clock.now += DAY_MS;
    await visit();
    expect(settings().map(({ day, computer }) => [day, computer?.states])).toEqual([[dayOf(1), { wrapCode: "new" }]]);
  });

  test("a receiver that does not know it keeps the counts coming, and it is tried again until it is too old", async () => {
    let known = false;
    const { telemetry, sent, clock, tell, visit, settings, saved } = pc({ status: (path) => path === "/v1/settings" && !known ? 404 : 204 });
    tell({ wrapCode: null });
    telemetry.change({ counts: { width: "wide", day: dayOf(0), generation: telemetry.status().counts_generation!, shown: [], add: { chat_send: 1 } } });
    clock.now += DAY_MS;
    await visit();
    expect(sent.filter(({ path }) => path === "/v1/counts")).toHaveLength(1);
    expect(saved()["counts"]).toEqual([]);
    expect(settings()).toHaveLength(1);
    known = true;
    await visit();
    await visit();
    expect(settings()).toHaveLength(2);

    const never = pc({ status: (path) => path === "/v1/settings" ? 404 : 204 });
    never.tell({ wrapCode: null });
    never.clock.now += (COUNTS_LATE_DAYS + 1) * DAY_MS;
    await never.visit();
    expect(never.settings()).toEqual([]);
    expect(never.saved()["settings_use"]).toMatchObject({ due: null });
  });

  test("nothing is kept before the notice, while off or blocked, from another list or from before an off", () => {
    const unseen = pc({ seen: false });
    unseen.tell({ theme: "light" });
    expect(unseen.saved()["settings_use"]).toBeNull();
    const blocked = pc({ env: { OVIS_TELEMETRY: "0" } });
    blocked.tell({ theme: "light" });
    expect(blocked.saved()["settings_use"]).toBeNull();
    const { telemetry, tell, saved } = pc();
    tell({ theme: "light" }, { list: LIST + 1 });
    expect(saved()["settings_use"]).toBeNull();
    const generation = telemetry.status().counts_generation!;
    tell({ theme: "light" });
    expect(saved()["settings_use"]).not.toBeNull();
    telemetry.change({ enabled: false });
    expect(saved()["settings_use"]).toBeNull();
    tell({ theme: "light" });
    expect(saved()["settings_use"]).toBeNull();
    telemetry.change({ enabled: true });
    tell({ theme: "light" }, { generation });
    expect(saved()["settings_use"]).toBeNull();
  });

  test("turning the counts off stops a day that is owed, and an older notice keeps none of it", async () => {
    const { telemetry, clock, tell, visit, settings, stateDir, saved } = pc();
    tell({ theme: "light" });
    const kept = saved();
    clock.now += DAY_MS;
    telemetry.change({ enabled: false });
    await visit();
    telemetry.change({ enabled: true });
    await visit();
    expect(settings()).toEqual([]);
    writeFileSync(join(stateDir, "telemetry.json"), JSON.stringify({ ...kept, notice_version: NOTICE_VERSION - 1 }));
    expect(pc({ stateDir, seen: false }).saved()["settings_use"] ?? null).toBeNull();
  });
});

describe("what is told of a setting", () => {
  const secret = "Kim-secret-9000";
  test("one that all devices share only where it is not as it came, with a word where that is one of the fixed ones", () => {
    expect(changedShared({})).toEqual({});
    // what an Ovis writes down for whoever chose nothing
    expect(changedShared({
      theme: "system", palette: "amber", darkTheme: "codex", lightTheme: "codex", language: "system", customThemes: { themes: [], dark: null, light: null }, quickReplies: ["continue", "yes", "no", "commit and push", "retry"], showThinking: false,
      agentPermissions: { gemini: "" }, agentModels: { pi: { model: "", effort: "" } }, usageSource: "*", usageOrder: [], claudeLaunchModel: "", claudeLaunchMode: "default", piApprovals: true, keepAwake: true, autoWorktreeNames: true,
    })).toEqual({});
    expect(changedShared({ theme: "light", darkTheme: "tokyo-night", language: "ko", usageSort: "used", claudeLaunchEffort: "max", showUsage: true, keepAwake: false, usageSource: "" }))
      .toEqual({ theme: "light", darkTheme: "tokyo-night", language: "ko", usageSort: "used", claudeLaunchEffort: "max", showUsage: null, keepAwake: null, usageSource: "this_pc" });
  });

  test("nothing somebody typed, no name and no PC leaves as a word", () => {
    const told = { ...changedShared({ theme: secret, customThemes: { themes: [{ id: secret }], dark: secret, light: null }, quickReplies: [secret], claudeLaunchModel: secret, agentModels: { pi: { model: secret } }, usageSource: secret, usageOrder: [secret], usageHidden: [secret], agentGroupNames: [secret], pinnedTabs: [secret] }),
      ...changedOnDevice("a".repeat(32), { chatWidth: secret, uiFontFamily: secret, [secret]: "x", theme: "dark" }) };
    expect(JSON.stringify(told)).not.toContain(secret);
    expect(told).toEqual({ agentGroupNames: null, agentModels: null, chatWidth: null, claudeLaunchModel: null, customThemes: null, quickReplies: null, theme: null, uiFontFamily: null, usageHidden: null, usageOrder: null, usageSource: "one_pc" });
    expect(changedOnDevice("my phone", { chatWidth: "wide" })).toBeNull();
  });
});
