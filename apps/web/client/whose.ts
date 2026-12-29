import { TEXTS_MOVED } from "../../../packages/wire/texts.ts";
import { leftIn, recall } from "./remember.ts";
import { account } from "./way.ts";

/** Texts that left their panes, by a key each. */
export const UNSENT = "ovis:unsent:";

/** Goes along with such a text where people sign in to an account here: it is offered to that one again and to no other, as the PCs of another account and what is written for them are not shown either. */
export const written = (): { account?: string } => { const now = account?.(); return now === undefined ? {} : { account: now ?? "" }; };

/** So long that may take, before whoever waits for it tries again later. */
const KNOWN_MS = 5_000;
/** Once it is known who is in: a text that is written down before could not say whose it is, and would be offered to the next one too. */
export async function known(): Promise<void> {
  if (!account || account() !== undefined) return;
  await new Promise<void>((done, fail) => {
    const end = (): void => { clearTimeout(timer); for (const type of ["storage", TEXTS_MOVED]) window.removeEventListener(type, look); };
    const look = (): void => { if (account!() !== undefined) { end(); done(); } };
    const timer = setTimeout(() => { end(); fail(new Error("It is not known yet who is signed in here")); }, KNOWN_MS);
    for (const type of ["storage", TEXTS_MOVED]) window.addEventListener(type, look);
  });
}

/** Whether it is of who is in now. One that does not say whose it is, as all of the earlier client, goes by its PC, which `isListed`. On the page of a PC nobody has an account, and all is of whoever is let in. */
export function isMine({ machine_id, account: by }: Record<string, unknown>, isListed: (machine: string) => boolean): boolean {
  if (!account) return true;
  const now = account();
  return now !== undefined && (typeof by === "string" ? by === (now ?? "") : typeof machine_id === "string" && isListed(machine_id));
}

/** Whether there is something to find again from this pane. */
export function hasUnsent(chat: string, isListed: (machine: string) => boolean): boolean {
  try { return leftIn(chat) > 0 || Object.keys(localStorage).some((key) => key.startsWith(UNSENT) && isMine(Object(JSON.parse(recall(key) ?? "null")), isListed)); } catch { return false; }
}
