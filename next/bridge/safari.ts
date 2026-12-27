import { openExternal } from "../../apps/web/src/lib/externalLink.ts";
import { safariAddress } from "../../apps/web/src/lib/safariLinks.ts";

/**
 * For the app on an iPhone's home screen: a link to another site opens in Safari, where somebody is signed in, and not in
 * the app's own view, where they are nowhere. The new client has plain links and `window.open`; what it does with a press
 * itself, and a press with a key held, stay as they are.
 */
export function linksToSafari(): void {
  window.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[target=_blank]"), moves = link && safariAddress(link.href) !== link.href;
    if (!moves || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    openExternal(link.href, "link");
  });
  const open = window.open.bind(window);
  window.open = (url, ...how) => {
    const wanted = url === undefined || url === "" ? "" : new URL(url, location.href).href;
    if (safariAddress(wanted) === wanted) return open(url, ...how);
    openExternal(wanted, "link");
    return null;
  };
}
