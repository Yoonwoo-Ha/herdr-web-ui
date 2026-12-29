import { within } from "./outbox.ts";
import { askPage, HOME, SERVED } from "./way.ts";

/** A page that comes later than this does not come: somebody who asked for it is at something else by then. */
const PATIENCE_MS = 10_000;

/** Whether whoever handed out this page, a PC or app.ovis.sh, still does. */
export const pageIsThere = (): Promise<boolean> => askPage(location.pathname, within(PATIENCE_MS)).then(({ ok }) => ok, () => false);

/**
 * What the page begins with that its PC hands out now, where that is not this one: its name is another in every build, and
 * the parts of the one before are gone. Nothing also where the PC does not say. The apps bring their page along, and that of app.ovis.sh is not looked at.
 */
export async function newerPage(): Promise<string | undefined> {
  const html = SERVED ? await askPage(`${HOME}/`, within(PATIENCE_MS)).then((answer) => answer.text()).catch(() => "") : "", [, entry] = /<script type="module"[^>]* src="(\/next\/assets\/[^"]+)"/.exec(html) ?? [];
  return document.querySelector(`script[src="${entry}"]`) ? undefined : entry;
}
