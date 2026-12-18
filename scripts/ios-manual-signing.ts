/**
 * Manual distribution signing for ios-testflight.yml's archive, in the CI checkout only: the committed project keeps
 * automatic signing for Xcode on a Mac. Sets the Release configuration of the target that builds each bundle ID to sign
 * with the Apple Distribution certificate and that bundle's App Store profile, and writes the ExportOptions.plist that
 * uploads the archive with the same profiles.
 *   TEAM_ID=... APP_PROFILE=... NOTIFICATIONS_PROFILE=... bun scripts/ios-manual-signing.ts <project.pbxproj> <ExportOptions.plist>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { APP_BUNDLE_ID, NOTIFICATIONS_BUNDLE_ID } from "./app-store-connect.ts";

export const SIGNING_IDENTITY = "Apple Distribution";

export interface Signing {
  teamId: string;
  /** Profile name by bundle ID. */
  profiles: Record<string, string>;
}

const quoted = (value: string): string => (/^[A-Za-z0-9_./]+$/.test(value) ? value : `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
const SIGNING_KEYS = /^\t\t\t\t"?(?:CODE_SIGN_STYLE|CODE_SIGN_IDENTITY(?:\[[^\]]*\])?|DEVELOPMENT_TEAM|PROVISIONING_PROFILE_SPECIFIER(?:\[[^\]]*\])?|PROVISIONING_PROFILE)"? = .*;\n/gm;
const RELEASE_CONFIG = /^\t\t([0-9A-F]{24}) \/\* Release \*\/ = \{\n\t\t\tisa = XCBuildConfiguration;\n[\s\S]*?\n\t\t\};$/gm;

export function manualSigning(pbxproj: string, signing: Signing): { pbxproj: string; configs: Record<string, string> } {
  let text = pbxproj;
  const configs: Record<string, string> = {};
  for (const [bundleId, profile] of Object.entries(signing.profiles)) {
    const blocks = [...text.matchAll(RELEASE_CONFIG)].filter((match) => match[0].includes(`\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${bundleId};\n`));
    if (blocks.length !== 1) throw new Error(`Expected one Release build configuration for ${bundleId}, found ${blocks.length}`);
    const [block, id] = [blocks[0]![0], blocks[0]![1]!];
    const settings = [
      "CODE_SIGN_STYLE = Manual;",
      `CODE_SIGN_IDENTITY = ${quoted(SIGNING_IDENTITY)};`,
      `DEVELOPMENT_TEAM = ${quoted(signing.teamId)};`,
      `PROVISIONING_PROFILE_SPECIFIER = ${quoted(profile)};`,
    ].map((line) => `\t\t\t\t${line}\n`).join("");
    // callbacks insert the text as it is: a string replacement would read "$&" or "$1" in a profile name as a pattern
    const signed = block.replace(SIGNING_KEYS, "").replace("\t\t\tbuildSettings = {\n", (start) => `${start}${settings}`);
    if (signed === block.replace(SIGNING_KEYS, "")) throw new Error(`The Release configuration ${id} of ${bundleId} has no buildSettings`);
    text = text.replace(block, () => signed);
    configs[bundleId] = id;
  }
  return { pbxproj: text, configs };
}

const xml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function exportOptions(signing: Signing): string {
  const profiles = Object.entries(signing.profiles).map(([bundleId, name]) => `    <key>${xml(bundleId)}</key>\n    <string>${xml(name)}</string>\n`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>destination</key>
  <string>upload</string>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
  <key>method</key>
  <string>app-store-connect</string>
  <key>provisioningProfiles</key>
  <dict>
${profiles}  </dict>
  <key>signingCertificate</key>
  <string>${SIGNING_IDENTITY}</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>teamID</key>
  <string>${xml(signing.teamId)}</string>
</dict>
</plist>
`;
}

if (import.meta.main) {
  const [pbxprojPath, plistPath] = process.argv.slice(2);
  const env = (name: string): string => process.env[name] || (() => { throw new Error(`${name} is not set`); })();
  if (!pbxprojPath || !plistPath) throw new Error("Usage: bun scripts/ios-manual-signing.ts <project.pbxproj> <ExportOptions.plist>");
  const signing: Signing = { teamId: env("TEAM_ID"), profiles: { [APP_BUNDLE_ID]: env("APP_PROFILE"), [NOTIFICATIONS_BUNDLE_ID]: env("NOTIFICATIONS_PROFILE") } };
  const { pbxproj, configs } = manualSigning(readFileSync(pbxprojPath, "utf8"), signing);
  writeFileSync(pbxprojPath, pbxproj);
  writeFileSync(plistPath, exportOptions(signing));
  console.log(`Manual signing set in the Release configurations ${Object.entries(configs).map(([bundleId, id]) => `${id} (${bundleId})`).join(" and ")}`);
}
