import { useSyncExternalStore } from "react";
import { NEXT_READ_KEYS, NEXT_SHARED_KEYS, type PreferencesConflictBody, type SharedPreferencesDoc } from "../../../packages/wire/preferences.ts";
import { stayOn } from "./alerts.ts";
import { DEFAULT_REPLIES } from "./chat/settings.ts";
import { within } from "./outbox.ts";
import { recall, remember } from "./remember.ts";
import { MARKDOWN_KEY, all, apply, change, fields, heard, isMadeHere, keepSigns, notifySettings, onSet, paint, pending, refresh, said, saved, TOOK, UNSAID } from "./settings.ts";
import { previewSound } from "./sound.ts";
import { smallScreen } from "./terminal/settings.ts";
import { fetch } from "./way.ts";

const SHARED = new Set<string>(NEXT_SHARED_KEYS), MAP_KEYS = new Set(["agentPermissions", "agentModels"]), LIST_KEYS = new Set(["quickReplies", "usageOrder", "usageHidden"]);
type Shared = (typeof NEXT_SHARED_KEYS)[number];
/** What stands at the PC or nowhere: what an agent may do without asking, and how the PC itself goes about things. */
const AT_PC = new Set<string>(["claudeLaunchMode", "codexLaunchMode", "piApprovals", "agentPermissions", "skipPermissionsInTerminals", "pressLastMyself", "restoreLostScreen", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery", "agentLocks", "opencodeParentEnds", "ompHeldFiles", "autoWorktreeNames"] satisfies Shared[]);
/** What a PC goes by and not a page: this device keeps it, for its other windows and its next page, only once the PC has it. */
const HELD = new Set<string>([...AT_PC, ...["claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "agentModels"] satisfies Shared[]]);
const TOLD = new Set<string>(NEXT_READ_KEYS);
const ALERT_KEYS = new Set(["alertInput", "alertDone", "alertFilters"]), FONT_KEYS = new Set(["uiFontFamily", "chatFontFamily", "terminalFontFamily"]);
const USAGE_SEPARATE: Readonly<Record<string, string>> = { usageSort: "ovis:usage-sort", usageSource: "ovis:usage-source" };
const USAGE = ["usageCount", "usageGlance", "usageSort", "usageSource"] as const satisfies Shared[];
const USAGE_CHOICE_FIELD: Readonly<Record<string, "count" | "sort" | "source">> = { usageCount: "count", usageSort: "sort", usageSource: "source" };
const SEPARATE: Readonly<Record<string, string>> = {
  workingStyle: "ovis:working-style", foldHelpers: "ovis:fold-helpers", chatKeyRow: "ovis:chat-key-row",
  uiFontFamily: "ovis:ui-font", sidebarContext: "ovis:sidebar-context", sidebarAgentTree: "ovis:sidebar-agent-tree", sidebarHideAgentsList: "ovis:sidebar-hide-agents-list", fileFontSize: "ovis:file-font-size", fileOpen: "ovis:file-open", pcLoad: "ovis:pc-load", enterSends: "ovis:enter-sends", expandThinking: "ovis:expand-thinking", composerArtifacts: "ovis:composer-artifacts", composerBtw: "ovis:composer-btw", showDelegatedTasks: "ovis:show-delegated-tasks",
  composerAttachLongPaste: "ovis:composer-attach-long-paste", terminalDisplayMode: "ovis:terminal-display-mode", terminalSecretField: "ovis:terminal-password-field",
  terminalImages: "ovis:terminal-pictures", terminalKeyboardOnRequest: "ovis:terminal-keyboard-on-request", terminalFoldKeyBar: "ovis:terminal-fold-key-bar",
  terminalDoubleTapPaste: "ovis:terminal-double-tap-paste", keyBarHaptics: "ovis:key-bar-haptics", terminalAttachButton: "ovis:terminal-attach-button", keyBarCustomStyle: "ovis:key-bar-custom-style",
};
const SEND_AFTER_MS = 600, REQ_MS = 10_000, READ_EVERY_MS = 30_000, MAX_CONFLICTS = 3;
/**
 * A browser ends what is on its way as somebody leaves a page, and Safari before it tells the page: a save that ends without an answer
 * waits so long for that before it counts as lost. On a slow line the next page begins after 1.5 s (sw.js, PATIENCE_MS).
 */
const LEAVES_MS = 3_000;
const SIDES: Readonly<Record<string, "dark" | "light" | undefined>> = { darkTheme: "dark", lightTheme: "light" };
/** Browsers let no more than 64 KiB outlive a page, and a letter takes three bytes at most. */
const MOST_KEPT = 20_000;

export interface SaveState { failed: string | null; retrying: boolean; blocked: boolean; saving: boolean; loaded: boolean }
/**
 * One change of the themes that somebody brought along, made on whatever the PC has of them by then: a side that one of
 * ours is chosen for, or what own-themes.ts does. `side`: takes the place of what was chosen for it before. `brings`:
 * says something also where a PC has none. `done`: whether they are so already. `refused`: hears that it cannot be made
 * any more (`run` gives null), as another device took the last room. `again`: what is left of it to be tried again once
 * something else was chosen.
 */
export interface ThemeEdit { side?: Side; brings?: boolean; run: (themes: Record<string, unknown>) => Record<string, unknown> | null; done: (themes: Record<string, unknown>) => boolean; refused?: () => void; again?: Pick<ThemeEdit, "run" | "done"> }
type Side = "dark" | "light";
const without = (side: Side): ThemeEdit => ({ side, run: (themes) => ({ ...themes, [side]: null }), done: (themes) => themes[side] === null });
/** What a setting was before it was changed here: in the settings, and a theme and a choice of the limits also in the records beside them. */
interface Undo { had: boolean; value: unknown; themed: boolean; brought: unknown; extra: unknown; picked: unknown }
let state: SaveState = { failed: null, retrying: false, blocked: false, saving: false, loaded: false }, revision: number | undefined, serverCustom: Record<string, unknown> | null | undefined;
/** What the PC has at `revision`, and what the lists and maps not sent yet were made from. */
let server: Readonly<Record<string, unknown>> = {}, pcPrefs: Record<string, unknown> = {}, listBases = new Map<string, readonly string[]>(), mapBases = new Map<string, Record<string, unknown>>();
let unsent: Record<string, unknown> = {}, retryable: Record<string, unknown> = {}, edits: readonly ThemeEdit[] = [], failedEdits: readonly ThemeEdit[] = [], lastEdit: ThemeEdit | undefined;
/** The brought themes as this device kept them before the first change that is still on its way, where only it knows. */
let keptThemes: Record<string, unknown> | undefined;
let rollback = new Map<string, Undo>(), timer: ReturnType<typeof setTimeout> | undefined, alertsDirty = false, alertSeq = 0, loadSeq = 0, learned = 0, asks: ReturnType<typeof setTimeout> | undefined;
/** The save under way, and whether the page was left since something was last changed here. */
let saving: Promise<void> | undefined, left = false;
/** What a save was to bring that ended without an answer (LEAVES_MS), but for what was chosen anew since. */
let unanswered = new Set<string>();
/** What was sent past it, until all of that is answered or nobody waits for it any more; and whether anything was since the last save began: that has all of it, and what was chosen since. */
let past: Promise<void> | undefined, passed = false;
/** By these the PC tells the saves of this page from those of others, and of two the later one (`Saves` in packages/wire/preferences.ts). */
const ME = Math.random().toString(36).slice(2);
let saves = 0;
let lastPc: { address: string; watch: boolean } | undefined, wasWatch: boolean | undefined, wasConn: string | undefined, readNext = 0;
const watchers = new Set<() => void>(), update = (patch: Partial<SaveState>): void => { state = { ...state, ...patch }; for (const fn of watchers) fn(); };
export const useSaveState = (): SaveState => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => state);
export const saveStateNow = (): SaveState => state;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), stringList = (v: unknown): string[] | null => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
const needsRevision = (batch: Record<string, unknown>): boolean => "customThemes" in batch || Object.values(batch).some(Array.isArray) || Object.keys(batch).some((k) => MAP_KEYS.has(k));
const bodyOf = (batch: Record<string, unknown>): string => JSON.stringify({ settings: batch, by: { page: ME, nr: saves += 1 }, ...(needsRevision(batch) && revision !== undefined ? { expected_revision: revision } : {}) });

/** Whether the PC said what it has of it, or that it has nothing. */
export const isHeard = (key: Shared): boolean => revision !== undefined || (said.byPc !== UNSAID && TOLD.has(key));
/**
 * Authoritative value of a shared setting: pending local edit, else PC's saved value, else device fallback. Never coerces unknown
 * values. Of what stands at the PC or nowhere this device's own counts only until the PC was heard: it may be another PC's.
 */
export function sharedValue(key: string): unknown {
  if (pending.has(key)) return all[key];
  if (key in pcPrefs) return pcPrefs[key];
  if (key in said.byPc) return said.byPc[key];
  if (AT_PC.has(key) && isHeard(key as Shared)) return undefined;
  if (key in all) return all[key];
  if (key in USAGE_SEPARATE) return saved(USAGE_SEPARATE[key]!) ?? undefined;
  return undefined;
}

/** 3-way list merge matching today's preferencesList.ts so a 409 retry keeps what both devices changed. */
function rebaseList(base: readonly string[], local: readonly string[], remote: readonly string[]): string[] {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(base, remote)) return [...local];
  const tag = (list: readonly string[]) => { const c = new Map<string, number>(); return new Map(list.map((v) => { const n = c.get(v) ?? 0; c.set(v, n + 1); return [JSON.stringify([v, n]), v] as const; })); };
  const before = tag(base), mine = tag(local), theirs = tag(remote);
  const kept = [...theirs].filter(([k]) => mine.has(k) || !before.has(k)), added = [...mine].filter(([k]) => !before.has(k) && !theirs.has(k));
  const orig = [...before.keys()].filter((k) => mine.has(k) && theirs.has(k)), loc = [...mine.keys()].filter((k) => before.has(k) && theirs.has(k));
  return (same(orig, loc) ? [...kept, ...added] : [...mine].filter(([k]) => theirs.has(k) || !before.has(k)).concat(kept.filter(([k]) => !mine.has(k)))).map(([, v]) => v);
}

/** Per-agent map merge matching today's preferencesSync.ts: two devices editing different agents keep both and preserve unknown keys. */
export function rebaseMap(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (JSON.stringify(base[key]) === JSON.stringify(mine[key])) continue;
    if (Object.hasOwn(mine, key)) merged[key] = mine[key]; else delete merged[key];
  }
  return merged;
}

function mirrorUsage(name: string, value: unknown): void {
  if (name in USAGE_SEPARATE) remember(USAGE_SEPARATE[name]!, value === undefined ? null : JSON.stringify(value));
  const field = USAGE_CHOICE_FIELD[name];
  if (!field) return;
  const raw = recall("ovis:next-usage");
  if (!raw) return;
  try {
    const cur = JSON.parse(raw) as Record<string, unknown>;
    if (field in cur) { delete cur[field]; remember("ovis:next-usage", Object.keys(cur).length > 0 ? JSON.stringify(cur) : null); }
  } catch { /* ignore */ }
}

const themesThere = (): Record<string, unknown> => serverCustom ?? keptThemes ?? fields(saved("ovis:custom-themes"));
/** What the PC is to have of the brought themes once `mine` are made there; none where it is to stay as it is. */
function edited(mine: readonly ThemeEdit[], refuse?: (edit: ThemeEdit) => void): Record<string, unknown> | undefined {
  // there is nothing to turn off at a PC that has none
  if (mine.length === 0 || (!serverCustom && !mine.some(({ brings }) => brings))) return undefined;
  let themes = themesThere();
  for (const edit of mine) { const now = edit.run(themes); if (now) themes = now; else refuse?.(edit); }
  return themes;
}
/** The themes somebody brought along, with what was changed here and is still on its way. */
export const themesNow = (): Record<string, unknown> => edited(edits) ?? themesThere();
function addEdit(edit: ThemeEdit): void {
  if (edit.brings) keptThemes ??= fields(saved("ovis:custom-themes"));
  const others = (list: readonly ThemeEdit[]): ThemeEdit[] => list.filter(({ side }) => !side || side !== edit.side);
  edits = [...others(edits), edit]; lastEdit = edit; failedEdits = others(failedEdits); pending.add("customThemes");
}
function dropEdits(over: readonly ThemeEdit[]): void {
  edits = edits.filter((edit) => !over.includes(edit));
  if (edits.length === 0) pending.delete("customThemes");
}
/** Keeps and draws them on this device as they are now. Only what somebody brought needs the rules of today's theme files for it. */
function keepThemes(): void {
  const themes = themesNow();
  if (edits.length === 0) keptThemes = undefined;
  void import("./own-themes.ts").then(({ keep }) => keep(themes)).catch(console.warn);
}
/** Nothing of it is left to be tried again: the PC has no room for it. */
const refuse = (edit: ThemeEdit): void => { dropEdits([edit]); keepThemes(); edit.refused?.(); };
/** Brings a theme along, takes one away or chooses one: at once on this device, and then at the PC. Answers whether this device may. */
export function editThemes(edit: ThemeEdit, pc: { address: string; watch: boolean }): boolean {
  lastPc = pc;
  if (pc.watch || state.blocked) { block(); return false; }
  if (left) giveUp("left");
  addEdit(edit); keepThemes(); soon(pc.address);
  return true;
}

function learn({ revision: now, settings }: SharedPreferencesDoc): void {
  revision = now; learned++; server = settings; serverCustom = isRecord(settings.customThemes) ? settings.customThemes : null;
  for (const [key, value] of Object.entries(settings)) if (!pending.has(key)) pcPrefs[key] = value;
}
const MERGED = [...LIST_KEYS, ...MAP_KEYS];
const theirsOf = (key: string): readonly string[] | Record<string, unknown> | null => LIST_KEYS.has(key) ? stringList(server[key]) : isRecord(server[key]) ? server[key] : {};
const baseOf = (key: string): unknown => LIST_KEYS.has(key) ? listBases.get(key) : mapBases.get(key) ?? {};
/** Whether a list or a map from here can go out with `revision`: that says it was made from what the PC has there, and what another device added is gone where it was not. */
const isRead = (key: string): boolean => { const theirs = theirsOf(key); return revision !== undefined && (theirs === null || JSON.stringify(theirs) === JSON.stringify(baseOf(key))); };
/** Shows what was chosen here before the PC has it. */
function show(news: Record<string, unknown>): void {
  const own = Object.entries(news).filter(([key]) => !HELD.has(key));
  if (own.length > 0) change(Object.fromEntries(own));
  for (const [key, value] of Object.entries(news)) {
    if (HELD.has(key)) all[key] = value;
    if (SIDES[key]) remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [key]: value }));
    mirrorUsage(key, value);
  }
}
/** The limits beside the list go by what this device keeps, as in today's client; what somebody chose there for this device alone stays. */
function keepUsage(): void {
  const news = Object.fromEntries(USAGE.flatMap((key) => key in pcPrefs && !pending.has(key) && JSON.stringify(pcPrefs[key]) !== JSON.stringify(key in USAGE_SEPARATE ? saved(USAGE_SEPARATE[key]!) : all[key]) ? [[key, pcPrefs[key]]] : []));
  if (Object.keys(news).length === 0) return;
  change(news);
  for (const [key, value] of Object.entries(news)) if (key in USAGE_SEPARATE) remember(USAGE_SEPARATE[key]!, JSON.stringify(value));
}
/** Makes the lists and maps that wait here anew from those the PC has now. */
function rebase(): void {
  const news: Record<string, unknown> = {};
  for (const key of MERGED) {
    const mine = unsent[key], theirs = theirsOf(key);
    if (mine === undefined || theirs === null) continue;
    let merged: unknown;
    if (Array.isArray(theirs)) { merged = rebaseList(listBases.get(key) ?? theirs, stringList(mine) ?? [], theirs); listBases.set(key, theirs); }
    else { merged = rebaseMap(mapBases.get(key) ?? {}, fields(mine), theirs as Record<string, unknown>); mapBases.set(key, theirs as Record<string, unknown>); }
    if (JSON.stringify(merged) !== JSON.stringify(mine)) news[key] = unsent[key] = merged;
  }
  if (Object.keys(news).length === 0) return;
  show(news); notifySettings(); dispatchEvent(new Event(TOOK));
}
/** What the PC refused is again what it took last, or what stood here where it has said nothing of it; each record gets back only what is its own. */
function undoShared(keys: Iterable<string>): void {
  const kept = fields(saved("ovis:settings")), themes = fields(saved("ovis:themes")), custom = fields(saved("ovis:custom-themes")), usage = fields(saved("ovis:next-usage"));
  for (const key of keys) {
    const before = rollback.get(key), side = SIDES[key], told = key in said.byPc, value = told ? said.byPc[key] : before?.value;
    if (!before) continue;
    if (told) pcPrefs[key] = value;
    // one that only the PC had is not this device's own now
    if (before.had) kept[key] = value; else delete kept[key];
    if (key in USAGE_SEPARATE) { const own = told ? value : before.extra; remember(USAGE_SEPARATE[key]!, own === undefined || own === null ? null : JSON.stringify(own)); }
    if (key === "markdownStyle") remember(MARKDOWN_KEY, value === undefined ? null : JSON.stringify(value));
    if (before.picked !== undefined) usage[USAGE_CHOICE_FIELD[key]!] = before.picked;
    if (!side) continue;
    if (before.themed) themes[key] = value; else delete themes[key];
    if (before.brought !== undefined && fields(said.byPc["customThemes"])[side] !== null) custom[side] = before.brought;
  }
  for (const [record, all] of [["settings", kept], ["themes", themes], ["custom-themes", custom], ["next-usage", usage]] as const) remember(`ovis:${record}`, Object.keys(all).length > 0 ? JSON.stringify(all) : null);
  refresh(); apply(); void paint(); notifySettings(); dispatchEvent(new Event(TOOK));
}
const nothingFailed = (): boolean => Object.keys(retryable).length === 0 && failedEdits.length === 0 && !alertsDirty;
/** What counts here as not saved although the PC has it: only its answer was lost, or it was chosen there as well. */
function found(there: Readonly<Record<string, unknown>>): void {
  const has = Object.entries(retryable).filter(([key, value]) => key in there && JSON.stringify(there[key]) === JSON.stringify(value)), themes = there["customThemes"], done = isRecord(themes) ? failedEdits.filter((edit) => edit.done(themes)) : [];
  if (has.length === 0 && done.length === 0) return;
  for (const [key] of has) { delete retryable[key]; rollback.delete(key); mapBases.delete(key); listBases.delete(key); }
  failedEdits = failedEdits.filter((edit) => !done.includes(edit));
  const batch = Object.fromEntries(has);
  pcPrefs = { ...pcPrefs, ...batch }; said.byPc = { ...said.byPc, ...batch };
  if (nothingFailed()) update({ failed: null, retrying: false });
  commitShared({ ...batch, ...done.length > 0 && { customThemes: themes } }, there, done.some(({ brings }) => brings));
}
/** Keeps what the PC took also where another window has written an older value meanwhile, but for what was changed here since it was sent. */
function commitShared(batch: Record<string, unknown>, docSettings: Record<string, unknown>, brought: boolean): void {
  const toKeep: Record<string, unknown> = {};
  for (const [key, sent] of Object.entries(batch)) {
    if (key === "customThemes" || pending.has(key)) continue;
    toKeep[key] = key in docSettings ? docSettings[key] : sent;
    if (SIDES[key]) remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [key]: toKeep[key] }));
    mirrorUsage(key, toKeep[key]);
  }
  if (Object.keys(toKeep).length > 0) change(toKeep);
  if ("customThemes" in batch && isRecord(docSettings["customThemes"])) {
    const cur = fields(saved("ovis:custom-themes")), srv = docSettings["customThemes"];
    if (brought) keepThemes();
    else for (const side of ["dark", "light"] as const) if (side in cur && srv[side] === null) cur[side] = null;
    if (Object.keys(cur).length > 0) remember("ovis:custom-themes", JSON.stringify(cur));
  }
  apply(); if ("theme" in toKeep || "darkTheme" in toKeep || "lightTheme" in toKeep) void paint();
  notifySettings(); dispatchEvent(new Event(TOOK));
}

