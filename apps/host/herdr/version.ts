/** The herdr plugin and SSH setup require the same release. A running daemon can be older than the CLI. */
export const MIN_HERDR_VERSION = "0.9.3";

/** Only a version from the CLI's own line can appear in a check report. */
export function herdrCliVersion(output: string): string | undefined {
  return /^herdr[ \t]+(v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)\s*$/im.exec(output)?.[1];
}

export function supportedHerdrVersion(version: unknown): boolean {
  // Compare the three numeric components, as both installers do for builds with a suffix.
  const release = typeof version === "string" && /^v?(\d+\.\d+\.\d+)(?:[-+]\S+)?$/.exec(version.trim())?.[1];
  return !!release && Bun.semver.satisfies(release, `>=${MIN_HERDR_VERSION}`);
}
