/** A small thing this device remembers, by its name, or with `sessionStorage` this window alone, also when it is loaded again. A browser that lets a page store nothing has none, and that breaks nothing. */
export function recall(key: string, by: "localStorage" | "sessionStorage" = "localStorage"): string | null {
  try { return globalThis[by].getItem(key); } catch { return null; }
}
/** null forgets it. */
export function remember(key: string, value: string | null): void {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* until the page is closed */ }
}

/**
 * What the old client keeps things of a pane by. `chat` names the pane as its draft does: the address of its PC, `|`, its
 * id. A PC with a name of its own keeps them under that, though the old client calls it `local` on the PC's own page:
 * every such page is of one origin, and what is said to an agent of one PC must not go to that of another.
 */
export function oldPane(chat: string): string {
  const [, address, pane] = /^([^|]*)\|(.*)$/s.exec(chat)!;
  return address ? `remote:${encodeURIComponent(oldName(address))}:${encodeURIComponent(pane!)}` : pane!;
}

/** The PC let this device in no more, and has not since. */
export const OUT = "ovis:next-out";

/** The last screen beside the list, on this device: what a phone shows behind its list. */
export const LAST = "ovis:next-last";

/** What the old client calls the PC at `address`, on the page of any other: one of the account by a longer name than its id. */
export function oldName(address: string): string {
  const id = decodeURIComponent(/^(?:\/pc\/([^/]+))+/.exec(address)?.[1] ?? "local");
  return /^[\da-f]{32}$/.test(id) ? `shell-pc-${id}` : id;
}

/** The old client writes down here that it sends a draft, and takes that back once it knows what became of it. Where it was closed over that, it is worth nothing after this time. */
export const SENDING = "ovis:composer-sending:", LEASE_MS = 120_000;
/** When it began to send this one, if that is still on its way. */
export function leased(draft: string): number | null {
  try { const { at } = JSON.parse(recall(SENDING + draft) ?? "{}"); return Date.now() - at < LEASE_MS ? at : null; } catch { return null; }
}
/** The messages of a pane that it could not send, or does not know to have arrived, as it has written them down under `name`. */
export function unsentIn(name: "pending" | "queue", raw: string | null): { id?: unknown; text?: unknown; agent_only?: unknown }[] {
  let kept: { messages?: unknown; dismissed?: unknown } | null = null;
  try { kept = JSON.parse(raw ?? "null"); } catch { /* as below */ }
  // from before that had a form it is the message itself
  if (!Array.isArray(kept?.messages)) return name === "queue" && raw ? [{ text: raw }] : [];
  const { messages, dismissed } = kept;
  return messages.map(Object).filter(({ id }) => !Array.isArray(dismissed) || !dismissed.includes(id));
}
/** It sends this one, or has sent it and was not told that it arrived: only the old client may send that again, by the number it has kept for it. */
export const isTaken = (draft: string): boolean => recall(`ovis:composer-command:${draft}`) !== null || leased(draft) !== null;

/** How many messages of this pane the old client could not send, or does not know to have arrived. */
export const leftIn = (chat: string): number => (["pending", "queue"] as const).flatMap((name) => unsentIn(name, recall(`ovis:${name}:${oldPane(chat)}`))).length + (isTaken(`ovis:composer-draft:${oldPane(chat)}`) && recall(`ovis:composer-draft:${oldPane(chat)}`) ? 1 : 0);
