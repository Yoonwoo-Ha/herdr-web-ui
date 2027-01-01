/**
 * Google Play for .github/workflows/android-play.yml (apps/mobile/store/android.md), through the Android Publisher v3
 * API as the service account whose JSON key is at PLAY_SERVICE_ACCOUNT_PATH:
 *   version <build.gradle>    refuses RELEASE_TAG unless it is the newest release; outputs done=true when TRACK already
 *                             holds it completed (a retry after a commit whose answer was lost), and refuses a release
 *                             of it there in any other state; else sets defaultConfig's versionCode (VERSION_CODE, else
 *                             one above every code Play has; above TRACK's codes and at most Play's cap either way) and
 *                             versionName (VERSION_NAME, else the file's own, its patch raised past every patch of its
 *                             X.Y that Play has) in the CI checkout's build.gradle only, and outputs TRACK's releases
 *                             (track_state)
 *   upload-properties <upload.properties> <upload.jks>
 *                             writes the upload key's properties for Gradle from ANDROID_UPLOAD_STORE_PASSWORD,
 *                             ANDROID_UPLOAD_KEY_ALIAS and ANDROID_UPLOAD_KEY_PASSWORD
 *   upload <app-release.aab>  uploads the bundle, checks again in that edit what version checked (TRACK's releases are
 *                             still TRACK_STATE, and RELEASE_TAG is still the newest release), releases it, completed, on TRACK, named with RELEASE_TAG,
 *                             with RELEASE_NOTES (en-US) and RELEASE_NOTES_KO (ko-KR), and commits the edit, which sends
 *                             it for review: on production replacing what is in review, elsewhere never
 */
import { readFileSync, writeFileSync } from "node:fs";
import { nextPatch, requestJson, requiredEnv, requireNewestRelease, signJwt, StoreApiError, writeOutputs } from "./store-api.ts";

export const PACKAGE = "sh.ovis.app";
export const TRACKS = ["internal", "production"] as const;
export type Track = (typeof TRACKS)[number];
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
export const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE}`;
const VERSION_CODE = /^(\s*)versionCode \d+$/gm;
const VERSION_NAME = /^(\s*)versionName "([^"]*)"$/gm;
/** A version name in a release name, "21 (1.0.13)", and not the release tag after it, "22 (1.0.14) v0.5.18". */
const SEMVER = /(?<![\w.])\d+\.\d+\.\d+\b/g;
/** The highest versionCode Google Play takes. */
export const MAX_VERSION_CODE = 2_100_000_000;

export interface PlayRelease { name?: string; versionCodes?: string[]; status?: string; userFraction?: number }
export interface PlayTrack { track: string; releases?: PlayRelease[] }
export interface Release { name: string; versionCodes: string[]; status: "completed"; releaseNotes: { language: string; text: string }[] }

/** Every version code and every version name (as release names carry them, "21 (1.0.13)") that Play already has. */
export function playVersions(tracks: PlayTrack[], bundleCodes: number[]): { codes: number[]; names: string[] } {
  const releases = tracks.flatMap((track) => track.releases ?? []);
  return {
    codes: [...bundleCodes, ...releases.flatMap((release) => (release.versionCodes ?? []).map(Number))].filter(Number.isInteger),
    names: releases.flatMap((release) => release.name?.match(SEMVER) ?? []),
  };
}

export const nextVersionCode = (codes: number[]): number => Math.max(0, ...codes) + 1;

/** The release on `track` that already carries release tag `tag`, which this workflow puts last in its name. */
export const releasedTag = (tracks: PlayTrack[], track: string, tag: string): PlayRelease | undefined =>
  tracks.filter((candidate) => candidate.track === track).flatMap((candidate) => candidate.releases ?? []).find((release) => release.name?.split(" ").at(-1) === tag);

/**
 * Whether `track` already holds `tag`: true when it is released there, completed (a retry after a commit whose answer
 * was lost, which has nothing left to do); a release of it in any other state (halted, draft, in progress) is refused.
 */
export function alreadyReleased(tracks: PlayTrack[], track: string, tag: string): boolean {
  const released = releasedTag(tracks, track, tag);
  if (!released) return false;
  if (released.status !== "completed") throw new Error(`${tag} is on the ${track} track of Google Play as "${released.name}", ${released.status ?? "in an unknown state"}, not completed: finish or remove that release in Play Console, then re-run`);
  return true;
}

/**
 * `track`'s releases as one line (names, codes, status, rollout fraction), so that the upload, after the build, sees
 * whether the track changed since the version step looked: a rollout halted, staged or completed, a release added.
 */
export const trackState = (tracks: PlayTrack[], track: string): string => JSON.stringify(
  tracks.filter((candidate) => candidate.track === track).flatMap((candidate) => candidate.releases ?? [])
    .map((release) => [release.name ?? "", [...(release.versionCodes ?? [])].sort(), release.status ?? "", release.userFraction ?? null])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
);

/** Refuses a tag already released on `track`, and a versionCode Play would not take or that is no update there. */
export function checkRelease(tracks: PlayTrack[], track: string, tag: string, code: number, codes: number[]): void {
  // a re-run after a commit whose answer was lost would release the same build again
  const released = releasedTag(tracks, track, tag);
  if (released) throw new Error(`${tag} is already released on the ${track} track of Google Play, as "${released.name}": nothing to do`);
  checkVersionCode(code, codes, tracks, track);
}

/**
 * What Play does with changes still in review when this edit is committed: a production release replaces them (they are
 * withdrawn and sent again with it); any other track's release never does, and Play refuses it instead (commitRefusal).
 */
export const inReviewBehavior = (track: string): string => (track === "production" ? "CANCEL_IN_REVIEW_AND_SUBMIT" : "ERROR_IF_IN_REVIEW");

/** Refuses a versionCode Play would not take, or one that is no update for the devices on `track`. */
export function checkVersionCode(code: number, codes: number[], tracks: PlayTrack[], track: string): void {
  if (!Number.isSafeInteger(code) || code < 1 || code > MAX_VERSION_CODE) throw new Error(`versionCode ${code} is not between 1 and ${MAX_VERSION_CODE}, Google Play's cap`);
  if (codes.includes(code)) throw new Error(`versionCode ${code} is already on Google Play: pass a higher version_code, or none`);
  const onTrack = playVersions(tracks.filter((candidate) => candidate.track === track), []).codes;
  const highest = Math.max(0, ...onTrack);
  if (code <= highest) throw new Error(`versionCode ${code} is not above ${highest}, the highest on the ${track} track, so its devices would not update: pass a higher version_code, or none`);
}

