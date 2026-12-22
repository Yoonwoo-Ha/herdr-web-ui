/** Both the hc executable and the core it reaches must support this release. They can differ after an update. */
export const MIN_HC_VERSION = "0.1.23";
const minimum = MIN_HC_VERSION.split(".").map(Number);

/** A command named hc may be unrelated. Only the first line of a successful --version identifies the executable. */
export function hcCliVersion(output: string): string | null {
  return /^hc (\d+\.\d+\.\d+[0-9A-Za-z.+-]*)(?:\s|$)/.exec(output)?.[1] ?? null;
}

/** Compare numeric releases. A prerelease of the minimum is too early, build metadata has no effect. */
export function supportedHcVersion(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const parts = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!parts) return false;
  for (const [index, want] of minimum.entries()) {
    const have = Number(parts[index + 1]);
    if (have !== want) return have > want;
  }
  return parts[4] === undefined;
}

/** A version refusal leaves the running core and its terminals alone. */
export const HC_UPDATE_REQUIRED = `Ovis needs herdr-core ${MIN_HC_VERSION} or newer. Update herdr-core and restart it when it is safe to interrupt its terminals.`;

/** What an update says before it installs a version this PC's herdr-core is too old for. `herdr-core update` keeps the terminals running. */
export const hcUpdateFirst = (minimum: string): string => `Ovis needs herdr-core ${minimum} or newer. Run \`herdr-core update\` on the PC, then press Update and restart.`;
export const HC_UPDATE_FIRST = hcUpdateFirst(MIN_HC_VERSION);

/** The herdr-core version an update's error asks for (either sentence above, of any Ovis version), or null for any other error. */
export function readHcRefusal(error: string): string | null {
  return /Ovis needs herdr-core (\d+\.\d+\.\d+) or newer\./.exec(error)?.[1] ?? null;
}
