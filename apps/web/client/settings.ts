import type { Setting } from "../../../packages/wire/counted.ts";
import type { SharedPreferenceKey } from "../../../packages/wire/preferences.ts";
import { ONE_SIDED } from "./one-sided.ts";
import palettesAt from "./palettes.css?url";
import { recall, remember } from "./remember.ts";
import { PAGE, styleIn } from "./way.ts";

/**
 * The settings a person made in either client, read and written where both keep them.
 * What is missing or broken there is the default.
 */
export function saved(key: string): unknown {
  try { return JSON.parse(recall(key) ?? "null"); } catch { return null; }
}

const record = saved("ovis:settings");
export const fields = (kept: unknown): Record<string, unknown> => typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {};
export const all = fields(record);
export const MARKDOWN_KEY = "ovis:markdown-style";
const markdownOf = (raw: unknown): "editorial" | "tinted" | "colorful" | "plain" => raw === "tinted" || raw === "colorful" || raw === "plain" ? raw : "editorial";
const fromEarlier = saved(MARKDOWN_KEY);
if (fromEarlier !== null) all["markdownStyle"] = markdownOf(fromEarlier);
/** What the PC of this page says was chosen for all devices, and the event when that was taken over (taken.ts). */
/** Before the PC said anything. */
export const UNSAID: Readonly<Record<string, unknown>> = {};
export const said = { byPc: UNSAID }, TOOK = "ovis:took", pending = new Set<string>();
const oneOf = <T extends string>(name: string, words: readonly T[]): T | null => words.find((word) => word === all[name]) ?? null;
const sized = (name: string, least: number, most: number, chosen = all[name]): number | null => Number.isFinite(chosen) ? Math.min(most, Math.max(least, Math.round(chosen as number))) : null;
/** What the sizes somebody chose are measured against: the old client's body text, which was smaller where it was "compact". */
const small = () => all["density"] === "compact", body = () => small() ? 13 : 14;
export const uiSize = (): number => sized("uiFontSize", 9, 20) ?? body();
/** One the browser cannot read would take the fonts behind it along. The old client has ours too, as it came and under its own name. */
export const font = (name: unknown): string | null => typeof name === "string" && name !== "" && CSS.supports("font-family", name) ? name.replace(/(^|,)\s*(["']?)Pretendard Variable\2\s*(?=,|$)/gi, '$1"Ovis Sans"') : null;
export const heard = fields(saved("ovis:alert-filters"));
const ids = (key: string): readonly string[] => { const kept = saved(key); return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : []; };

export const touch = matchMedia("(pointer: coarse)").matches;
export const chatSize = (): number | null => sized("chatFontSize", 9, 24);
export const fileSize = (): number | null => sized("fileFontSize", 9, 24, saved("ovis:file-font-size"));
const tight = () => small() && !touch && !matchMedia("(max-width: 768px)").matches ? 14 / 15 : 1;

/** What somebody wants to be told of: of what an agent asks, may do or stopped on, and of finished work, all of it or what took long; `workers`: also where another agent gave the work and hears of it. */
export const alertsOf = {
  get question() { return all["alertInput"] !== false; },
  get permission() { return (heard["permission"] ?? all["alertInput"]) !== false; },
  get error() { return heard["error"] !== false; },
  get workers() { return heard["workers"] === true; },
  get done() { return oneOf("alertDone", ["off", "long", "always"]) ?? "long"; },
};

/** How the signs of the agents are drawn: as the Herdr app, which is what somebody has who chose none, as Ovis has them, as the terminal app of herdr in its two ways, or as Ovis had them before these screens. */
export type Signs = "classic" | "dots" | "symbols" | OwnSigns;
export type OwnSigns = "herdr" | "earlier";
/**
 * "Herdr app" and "Earlier Ovis" have a key of their own beside `statusIndicators`: today's screens take a word they do not know for "classic"
 * and write that down with the next setting somebody changes there. It holds the word that stood there when it was chosen,
 * with "earlier:" before it for the second, and ends where another one stands: somebody has chosen that since, in today's screens (settingsCount.ts there reads it too).
 */
const OWN_KEY = "ovis:herdr-signs";
const besideOwn = (): "classic" | "dots" | "symbols" => oneOf("statusIndicators", ["dots", "symbols"]) ?? "classic";
/** What a browser that stores nothing was told last, until the page is closed; undefined where it was stored. */
let unkept: unknown;
const wordOf = (signs: OwnSigns): string => `${signs === "earlier" ? "earlier:" : ""}${besideOwn()}`;
export function keepSigns(signs: OwnSigns | null): void {
  const beside = signs && wordOf(signs), kept = beside && JSON.stringify(beside);
  remember(OWN_KEY, kept);
  unkept = recall(OWN_KEY) === kept ? undefined : beside;
}
/** Each page has an order of its own, as its PC is `local` there. */
const PC_ORDER = `ovis:pc-order${PAGE === null ? "" : `:${PAGE}`}`;
/** Asked for by every sign there is, so it is read once for each change (`apply`). */
let signs: Signs = "herdr";

export const settings = {
  get signs() { return signs; },
  get markdown() { return markdownOf(all["markdownStyle"]); },
  get twoRows() { return all["sidebarRows"] === "two"; },
  get mono() { return all["agentMarks"] === "mono"; },
  get nameTabs() { return all["autoTabNames"] !== false; },
  get separateBackground() { return all["sidebarBackgroundWorkspaces"] === true; },
  get foldHelpers() { return (saved("ovis:fold-helpers") ?? all["foldHelpers"]) === true; },
  get workingStyle() {
    const style = saved("ovis:working-style") ?? all["workingStyle"];
    return style === "dot" || style === "minimal" || style === "spark" ? style : "wool";
  },
  get webLinks() { return all["webLinks"] === "tab" ? "tab" : "panel"; },
  // the oldest records name a palette and no theme: Ovis was dark then
  get theme() { return oneOf("theme", ["dark", "light"]) ?? ("palette" in all && !("theme" in all || "darkTheme" in all || "lightTheme" in all) ? "dark" : null); },
  /** As it is kept: a page has its words for good, and is begun anew for others only where the next one will find them. */
  get language() { const kept = fields(saved("ovis:settings"))["language"]; return ["en", "ko", "ja", "zh"].find((one) => one === kept) ?? null; },
  /** What is left of the accounts is shown on this device, where nobody said it for all of them. */
  get usage() { return all["showUsage"] === true; },
  get pcLoad() { return saved("ovis:pc-load") !== false; },
  /** The pull requests are shown, where nobody said otherwise for all devices. */
  get pulls() { return all["showPullRequests"] !== false; },
  /** The screen of this device stays lit while somebody looks at an agent or a terminal. */
  get staysLit() { return all["keepScreenOn"] === true; },
  /** How much is drawn over a web page of what an agent does there. */
  get agentMoves() { return oneOf("agentMoves", ["quiet", "off"]) ?? "full"; },
  /** What a pane shows that was not looked at yet; null as the device is. */
  get opensWith() { return oneOf("defaultView", ["chat", "terminal"]); },
  /** What the button for a new tab makes: a terminal, whatever is chosen in the form, or the agent that was started last on this device. */
  get newTab() { return oneOf("newTabButton", ["choose", "agent"]) ?? "terminal"; },
  /** The PCs by their ids, `local` the one the page came from: in the order somebody put them in, and those they do not want to see here. */
  pcOrder: ids(PC_ORDER), hiddenPcs: ids("ovis:hidden-pcs"),
  /** The PCs somebody wants to hear nothing of on this device, each by what it is by itself or, where that was not known, by its name. */
  get silentPcs() { return Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((pc): pc is string => typeof pc === "string") : []; },
  /** The same while the page is open; null where the alerts are off, which another window may have done. */
  get alerts() { return alertsOff() ? null : alertsOf; },
  /** An open page sounds for the same, also while nobody looks at it. */
  get sound() { return all["alertSound"] === true; },
  /** The keys somebody chose for themselves, by the old client's names; null where they want none. */
  get keys() {
    const own = all["shortcutOverrides"];
    return Object.fromEntries(Object.entries(typeof own === "object" && own !== null ? own : {}).filter((key): key is [string, string | null] => key[1] === null || typeof key[1] === "string")) as Readonly<Record<string, string | null | undefined>>;
  },
  /** herdr's own prefix and what its config.toml binds behind it do here what they do there. */
  get herdrKeys() { return all["herdrPrefixKeys"] === true; },
  /** How much larger than usual the words of the app are, and those of a chat, which follow them where nothing was chosen. */
  get uiScale() { return uiSize() / 14; },
  get chatScale() { return (chatSize() ?? uiSize()) / body() * tight(); },
  /** The smaller words of a chat follow its size where one was chosen. */
  get chatUi() { const size = chatSize(); return size === null ? null : size / 14; },
  /** The same for the text of a file and for its lines of code. Where nobody chose a size for files, a text has that of the chat. */
  get fileScale() { const size = fileSize(); return size === null ? null : size / body() * tight(); },
  get fileUi() { const size = fileSize(); return size === null ? null : size / 14; },
  /** A long line of a file goes on below. */
  get wraps() { return all["wrapCode"] === true; },
  /** A file opens on the whole page and not beside its pane. By its own key alone: up to 0.5.19 the main record had this for everybody, chosen or not. */
  get opensLarge() { return saved("ovis:file-open") === "popup"; },
  /** What changed in a file stands beside what it was, where there is room for both. */
  get besides() { return all["diffStyle"] === "split"; },
  get uiFont() { return font(saved("ovis:ui-font")); },
  get chatFont() { return font(all["chatFontFamily"]); },
  get chatWidth() { return oneOf("chatWidth", ["narrow", "wide", "full"]); },
};

/** Whether somebody turned the alerts of this device off, in either client and in whichever window. */
export const alertsOff = (): boolean => fields(saved("ovis:settings"))["alertsOn"] === false;

/** For both clients. A record without its two themes is one from before there were any: it gets those it stood for, or a theme alone would change them. */
export function change(news: Record<string, unknown>): void {
  const kept = fields(saved("ovis:settings")), { theme } = settings, stood = "darkTheme" in kept || "lightTheme" in kept ? {} : { ...theme && { theme }, darkTheme: chosen("dark"), lightTheme: chosen("light") };
  remember("ovis:settings", JSON.stringify({ ...stood, ...kept, ...news }));
  // for this page too: now that there is a record, one without them would have others
  Object.assign(all, stood, news);
  if ("markdownStyle" in news) remember(MARKDOWN_KEY, JSON.stringify(markdownOf(news["markdownStyle"])));
  // the old client has its pins beside its settings, and goes by them
  if ("pinnedTabs" in news) remember("ovis:pinned-tabs", JSON.stringify(news["pinnedTabs"]));
}
const STORAGE_KEY = /^ovis:(?:settings|markdown-style|working-style|fold-helpers|fold-work|fold-updates|chat-key-row|alert-filters|themes|custom-themes|ui-font|file-font-size|file-open|pc-load|enter-sends|expand-thinking|show-delegated-tasks|composer-(?:artifacts|attach-long-paste|btw)|terminal-(?:display-mode|password-field|pictures|images|font-size|line-height|keyboard-on-request|fold-key-bar|double-tap-paste|attach-button)|key-bar(?:-(?:own|revision|haptics|custom-style))?|mirror-wrap|next-terminal-input|usage-(?:sort|source)|next-usage|sidebar-(?:context|agent-tree|hide-agents-list)|herdr-signs)$/;
export function refresh(keepPending = true): void {
  const fresh = fields(saved("ovis:settings")), filters = fields(saved("ovis:alert-filters"));
  for (const k of Object.keys(all)) if (!(k in fresh) && (!keepPending || !pending.has(k))) delete all[k];
  for (const [k, v] of Object.entries(fresh)) if (!keepPending || !pending.has(k)) all[k] = v;
  const style = saved(MARKDOWN_KEY);
  if (style !== null && (!keepPending || !pending.has("markdownStyle"))) all["markdownStyle"] = markdownOf(style);
  // another window may keep older replies there for a moment. What is written from those would bring them back beside the new ones
  if ("quickReplies" in said.byPc && !(keepPending && pending.has("quickReplies"))) all["quickReplies"] = said.byPc["quickReplies"];
  for (const k of Object.keys(heard)) if (!(k in filters)) delete heard[k];
  Object.assign(heard, filters);
}
export function setAlerts(on: boolean): void { if (on === alertsOff()) { change({ alertsOn: on }); notifySettings(); } }

const listeners = new Set<() => void>();
let revision = 0;
export const subscribeSettings = (changed: () => void): (() => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
export const settingsVersion = (): number => revision;
export function notifySettings(): void { revision++; for (const changed of listeners) changed(); }

let writer: ((name: string, value: unknown, pc?: { address: string; watch: boolean }) => void) | undefined, pcHook: ((pc: { address: string; watch: boolean; connection: string }) => void) | undefined;
/** Registers the writer and PC watcher loaded with Settings, so `set()` stays synchronous while keeping the entry small. */
export function onSet(fn: typeof writer, pc?: typeof pcHook): void { writer = fn; pcHook = pc; }
export const followPc = (pc: { address: string; watch: boolean; connection: string }): void => pcHook?.(pc);

/** What becomes of each is counted: one that a device has for itself and that stands in no list of counted.ts does not compile. `alertFilters` is several. */
export type SettingName = Setting | SharedPreferenceKey | "alertFilters";
/** Keeps one setting where both clients read it, applies it at once, and tells the PC where it is shared. */
export function set(name: SettingName, value: unknown, pc?: { address: string; watch: boolean }): void {
  if (writer) writer(name, value, pc);
  else void import("./settings-sync.ts").then(({ write }) => write(name, value, pc));
}

/** Without a key it says that all was cleared, and a browser names the storage then. One that names none was made in this page: no setting has changed by it, and where the browser stores nothing what is read again is lost. */
export const isMadeHere = (ev: Event): boolean => { const { key, storageArea } = ev as StorageEvent; return key === null && !storageArea; };

const told = new Set<() => void>();
/** Hears when other PCs are hidden than before or they stand in another order, until what it answers is called. */
export const onHidden = (changed: () => void): (() => void) => { told.add(changed); return () => { told.delete(changed); }; };
const hidden = (now: readonly string[]): void => { settings.hiddenPcs = now; for (const tell of told) tell(); }, ordered = (now: readonly string[]): void => { settings.pcOrder = now; for (const tell of told) tell(); };
// another tab did it or the old client, where a PC is shown again: a page that was put away meanwhile hears of that only as it comes back
for (const event of ["storage", "pageshow"]) addEventListener(event, (ev) => {
  if (isMadeHere(ev)) return;
  const now = ids("ovis:hidden-pcs"), order = ids(PC_ORDER);
  if (now.join() !== settings.hiddenPcs.join()) hidden(now);
  if (order.join() !== settings.pcOrder.join()) ordered(order);
});
addEventListener("storage", (ev) => {
  const { key } = ev as StorageEvent;
  if (isMadeHere(ev) || (key !== null && !STORAGE_KEY.test(key))) return;
  if (key === null || key === OWN_KEY) unkept = undefined;
  refresh(); apply();
  if (key === null || key === "ovis:settings" || key === "ovis:themes" || key === "ovis:custom-themes") void paint();
  notifySettings();
});
/** Hides the PC `id` as well from the list on this device, as the old client's settings do. `shown` are those the list has now. Any other that is kept is one only the old client lists. */
export function hidePc(id: string, shown: readonly string[]): void {
  hideOnly([...ids("ovis:hidden-pcs").filter((one) => !shown.includes(one)), id]);
}
/** The PCs stand in this order on this device, in the old client too. */
export function orderPcs(now: readonly string[]): void {
  remember(PC_ORDER, JSON.stringify(now));
  ordered(now);
}
export function hideOnly(now: readonly string[]): void {
  remember("ovis:hidden-pcs", JSON.stringify(now));
  hidden(now);
}

/**
 * The theme somebody chose for light or for dark; one this client has no colours for is Codex. A record from before
 * there was one for each has its palette, and Amber where it names none.
 */
export function chosen(mode: "dark" | "light"): string {
  const own = mode === "dark" ? "Dark" : "Light", themes = saved("ovis:themes") as Record<string, unknown> | null;
  const name = themes?.[`${mode}Theme`] ?? all[`${mode}Theme`] ?? (all["theme"] === mode ? undefined : all[`palette${own}`]) ?? all["palette"] ?? (saved("ovis:settings") === null ? "codex" : "amber");
  return typeof name === "string" ? name : "codex";
}

/** The language of the page: the one somebody chose, or the first of the browser's own that Ovis has. The earlier screens choose by the same rule (apps/web/bridge/lib/i18n/language.ts), and so does what asks for the words ahead (vite.config.ts). */
export const speaks = (): "en" | "ko" | "ja" | "zh" => (settings.language ?? /(?:^|,)(en|ko|ja|zh)\b/i.exec(String(navigator.languages))?.[1]!.toLowerCase() ?? "en") as "en" | "ko" | "ja" | "zh";

/** The first of them that is there draws all Chinese characters, whose shapes differ: so the one of the language comes first. */
function noto(): string {
  const language = speaks(), regions = language === "ko" ? "KR JP SC TC" : language === "zh" ? "SC TC JP KR" : "JP KR SC TC";
  return ['"Noto Sans"', ...regions.split(" ").flatMap((region) => [`"Noto Sans ${region}"`, `"Noto Sans CJK ${region}"`]), "sans-serif"].join(", ");
}

/** The terminal's colours of a theme somebody brought along, once the page is drawn in it (own-theme.ts). */
export const brought: { terminal?: Readonly<Record<string, string>> } = {};

/** Safari counts a `<style>` only once no style sheet is on its way any more, and a phone's bars would keep the colours from before. */
export function addStyle(css: string): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    // Safari before 16.4
    document.head.append(Object.assign(document.createElement("style"), { textContent: css }));
  }
}
let added: Promise<void> | undefined;
/** The themes beside Codex. */
const palettes = (): Promise<void> => added ??= styleIn(palettesAt).then(addStyle).catch((error: unknown) => { added = undefined; throw error; });
/** Both halves of a pair have one name there. */
const paletteOf = (theme: string): string => theme.replace(/-(?:latte|day)$/, "");

/** A phone's own bars, or that of the installed app's window, take the colour of what stands beside them, and their signs what stands out on it: of the header, or `of` what a page without one says (first.html). */
const bars = (): void => { const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'); bar?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue(bar.dataset["of"] ?? "--chrome").trim()); };
let dark: MediaQueryList;
/** Which picture of the page is the last: one that comes late does not take the place of a later one. */
let picture = 0;
/** Light or dark, as chosen or as the device is, and the colours chosen. Over once the page has them. */
export async function paint(): Promise<void> {
  const mine = ++picture, mode = settings.theme ?? (dark?.matches ? "dark" : "light"), name = chosen(mode), palette = paletteOf(name);
  const own = (saved("ovis:custom-themes") as Record<string, unknown> | null)?.[mode], theme = ONE_SIDED[name] ?? mode, { dataset } = document.documentElement;
  // the style that every page has knows Codex alone: a page that opens has at least its right side, and an open one turns once it has all of the other
  const plain = (): void => { Object.assign(dataset, { theme, palette: "codex" }); bars(); };
  if (mine === 1) plain();
  try {
    if (palette !== "codex") await palettes();
    // a theme file somebody brought along
    const brings = typeof own === "string" ? await import("./own-theme.ts") : null;
    if (mine !== picture) return;
    Object.assign(dataset, { theme, palette });
    brings?.draw(mode, String(own));
    bars();
  } catch (error) {
    if (mine !== picture) return;
    plain();
    console.warn(error);
    setTimeout(() => { if (mine === picture) void paint(); }, 10_000);
  }
}

let baseFont: string | undefined;
/** Applies sizes, fonts and chat width to the root element, at boot and on each change. */
export function apply(): void {
  const kept = unkept === undefined ? saved(OWN_KEY) : unkept;
  signs = (["herdr", "earlier"] as const).find((one) => wordOf(one) === kept)
    // the earlier screens write down "classic" for whoever chose it and with any other setting too: nobody who may have chosen it gets others
    ?? oneOf("statusIndicators", ["classic", "dots", "symbols"]) ?? "herdr";
  const { uiFont, chatFont, uiScale, chatScale, chatUi, fileScale, fileUi, chatWidth } = settings, { style, dataset } = document.documentElement;
  if (baseFont === undefined) { style.removeProperty("--font-ui"); baseFont = getComputedStyle(document.body).fontFamily; }
  const put = (prop: string, value: string | null): void => { if (value === null) style.removeProperty(prop); else style.setProperty(prop, value); };
  const withOurs = (family: string): string => `${family}, ${baseFont}`;
  put("--ui", uiScale === 1 ? null : String(uiScale));
  put("--chat", chatScale === 1 ? null : String(chatScale));
  put("--chat-ui", chatUi === null ? null : String(chatUi));
  put("--file-scale", fileScale === null ? null : String(fileScale));
  put("--file-ui", fileUi === null ? null : String(fileUi));
  put("--file-lead", fileUi === null ? null : String(fileUi));
  dataset["markdownStyle"] = settings.markdown;
  dataset["marks"] = settings.mono ? "mono" : "color";
  dataset["workingStyle"] = settings.workingStyle;
  if (chatWidth) dataset["chat"] = chatWidth; else delete dataset["chat"];
  put("--font-ui", !uiFont ? null : uiFont === "system-ui" ? "system-ui, sans-serif" : uiFont === '"Noto Sans"' ? noto() : withOurs(uiFont));
  put("--font-chat", chatFont ? withOurs(chatFont) : null);
}

/** Light or dark, the colours, and the sizes and fonts chosen. Over once the page has its colours. */
export function followTheme(): Promise<void> {
  // no sooner, as only from here on somebody says it where it goes wrong
  dark = matchMedia("(prefers-color-scheme: dark)");
  // before 16.4 Safari has only the `<style>`, which counts once the last sheet on its way is here
  if (!("adoptedStyleSheets" in Document.prototype)) document.head.addEventListener("load", bars, true);
  // the colours of the other side are here before the device turns to it
  if (!settings.theme && (["dark", "light"] as const).some((mode) => paletteOf(chosen(mode)) !== "codex")) palettes().catch(() => {});
  dark.addEventListener?.("change", () => void paint());
  const drawn = paint();
  apply();
  return drawn;
}