export function loadPreferences(pc: { address: string; watch: boolean }, force = false): void {
  lastPc = pc; readNext = Date.now() + READ_EVERY_MS;
  if (!force && revision !== undefined) return;
  const mine = ++loadSeq, addr = pc.address, before = learned;
  void fetch(`${addr}/api/preferences`, { signal: within(REQ_MS) }).then(async (res) => {
    if (!res.ok || mine !== loadSeq || lastPc?.address !== addr) return;
    const doc = await res.json() as SharedPreferencesDoc;
    // it was asked before something was saved, and comes after
    if (mine !== loadSeq || (learned !== before && doc.revision < revision!)) return;
    learn(doc);
    const next: Record<string, unknown> = { ...doc.settings };
    for (const key of pending) if (key in pcPrefs) next[key] = pcPrefs[key];
    pcPrefs = next;
    update({ loaded: true });
    keepUsage();
    found(server);
    notifySettings();
  }).catch(() => {});
}
/** This device may only watch, says the PC. Nobody tells once it may do more again, so the PC is asked for that. */
function block(): void {
  update({ blocked: true });
  clearTimeout(asks); asks = setTimeout(() => void askAgain(), READ_EVERY_MS);
}
/** Asks the PC whether this device may change its settings again, where it was refused that. */
export async function askAgain(): Promise<void> {
  clearTimeout(asks);
  // of one that watches from the start the list says when that is over
  if (!state.blocked || !lastPc || lastPc.watch || document.hidden) return;
  const { address } = lastPc;
  try {
    const got = await fetch(`${address}/api/health?scope=bridge`, { cache: "no-store", signal: within(REQ_MS) }), { auth } = got.ok ? await got.json() as { auth?: { authenticated?: boolean; role?: string } } : {};
    if (lastPc.address === address && auth?.authenticated && auth.role === "drive") return update({ blocked: false });
  } catch { /* later */ }
  if (state.blocked) block();
}
document.addEventListener("visibilitychange", () => { if (document.hidden) putAway(); else void askAgain(); });
export function syncPc(pc: { address: string; watch: boolean; connection: string }): void {
  const switched = lastPc !== undefined && pc.address !== lastPc.address, reconnected = wasConn !== undefined && wasConn !== "live" && pc.connection === "live", watchChanged = wasWatch !== undefined && pc.watch !== wasWatch;
  lastPc = pc; wasWatch = pc.watch; wasConn = pc.connection;
  if (switched) { revision = undefined; serverCustom = undefined; server = {}; pcPrefs = {}; said.byPc = UNSAID; update({ loaded: false }); }
  if (!pc.watch && state.blocked && (watchChanged || reconnected || switched)) update({ blocked: false });
  // a setting that was not saved waits for whoever chose it: it may be long ago, and another device have chosen since
  if (reconnected && alertsDirty && !state.retrying) void syncAlerts();
  // it is told of whatever changes in the list of the PC: one that cannot answer is not asked each time
  if (pc.connection === "live" && (reconnected || switched || (revision === undefined && Date.now() >= readNext))) loadPreferences(pc, reconnected || switched);
}

