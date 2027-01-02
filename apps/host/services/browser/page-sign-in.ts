/**
 * Whether somebody is signing in on a page, by the fields that can be seen there. An agent hands a page over for that (browser-control.ts
 * `handOver`), and the page itself shows when it is done: nobody has to say so. Of anything else that a person is asked for, as to look at an order
 * and to press its last button, no page shows whether they have done it.
 */
import { PERSON_LOOK_MS } from "../../../../packages/protocol/browser-control.ts";
import type { PageWindow } from "./controlled-page.ts";
import type { Control } from "./page-control.ts";
import { hasThere } from "./page-parts.ts";
import type { Watches } from "./page-watches.ts";

/** One of these, and somebody signs in there. By its name a field is that only where no other word has it in it: "footprint" has an "otp" too. */
const SIGNS = ['input[type="password" i]', 'input[autocomplete*="one-time-code" i]', ...["name", "id"].flatMap((by) => [`input[${by}^="otp" i]`, `input[${by}$="otp" i]`, `input[${by}*="passcode" i]`])].join(", ");
/** With one of these it may go on though no password is asked for any more: a code that comes to a phone. */
const CODES = [
  ...["otp", "passcode", "verif", "2fa", "mfa"].flatMap((name) => [`input[name*="${name}" i]`, `input[id*="${name}" i]`]), ...["code", "pin"].flatMap((name) => [`input[name="${name}" i]`, `input[id="${name}" i]`]),
  ...["verification", "인증번호", "認証コード", "验证码", "驗證碼"].flatMap((word) => [`input[placeholder*="${word}" i]`, `input[aria-label*="${word}" i]`]),
].join(", ");

/** `asks`: somebody signs in there. `may`: that may go on. Undefined while the page cannot say so, as it is on its way or has a dialog open. */
export async function signInOn(page: PageWindow): Promise<"asks" | "may" | "none" | undefined> {
  if (page.way().loading) return undefined;
  try {
    const asks = await hasThere(page, { selector: SIGNS });
    if (asks !== false) return asks && "asks";
    const may = await hasThere(page, { selector: CODES });
    return may === undefined ? undefined : may ? "may" : "none";
  } catch { return undefined; }
}

/** So often it is looked whether somebody who was asked to sign in on a page has done so. */
const SIGNS_MS = 1_000;
/**
 * Where the page that was handed over asked for a password or a code, and does no more once they have done something there and left it alone, they
 * are signed in, and that is `over`. What it shows until then tells nothing yet: a code may be asked for a moment after the password is gone, and
 * take them a while to get. `waits`: the page does so still, for their word or for that.
 */
export async function signsIn(control: Control, { now, watches, waits, over }: { now: () => number; watches: Watches; waits: () => boolean; over: () => void }): Promise<void> {
  const { panelId, deeds } = control;
  let asked = false, looked = -1, /** Since when it asks for nothing of that. */ since = Infinity;
  const isOver = (): boolean => asked && now() >= Math.max(control.leftAt, since + PERSON_LOOK_MS);
  for (; waits(); await watches.until(panelId, () => !waits(), SIGNS_MS)) {
    const { seq } = watches.of(panelId);
    // it may wait for a whole night: what shows nothing new is as it was, and what they have not begun yet is not over
    if ((seq === looked && !isOver()) || (asked && control.deeds === deeds)) continue;
    const is = await signInOn(control.page!.front());
    looked = is === undefined ? -1 : seq;
    asked ||= is === "asks";
    since = is === "none" ? Math.min(since, now()) : Infinity;
    if (isOver() && waits()) return over();
  }
}
