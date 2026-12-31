import { readFileSync } from "node:fs";
import { releaseSummaries, SUMMARIES_FILE } from "../apps/host/services/updates/release-notes.ts";
import { HIGHLIGHT_LIMIT, HIGHLIGHTS_PER_GROUP, SUMMARY_GROUPS, SUMMARY_LANGUAGES, type SummaryGroup } from "../packages/protocol/update.ts";
import { FRAGMENTS_DIR, fragmentFiles } from "./changelog-fold.ts";

const GROUP_HEADINGS: Record<SummaryGroup, string> = { new: "New features", improved: "Improvements", fixed: "Bug fixes" };
// GitHub rejects a longer release body with HTTP 422 (github.com/cli/cli/issues/7705).
const RELEASE_BODY_LIMIT = 125_000;
/** Google Play takes no more of each language; the App Store takes 4,000. */
export const STORE_NOTES_LIMIT = 500;
/** Neither store lets a text name the phones of the other. */
const PHONES = /android|iphone|ipad|\bios\b|안드로이드|아이폰|아이패드/i;

/**
 * `fragments` are the files left in changelog.d/: a fragment merged after the release PR folded
 * them would ship without a line in these notes, so the release refuses until it is placed.
 */
export function releaseNotes(version: string, packageVersion: string, manifest: string, changelog: string, summaries: string, fragments: string[] = []): string {
  if (version !== version.trim() || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error("Expected version X.Y.Z without v");
  if (fragments.length > 0) {
    throw new Error(`${FRAGMENTS_DIR}/ still holds ${fragments.join(", ")}, which this release's notes would leave out. In a PR, move their entries `
      + `under "## [${version}]" in CHANGELOG.md (bun scripts/changelog-fold.ts only makes a new version), add each PR link, and delete the files`);
  }
  if (packageVersion !== version) throw new Error("package.json version does not match");
  if (!manifest.split(/\r?\n/).some((line) => line === `version = "${version}"`)) throw new Error("herdr-plugin.toml version does not match");
  const sections = changelog.split(/^## /m).slice(1);
  const matching = sections.filter((section) => section.startsWith(`[${version}]`) && /^(?:\s|$)/.test(section.slice(version.length + 2)));
  if (matching.length !== 1) throw new Error("CHANGELOG.md must contain exactly one heading for this version");
  const notes = matching[0]!.split("\n").slice(1).filter((line) => !/^\[[^\]]+\]: /.test(line)).join("\n").trim();
  if (!notes) throw new Error("Release notes are empty");
  const summary = releaseSummaries(summaries).get(version);
  const untold = SUMMARY_LANGUAGES.filter((language) => !summary?.[language]);
  if (untold.length > 0) throw new Error(`${SUMMARIES_FILE} must tell this version in: ${untold.join(", ")}`);
  // the app, GitHub and the stores all show what is left of a longer one
  const written = (JSON.parse(summaries) as Record<string, Record<string, Partial<Record<SummaryGroup, string[]>>>>)[version]!;
  const cut = SUMMARY_LANGUAGES.flatMap((language) => SUMMARY_GROUPS.filter((group) => written[language]![group]?.some((line, at) => line.trim() !== summary![language]![group]?.[at])).map((group) => `${language}.${group}`));
  if (cut.length > 0) throw new Error(`${SUMMARIES_FILE} would be cut in ${cut.join(", ")}: at most ${HIGHLIGHTS_PER_GROUP} lines of ${HIGHLIGHT_LIMIT} characters, none of them empty`);
  const lines = SUMMARY_LANGUAGES.flatMap((language) => SUMMARY_GROUPS.flatMap((group) => summary![language]![group] ?? []));
  if (lines.some((line) => /[\r\n]/.test(line))) throw new Error(`${SUMMARIES_FILE} lines must each be one line`);
  const english = summary!.en!;
  const lists = SUMMARY_GROUPS.flatMap((group) => {
    const written = english[group];
    // plain text, as the app shows it: no `<` may open a tag or a comment that hides the fold
    return written ? [`### ${GROUP_HEADINGS[group]}\n\n${written.map((line) => `- ${line.replaceAll("<", "&lt;")}`).join("\n")}`] : [];
  });
  // the blank lines inside <details> are what make GitHub render the markdown there
  const body = [...lists, `<details><summary>Full changelog</summary>\n\n${notes}\n\n</details>`].join("\n\n");
  // The CLI adds one newline when it writes the notes file. The summary already has a limit per group and per line.
  if (Array.from(body).length < RELEASE_BODY_LIMIT) return body;
  return [...lists, `[Full changelog for Ovis ${version}](https://github.com/ovis-sh/ovis/blob/v${version}/CHANGELOG.md)`].join("\n\n");
}

/**
 * What the App Store and Google Play say is new in the phone apps: the first lines of the release's summary that there is room for.
 * App Review wants more than "bug fixes" where more than that changed.
 */
export function storeNotes(version: string, summaries: string): { en: string; ko: string } {
  const summary = releaseSummaries(summaries).get(version);
  const told = (language: "en" | "ko"): string => {
    let notes = "";
    for (const line of SUMMARY_GROUPS.flatMap((group) => summary?.[language]?.[group] ?? []).filter((one) => !PHONES.test(one))) {
      const more = `${notes && `${notes}\n`}• ${line}`;
      if (more.length > STORE_NOTES_LIMIT) break;
      notes = more;
    }
    if (!notes) throw new Error(`${SUMMARIES_FILE} has no line of ${version} in ${language} that the stores could show`);
    return notes;
  };
  return { en: told("en"), ko: told("ko") };
}

if (import.meta.main && process.argv[3] === "--stores") {
  console.log(`store_notes=${JSON.stringify(storeNotes(process.argv[2] ?? "", readFileSync(SUMMARIES_FILE, "utf8")))}`);
} else if (import.meta.main) {
  console.log(releaseNotes(process.argv[2] ?? "", JSON.parse(readFileSync("package.json", "utf8")).version,
    readFileSync("herdr-plugin.toml", "utf8"), readFileSync("CHANGELOG.md", "utf8"), readFileSync(SUMMARIES_FILE, "utf8"), fragmentFiles(FRAGMENTS_DIR)));
}
