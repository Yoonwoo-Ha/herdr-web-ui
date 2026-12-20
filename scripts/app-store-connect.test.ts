import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_BUNDLE_ID, NOTIFICATIONS_BUNDLE_ID, checkNotes, isEditable, isLive, marketingVersion, nextBuildNumber, otherItems, pickProfile, planSubmission, type Profile, reviewedBuild, shippedSince, submit, type Submission, type VersionState, versionRecord, WHATS_NEW_MAX, whatsNew } from "./app-store-connect.ts";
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
    // a version still being prepared takes the build; one waiting for release does not
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "REJECTED")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PENDING_DEVELOPER_RELEASE")], true)).toBe("1.0.10");
    // one in review takes it only for App Review, whose newer submission replaces that review; TestFlight goes past it
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "WAITING_FOR_REVIEW")], true)).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "IN_REVIEW")], true)).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "WAITING_FOR_REVIEW")])).toBe("1.0.10");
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

  test("ships into the version's own record while it takes a build or is in review, never into another version's", () => {
    const draft = state("1.0.9", "PREPARE_FOR_SUBMISSION", "draft");
    const reviewing = state("1.0.9", "WAITING_FOR_REVIEW", "reviewing");
    expect(versionRecord([LIVE, ...OLD], "1.0.9")).toBeUndefined();
    expect(versionRecord([LIVE, draft], "1.0.9")).toBe(draft);
    expect(versionRecord([LIVE, reviewing], "1.0.9")).toBe(reviewing);
    expect(() => versionRecord([LIVE, state("1.0.9", "PENDING_DEVELOPER_RELEASE")], "1.0.9")).toThrow("Version 1.0.9 is PENDING_DEVELOPER_RELEASE on App Store Connect, so it takes no new build");
    expect(() => versionRecord([LIVE, state("1.1.0", "PREPARE_FOR_SUBMISSION")], "1.0.9")).toThrow("App Store Connect holds version 1.1.0 (PREPARE_FOR_SUBMISSION), so it cannot add 1.0.9");
    // a version in review is replaced under its own version only; one approved and on its way is waited for
    expect(() => versionRecord([LIVE, reviewing], "1.1.0")).toThrow("Version 1.0.9 is WAITING_FOR_REVIEW on App Store Connect: a newer release replaces it under that version only, not as 1.1.0");
    for (const flying of ["PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_DISTRIBUTION", "ACCEPTED"]) {
      expect(() => versionRecord([LIVE, state("1.0.9", flying)], marketingVersion("", "1.0.8", [LIVE, state("1.0.9", flying)], true))).toThrow(`Version 1.0.9 is ${flying} on App Store Connect, and Apple adds 1.0.10 only once it is released`);
    }
    expect(versionRecord([LIVE, state("1.0.7", "REPLACED_WITH_NEW_VERSION")], "1.0.9")).toBeUndefined();
  });

  test("tells a tag that has shipped: a version out or on its way holds a build uploaded after the tag's release", () => {
    const published = "2026-12-18T10:00:00Z";
    const built = (versionString: string, appVersionState: string, buildUploaded: string): VersionState => ({ ...state(versionString, appVersionState), buildUploaded });
    expect(shippedSince([built("1.0.8", "READY_FOR_DISTRIBUTION", "2026-12-17T09:00:00-08:00")], published)).toBeUndefined();
    expect(shippedSince([built("1.0.9", "READY_FOR_DISTRIBUTION", "2026-12-18T03:30:00-08:00")], published)?.versionString).toBe("1.0.9");
    expect(shippedSince([built("1.0.9", "WAITING_FOR_REVIEW", "2026-12-18T10:40:00Z")], published)?.versionString).toBe("1.0.9");
    // a build still being prepared, or one with no version, has not shipped
    expect(shippedSince([built("1.0.9", "PREPARE_FOR_SUBMISSION", "2026-12-18T10:40:00Z"), state("1.0.8", "READY_FOR_DISTRIBUTION")], published)).toBeUndefined();
    expect(shippedSince([built("1.0.9", "READY_FOR_DISTRIBUTION", "2026-12-18T10:40:00Z")], "")).toBeUndefined();
  });

  test("picks the draft holding this version, else an empty one, in whatever order App Store Connect lists them", () => {
    const draft = (id: string, items: (string | undefined)[]): Submission => ({ id, state: "READY_FOR_REVIEW", items });
    const record = state("1.0.9", "PREPARE_FOR_SUBMISSION", "v9");
    const pick = (submissions: Submission[], version: VersionState | undefined = record) => planSubmission(submissions, version, "1.0.9");
    expect(pick([])).toEqual({ draft: undefined, cancel: undefined });
    expect(pick([draft("s1", [])], undefined).draft?.id).toBe("s1");
    for (const drafts of [[draft("other", ["v8"]), draft("mine", ["v9"])], [draft("mine", ["v9"]), draft("other", ["v8"])], [draft("empty", []), draft("mine", ["v9"])], [draft("mine", ["v9"]), draft("empty", [])]]) {
      expect(pick(drafts).draft?.id).toBe("mine");
    }
    for (const drafts of [[draft("other", ["v8"]), draft("empty", [])], [draft("empty", []), draft("other", [undefined])]]) {
      expect(pick(drafts).draft?.id).toBe("empty");
    }
    expect(() => pick([draft("s1", ["v8"]), draft("s2", [undefined])])).toThrow("The open review submissions s1, s2 on App Store Connect hold other items and none holds version 1.0.9");
    expect(() => pick([draft("mine", ["v9", undefined]), draft("empty", [])])).toThrow("The open review submission mine on App Store Connect holds 1 item(s) besides version 1.0.9");
  });

  test("tells this run's build, a newer one and an older one in review, and never takes an unknown one for older", () => {
    const reviewing = (buildId?: string, buildNumber?: string): VersionState => ({ ...state("1.0.9", "WAITING_FOR_REVIEW", "v9"), buildId, buildNumber });
    expect(reviewedBuild(reviewing("b18", "18"), "b18", "18")).toBe("this");
    expect(reviewedBuild(reviewing(undefined, "18"), "b18", "18")).toBe("this");
    expect(reviewedBuild(reviewing("b19", "19"), "b18", "18")).toBe("newer");
    expect(reviewedBuild(reviewing("b17", "17"), "b18", "18")).toBe("older");
    expect(reviewedBuild(reviewing("b9", "9"), "b18", "18")).toBe("older");
    expect(reviewedBuild(reviewing(), "b18", "18")).toBe("newer");
  });

  test("replaces this version's review when it holds nothing else, and stops for any other review or a rejection", () => {
    const reviewing = state("1.0.9", "WAITING_FOR_REVIEW", "v9");
    const submission = (id: string, submissionState: string, items: (string | undefined)[]): Submission => ({ id, state: submissionState, items });
    expect(planSubmission([submission("s0", "WAITING_FOR_REVIEW", ["v9"])], reviewing, "1.0.9")).toEqual({ draft: undefined, cancel: submission("s0", "WAITING_FOR_REVIEW", ["v9"]) });
    expect(planSubmission([submission("s0", "IN_REVIEW", ["v9"]), submission("d", "READY_FOR_REVIEW", [])], { ...reviewing, appVersionState: "IN_REVIEW" }, "1.0.9").cancel?.id).toBe("s0");
    expect(() => planSubmission([submission("s0", "WAITING_FOR_REVIEW", ["v9", undefined])], reviewing, "1.0.9")).toThrow("Review submission s0 (WAITING_FOR_REVIEW) holds 1 item(s) besides version 1.0.9, which cancelling it for this release would withdraw");
    expect(() => planSubmission([submission("s0", "WAITING_FOR_REVIEW", ["v8"])], state("1.0.9", "PREPARE_FOR_SUBMISSION", "v9"), "1.0.9")).toThrow("Review submission s0 is WAITING_FOR_REVIEW on App Store Connect and does not hold version 1.0.9: wait for App Review to finish it");
    expect(() => planSubmission([], reviewing, "1.0.9")).toThrow("Version 1.0.9 is WAITING_FOR_REVIEW, but no review submission in review holds it");
    expect(() => planSubmission([submission("d", "READY_FOR_REVIEW", []), submission("s0", "UNRESOLVED_ISSUES", ["v9"])], state("1.0.9", "REJECTED", "v9"), "1.0.9")).toThrow("App Review left issues on review submission s0: answer them and resubmit, or cancel that submission, in App Store Connect, then re-run");
  });

  test("submits an open review submission only when it holds nothing but this version", () => {
    expect(otherItems([], "v9")).toBe(0);
    expect(otherItems(["v9"], "v9")).toBe(0);
    expect(otherItems(["v9", undefined], "v9")).toBe(1);
    expect(otherItems(["v8"], "v9")).toBe(1);
    // a version not created yet is in no submission, so every item there is another one
    expect(otherItems(["v8", undefined], undefined)).toBe(2);
  });

  test("gives Korean localizations the Korean notes and every other one the English notes", () => {
    const notes = { en: "Fixes.", ko: "수정." };
    expect(["en-US", "ko", "ko-KR", "ja"].map((locale) => whatsNew(locale, notes))).toEqual(["Fixes.", "수정.", "수정.", "Fixes."]);
  });

  test("takes release notes up to What's New's limit in characters, Korean ones included", () => {
    expect(() => checkNotes({ en: "a".repeat(WHATS_NEW_MAX), ko: "가".repeat(WHATS_NEW_MAX) })).not.toThrow();
    expect(() => checkNotes({ en: "a".repeat(WHATS_NEW_MAX + 1), ko: "수정." })).toThrow(`release_notes is ${WHATS_NEW_MAX + 1} characters, above the ${WHATS_NEW_MAX}`);
    expect(() => checkNotes({ en: "Fixes.", ko: "가".repeat(WHATS_NEW_MAX + 1) })).toThrow("release_notes_ko is");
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

describe("submit against a stand-in App Store Connect", () => {
  interface Store { versions: { id: string; versionString: string; appVersionState: string; build?: { id: string; version: string } }[]; submissions: Submission[]; onLocalization?: (store: Store) => void; onAttach?: (store: Store) => void }
  const KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  /** Runs submit against `store`, and returns every call that changed something, as "METHOD path" plus its attributes. */
  async function run(store: Store, version: string, more: Record<string, string> = {}): Promise<{ changes: string[]; error?: Error }> {
    const changes: string[] = [];
    const route = (method: string, path: string, body: { data?: { id?: string; attributes?: Record<string, unknown>; relationships?: Record<string, { data: { id: string } }> } } | undefined): Response => {
      const segments = path.split("/").slice(2);
      const submission = store.submissions.find((candidate) => candidate.id === segments[1]);
      const record = store.versions.find((candidate) => candidate.id === segments[1]);
      if (method !== "GET") changes.push(`${method} ${path} ${JSON.stringify(body?.data?.attributes ?? {})}`);
      if (path === "/v1/apps") return json({ data: [{ id: "app", type: "apps", attributes: { bundleId: "sh.ovis.app" } }] });
      if (path === "/v1/builds") return json({ data: [{ id: "b18", type: "builds", attributes: { processingState: "VALID", usesNonExemptEncryption: false } }] });
      if (path === "/v1/apps/app/appStoreVersions") {
        return json({
          data: store.versions.map(({ id, build, ...attributes }) => ({ id, type: "appStoreVersions", attributes, relationships: { build: { data: build ? { id: build.id, type: "builds" } : null } } })),
          included: store.versions.flatMap(({ build }) => (build ? [{ id: build.id, type: "builds", attributes: { version: build.version, uploadedDate: "2026-12-18T09:00:00Z" } }] : [])),
        });
      }
      if (path === "/v1/reviewSubmissions" && method === "GET") return json({ data: store.submissions.filter((candidate) => candidate.state !== "COMPLETE").map(({ id, state }) => ({ id, type: "reviewSubmissions", attributes: { state } })) });
      if (path === "/v1/reviewSubmissions" && method === "POST") {
        store.submissions.push({ id: "new", state: "READY_FOR_REVIEW", items: [] });
        return json({ data: { id: "new", type: "reviewSubmissions" } });
      }
      if (segments[0] === "reviewSubmissions" && segments[2] === "items") return json({ data: submission!.items.map((id, at) => ({ id: `i${at}`, type: "reviewSubmissionItems", relationships: { appStoreVersion: { data: id ? { id, type: "appStoreVersions" } : null } } })) });
      if (segments[0] === "reviewSubmissions" && method === "PATCH") {
        if (body?.data?.attributes?.["canceled"]) {
          submission!.state = "COMPLETE";
          for (const id of submission!.items) store.versions.find((candidate) => candidate.id === id)!.appVersionState = "DEVELOPER_REJECTED";
        }
        if (body?.data?.attributes?.["submitted"]) submission!.state = "WAITING_FOR_REVIEW";
        return json({ data: { id: submission!.id, type: "reviewSubmissions" } });
      }
      if (segments[0] === "reviewSubmissions") return json({ data: { id: submission!.id, type: "reviewSubmissions", attributes: { state: submission!.state } } });
      if (path === "/v1/reviewSubmissionItems") {
        store.submissions.find((candidate) => candidate.id === body!.data!.relationships!["reviewSubmission"]!.data.id)!.items.push(body!.data!.relationships!["appStoreVersion"]!.data.id);
        return json({ data: { id: "item", type: "reviewSubmissionItems" } });
      }
      if (path === "/v1/appStoreVersions" && method === "POST") {
        store.versions.push({ id: "created", versionString: String(body!.data!.attributes!["versionString"]), appVersionState: "PREPARE_FOR_SUBMISSION" });
        return json({ data: { id: "created", type: "appStoreVersions" } });
      }
      if (segments[0] === "appStoreVersions" && segments[2] === "appStoreVersionLocalizations") return json({ data: [{ id: "en", type: "appStoreVersionLocalizations", attributes: { locale: "en-US" } }] });
      if (segments[0] === "appStoreVersionLocalizations") {
        store.onLocalization?.(store);
        return json({ data: { id: "en", type: "appStoreVersionLocalizations" } });
      }
      if (segments[0] === "appStoreVersions" && segments[2] === "relationships" && method === "GET") return json({ data: record!.build ? { id: record!.build.id, type: "builds" } : null });
      if (segments[0] === "appStoreVersions" && segments[2] === "relationships") {
        record!.build = { id: body!.data!.id!, version: body!.data!.id!.slice(1) };
        store.onAttach?.(store);
        return new Response(null, { status: 204 });
      }
      if (segments[0] === "appStoreVersions") return json({ data: { id: record!.id, type: "appStoreVersions", attributes: { appVersionState: record!.appVersionState } } });
      return json({ errors: [{ detail: `no route for ${method} ${path}` }] }, 404);
    };
    const env: Record<string, string> = { ASC_KEY_P8: KEY, ASC_KEY_ID: "KEY", ASC_ISSUER_ID: "ISSUER", APP_VERSION: version, APP_BUILD: "18", RELEASE_NOTES: "Fixes.", RELEASE_NOTES_KO: "수정.", RELEASE_TAG: "v0.5.19", GITHUB_REPOSITORY: "ovis-sh/ovis", WAIT_MINUTES: "1", ...more };
    const saved = { fetch: globalThis.fetch, env: Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]])) };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === "api.github.com") return json([{ tag_name: "v0.5.19", draft: false, prerelease: false, published_at: "2026-12-18T10:00:00Z" }]);
      return route(init?.method ?? "GET", pathname, typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
    }) as typeof globalThis.fetch;
    Object.assign(process.env, env);
    try {
      await submit();
      return { changes };
    } catch (error) {
      return { changes, error: error as Error };
    } finally {
      globalThis.fetch = saved.fetch;
      for (const [name, value] of Object.entries(saved.env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  test("a production release cancels the review of the version it replaces, then submits that version with its build", async () => {
    const store: Store = { versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }, { id: "v9", versionString: "1.0.9", appVersionState: "WAITING_FOR_REVIEW", build: { id: "b17", version: "17" } }], submissions: [{ id: "s0", state: "WAITING_FOR_REVIEW", items: ["v9"] }] };
    const { changes, error } = await run(store, "1.0.9");
    expect(error).toBeUndefined();
    expect(changes).toEqual([
      'PATCH /v1/reviewSubmissions/s0 {"canceled":true}',
      'PATCH /v1/appStoreVersions/v9 {"releaseType":"AFTER_APPROVAL"}',
      'PATCH /v1/appStoreVersionLocalizations/en {"whatsNew":"Fixes."}',
      "PATCH /v1/appStoreVersions/v9/relationships/build {}",
      "POST /v1/reviewSubmissions {\"platform\":\"IOS\"}",
      "POST /v1/reviewSubmissionItems {}",
      'PATCH /v1/reviewSubmissions/new {"submitted":true}',
    ]);
  });

  test("a retry finds its own build in review and changes nothing, and never withdraws a newer build", async () => {
    const reviewing = (build: { id: string; version: string }): Store => ({ versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }, { id: "v9", versionString: "1.0.9", appVersionState: "WAITING_FOR_REVIEW", build }], submissions: [{ id: "s0", state: "WAITING_FOR_REVIEW", items: ["v9"] }] });
    const same = await run(reviewing({ id: "b18", version: "18" }), "1.0.9");
    expect([same.error, same.changes]).toEqual([undefined, []]);
    const newer = await run(reviewing({ id: "b19", version: "19" }), "1.0.9");
    expect(newer.error?.message).toContain("Version 1.0.9 is WAITING_FOR_REVIEW with build 19, not older than 18: this run does not replace it");
    expect(newer.changes).toEqual([]);
  });

  test("a stale retry never puts its build over a newer one on a version still being prepared", async () => {
    const draft = (build: { id: string; version: string }): Store => ({ versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }, { id: "v9", versionString: "1.0.9", appVersionState: "PREPARE_FOR_SUBMISSION", build }], submissions: [] });
    const newer = await run(draft({ id: "b19", version: "19" }), "1.0.9");
    expect(newer.error?.message).toContain("Version 1.0.9 is PREPARE_FOR_SUBMISSION with build 19, not older than 18: this run does not replace it");
    expect(newer.changes).toEqual([]);
    // an older build on the draft is replaced, and this run's own build there is submitted again
    for (const build of [{ id: "b17", version: "17" }, { id: "b18", version: "18" }]) {
      const result = await run(draft(build), "1.0.9");
      expect(result.error).toBeUndefined();
      expect(result.changes).toContain("PATCH /v1/appStoreVersions/v9/relationships/build {}");
      expect(result.changes.at(-1)).toBe('PATCH /v1/reviewSubmissions/new {"submitted":true}');
    }
  });

  test("submits nothing when another run attached its build to the version during this one", async () => {
    const store: Store = {
      versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }, { id: "v9", versionString: "1.0.9", appVersionState: "PREPARE_FOR_SUBMISSION" }],
      submissions: [],
      onAttach: (changed) => { changed.versions[1]!.build = { id: "b19", version: "19" }; },
    };
    const { changes, error } = await run(store, "1.0.9");
    expect(error?.message).toContain("Version 1.0.9 holds build b19, not this run's 18 (b18): another run attached it during this one. Nothing was submitted");
    expect(changes.some((change) => change.includes('"submitted":true'))).toBe(false);
  });

  test("changes nothing, not even a review it would replace, when the release notes are too long", async () => {
    const store: Store = { versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }, { id: "v9", versionString: "1.0.9", appVersionState: "WAITING_FOR_REVIEW", build: { id: "b17", version: "17" } }], submissions: [{ id: "s0", state: "WAITING_FOR_REVIEW", items: ["v9"] }] };
    const { changes, error } = await run(store, "1.0.9", { RELEASE_NOTES_KO: "가".repeat(WHATS_NEW_MAX + 1) });
    expect(error?.message).toContain("release_notes_ko is");
    expect(changes).toEqual([]);
    expect(store.submissions[0]!.state).toBe("WAITING_FOR_REVIEW");
  });

  test("submits nothing when the draft took another item while the version was being prepared", async () => {
    const store: Store = {
      versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }],
      submissions: [{ id: "d1", state: "READY_FOR_REVIEW", items: [] }],
      onLocalization: (changed) => changed.submissions[0]!.items.push(undefined),
    };
    const { changes, error } = await run(store, "1.0.9");
    expect(error?.message).toContain("Review submission d1 changed during this run: it holds 1 item(s) besides version 1.0.9. Nothing was submitted");
    expect(changes.some((change) => change.includes('"submitted":true'))).toBe(false);
  });

  test("changes nothing when an open draft holds something else and none holds this version", async () => {
    const store: Store = { versions: [{ id: "v8", versionString: "1.0.8", appVersionState: "READY_FOR_DISTRIBUTION" }], submissions: [{ id: "d1", state: "READY_FOR_REVIEW", items: [undefined] }, { id: "d2", state: "READY_FOR_REVIEW", items: ["v8"] }] };
    const { changes, error } = await run(store, "1.0.9");
    expect(error?.message).toContain("The open review submissions d1, d2 on App Store Connect hold other items and none holds version 1.0.9");
    expect(changes).toEqual([]);
  });
});
