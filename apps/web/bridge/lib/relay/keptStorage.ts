import { KEPT_COOKIE, KEPT_PATH } from "../../../../../packages/protocol/web-policy.ts";

/**
 * What the hosted shell remembers of itself in a browser that may clear its storage. A Safari tab deletes all a page's
 * scripts wrote (IndexedDB, localStorage, cookies set from script) after seven days of use without a visit, and a
 * browser short of disk may evict it: the phone then holds no pairing and no sign-in, as if it had never been here.
 *
 * `keep` asks the browser to keep the page's storage (navigator.storage.persist) and has the host set a mark: the
 * cookie the host sends with `KEPT_PATH` (scripts/shell-build.ts shellHeaders), which those clearings leave, as they
 * leave every cookie a server set. A front page with nothing saved and that mark knows this browser held Ovis before, and
 * says so instead of greeting a new device (RelayShell's `wiped`). The person removing the last of it (Forget, Sign
 * out) drops the mark with it.
 */

export interface KeptMark {
  /** this browser held a pairing or a sign-in of this shell before */
  before(): boolean;
  /** something is saved here: the browser is asked to keep it (once a page), and the host sets the mark when it is missing */
  keep(): Promise<void>;
  drop(): void;
}

export const hasKeptMark = (cookie: string): boolean => cookie.split(";").some((part) => part.trim() === `${KEPT_COOKIE}=1`);

const EXPIRED = `${KEPT_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`;

export function browserKeptMark(): KeptMark {
  let asked = false, drops = 0;
  const ask = async (): Promise<void> => {
    const storage = navigator.storage as StorageManager | undefined;
    if (asked || typeof storage?.persist !== "function") return;
    asked = true;
    // Chrome and Safari answer from what they know of the site (an installed app is kept); Firefox asks the person
    try { if (!await storage.persisted()) await storage.persist(); } catch { /* the browser keeps the storage as it would */ }
  };
  const mark = async (): Promise<void> => {
    if (hasKeptMark(document.cookie)) return;
    const at = drops;
    // the page may be left while it is asked, and the new screens make that usual
    await fetch(KEPT_PATH, { cache: "no-store", credentials: "same-origin" }).then((response) => response.body?.cancel()).catch(() => {});
    // a Forget or a sign-out while the host's answer was on its way: the mark that answer set goes too
    if (drops !== at) document.cookie = EXPIRED;
  };
  return {
    before: () => hasKeptMark(document.cookie),
    // the ask never waits on the host, which may not answer
    async keep() { await Promise.all([ask(), mark()]); },
    drop() { drops++; document.cookie = EXPIRED; },
  };
}
