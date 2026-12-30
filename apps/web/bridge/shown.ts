import type { Reached } from "../client/way.ts";
import { LISTED, SHOWN } from "./lib/nextKept.ts";

/** An answer that no PC gave. `Response.json` is missing on iOS 16. */
export const says = (status: 401 | 409 | 503, code: string): Response => new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { "content-type": "application/json" } });

export function until<T>(come: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return come;
  return new Promise((resolve, reject) => {
    const over = (): void => { reject(signal.reason as Error); };
    if (signal.aborted) { over(); return; }
    signal.addEventListener("abort", over, { once: true });
    come.then(resolve, reject).finally(() => { signal.removeEventListener("abort", over); });
  });
}

export const looks = ({ method = "GET" }: RequestInit): boolean => method === "GET" || method === "HEAD";

export function kept<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}
export const fields = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
export function remember(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* it is read again at the next start */ }
}

/** The address of something of a PC that this device reaches by itself, by its server id. What a PC calls another one it passes on to never looks like that. */
export const ITSELF = /^\/pc\/([0-9a-f]{32})(\/.*)$/;

interface Named { readonly server_id: string; readonly name: string | null }

/** Which PCs the new client shows, each under the address `/pc/<server id>`. `page` is the one the page belongs to, and leads; null where that one has served the page, and stands at no address. */
export class Shown<Page extends string | null = string> {
  readonly #changed = new Set<() => void>();
  readonly #causes = new Map<string, Pick<Reached, "cause" | "relayed" | "update">>();
  readonly #again = new Map<string, Required<Pick<Reached, "again" | "renew">>>();
  #named: readonly Named[];
  #list: readonly Reached[];
  /** Tries the PC with this server id at once, for somebody who does not want to wait. */
  again: (serverId: string) => void = () => {};
  /** Has the Ovis of that PC updated, for somebody who pressed. */
  renew: (serverId: string) => Promise<boolean> = async () => false;

  constructor(readonly page: Page) {
    // every page of these screens begins here, also where nobody is signed in any more: the list alone stays (pcs.ts)
    const { signInAgain, ...listed } = fields(kept(LISTED));
    if (signInAgain !== undefined) remember(LISTED, listed);
    const before = kept<unknown>(SHOWN);
    this.#named = Array.isArray(before) ? before.filter((pc): pc is Named => typeof (pc as Named | null)?.server_id === "string") : [];
    this.#list = this.#of(this.#named);
  }

  readonly list = (): readonly Reached[] => this.#list;
  readonly follow = (changed: () => void): void => { this.#changed.add(changed); };

  set(pcs: readonly Named[]): void {
    this.#named = pcs;
    if (this.#tell()) remember(SHOWN, pcs);
  }

  /** Why one is not reached now; undefined once it is, or where nobody knows. And whether what it sends goes through a relay then, and how its update stands. */
  because(serverId: string, cause: Reached["cause"], relayed = false, update?: Reached["update"]): void {
    this.#causes.set(serverId, { ...cause && { cause }, ...relayed && { relayed }, ...update && { update } });
    this.#tell();
  }

  #tell(): boolean {
    const list = this.#of(this.#named);
    if (JSON.stringify(list) === JSON.stringify(this.#list)) return false;
    this.#list = list;
    for (const changed of this.#changed) changed();
    return true;
  }

  #helps(serverId: string): Pick<Reached, "cause" | "again" | "relayed" | "update" | "renew"> {
    const again = this.#again.get(serverId) ?? { again: () => { this.again(serverId); }, renew: () => this.renew(serverId) };
    this.#again.set(serverId, again);
    return { ...this.#causes.get(serverId), ...again };
  }

  #of(pcs: readonly Named[]): readonly Reached[] {
    const page: string | null = this.page, own = pcs.find(({ server_id }) => server_id === page);
    return [
      page === null ? { address: "", id: null, name: "" } : { address: `/pc/${page}`, id: null, name: own?.name ?? "", server: page, ...this.#helps(page) },
      // `shell-pc-…` is what today's Ovis keeps of another PC under (apps/web/bridge/lib/relay/otherPc.ts)
      ...pcs.filter((pc) => pc !== own).map(({ server_id, name }) => ({ address: `/pc/${server_id}`, id: `shell-pc-${server_id}`, name: name ?? "", server: server_id, ...this.#helps(server_id) })),
    ];
  }
}
