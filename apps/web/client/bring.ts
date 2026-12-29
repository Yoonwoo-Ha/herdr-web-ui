/*
 * It imports nothing, and least of all way.ts: the hosted shell and the phone apps import a part themselves before they hand
 * in their way to a PC (apps/web/bridge/boot.ts), and way.ts looks for that only once, as it is first run.
 */

/** The files of parts that are here, or on their way, and those that did not come when they were last asked for. */
const files = new Map<string, Promise<void>>(), lost = new Set<string>();

const chrome = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]);
/** Whether a link would only fail again, or for the first time and then for good: in Safari once one did, and in a Chrome from before 156 each. A newer one asks again for a link, and takes nothing else in its place. */
const isInVain = (path: string): boolean => chrome ? chrome < 156 : lost.has(path);

/** By a link the module that is imported next takes what has come, or is on its way for the page already. Safari would ask for it twice after a `fetch`. */
const link = (path: string): Promise<void> => new Promise((resolve, reject) => {
  const one = Object.assign(document.createElement("link"), { rel: chrome ? "modulepreload" : "preload", as: "script", crossOrigin: "", href: path });
  one.onload = () => resolve();
  one.onerror = () => { one.remove(); reject(new Error(`${path} did not come`)); };
  document.head.append(one);
});
/** Whole, so that the browser has it for the module. It comes from whoever hands out the page, and not from a PC. */
async function ownFile(path: string): Promise<void> {
  const answer = await fetch(path);
  if (!answer.ok || !answer.headers.get("content-type")?.includes("javascript")) throw new Error(`${path} did not come: ${answer.status}`);
  await answer.blob();
}
/** What the page itself began with is here: the entry, and the style, which stands in the lists of what parts within parts need. */
const isHere = (path: string): boolean => !path.endsWith(".js") || document.querySelector(`script[src="${path}"]`) !== null;
function file(path: string): Promise<void> {
  const on = files.get(path) ?? (isInVain(path) ? ownFile(path) : link(path)).catch((error: unknown) => { files.delete(path); lost.add(path); throw error; });
  files.set(path, on);
  return on;
}

/** What the parts wait for that are asked for just now. */
let holding: Promise<unknown> | undefined;
/** What `load` imports in this moment is fetched at once, and run only when `until` is over: nothing of it is where that fails. */
export function heldUntil<T>(until: Promise<unknown>, load: () => Promise<T>): Promise<T> {
  holding = until;
  try { return load(); } finally { holding = undefined; }
}

/**
 * Imports a part of the client that is loaded later, once all its files are here: apps/web/client/vite.config.ts puts this around
 * each `import()`. Safari never asks again for a module that another one needs and that did not come once, before 27 for none, and Chrome
 * did not before 156: the part would stay away until the page is loaded anew.
 */
export async function bring<T>(load: () => Promise<T>, paths: readonly string[]): Promise<T> {
  await Promise.all([holding, ...paths.filter((path) => !isHere(path)).map(file)]);
  return load();
}
