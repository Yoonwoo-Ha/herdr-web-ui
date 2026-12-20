import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alreadyReleased, checkRelease, checkVersionCode, commitRefusal, gradleVersionName, inReviewBehavior, javaProperties, MAX_VERSION_CODE, nextVersionCode, type PlayRelease, type PlayTrack, playVersions, releasedTag, setGradleVersion, trackRelease, trackState, upload } from "./google-play.ts";
import { root } from "./shell-workflow-rules.ts";
import { StoreApiError } from "./store-api.ts";

const GRADLE = readFileSync(join(root, "apps/mobile/android/app/build.gradle"), "utf8");

describe("google-play.ts", () => {
  test("takes every version code on any track or among the uploaded bundles, and the names release names carry", () => {
    const tracks = [
      { track: "production", releases: [{ name: "13 (1.0.5)", versionCodes: ["13"] }] },
      { track: "internal", releases: [{ name: "21 (1.0.13)", versionCodes: ["21"] }, { versionCodes: ["20"] }, { name: "19 (1.0.12) v0.5.17", versionCodes: ["19"] }] },
      { track: "beta" },
    ];
    const found = playVersions(tracks, [22]);
    expect(found.codes.sort((a, b) => a - b)).toEqual([13, 19, 20, 21, 22]);
    expect(found.names).toEqual(["1.0.5", "1.0.13", "1.0.12"]);
    expect(nextVersionCode(found.codes)).toBe(23);
    expect(nextVersionCode([])).toBe(1);
  });

  test("takes a versionCode only up to Play's cap, unused, and above every code on the target track", () => {
    const tracks = [
      { track: "production", releases: [{ name: "13 (1.0.5)", versionCodes: ["13"] }] },
      { track: "internal", releases: [{ name: "21 (1.0.13)", versionCodes: ["21"] }] },
    ];
    const codes = playVersions(tracks, [22]).codes;
    expect(() => checkVersionCode(23, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(MAX_VERSION_CODE, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(MAX_VERSION_CODE + 1, codes, tracks, "production")).toThrow("is not between 1 and 2100000000");
    expect(() => checkVersionCode(0, codes, tracks, "production")).toThrow("is not between 1 and 2100000000");
    expect(() => checkVersionCode(21, codes, tracks, "production")).toThrow("versionCode 21 is already on Google Play");
    expect(() => checkVersionCode(12, codes, tracks, "production")).toThrow("versionCode 12 is not above 13, the highest on the production track");
    expect(() => checkVersionCode(14, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(14, codes, tracks, "internal")).toThrow("versionCode 14 is not above 21, the highest on the internal track");
    expect(() => checkVersionCode(1, [], [], "internal")).not.toThrow();
  });

  test("writes upload properties that java.util.Properties reads back exactly, leading space and all", () => {
    const values = { storeFile: "/tmp/a b/upload.jks", storePassword: " p\\a=s:s#!\tword ", keyAlias: "ключ", keyPassword: "x\ny😀" };
    const text = javaProperties(values);
    expect(text).toBe("storeFile=/tmp/a b/upload.jks\nstorePassword=\\ p\\\\a\\=s\\:s\\#\\!\\tword \nkeyAlias=\\u043A\\u043B\\u044E\\u0447\nkeyPassword=x\\ny\\uD83D\\uDE00\n");
    expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true);
    // java.util.Properties.load: the value starts after "=" and any whitespace, and a backslash escapes the next character
    const load = (file: string): Record<string, string> => Object.fromEntries(file.split("\n").filter(Boolean).map((line) => {
      const [key, raw] = [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).replace(/^[ \t\f]+/, "")];
      const value = raw.replace(/\\(u[0-9A-Fa-f]{4}|.)/g, (_, escaped: string) => escaped.length === 5 ? String.fromCharCode(parseInt(escaped.slice(1), 16)) : ({ t: "\t", n: "\n", r: "\r", f: "\f" } as Record<string, string>)[escaped] ?? escaped);
      return [key, value];
    }));
    expect(load(text)).toEqual(values);
  });

  test("names Play's refusal to send a release for review while the Console holds changes to send by hand", () => {
    const refused = new StoreApiError(400, "POST /androidpublisher/v3/applications/sh.ovis.app/edits/1:commit", '{"error":{"code":400,"message":"Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.","status":"INVALID_ARGUMENT"}}');
    expect(commitRefusal(refused)).toContain("send those changes for review or save them for later, then re-run this job");
    expect(commitRefusal(new StoreApiError(400, "POST /edits/1:commit", '{"error":{"message":"APK specifies a version code that has already been used."}}'))).toBeUndefined();
    expect(commitRefusal(new StoreApiError(500, "POST /edits/1:commit", "changesNotSentForReview"))).toBeUndefined();
    expect(commitRefusal(new Error("changesNotSentForReview"))).toBeUndefined();
  });

  test("rewrites only defaultConfig's versionCode and versionName of the app's build.gradle", () => {
    const edited = setGradleVersion(GRADLE, 42, "1.2.3");
    expect(edited).toContain("        versionCode 42\n        versionName \"1.2.3\"\n");
    expect(gradleVersionName(edited)).toBe("1.2.3");
    expect(edited.split("\n").filter((line, at) => line !== GRADLE.split("\n")[at])).toEqual(["        versionCode 42", "        versionName \"1.2.3\""]);
    expect(() => setGradleVersion(GRADLE.replace(/^\s*versionCode \d+$/m, ""), 42, "1.2.3")).toThrow("0 versionCode lines");
  });

  test("refuses a release tag already released on the target track, which the release name carries last", () => {
    const tracks = [
      { track: "production", releases: [{ name: "22 (1.0.14) v0.5.18", versionCodes: ["22"] }, { name: "21 (1.0.13)" }] },
      { track: "internal", releases: [{ name: "23 (1.0.15) v0.5.19", versionCodes: ["23"] }] },
    ];
    expect(releasedTag(tracks, "production", "v0.5.18")?.name).toBe("22 (1.0.14) v0.5.18");
    expect(releasedTag(tracks, "production", "v0.5.19")).toBeUndefined();
    expect(releasedTag(tracks, "internal", "v0.5.19")?.name).toBe("23 (1.0.15) v0.5.19");
    expect(releasedTag(tracks, "production", "v0.5.1")).toBeUndefined();
    expect(releasedTag([], "production", "v0.5.18")).toBeUndefined();
  });

  test("counts a tag released, completed, on the track as done, and refuses one there in any other state", () => {
    const on = (status?: string): PlayTrack[] => [{ track: "production", releases: [{ name: "24 (1.0.15) v0.5.19", versionCodes: ["24"], ...(status ? { status } : {}) }] }];
    expect(alreadyReleased(on("completed"), "production", "v0.5.19")).toBe(true);
    expect(alreadyReleased(on("completed"), "internal", "v0.5.19")).toBe(false);
    expect(alreadyReleased(on("completed"), "production", "v0.5.20")).toBe(false);
    expect(() => alreadyReleased(on("halted"), "production", "v0.5.19")).toThrow('v0.5.19 is on the production track of Google Play as "24 (1.0.15) v0.5.19", halted, not completed');
    expect(() => alreadyReleased(on("inProgress"), "production", "v0.5.19")).toThrow("inProgress, not completed");
    expect(() => alreadyReleased(on(), "production", "v0.5.19")).toThrow("in an unknown state, not completed");
  });

  test("sees a track's rollout change, whatever order Play lists its releases and codes in", () => {
    const track = (releases: PlayRelease[]): PlayTrack[] => [{ track: "production", releases }, { track: "internal", releases: [{ name: "30", status: "completed" }] }];
    const staged = { name: "23 (1.0.14) v0.5.18", versionCodes: ["23", "22"], status: "inProgress", userFraction: 0.2 };
    const old = { name: "21 (1.0.13)", versionCodes: ["21"], status: "completed" };
    const seen = trackState(track([staged, old]), "production");
    expect(trackState(track([old, { ...staged, versionCodes: ["22", "23"] }]), "production")).toBe(seen);
    expect(trackState([{ track: "production", releases: [staged, old] }], "production")).toBe(seen);
    for (const changed of [{ ...staged, status: "halted" }, { ...staged, userFraction: 0.5 }, { name: staged.name, versionCodes: staged.versionCodes, status: "completed" }]) {
      expect(trackState(track([changed, old]), "production")).not.toBe(seen);
    }
    expect(trackState(track([staged, old, { name: "25 (1.0.16)", versionCodes: ["25"], status: "draft" }]), "production")).not.toBe(seen);
    expect(seen).not.toMatch(/[\r\n]/);
  });

  test("releases one completed version code with English and Korean notes, named as Play Console names it plus the tag", () => {
    expect(trackRelease(42, "1.2.3", "v0.5.18", { en: "Fixes.", ko: "수정." })).toEqual({
      name: "42 (1.2.3) v0.5.18",
      versionCodes: ["42"],
      status: "completed",
      releaseNotes: [{ language: "en-US", text: "Fixes." }, { language: "ko-KR", text: "수정." }],
    });
  });
});

describe("upload against a stand-in Google Play", () => {
  const ACCOUNT = { client_email: "ci@ovis.iam.gserviceaccount.com", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(), token_uri: "https://oauth2.test/token" };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const PRODUCTION: PlayTrack = { track: "production", releases: [{ name: "23 (1.0.14) v0.5.18", versionCodes: ["23"] }] };
  /** `seen`: the tracks as the version step saw them, before the build (default: `tracks`, unchanged since). */
  interface Play { tracks: PlayTrack[]; seen?: PlayTrack[]; newest?: string; commit?: Response }

  /** Uploads build 24 of v0.5.19 to `track` of `play`, and returns Play's calls ("METHOD path?query") and the error. */
  async function run(play: Play, track: string): Promise<{ calls: string[]; error?: Error }> {
    const calls: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "google-play-upload-"));
    writeFileSync(join(dir, "account.json"), JSON.stringify(ACCOUNT));
    writeFileSync(join(dir, "app-release.aab"), "bundle");
    const env: Record<string, string> = { PLAY_SERVICE_ACCOUNT_PATH: join(dir, "account.json"), VERSION_CODE: "24", VERSION_NAME: "1.0.15", TRACK: track, RELEASE_TAG: "v0.5.19", RELEASE_NOTES: "Fixes.", RELEASE_NOTES_KO: "수정.", GITHUB_REPOSITORY: "ovis-sh/ovis", TRACK_STATE: trackState(play.seen ?? play.tracks, track) };
    const saved = { fetch: globalThis.fetch, env: Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]])) };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const { hostname, pathname, search } = new URL(url);
      const method = init?.method ?? "GET";
      if (hostname === "oauth2.test") return json({ access_token: "token" });
      if (hostname === "api.github.com") return json([{ tag_name: play.newest ?? "v0.5.19", draft: false, prerelease: false, published_at: "2026-12-18T10:00:00Z" }]);
      const path = pathname.replace(/^.*\/applications\/sh\.ovis\.app/, "");
      calls.push(`${method} ${path}${search}`);
      if (path === "/edits" && method === "POST") return json({ id: "e1" });
      if (path === "/edits/e1/bundles") return json({ versionCode: 24 });
      if (path === "/edits/e1/tracks" && method === "GET") return json({ tracks: play.tracks });
      if (path.startsWith("/edits/e1/tracks/")) return json({});
      if (path === "/edits/e1:commit") return play.commit ?? json({ id: "e1" });
      if (path === "/edits/e1" && method === "DELETE") return new Response(null, { status: 204 });
      return json({ error: { message: `no route for ${method} ${path}` } }, 404);
    }) as typeof globalThis.fetch;
    Object.assign(process.env, env);
    try {
      await upload(join(dir, "app-release.aab"));
      return { calls };
    } catch (error) {
      return { calls, error: error as Error };
    } finally {
      globalThis.fetch = saved.fetch;
      for (const [name, value] of Object.entries(saved.env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("a production release replaces what is in review; any other track's never does", async () => {
    expect([inReviewBehavior("production"), inReviewBehavior("internal")]).toEqual(["CANCEL_IN_REVIEW_AND_SUBMIT", "ERROR_IF_IN_REVIEW"]);
    const production = await run({ tracks: [PRODUCTION] }, "production");
    expect(production.error).toBeUndefined();
    expect(production.calls).toEqual(["POST /edits", "POST /edits/e1/bundles?uploadType=media", "GET /edits/e1/tracks", "PUT /edits/e1/tracks/production", "POST /edits/e1:commit?changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT"]);
    const internal = await run({ tracks: [PRODUCTION], commit: json({ error: { code: 400, status: "FAILED_PRECONDITION", message: "You already have changes in review.", details: [{ reason: "CHANGES_ALREADY_IN_REVIEW" }] } }, 400) }, "internal");
    expect(internal.calls.at(-2)).toBe("POST /edits/e1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW");
    expect(internal.error?.message).toContain("Google Play has changes in review, which a release on this track does not replace. Nothing was committed");
    expect(internal.calls.at(-1)).toBe("DELETE /edits/e1");
  });

  test("checks the track again in its own edit, and the newest release, before it changes the track", async () => {
    const stale = [
      { play: { tracks: [{ track: "production", releases: [{ name: "24 (1.0.15) v0.5.19", versionCodes: ["24"] }] }] }, error: "v0.5.19 is already released on the production track" },
      { play: { tracks: [{ track: "production", releases: [{ name: "25 (1.0.15)", versionCodes: ["25"] }] }] }, error: "versionCode 24 is not above 25, the highest on the production track" },
      { play: { tracks: [PRODUCTION], newest: "v0.5.20" }, error: "v0.5.19 is not the newest release (v0.5.20)" },
      // a production rollout halted, or a new one staged, while the bundle was built
      { play: { seen: [PRODUCTION], tracks: [{ track: "production", releases: [{ ...PRODUCTION.releases![0]!, status: "halted" }] }] }, error: "The production track of Google Play changed while the bundle was built" },
      { play: { seen: [PRODUCTION], tracks: [{ track: "production", releases: [...PRODUCTION.releases!, { name: "25 (1.0.15)", versionCodes: ["25"], status: "inProgress", userFraction: 0.1 }] }] }, error: "Nothing was committed: check the track in Play Console" },
    ];
    for (const { play, error } of stale) {
      const result = await run(play, "production");
      expect(result.error?.message).toContain(error);
      expect(result.calls).toEqual(["POST /edits", "POST /edits/e1/bundles?uploadType=media", "GET /edits/e1/tracks", "DELETE /edits/e1"]);
    }
    expect(() => checkRelease([PRODUCTION], "production", "v0.5.19", 24, [23])).not.toThrow();
  });
});