function soon(address: string): void {
  update({ saving: true });
  clearTimeout(timer); timer = setTimeout(() => void drain(address), SEND_AFTER_MS);
}
/** Keeps one setting where both clients read it, applies it at once, and schedules a debounced PC save where shared. */
export function write(name: string, value: unknown, pc?: { address: string; watch: boolean }): void {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc;
  if (SHARED.has(name) && (target?.watch || state.blocked)) return block();
  if (left) giveUp("left");
  if (SHARED.has(name)) {
    delete retryable[name];
    if (!rollback.has(name)) rollback.set(name, {
      had: name in all, value: all[name], themed: name in fields(saved("ovis:themes")), brought: fields(saved("ovis:custom-themes"))[SIDES[name] ?? ""],
      extra: name in USAGE_SEPARATE ? saved(USAGE_SEPARATE[name]!) : undefined, picked: fields(saved("ovis:next-usage"))[USAGE_CHOICE_FIELD[name] ?? ""],
    });
    if (LIST_KEYS.has(name) && !pending.has(name)) listBases.set(name, name === "quickReplies" ? stringList(all[name]) ?? stringList(said.byPc[name]) ?? [...DEFAULT_REPLIES] : stringList(sharedValue(name)) ?? []);
    if (MAP_KEYS.has(name) && !pending.has(name)) mapBases.set(name, isRecord(sharedValue(name)) ? { ...sharedValue(name) as Record<string, unknown> } : {});
  }
  if (name === "alertFilters") {
    refresh();
    for (const [k, v] of Object.entries(fields(value))) if (v === undefined) delete heard[k]; else heard[k] = v;
    remember("ovis:alert-filters", JSON.stringify(heard));
  } else if (name === "foldWork") {
    // One choice in the UI, two booleans for 0.5.19. Publish both before notifying readers.
    remember("ovis:fold-work", JSON.stringify(value !== "off"));
    remember("ovis:fold-updates", JSON.stringify(value === "updates"));
  } else if (name === "terminalFontSize") {
    const num = typeof value === "number" ? value : null;
    // the record says the same as the key of its own, or what stood there counts as an older tab's choice
    const mirrored = num ?? (smallScreen.matches ? 13 : 14);
    remember("ovis:terminal-font-size", JSON.stringify({ value: num, mirrored })); change({ terminalFontSize: mirrored });
  } else if (name === "terminalLineHeight") remember("ovis:terminal-line-height", JSON.stringify(value === 1.1 ? { value } : value));
  else if (name in SEPARATE) {
    remember(SEPARATE[name]!, value === null ? null : JSON.stringify(value));
    if (name === "enterSends") change({ enterSends: value ?? true }); if (name === "terminalImages") remember("ovis:terminal-images", null);
  } else if (name === "statusIndicators") {
    const own = value === "herdr" || value === "earlier" ? value : null;
    keepSigns(own);
    if (!own) show({ statusIndicators: value });
  } else {
    show(name === "releasePaneAway" && value === false ? { releasePaneAway: false, followHerdrFocus: false } : { [name]: value });
    if (name === "darkTheme" || name === "lightTheme") {
      const side = name === "darkTheme" ? "dark" : "light", custom = fields(saved("ovis:custom-themes"));
      if (custom[side] || fields(said.byPc["customThemes"])[side] || serverCustom?.[side] || edits.length > 0 || failedEdits.length > 0) {
        if (side in custom) remember("ovis:custom-themes", JSON.stringify({ ...custom, [side]: null }));
        addEdit(without(side));
      }
    }
    if (name === "defaultView") try { for (const key of Object.keys(localStorage)) if (key.startsWith("ovis:view:")) localStorage.removeItem(key); } catch { /* denied */ }
  }
  apply(); if (name === "theme" || name === "darkTheme" || name === "lightTheme") void paint();
  if (FONT_KEYS.has(name) && typeof value === "string" && value.trim()) void import("./pc-fonts.ts").then(({ fontsOfPc }) => fontsOfPc(value)).catch(() => {});
  if (name === "alertSound" && value === true) previewSound();
  if (SHARED.has(name)) {
    unsent = { ...unsent, [name]: value }; pending.add(name); unanswered.delete(name);
    soon(target?.address ?? "");
  }
  notifySettings(); dispatchEvent(new Event(TOOK)); if (ALERT_KEYS.has(name)) { alertsDirty = true; void syncAlerts(); }
}
onSet(write, syncPc);
addEventListener("storage", (ev) => {
  const key = (ev as StorageEvent).key;
  if (isMadeHere(ev) || (key !== null && key !== "ovis:settings" && key !== "ovis:usage-sort" && key !== "ovis:usage-source")) return;
  if (lastPc) loadPreferences(lastPc, true);
});
addEventListener(TOOK, () => {
  // a theme that came to the PC from another device since it was asked for them
  const told = fields(said.byPc["customThemes"]), there = serverCustom?.["themes"];
  if (lastPc && serverCustom !== undefined && ["dark", "light"].some((side) => typeof told[side] === "string" && !(Array.isArray(there) && there.some((theme) => fields(theme)["id"] === told[side])))) loadPreferences(lastPc, true);
  for (const [k, v] of Object.entries(said.byPc)) if (!pending.has(k)) pcPrefs[k] = v;
  found(said.byPc);
});
/** Sends all that waits past whatever is under way, and so that it outlives the page. Nobody hears what becomes of it. */
function sendOff(): void {
  // without what the PC has, the themes of this device would take the place of all that other devices have brought there
  const batch: Record<string, unknown> = { ...unsent }, themes = revision === undefined ? undefined : edited(edits);
  for (const key of MERGED) if (!isRead(key)) delete batch[key];
  if (themes) batch["customThemes"] = themes;
  if (Object.keys(batch).length === 0) return;
  passed = true;
  const sent = fetch(`${lastPc?.address ?? ""}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, keepalive: true, body: bodyOf(batch) }).catch(() => {});
  const all = past = Promise.all([past, Promise.race([sent, new Promise((late) => { setTimeout(late, REQ_MS); })])]).then(() => { if (past === all) past = undefined; });
}
addEventListener("pagehide", () => {
  if (left || !waits()) return;
  clearTimeout(timer); left = true;
  sendOff();
});
/** A phone may end a page that is out of sight without another word, or let it go on hours later: what waits is saved at once. */
function putAway(): void {
  if (left || !waits()) return;
  clearTimeout(timer);
  // a save that was begun in sight ends with the page, and an answer to go by may come too late
  if (saving || readsFirst()) sendOff();
  void drain(lastPc?.address ?? "");
}
const waits = (): boolean => Object.keys(unsent).length > 0 || edits.length > 0;
/** Nobody heard what became of what was sent as the page was left. It is not sent again by itself, however long ago that was. */
function giveUp(why: string): void {
  left = false;
  if (waits()) failBatch({ ...unsent, ...edits.length > 0 && { customThemes: null } }, edits, why);
}
/** The page was kept and is looked at again: what the PC has by now was taken, and the rest was not saved. */
async function comeBack(): Promise<void> {
  await saving;
  if (!waits()) return void (left = false);
  let why = "network", doc: SharedPreferencesDoc | undefined;
  try {
    const got = await fetch(`${lastPc?.address ?? ""}/api/preferences`, { signal: within(REQ_MS) });
    if (got.ok) doc = await got.json() as SharedPreferencesDoc; else why = await messageOf(got);
  } catch (error) { if (error instanceof Error) why = error.message; }
  if (left) giveUp(why);
  if (!doc) return;
  learn(doc); found(server); notifySettings();
}
addEventListener("pageshow", () => { if (left) void comeBack(); });
async function syncAlerts(): Promise<void> {
  const mine = ++alertSeq;
  try { await stayOn(); if (mine === alertSeq) { alertsDirty = false; if (!waits() && nothingFailed()) update({ failed: null, retrying: false }); } }
  catch (error) { alertsDirty = true; update({ failed: error instanceof Error ? error.message : "alerts", retrying: false }); }
}
export function discardFailed(): void {
  retryable = {}; failedEdits = []; alertsDirty = false;
  for (const key of [...rollback.keys()]) if (!(key in unsent)) rollback.delete(key);
  update({ failed: null, retrying: false });
}
export async function retrySave(pc?: { address: string; watch: boolean }): Promise<void> {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc; clearTimeout(timer);
  const hasFailed = Object.keys(retryable).length > 0 || failedEdits.length > 0;
  if (!alertsDirty && (target?.watch || state.blocked || (!hasFailed && !waits()))) return;
  if (hasFailed) {
    const again = Object.fromEntries(Object.entries(retryable).filter(([key]) => !(key in unsent)));
    // as when it was chosen: who changes something else of the same list or map meanwhile goes on from this
    unsent = { ...unsent, ...again };
    for (const key of Object.keys(again)) pending.add(key);
    const themes = failedEdits, newest = themes.some((edit) => edit === lastEdit);
    retryable = {}; failedEdits = [];
    // what was chosen for a side meanwhile came after
    for (const edit of themes) if (!edit.side || !edits.some(({ side }) => side === edit.side)) addEdit(newest ? edit : { ...edit, ...edit.again });
    if (themes.some(({ brings }) => brings)) keepThemes();
    show(again); apply(); if (["theme", ...Object.keys(SIDES)].some((key) => key in again)) void paint();
    notifySettings(); dispatchEvent(new Event(TOOK));
  }
  update({ retrying: true }); if (alertsDirty) await syncAlerts();
  if (!target?.watch && !state.blocked && waits()) await drain(target?.address ?? "");
}

function failBatch(batch: Record<string, unknown>, sent: readonly ThemeEdit[], message: string): void {
  const toUndo: string[] = [];
  for (const [k, v] of Object.entries(batch)) {
    if (k === "customThemes") {
      // but for a side that was chosen again since
      failedEdits = [...failedEdits, ...edits.filter((edit) => sent.includes(edit))]; dropEdits(sent);
      if (sent.some(({ brings }) => brings)) keepThemes();
      continue;
    }
    if (!(k in unsent) || JSON.stringify(unsent[k]) === JSON.stringify(v)) {
      retryable[k] = v; delete unsent[k]; pending.delete(k); toUndo.push(k);
    }
  }
  update({ failed: message, retrying: false, saving: waits() });
  if (toUndo.length > 0) undoShared(toUndo);
}

const refusalOf = async (res: Response): Promise<{ code?: string | undefined; message: string }> => { const err = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null; return { code: err?.error?.code, message: err?.error?.message ?? `HTTP ${res.status}` }; };
const messageOf = async (res: Response): Promise<string> => (await refusalOf(res)).message;
function drain(base: string): Promise<void> {
  return saving ??= send(base).finally(() => { saving = undefined; });
}
/** Whether the PC has to say what it has before what waits can be made from that. */
const readsFirst = (): boolean => revision === undefined || (edits.length > 0 && serverCustom === undefined) || MERGED.some((key) => key in unsent && !isRead(key));
async function send(base: string): Promise<void> {
  const url = `${base}/api/preferences`;
  while (!left && waits()) {
    let mine = edits, batch: Record<string, unknown> = { ...unsent, ...mine.length > 0 && { customThemes: null } };
    try {
      if (readsFirst()) {
        const got = await fetch(url, { signal: within(REQ_MS) });
        if (!got.ok) { failBatch(batch, mine, await messageOf(got)); continue; }
        learn(await got.json() as SharedPreferencesDoc); rebase();
        if (left) return;
      }
      // an older PC goes by whichever comes last
      if (past) { await past; continue; }
      const themes = edited(edits, refuse);
      batch = { ...unsent }; mine = edits;
      if (themes && mine.length > 0) batch["customThemes"] = themes; else dropEdits(mine);
      if (Object.keys(batch).length === 0) break;
      const refusal = await put(url, batch, mine);
      if (refusal === "read_only") return;
      if (refusal !== null) failBatch(batch, mine, refusal);
    } catch (error) {
      unanswered = new Set(Object.keys(batch));
      await new Promise((done) => { setTimeout(done, LEAVES_MS); });
      // `pagehide` has sent it again
      if (left) return;
      // or it went past this one as the page was put away
      if (passed) continue;
      if (unanswered.size > 0) failBatch(Object.fromEntries(Object.entries(batch).filter(([key]) => unanswered.has(key))), mine, error instanceof Error ? error.message : "network");
    }
  }
  if (!waits() && nothingFailed() && !state.blocked) update({ failed: null, retrying: false, saving: false });
  // it may have been saved all the same, and only the answer not have come
  if ((Object.keys(retryable).length > 0 || failedEdits.length > 0) && lastPc) loadPreferences(lastPc, true);
}
/** Saves `batch` at the PC; answers why it did not take it. */
async function put(url: string, batch: Record<string, unknown>, mine: readonly ThemeEdit[]): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_CONFLICTS; attempt++) {
    passed = false;
    const body = bodyOf(batch), res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, signal: within(REQ_MS), keepalive: document.hidden && body.length < MOST_KEPT, body });
    if (res.ok) {
      const doc = await res.json() as SharedPreferencesDoc;
      learn(doc);
      pcPrefs = { ...pcPrefs, ...doc.settings };
      said.byPc = { ...said.byPc, ...doc.settings };
      for (const key of Object.keys(batch)) {
        if (key === "customThemes") dropEdits(mine);
        // its answer says nothing of what went past it
        else if (!passed && JSON.stringify(unsent[key]) === JSON.stringify(batch[key])) { delete unsent[key]; pending.delete(key); rollback.delete(key); }
        // changed again meanwhile: what was taken is what a refusal goes back to
        else if (rollback.has(key)) rollback.get(key)!.had = true;
      }
      // what was changed while this was on its way starts from what the PC has now, and what was not saved keeps what it was made from, should somebody try it again
      for (const key of LIST_KEYS) if (key in batch) { if (!(key in unsent)) listBases.delete(key); else { const now = stringList(server[key]); if (now) listBases.set(key, now); } }
      for (const key of MAP_KEYS) if (key in batch) { if (key in unsent) mapBases.set(key, fields(server[key])); else mapBases.delete(key); }
      commitShared(batch, doc.settings as Record<string, unknown>, mine.some(({ brings }) => brings));
      if (!waits() && nothingFailed()) update({ failed: null, retrying: false, blocked: false, saving: false });
      else update({ saving: waits(), retrying: false });
      return null;
    }
    if (res.status === 409 && attempt + 1 < MAX_CONFLICTS) {
      const body = await res.json().catch(() => null) as Partial<PreferencesConflictBody> | null;
      if (body?.error?.code === "revision_conflict" && typeof body.current?.revision === "number") {
        learn(body.current); rebase();
        // also what was chosen anew meanwhile
        for (const key of Object.keys(batch)) if (key in unsent) batch[key] = unsent[key];
        const themes = edited(mine, refuse);
        if (themes) batch["customThemes"] = themes;
        continue;
      }
    }
    // whatever else refuses is no word about this device: it is not saved, and can be tried again
    const { code, message } = await refusalOf(res);
    if (res.status !== 403 || code !== "read_only") return message;
    const refused = new Set([...Object.keys(batch), ...Object.keys(unsent)]);
    const brought = edits.some(({ brings }) => brings);
    unsent = {}; retryable = {}; failedEdits = []; dropEdits(edits); pending.clear();
    if (brought) keepThemes();
    undoShared(refused); rollback.clear(); listBases.clear(); mapBases.clear();
    update({ failed: null, retrying: false, saving: false }); block();
    return "read_only";
  }
  return "revision_conflict";
}

/** The PC said to a page that saves by itself that this device may only watch: it is so on every page then. */
export const onlyWatches = (): void => { block(); };

/** Resets module sync state between isolated unit tests. */
export function resetSyncForTest(): void {
  clearTimeout(timer); clearTimeout(asks); said.byPc = UNSAID; learned = 0; timer = undefined; saving = past = undefined; unanswered = new Set(); passed = left = false; alertsDirty = false; alertSeq = 0; loadSeq = 0; revision = undefined; serverCustom = undefined; server = {}; pcPrefs = {}; listBases.clear(); mapBases.clear(); readNext = 0;
  lastPc = undefined; wasWatch = undefined; wasConn = undefined; unsent = {}; retryable = {}; edits = []; failedEdits = []; lastEdit = undefined; keptThemes = undefined; pending.clear(); rollback.clear();
  state = { failed: null, retrying: false, blocked: false, saving: false, loaded: false };
}
