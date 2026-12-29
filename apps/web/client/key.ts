/** What lets a device in: the code that the PC shows, or its access token. */
export type Key = { readonly code: string } | { readonly token: string };

/** The one that the address brought, as that of a QR code (`?pair=`) or of a bookmark (`#auth=`). It is taken off at once, and stays out of the history and of what is shared. */
export function takeKey(): Key | null {
  const url = new URL(location.href), code = url.searchParams.get("pair"), hidden = /^#auth=(.+)$/.exec(url.hash)?.[1];
  if (code === null && hidden === undefined) return null;
  url.searchParams.delete("pair");
  if (hidden !== undefined) url.hash = "";
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (code !== null) return { code: digitsOf(code) };
  try { return { token: decodeURIComponent(hidden!) }; } catch { return null; }
}

export const digitsOf = (text: string): string => text.replace(/\D/g, "").slice(0, 6);
