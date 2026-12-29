import { joinedStyle } from "./style-parts.ts";
import { styleIn } from "./way.ts";

let whole: Promise<void> | undefined;
/**
 * The style of what is loaded later. All of the sheet comes behind the one that the page began with, before any other: what is drawn already
 * keeps its look, as each rule stands where it stood.
 */
export const restOfStyle = (): Promise<void> => whole ??= bring().catch((error: unknown) => { whole = undefined; throw error; });
async function bring(): Promise<void> {
  // the page names both (vite.config.ts); while the client is written its style is whole
  const [first, rest] = ["link[rel=stylesheet]", "link[data-rest]"].map((link) => document.querySelector(link)?.getAttribute("href"));
  if (!first || !rest) return;
  const css = joinedStyle(...await Promise.all([styleIn(first), styleIn(rest)]));
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
  } catch {
    // Safari before 16.4
    document.querySelector("link[rel=stylesheet]")!.after(Object.assign(document.createElement("style"), { textContent: css }));
  }
}