/** java.util.Properties text that Properties.load(InputStream) reads back as exactly `values` (Properties.store's escapes). */
export function javaProperties(values: Record<string, string>): string {
  const SPECIAL: Record<string, string> = { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r", "\f": "\\f", "=": "\\=", ":": "\\:", "#": "\\#", "!": "\\!" };
  const escape = (text: string, key: boolean): string => text.split("").map((char, at) => {
    if (char === " ") return key || at === 0 ? "\\ " : " ";
    const code = char.charCodeAt(0);
    return SPECIAL[char] ?? (code < 0x20 || code > 0x7e ? `\\u${code.toString(16).toUpperCase().padStart(4, "0")}` : char);
  }).join("");
  return Object.entries(values).map(([key, value]) => `${escape(key, true)}=${escape(value, false)}\n`).join("");
}

/** Why Play refused to commit an edit, said for the owner, or undefined for any other failure. */
export function commitRefusal(error: unknown): string | undefined {
  if (!(error instanceof StoreApiError) || error.status !== 400) return undefined;
  if (error.body.includes("CHANGES_ALREADY_IN_REVIEW")) return "Google Play has changes in review, which a release on this track does not replace. Nothing was committed. Wait for that review to finish, or release on production, then re-run this job";
  if (error.body.includes("changesNotSentForReview")) return "Google Play will not send this release for review by itself while Play Console holds changes waiting for a manual Send for review. Nothing was committed. In Play Console > Publishing overview, send those changes for review or save them for later, then re-run this job";
  return undefined;
}

const single = (gradle: string, pattern: RegExp, what: string): RegExpExecArray => {
  const found = [...gradle.matchAll(pattern)];
  if (found.length !== 1) throw new Error(`build.gradle has ${found.length} ${what} lines, not one`);
  return found[0]!;
};

export const gradleVersionName = (gradle: string): string => single(gradle, VERSION_NAME, "versionName")[2]!;

export function setGradleVersion(gradle: string, code: number, name: string): string {
  single(gradle, VERSION_CODE, "versionCode");
  single(gradle, VERSION_NAME, "versionName");
  return gradle.replace(VERSION_CODE, `$1versionCode ${code}`).replace(VERSION_NAME, `$1versionName "${name}"`);
}

export function trackRelease(code: number, name: string, tag: string, notes: { en: string; ko: string }): Release {
  return { name: `${code} (${name}) ${tag}`, versionCodes: [String(code)], status: "completed", releaseNotes: [{ language: "en-US", text: notes.en }, { language: "ko-KR", text: notes.ko }] };
}

export async function accessToken(): Promise<string> {
  const account = JSON.parse(readFileSync(requiredEnv("PLAY_SERVICE_ACCOUNT_PATH"), "utf8")) as Record<string, unknown>;
  const [email, key] = [account["client_email"], account["private_key"]];
  if (typeof email !== "string" || typeof key !== "string") throw new Error("PLAY_SERVICE_ACCOUNT_JSON is not a service account key (client_email, private_key)");
  const tokenUri = typeof account["token_uri"] === "string" ? account["token_uri"] : "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const assertion = signJwt("RS256", key, { iss: email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: tokenUri, iat: now, exp: now + 3600 });
  const answer = await requestJson<{ access_token?: string }>(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!answer?.access_token) throw new Error("Google's token endpoint returned no access token");
  return answer.access_token;
}

export function publisher(token: string) {
  return async <T>(path: string, method = "GET", body?: unknown): Promise<T | null> => requestJson<T>(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function newEdit(play: ReturnType<typeof publisher>): Promise<string> {
  const edit = await play<{ id?: string }>("/edits", "POST", {});
  if (!edit?.id) throw new Error("Google Play opened no edit");
  return edit.id;
}

async function version(gradlePath: string): Promise<void> {
  const [track, tag] = [requiredEnv("TRACK"), requiredEnv("RELEASE_TAG")];
  await requireNewestRelease(tag);
  const play = publisher(await accessToken());
  const edit = await newEdit(play);
  const tracks = (await play<{ tracks?: PlayTrack[] }>(`/edits/${edit}/tracks`))?.tracks ?? [];
  const bundles = (await play<{ bundles?: { versionCode: number }[] }>(`/edits/${edit}/bundles`))?.bundles ?? [];
  await play(`/edits/${edit}`, "DELETE");
  if (alreadyReleased(tracks, track, tag)) {
    console.log(`${tag} is already released, completed, on the ${track} track of Google Play: nothing to build or upload`);
    writeOutputs({ done: "true" });
    return;
  }
  const { codes, names } = playVersions(tracks, bundles.map((bundle) => bundle.versionCode));
  const gradle = readFileSync(gradlePath, "utf8");
  const code = process.env["VERSION_CODE"] ? Number(process.env["VERSION_CODE"]) : nextVersionCode(codes);
  checkRelease(tracks, track, tag, code, codes);
  const name = process.env["VERSION_NAME"] || nextPatch(gradleVersionName(gradle), names);
  writeFileSync(gradlePath, setGradleVersion(gradle, code, name));
  console.log(`versionCode ${code}, versionName ${name} (Play has codes up to ${Math.max(0, ...codes)})`);
  writeOutputs({ done: "false", version_code: String(code), version_name: name, track_state: trackState(tracks, track) });
}

export async function upload(aab: string): Promise<void> {
  const code = Number(requiredEnv("VERSION_CODE"));
  const name = requiredEnv("VERSION_NAME");
  const [track, tag] = [requiredEnv("TRACK"), requiredEnv("RELEASE_TAG")];
  if (!(TRACKS as readonly string[]).includes(track)) throw new Error(`TRACK must be one of ${TRACKS.join(", ")}, not ${track}`);
  const release = trackRelease(code, name, tag, { en: requiredEnv("RELEASE_NOTES"), ko: requiredEnv("RELEASE_NOTES_KO") });
  const token = await accessToken();
  const play = publisher(token);
  const edit = await newEdit(play);
  try {
    const bundle = await requestJson<{ versionCode?: number }>(`${UPLOAD}/edits/${edit}/bundles?uploadType=media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
      body: Bun.file(aab),
      timeoutMs: 15 * 60_000,
    });
    if (bundle?.versionCode !== code) throw new Error(`Google Play read versionCode ${bundle?.versionCode} from ${aab}, not ${code}`);
    // the version step's checks were made in an edit since deleted, before the build: make them again in this one, as
    // the Console or another release may have changed the track meanwhile
    const tracks = (await play<{ tracks?: PlayTrack[] }>(`/edits/${edit}/tracks`))?.tracks ?? [];
    if (trackState(tracks, track) !== requiredEnv("TRACK_STATE")) throw new Error(`The ${track} track of Google Play changed while the bundle was built (a release added, or a rollout halted, staged or completed). Nothing was committed: check the track in Play Console, then re-run this job`);
    checkRelease(tracks, track, tag, code, playVersions(tracks, []).codes);
    await requireNewestRelease(tag);
    await play(`/edits/${edit}/tracks/${track}`, "PUT", { track, releases: [release] });
    // No changesNotSentForReview: Play sends this edit for review, and refuses (commitRefusal) rather than send along
    // changes the Console holds for a manual send.
    await play(`/edits/${edit}:commit?${new URLSearchParams({ changesInReviewBehavior: inReviewBehavior(track) })}`, "POST");
  } catch (error) {
    await play(`/edits/${edit}`, "DELETE").catch(() => undefined);
    const refusal = commitRefusal(error);
    throw refusal ? new Error(refusal, { cause: error }) : error;
  }
  console.log(`Released ${release.name} on the ${track} track of ${PACKAGE}`);
}

function uploadProperties(path: string, keystore: string): void {
  const values = { storeFile: keystore, storePassword: requiredEnv("ANDROID_UPLOAD_STORE_PASSWORD"), keyAlias: requiredEnv("ANDROID_UPLOAD_KEY_ALIAS"), keyPassword: requiredEnv("ANDROID_UPLOAD_KEY_PASSWORD") };
  writeFileSync(path, javaProperties(values), { mode: 0o600 });
}

if (import.meta.main) {
  const [command, path, keystore] = process.argv.slice(2);
  if (command === "version" && path) await version(path);
  else if (command === "upload-properties" && path && keystore) uploadProperties(path, keystore);
  else if (command === "upload" && path) await upload(path);
  else throw new Error("Usage: bun scripts/google-play.ts version <build.gradle> | upload-properties <upload.properties> <upload.jks> | upload <app-release.aab>");
}
