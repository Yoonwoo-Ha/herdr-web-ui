/** What a PC says of the subscriptions that its programs are signed in to, and of the hub that lends it more, as far as the settings read it (packages/protocol/usage.ts and protocol.ts; a test at the host holds both together). */
export interface UsageAccount {
  readonly id: string; readonly key: string; readonly account: string | null; readonly plan: string | null; readonly problem: string | null;
  /** Another program of the PC read it, and `signed_in` is whether this PC is signed in to it as well. */
  readonly recorded?: { readonly signed_in: boolean };
  /** Where `key` names only a place on the PC: another one once another account is signed in there. */
  readonly whose?: string;
}
/** GET /api/usage. `removed`: taken off the list in Ovis, while the PC stays signed in to them. */
export interface UsageReport { readonly providers: readonly UsageAccount[]; readonly removed?: readonly UsageAccount[] }
/** GET /api/cliproxy: its key stays on the PC, and whether there is one is all that is told. */
export interface Hub { readonly configured: boolean; readonly url: string; readonly ok: boolean; readonly problem: string | null }

/** Signed in to in the hub, and not on this PC. */
export const isOfHub = ({ id, key }: Pick<UsageAccount, "id" | "key">): boolean => key.startsWith(`${id}:cliproxy:`);
/** Whose accounts each get a place of their own on the PC, so that there may be several. */
export const SEVERAL = ["claude", "codex"] as const;
/** What a new account may be called, as its place on the PC gets that name: the pattern of a field, which no browser reads with a bare `-` in it. */
export const ACCOUNT_NAME = "[a-z0-9\\-]{1,32}";
