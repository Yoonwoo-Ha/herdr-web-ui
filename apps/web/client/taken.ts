import { remember } from "./remember.ts";
import { all, apply, change, fields, notifySettings, paint, pending, said, saved, TOOK } from "./settings.ts";
import { isOutdated } from "./words.ts";

/** What a page looks like, and how its list stands, of the settings somebody has for all their devices. */
const LOOKS = ["markdownStyle", "sidebarRows", "agentMarks", "autoSendQueued", "autoTabNames", "theme", "darkTheme", "lightTheme", "language", "showThinking", "showQuickReplies", "quickReplies", "agentLocks", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "pinnedTabs"];
const reloaded = performance.getEntriesByType("navigation").some((entry) => (entry as PerformanceNavigationTiming).type === "reload");

type Kept = Record<string, unknown>;
/** Those `among` the settings `from` a PC that are others than what is `kept`. */
const news = (kept: Kept, from: Kept, among = LOOKS): Kept => Object.fromEntries(among.flatMap((name) => !pending.has(name) && name in from && JSON.stringify(from[name]) !== JSON.stringify(kept[name]) ? [[name, from[name]]] : []));
function put(key: string, of: (kept: Kept) => Kept): void {
  const kept = fields(saved(key)), others = of(kept);
  if (Object.keys(others).length > 0) remember(key, JSON.stringify({ ...kept, ...others }));
}

const AGAIN_MS = 30_000;
let asking = false, again: ReturnType<typeof setTimeout> | undefined;
/** Whether the PC goes by a theme that this device cannot draw: brought along on another one, or drawn here for its other side alone. */
function isMissing(): boolean {
  const told = fields(said.byPc["customThemes"]), rows = fields(saved("ovis:custom-theme-rows"));
  return ["dark", "light"].some((side) => typeof told[side] === "string" && fields(rows[side])["id"] !== `custom:${String(told[side])}`);
}
/** Fetches the themes of the PC until none is missing. */
async function fetchBrought(): Promise<void> {
  if (asking || !isMissing()) return;
  clearTimeout(again);
  const from = said.byPc;
  if (!pending.has("customThemes")) {
    asking = true;
    try { await (await import("./own-themes.ts")).fetchThemes(); } catch (error) { console.warn(error); }
    asking = false;
    // the answer to a question from before that does not count
    if (said.byPc !== from) return fetchBrought();
  }
  // there was no answer, it came while something was being saved, or it did not have the theme yet
  if (isMissing()) again = setTimeout(() => void fetchBrought(), AGAIN_MS);
}
// also once something was saved: what the PC told meanwhile had to wait
addEventListener(TOOK, () => void fetchBrought());

/**
 * What the PC of this page says was chosen holds, as in the old client, and is kept where that keeps it: the next page looks
 * so from its first frame, and this one at once but for the language.
 */
export function take(told: Kept): void {
  // the old client has its themes beside its settings too, and goes by them first
  put("ovis:themes", (kept) => news(kept, told, Object.keys(kept)));
  // of the themes somebody brought along, one that this device does not have yet is fetched first
  if (!pending.has("customThemes")) put("ovis:custom-themes", (kept) => {
    const themes: unknown[] = Array.isArray(kept["themes"]) ? kept["themes"] : [];
    return Object.fromEntries(Object.entries(news(kept, fields(told["customThemes"]), ["dark", "light"])).filter(([mode, id]) => id === null ? kept[mode] : themes.some((theme) => fields(theme)["id"] === id)));
  });
  const others = news(fields(saved("ovis:settings")), told);
  if ("markdownStyle" in told && !pending.has("markdownStyle") && all["markdownStyle"] !== told["markdownStyle"]) others["markdownStyle"] = told["markdownStyle"];
  if (Object.keys(others).length > 0) change(others);
  // another window may have kept it before this one shows it
  Object.assign(all, news(all, told));
  said.byPc = told;
  apply();
  notifySettings();
  dispatchEvent(new Event(TOOK));
  void paint();
  // the page is still new to whoever opened it, and is loaded again once at most. Else the next one has the other language
  if (isOutdated() && performance.now() < 5_000 && !reloaded && navigator.userActivation?.hasBeenActive === false) location.reload();
}
