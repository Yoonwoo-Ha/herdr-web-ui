/** The PCs as the new page showed them last (next/shown.ts), and as the account named them last (next/pcs.ts). It stands with them before it has read who is signed in, */
export const SHOWN = "ovis:next-pcs", LISTED = "ovis:next-account-pcs";
/** so those of an account that somebody signs out of are forgotten at once. */
export const forgetShown = (): void => { try { for (const key of [SHOWN, LISTED]) localStorage.removeItem(key); } catch { /* nothing was kept */ } };
