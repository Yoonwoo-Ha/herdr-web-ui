import { tell, unsay } from "./copied.ts";
import { isOver } from "./go.ts";
import { HERDR_PREFIX_ACTIONS, type HerdrKeys, type HerdrPrefixAction } from "./herdr-binding.ts";
import { isChord, type KeyMap, mapOf } from "./herdr-chords.ts";
import { choosing, composes, type Key, press, toTab } from "./keys.ts";
import { within } from "./outbox.ts";
import { used } from "./used.ts";
import { fetch } from "./way.ts";

// herdr's own prefix, then a key that its config.toml binds, does here what it does there: for whoever turned that on, and only what this page has (herdr-binding.ts). Any other binding stays herdr's

/** What each of them does here. Of herdr's three that look for something there is one here. */
const DOES: Readonly<Record<Exclude<HerdrPrefixAction, "switch_tab">, Key>> = {
  help: "search", workspace_picker: "search", goto: "search", settings: "settings", new_workspace: "begin", previous_workspace: "workspaceBefore", next_workspace: "workspaceAfter",
  new_tab: "newTab", rename_tab: "renameTab", previous_tab: "tabBefore", next_tab: "tabAfter", split_vertical: "splitRight", split_horizontal: "splitDown", zoom: "zoom", toggle_sidebar: "list",
};
export const keyFor = (action: HerdrPrefixAction): Key | null => action === "switch_tab" ? null : DOES[action];

function keysIn(said: unknown): HerdrKeys | null {
  const { prefix, prefixes, bindings } = ((said as { keys?: unknown } | null)?.keys ?? {}) as Partial<Record<string, unknown>>, texts = (list: unknown): list is string[] => Array.isArray(list) && list.every((one) => typeof one === "string");
  if (typeof prefix !== "string" || typeof bindings !== "object" || bindings === null || !HERDR_PREFIX_ACTIONS.every((action) => texts((bindings as Record<string, unknown>)[action]))) return null;
  // an Ovis from before there could be several has the one
  return { prefix, prefixes: texts(prefixes) && prefixes.length > 0 ? prefixes : [prefix], bindings: bindings as HerdrKeys["bindings"] };
}
/** As the config.toml of the PC of this page has them now; null where that PC does not say. */
export async function herdrKeys(): Promise<HerdrKeys | null> {
  const answer = await fetch("/api/herdr-ui", { cache: "no-store", signal: within(10_000) });
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Error(`/api/herdr-ui answered ${answer.status}`);
  return keysIn(await answer.json());
}

/** What is typed there is nobody else's; a terminal is the one field that herdr has these keys over. */
const isField = (target: EventTarget | null): boolean => target instanceof Element && !target.matches(".terminal .pane-canvas textarea")
  && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), dialog, [role=dialog], [role=alertdialog], [role=menu], [role=listbox]") !== null;
const HELD_ALONE = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);

let map: KeyMap | null = null, waits = false, /** The key that did something last: for as long as it is held it is one press. */ acted: string | undefined, reading: Promise<void> | undefined;
const rest = (): void => { if (waits) { waits = false; unsay("prefix"); } };
/** Read again as somebody comes back to the page: they may have changed them there. */
const read = (): Promise<void> => reading ??= herdrKeys().then((keys) => { map = keys && mapOf(keys); }).catch(() => {}).finally(() => { reading = undefined; });

function hear(event: KeyboardEvent): void {
  if (!map || choosing.now || HELD_ALONE.has(event.key)) return;
  // also into the field or the terminal that it led to
  if (event.code === acted) {
    if (event.repeat) { event.preventDefault(); event.stopPropagation(); return; }
    acted = undefined;
  }
  // a key of this page's own comes before (keys.ts)
  if (event.defaultPrevented || isField(event.target) || isOver()) return rest();
  const isPrefix = map.prefixes.some((prefix) => isChord(prefix, event));
  if (composes(event)) return rest();
  const does = waits ? map.bindings.find(({ chord }) => isChord(chord, event)) : undefined;
  // pressed twice it goes to the program, and so does a key with nothing behind it
  if (waits ? !does && event.key !== "Escape" : !isPrefix || event.repeat) return rest();
  event.preventDefault(); event.stopPropagation();
  acted = event.code;
  if (!waits) { waits = true; tell("prefix", true); return; }
  rest();
  if (!does) return;
  if (does.action === "switch_tab") toTab.now?.(does.index ?? 0); else press(DOES[does.action]);
  used("herdr_prefix");
}

/** From now on, until what it answers is called. */
export function begin(): () => void {
  const over = new AbortController(), { signal } = over;
  window.addEventListener("keydown", hear, { capture: true, signal });
  window.addEventListener("pointerdown", rest, { capture: true, signal });
  window.addEventListener("blur", rest, { signal });
  document.addEventListener("visibilitychange", rest, { signal });
  window.addEventListener("focus", () => void read(), { signal });
  void read();
  return () => { over.abort(); rest(); };
}
