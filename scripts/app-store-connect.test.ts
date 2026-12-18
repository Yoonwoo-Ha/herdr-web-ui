import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_BUNDLE_ID, NOTIFICATIONS_BUNDLE_ID, isEditable, isLive, marketingVersion, nextBuildNumber, pickProfile, type Profile, type VersionState } from "./app-store-connect.ts";
import { exportOptions, manualSigning } from "./ios-manual-signing.ts";
import { root } from "./shell-workflow-rules.ts";
import { type GitHubRelease, newestRelease, nextPatch, requireNewestRelease } from "./store-api.ts";

const profile = (overrides: Partial<Profile>): Profile => ({ name: "Ovis", uuid: "u", content: "", expires: "2027-01-01T00:00:00.000+00:00", bundleId: APP_BUNDLE_ID, serials: ["5A1B"], ...overrides });

describe("app-store-connect.ts", () => {
  test("picks the newest App Store profile of the bundle that holds the certificate, whatever the serial's leading zeros or case", () => {
    const profiles = [
      profile({ name: "old", expires: "2026-12-31T00:00:00.000+00:00" }),
      profile({ name: "new", expires: "2027-06-01T00:00:00.000+00:00" }),
      profile({ name: "other certificate", expires: "2028-01-01T00:00:00.000+00:00", serials: ["99"] }),
      profile({ name: "extension", bundleId: NOTIFICATIONS_BUNDLE_ID }),
    ];
    expect(pickProfile(profiles, APP_BUNDLE_ID, "005a1b").name).toBe("new");
    expect(pickProfile(profiles, NOTIFICATIONS_BUNDLE_ID, "5A1B").name).toBe("extension");
    expect(() => pickProfile(profiles, NOTIFICATIONS_BUNDLE_ID, "77")).toThrow("No active IOS_APP_STORE profile for sh.ovis.app.notifications");
  });

  test("numbers the build one above the highest numeric build uploaded", () => {
    expect(nextBuildNumber(["9", "17", "16", "1.0"])).toBe(18);
    expect(nextBuildNumber([])).toBe(1);
  });

  test("tells a live version, and the versions that can still take a build", () => {
    expect([{ appStoreState: "READY_FOR_SALE" }, { appVersionState: "READY_FOR_DISTRIBUTION" }, { appVersionState: "PREPARE_FOR_SUBMISSION" }].map((state) => isLive({ id: "1", versionString: "1.0.8", ...state }))).toEqual([true, true, false]);
    expect(["PREPARE_FOR_SUBMISSION", "REJECTED", "READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_DISTRIBUTION"].map((appVersionState) => isEditable({ id: "1", versionString: "1.0.8", appVersionState }))).toEqual([true, true, true, false, false, false]);
  });

  const state = (versionString: string, appVersionState: string, id = versionString): VersionState => ({ id, versionString, appVersionState });
  const LIVE = state("1.0.8", "READY_FOR_DISTRIBUTION");
  const OLD = [state("1.0.7", "REPLACED_WITH_NEW_VERSION"), state("1.0", "REPLACED_WITH_NEW_VERSION")];

  test("raises the project's version past every version of its X.Y that can no longer take a build", () => {
    expect(marketingVersion("", "1.0.8", [LIVE, ...OLD])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.12", [LIVE, ...OLD])).toBe("1.0.12");
    expect(marketingVersion("", "1.0.8", [])).toBe("1.0.8");
    // a version still being prepared takes the build; one in review or waiting for release does not
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "REJECTED")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "WAITING_FOR_REVIEW")])).toBe("1.0.10");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PENDING_DEVELOPER_RELEASE")])).toBe("1.0.10");
    // another X.Y moves nothing, and a live version above it stops the run
    expect(marketingVersion("", "1.1.0", [LIVE])).toBe("1.1.0");
    expect(() => marketingVersion("", "1.0.8", [state("1.1.0", "READY_FOR_DISTRIBUTION")])).toThrow("Version 1.0.8 (the project's 1.0.8, raised) is not above 1.1.0, the version on the App Store");
  });

  test("takes a version input only above the live version", () => {
    expect(marketingVersion("1.0.10", "1.0.8", [LIVE, ...OLD])).toBe("1.0.10");
    expect(marketingVersion("1.0.9", "1.0.8", [LIVE, state("1.0.9", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.9");
    expect(() => marketingVersion("1.0.8", "1.0.8", [LIVE])).toThrow("Version 1.0.8 is not above 1.0.8, the version on the App Store: pass a higher version input, or none");
    expect(() => marketingVersion("1.0.7", "1.0.8", [LIVE, ...OLD])).toThrow("is not above 1.0.8");
    expect(marketingVersion("1.0.7", "1.0.8", [state("1.0.7", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.7");
  });
});

describe("store-api.ts", () => {
  test("raises a version's patch past the highest patch of its X.Y, never into a gap", () => {
    expect(nextPatch("1.0.13", [])).toBe("1.0.13");
    expect(nextPatch("1.0.13", ["1.0.13", "1.0.14", "1.0.16"])).toBe("1.0.17");
    expect(nextPatch("1.0.20", ["1.0.13", "1.0.16"])).toBe("1.0.20");
    expect(nextPatch("1.0.13", ["1.1.0", "2.0.4", "0.9.30"])).toBe("1.0.13");
    expect(nextPatch("1.0.13", ["1.0", "1.0.12"])).toBe("1.0.13");
    expect(nextPatch("1.0", ["1.0.3"])).toBe("1.0.4");
    expect(() => nextPatch("1.0.x", [])).toThrow("is not an X.Y.Z version");
  });

  test("ships a tag only while it is the newest published release, asked again by the job that changes the store", async () => {
    const release = (tag_name: string, more: Partial<GitHubRelease> = {}): GitHubRelease => ({ tag_name, draft: false, prerelease: false, published_at: "2026-12-18T10:00:00Z", ...more });
    const list = [release("remote-v62"), release("v0.6.0", { draft: true }), release("v0.5.20", { prerelease: true }), release("v0.5.19"), release("v0.5.9"), release("v0.5.18")];
    expect(newestRelease(list)?.tag_name).toBe("v0.5.19");
    expect(newestRelease([])).toBeUndefined();

    const [fetch, repository, token] = [globalThis.fetch, process.env["GITHUB_REPOSITORY"], process.env["GH_TOKEN"]];
    const asked: { url: string; auth: string | null }[] = [];
    // a first page full of other releases (remote-v*, prereleases) hides no tag: every page is read
    const pages = [Array.from({ length: 100 }, (_, at) => release(`remote-v${200 - at}`)), list];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      return new Response(JSON.stringify(pages[Number(new URL(url).searchParams.get("page")) - 1] ?? []));
    }) as typeof globalThis.fetch;
    process.env["GITHUB_REPOSITORY"] = "ovis-sh/ovis";
    process.env["GH_TOKEN"] = "job-token";
    try {
      expect((await requireNewestRelease("v0.5.19")).tag_name).toBe("v0.5.19");
      // a failed job of v0.5.18 re-run after v0.5.19 came out
      await expect(requireNewestRelease("v0.5.18")).rejects.toThrow("v0.5.18 is not the newest release (v0.5.19): its store build would replace that one's");
      expect(asked.slice(0, 2)).toEqual([1, 2].map((page) => ({ url: `https://api.github.com/repos/ovis-sh/ovis/releases?per_page=100&page=${page}`, auth: "Bearer job-token" })));
    } finally {
      globalThis.fetch = fetch;
      for (const [name, value] of [["GITHUB_REPOSITORY", repository], ["GH_TOKEN", token]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

});

describe("ios-manual-signing.ts", () => {
  const signing = { teamId: "5987KT43TJ", profiles: { [APP_BUNDLE_ID]: "Ovis App Store", [NOTIFICATIONS_BUNDLE_ID]: "Ovis \"Push\" Store" } };
  const project = readFileSync(join(root, "apps/mobile/ios/App/App.xcodeproj/project.pbxproj"), "utf8");

  test("signs by hand only the Release configurations of App and OvisNotifications in the real project", () => {
    const { pbxproj, configs } = manualSigning(project, signing);
    expect(configs).toEqual({ [APP_BUNDLE_ID]: "504EC3181FED79650016851F", [NOTIFICATIONS_BUNDLE_ID]: "A67F098E31CE4D459B240019" });
    expect(pbxproj.match(/CODE_SIGN_STYLE = Manual;/g)).toHaveLength(2);
    expect(pbxproj.match(/CODE_SIGN_STYLE = Automatic;/g)).toHaveLength(2);
    expect(pbxproj).toContain('\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "Ovis \\"Push\\" Store";\n');
    expect(pbxproj).toContain('\t\t\t\tCODE_SIGN_IDENTITY = "Apple Distribution";\n\t\t\t\tDEVELOPMENT_TEAM = 5987KT43TJ;\n');
    expect(manualSigning(pbxproj, signing).pbxproj).toBe(pbxproj);
  });

  test("writes a profile name as it is, whatever replacement patterns it holds", () => {
    const { pbxproj } = manualSigning(project, { teamId: "5987KT43TJ", profiles: { [APP_BUNDLE_ID]: "Ovis $& Store $1", [NOTIFICATIONS_BUNDLE_ID]: "Push $$ $'" } });
    expect(pbxproj).toContain("\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = \"Ovis $& Store $1\";\n");
    expect(pbxproj).toContain("\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = \"Push $$ $'\";\n");
    expect(pbxproj.length - project.length).toBeLessThan(1000);
  });

  test("refuses a project without exactly one Release configuration for a bundle", () => {
    expect(() => manualSigning(project, { teamId: "5987KT43TJ", profiles: { "sh.ovis.other": "x" } })).toThrow("Expected one Release build configuration for sh.ovis.other, found 0");
  });

  test("exports for an App Store Connect upload, signed by hand with each bundle's profile", () => {
    const plist = exportOptions(signing);
    const unescape = (value: string): string => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const [before, profiles, after] = plist.split(/<key>provisioningProfiles<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
    const entries = (xml: string) => Object.fromEntries([...xml.matchAll(/<key>([^<]*)<\/key>\s*(?:<string>([^<]*)<\/string>|<(true|false)\/>)/g)].map((match) => [unescape(match[1]!), match[3] ? match[3] === "true" : unescape(match[2]!)]));
    expect(entries(`${before}${after}`)).toEqual({
      destination: "upload",
      manageAppVersionAndBuildNumber: false,
      method: "app-store-connect",
      signingCertificate: "Apple Distribution",
      signingStyle: "manual",
      teamID: "5987KT43TJ",
    });
    expect(entries(profiles!)).toEqual(signing.profiles);
  });
});

