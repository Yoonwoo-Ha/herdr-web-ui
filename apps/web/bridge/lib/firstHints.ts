/** This browser's storage, or null where it is blocked: reading `window.localStorage` itself throws there (Safari with cookies blocked, a sandboxed frame). */
export function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}
