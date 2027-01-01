/**
 * App Store Connect for .github/workflows/ios-testflight.yml (apps/mobile/store/ios.md), as the API key in ASC_KEY_P8
 * (raw PEM or base64), ASC_KEY_ID and ASC_ISSUER_ID:
 *   prepare  before the archive: refuses RELEASE_TAG unless it is the newest release, picks the version (APP_VERSION
 *            if it is above the live one, else PROJECT_VERSION with its patch raised past every version of its X.Y
 *            that can no longer take a build) and the build number (APP_BUILD, else one above the highest build
 *            uploaded), with SUBMIT=true refuses a tag that has shipped (unless APP_VERSION is given) and what submit
 *            would refuse (reviewPlan) before anything is built, and writes the active App Store profiles of
 *            sh.ovis.app and sh.ovis.app.notifications that hold the certificate in DIST_CERT_PEM to PROFILE_DIR.
 *   submit   after the upload: waits for the build to be valid, refuses RELEASE_TAG unless it is still the newest
 *            release, cancels the review of the version it replaces (planSubmission), attaches the build to the
 *            version with RELEASE_NOTES (Korean localizations: RELEASE_NOTES_KO) and sends that version to App
 *            Review, released once approved.
 */
import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, isVersion, nextPatch, requestJson, requiredEnv, requireNewestRelease, signJwt, writeOutputs } from "./store-api.ts";

export const APP_BUNDLE_ID = "sh.ovis.app";
export const NOTIFICATIONS_BUNDLE_ID = "sh.ovis.app.notifications";
const API = "https://api.appstoreconnect.apple.com";
/** App Store version states in which the version can still take a build and be submitted. */
const EDITABLE = new Set(["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY", "READY_FOR_REVIEW"]);
/** App Store version states on the way to release: Apple adds no other version until it is out. */
const IN_FLIGHT = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW", "ACCEPTED", "PENDING_APPLE_RELEASE", "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_DISTRIBUTION", "WAITING_FOR_EXPORT_COMPLIANCE"]);
/** Of those, the states App Review still holds: a newer release's submission takes the version over by cancelling its review. */
const IN_REVIEW = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW"]);

type Ref = { id: string; type: string };
export interface Resource { id: string; type: string; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: Ref | Ref[] | null }> }
interface Page { data: Resource | Resource[]; included?: Resource[]; links?: { next?: string } }

export interface Profile { name: string; uuid: string; content: string; expires: string; bundleId: string; serials: string[] }
export interface VersionState { id: string; versionString: string; appStoreState?: string | undefined; appVersionState?: string | undefined; buildId?: string | undefined; buildNumber?: string | undefined; buildUploaded?: string | undefined }
/** A review submission not yet complete, with each item's App Store version id (undefined for any other kind of item). */
export interface Submission { id: string; state: string; items: (string | undefined)[] }

export const text = (resource: Resource | undefined, key: string): string | undefined => {
  const value = resource?.attributes?.[key];
  return typeof value === "string" ? value : undefined;
};
export const refs = (resource: Resource, key: string): Ref[] => [resource.relationships?.[key]?.data ?? []].flat();
const serialOf = (serial: string): string => serial.replace(/^0+/, "").toUpperCase();
export const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

/** The newest active App Store profile for `bundleId` that holds the certificate with `serial`. */
export function pickProfile(profiles: Profile[], bundleId: string, serial: string): Profile {
  const matching = profiles.filter((profile) => profile.bundleId === bundleId && profile.serials.map(serialOf).includes(serialOf(serial)));
  const newest = matching.sort((a, b) => b.expires.localeCompare(a.expires))[0];
  if (!newest) throw new Error(`No active IOS_APP_STORE profile for ${bundleId} holds the distribution certificate ${serial}: create one in the Apple Developer portal with that certificate`);
  return newest;
}

export function nextBuildNumber(uploaded: string[]): number {
  return Math.max(0, ...uploaded.filter((version) => /^\d+$/.test(version)).map(Number)) + 1;
}

export const isLive = (version: VersionState): boolean => version.appStoreState === "READY_FOR_SALE" || version.appVersionState === "READY_FOR_DISTRIBUTION";
export const isEditable = (version: VersionState): boolean => EDITABLE.has(version.appVersionState ?? version.appStoreState ?? "");
const inFlight = (version: VersionState): boolean => IN_FLIGHT.has(version.appVersionState ?? version.appStoreState ?? "");
const inReview = (version: VersionState): boolean => IN_REVIEW.has(version.appVersionState ?? version.appStoreState ?? "");

export const whatsNew = (locale: string, notes: { en: string; ko: string }): string => (locale.toLowerCase().startsWith("ko") ? notes.ko : notes.en);

/** The most characters App Store Connect takes for What's New. */
export const WHATS_NEW_MAX = 4000;

/**
 * Refuses release notes App Store Connect would refuse. Checked before anything changes there: a review cancelled for
 * this release would otherwise stay withdrawn, with nothing submitted in its place.
 */
export function checkNotes(notes: { en: string; ko: string }): void {
  for (const [input, value] of [["release_notes", notes.en], ["release_notes_ko", notes.ko]] as const) {
    // UTF-16 units: never fewer than the characters Apple counts, so notes this passes Apple takes
    const { length } = value;
    if (length > WHATS_NEW_MAX) throw new Error(`${input} is ${length} characters, above the ${WHATS_NEW_MAX} App Store Connect takes for What's New: shorten it, then re-run`);
  }
}

export const stateOf = (version: VersionState): string => version.appVersionState ?? version.appStoreState ?? "in an unknown state";

/**
 * The version to ship: `requested` when given, else `project` with its patch raised past every version of its X.Y that
 * can no longer take a build. An editable one still can, and with `replace` (a submission for App Review) so can one in
 * review, which the newer release replaces. Either way it must be above every live version, as Apple takes no build of
 * a lower one.
 */
export function marketingVersion(requested: string, project: string, all: VersionState[], replace = false): string {
  const open = (candidate: VersionState): boolean => isEditable(candidate) || (replace && inReview(candidate));
  const version = requested || nextPatch(project, all.filter((candidate) => !open(candidate)).map((candidate) => candidate.versionString));
  const live = all.filter((candidate) => isLive(candidate) && isVersion(candidate.versionString)).map((candidate) => candidate.versionString).sort(compareVersions).at(-1);
  if (live !== undefined && compareVersions(version, live) <= 0) {
    throw new Error(requested
      ? `Version ${requested} is not above ${live}, the version on the App Store: pass a higher version input, or none`
      : `Version ${version} (the project's ${project}, raised) is not above ${live}, the version on the App Store: raise MARKETING_VERSION past it, or pass a version input`);
  }
  return version;
}

/**
 * The App Store version record `version` goes into for App Review: its own while it can still take a build, or while it
 * is in review (this newer release replaces that submission), else undefined (create it). Never another version's: Apple
 * adds no version while another is being prepared or is on its way to release, so such a version fails here instead of
 * being renamed or tried.
 */
export function versionRecord(all: VersionState[], version: string): VersionState | undefined {
  const same = all.find((candidate) => candidate.versionString === version);
  if (same && !isEditable(same) && !inReview(same)) throw new Error(`Version ${version} is ${stateOf(same)} on App Store Connect, so it takes no new build`);
  const other = all.find((candidate) => candidate !== same && (isEditable(candidate) || inFlight(candidate)));
  if (!same && other && isEditable(other)) throw new Error(`App Store Connect holds version ${other.versionString} (${stateOf(other)}), so it cannot add ${version}: finish or remove that version there, or pass version ${other.versionString} to ship into it`);
  if (!same && other && inReview(other)) throw new Error(`Version ${other.versionString} is ${stateOf(other)} on App Store Connect: a newer release replaces it under that version only, not as ${version}. Pass version ${other.versionString}, or wait until it is released`);
  if (!same && other) throw new Error(`Version ${other.versionString} is ${stateOf(other)} on App Store Connect, and Apple adds ${version} only once it is released: wait for it, then re-run`);
  return same;
}

/**
 * A version on the App Store or on its way there whose build was uploaded after `published`, when the tag's release
 * came out: as only the newest release ships, that build is the tag's, so the tag has shipped.
 */
export const shippedSince = (all: VersionState[], published: string): VersionState | undefined =>
  all.find((candidate) => (isLive(candidate) || inFlight(candidate)) && Date.parse(candidate.buildUploaded ?? "") > Date.parse(published));

/**
 * What the build attached to `record`, a version in review or still editable, is to this run's build (`buildId`, number
 * `buildNumber`): this very build (a retry after an answer that never came); a newer one, which this run never
 * replaces (a later run of the same tag uploaded it); or an older one, which it does. A build it cannot tell is never
 * replaced either.
 */
export function reviewedBuild(record: VersionState, buildId: string, buildNumber: string): "this" | "newer" | "older" {
  if (record.buildId === buildId || (record.buildNumber !== undefined && record.buildNumber === buildNumber)) return "this";
  if (record.buildNumber === undefined || !/^\d+$/.test(record.buildNumber) || Number(record.buildNumber) > Number(buildNumber)) return "newer";
  return "older";
}

/** The items of an open review submission, by App Store version id (undefined for any other kind), that are not `versionId`. */
export const otherItems = (items: (string | undefined)[], versionId: string | undefined): number => items.filter((id) => id === undefined || id !== versionId).length;

/**
 * Where `version` (its record, if it has one) goes for App Review, from the review submissions not yet complete, as
 * everything in one submission is reviewed together:
 * - cancel: the submission in review that holds this version and nothing else, which this newer release replaces; any
 *   other submission in review, and a rejected one (UNRESOLVED_ISSUES, which a person answers), fails
 * - draft: the draft (READY_FOR_REVIEW) holding this version, which must hold nothing else, else an empty draft, else
 *   undefined (create one) unless drafts holding other items exist, which fails naming them
 */
export function planSubmission(submissions: Submission[], record: VersionState | undefined, version: string): { draft: Submission | undefined; cancel: Submission | undefined } {
  let cancel: Submission | undefined;
  for (const submission of submissions.filter((candidate) => candidate.state !== "READY_FOR_REVIEW")) {
    if (submission.state === "UNRESOLVED_ISSUES") throw new Error(`App Review left issues on review submission ${submission.id}: answer them and resubmit, or cancel that submission, in App Store Connect, then re-run`);
    if (!record || !inReview(record) || !submission.items.includes(record.id)) throw new Error(`Review submission ${submission.id} is ${submission.state} on App Store Connect and does not hold version ${version}: wait for App Review to finish it, then re-run`);
    const others = otherItems(submission.items, record.id);
    if (others > 0) throw new Error(`Review submission ${submission.id} (${submission.state}) holds ${others} item(s) besides version ${version}, which cancelling it for this release would withdraw: wait for App Review to finish it, then re-run`);
    cancel = submission;
  }
  if (record && inReview(record) && !cancel) throw new Error(`Version ${version} is ${stateOf(record)}, but no review submission in review holds it: cancel its review in App Store Connect, then re-run`);
  const drafts = submissions.filter((candidate) => candidate.state === "READY_FOR_REVIEW");
  const mine = record && drafts.find((draft) => draft.items.includes(record.id));
  const draft = mine ?? drafts.find((candidate) => candidate.items.length === 0);
  const others = otherItems(draft?.items ?? [], record?.id);
  if (draft && others > 0) throw new Error(`The open review submission ${draft.id} on App Store Connect holds ${others} item(s) besides version ${version}, which App Review would take with it: submit or remove them there, then re-run`);
  if (!draft && drafts.length > 0) throw new Error(`The open review submissions ${drafts.map((candidate) => candidate.id).join(", ")} on App Store Connect hold other items and none holds version ${version}: submit or remove them there, then re-run`);
  return { draft, cancel };
}

function keyPem(): string {
  const raw = requiredEnv("ASC_KEY_P8");
  const pem = raw.includes("BEGIN PRIVATE KEY") ? raw : Buffer.from(raw, "base64").toString("utf8");
  if (!pem.includes("BEGIN PRIVATE KEY")) throw new Error("ASC_KEY_P8 is neither a PEM private key nor its base64");
  return pem;
}

export async function asc(path: string, method = "GET", body?: unknown): Promise<Page | null> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt("ES256", keyPem(), { iss: requiredEnv("ASC_ISSUER_ID"), iat: now, exp: now + 600, aud: "appstoreconnect-v1" }, { kid: requiredEnv("ASC_KEY_ID") });
  return requestJson<Page>(path.startsWith("https://") ? path : `${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function list(path: string): Promise<{ data: Resource[]; included: Resource[] }> {
  const data: Resource[] = [];
  const included: Resource[] = [];
  for (let next: string | undefined = path; next !== undefined;) {
    const page: Page | null = await asc(next);
    data.push(...[page?.data ?? []].flat());
    included.push(...(page?.included ?? []));
    next = page?.links?.next;
  }
  return { data, included };
}

export async function one(path: string, method: string, body: unknown): Promise<Resource> {
  const page = await asc(path, method, body);
  const resource = page && !Array.isArray(page.data) ? page.data : undefined;
  if (!resource) throw new Error(`${method} ${path} returned no resource`);
  return resource;
}

export async function appId(): Promise<string> {
  const { data } = await list(`/v1/apps?${query({ "filter[bundleId]": APP_BUNDLE_ID, limit: "1" })}`);
  const id = data.find((app) => text(app, "bundleId") === APP_BUNDLE_ID)?.id;
  if (!id) throw new Error(`No App Store Connect app found for bundleId ${APP_BUNDLE_ID}`);
  return id;
}

export async function versions(app: string): Promise<VersionState[]> {
  const { data, included } = await list(`/v1/apps/${app}/appStoreVersions?${query({ "filter[platform]": "IOS", "fields[appStoreVersions]": "versionString,appStoreState,appVersionState,build", include: "build", "fields[builds]": "version,uploadedDate", limit: "200" })}`);
  return data.map((version) => {
    const buildId = refs(version, "build")[0]?.id;
    const build = included.find((candidate) => candidate.type === "builds" && candidate.id === buildId);
    return { id: version.id, versionString: text(version, "versionString") ?? "", appStoreState: text(version, "appStoreState"), appVersionState: text(version, "appVersionState"), buildId, buildNumber: text(build, "version"), buildUploaded: text(build, "uploadedDate") };
  });
}

async function profiles(): Promise<Profile[]> {
  const { data, included } = await list(`/v1/profiles?${query({
    "filter[profileType]": "IOS_APP_STORE",
    "filter[profileState]": "ACTIVE",
    include: "bundleId,certificates",
    "fields[profiles]": "name,uuid,profileContent,expirationDate,bundleId,certificates",
    "fields[bundleIds]": "identifier",
    "fields[certificates]": "serialNumber",
    "limit[certificates]": "50",
    limit: "200",
  })}`);
  const find = (ref: Ref): Resource | undefined => included.find((resource) => resource.type === ref.type && resource.id === ref.id);
  return data.map((profile) => ({
    name: text(profile, "name") ?? "",
    uuid: text(profile, "uuid") ?? "",
    content: text(profile, "profileContent") ?? "",
    expires: text(profile, "expirationDate") ?? "",
    bundleId: text(find(refs(profile, "bundleId")[0] ?? { id: "", type: "" }), "identifier") ?? "",
    serials: refs(profile, "certificates").flatMap((ref) => text(find(ref), "serialNumber") ?? []),
  }));
}

/** The items of a review submission, by App Store version id (undefined for any other kind of item). */
async function submissionItems(id: string): Promise<(string | undefined)[]> {
  const items = await list(`/v1/reviewSubmissions/${id}/items?${query({ include: "appStoreVersion", "fields[reviewSubmissionItems]": "appStoreVersion", "fields[appStoreVersions]": "versionString", limit: "200" })}`);
  return items.data.map((item) => refs(item, "appStoreVersion")[0]?.id);
}

/** What submit changes on App Store Connect, read and checked before anything changes there. */
async function reviewPlan(app: string, all: VersionState[], version: string): Promise<{ record: VersionState | undefined; draft: Submission | undefined; cancel: Submission | undefined }> {
  const record = versionRecord(all, version);
  const states = "READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES";
  const found = await list(`/v1/reviewSubmissions?${query({ "filter[app]": app, "filter[platform]": "IOS", "filter[state]": states, "fields[reviewSubmissions]": "state", limit: "20" })}`);
  const submissions: Submission[] = [];
  for (const submission of found.data) submissions.push({ id: submission.id, state: text(submission, "state") ?? "", items: await submissionItems(submission.id) });
  return { record, ...planSubmission(submissions, record, version) };
}

/** Cancels `submission`, the review of `record` this newer release replaces, and waits until the version takes a build. */
async function withdraw(submission: Submission, record: VersionState): Promise<void> {
  await one(`/v1/reviewSubmissions/${submission.id}`, "PATCH", { data: { type: "reviewSubmissions", id: submission.id, attributes: { canceled: true } } });
  console.log(`Cancelled review submission ${submission.id} of version ${record.versionString} (${stateOf(record)}): this newer release replaces it`);
  for (const deadline = Date.now() + 10 * 60_000; ;) {
    const version = await one(`/v1/appStoreVersions/${record.id}?${query({ "fields[appStoreVersions]": "appStoreState,appVersionState" })}`, "GET", undefined);
    const state: VersionState = { ...record, appStoreState: text(version, "appStoreState"), appVersionState: text(version, "appVersionState") };
    const left = text(await one(`/v1/reviewSubmissions/${submission.id}?${query({ "fields[reviewSubmissions]": "state" })}`, "GET", undefined), "state");
    if (isEditable(state) && !["WAITING_FOR_REVIEW", "IN_REVIEW", "CANCELING"].includes(left ?? "")) return;
    if (Date.now() > deadline) throw new Error(`Version ${record.versionString} is ${stateOf(state)} and submission ${submission.id} ${left ?? "in an unknown state"} ten minutes after the cancel: re-run this job once App Store Connect shows the version as Developer Rejected`);
    await Bun.sleep(15_000);
  }
}

async function prepare(): Promise<void> {
  const tag = requiredEnv("RELEASE_TAG");
  // re-running this job alone skips verify: a newer release out since then must not be replaced by this one
  const release = await requireNewestRelease(tag);
  const requested = process.env["APP_BUILD"] ?? "";
  const certificates = readFileSync(requiredEnv("DIST_CERT_PEM"), "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (certificates.length !== 1) throw new Error(`IOS_DIST_CERT_P12 must hold one distribution certificate, not ${certificates.length}`);
  const serial = new X509Certificate(certificates[0]!).serialNumber;
  const app = await appId();
  const all = await versions(app);
  const explicit = process.env["APP_VERSION"] ?? "";
  const submitting = process.env["SUBMIT"] === "true";
  // a version in review takes this build only when it goes to App Review, which then replaces that review
  const version = marketingVersion(explicit, requiredEnv("PROJECT_VERSION"), all, submitting);
  if (submitting) {
    // a fresh run of a tag already out would send the same app to App Review again as the next version
    const shipped = explicit === "" ? shippedSince(all, release.published_at ?? "") : undefined;
    if (shipped) throw new Error(`${tag} has shipped: version ${shipped.versionString} (${stateOf(shipped)}) holds a build uploaded after its release came out. Pass a version input to submit it again anyway`);
    // what submit would refuse fails now, before the archive and the upload
    await reviewPlan(app, all, version);
  }
  let build: number;
  if (requested === "") {
    build = nextBuildNumber((await list(`/v1/builds?${query({ "filter[app]": app, "fields[builds]": "version", limit: "200" })}`)).data.map((candidate) => text(candidate, "version") ?? ""));
  } else {
    const taken = await list(`/v1/builds?${query({ "filter[app]": app, "filter[preReleaseVersion.platform]": "IOS", "filter[preReleaseVersion.version]": version, "filter[version]": requested, limit: "1" })}`);
    if (taken.data.length > 0) throw new Error(`Build ${version} (${requested}) already exists on App Store Connect: pass a higher build_number, or none`);
    build = Number(requested);
  }
  const available = await profiles();
  const dir = requiredEnv("PROFILE_DIR");
  mkdirSync(dir, { recursive: true });
  const picked = [APP_BUNDLE_ID, NOTIFICATIONS_BUNDLE_ID].map((bundleId) => pickProfile(available, bundleId, serial));
  for (const profile of picked) writeFileSync(join(dir, `${profile.uuid}.mobileprovision`), Buffer.from(profile.content, "base64"), { mode: 0o600 });
  console.log(`Build ${version} (${build}); profiles ${picked.map((profile) => `"${profile.name}"`).join(" and ")}`);
  writeOutputs({ version, build_number: String(build), app_profile: picked[0]!.name, notifications_profile: picked[1]!.name });
}

async function validBuild(app: string, version: string, build: string, deadline: number): Promise<Resource> {
  const path = `/v1/builds?${query({ "filter[app]": app, "filter[version]": build, "filter[preReleaseVersion.version]": version, "filter[preReleaseVersion.platform]": "IOS", limit: "1" })}`;
  while (Date.now() < deadline) {
    const found = (await list(path)).data[0];
    const state = text(found, "processingState");
    if (found && state === "VALID") return found;
    if (state === "FAILED" || state === "INVALID") throw new Error(`Build ${version} (${build}) is ${state} on App Store Connect`);
    console.log(`Build ${version} (${build}) is ${state ?? "not on App Store Connect yet"}; asking again in 30 s`);
    await Bun.sleep(30_000);
  }
  throw new Error(`Build ${version} (${build}) was not valid in time`);
}

export async function submit(): Promise<void> {
  const version = requiredEnv("APP_VERSION");
  const build = requiredEnv("APP_BUILD");
  const notes = { en: requiredEnv("RELEASE_NOTES"), ko: requiredEnv("RELEASE_NOTES_KO") };
  checkNotes(notes);
  const app = await appId();
  const found = await validBuild(app, version, build, Date.now() + Number(process.env["WAIT_MINUTES"] ?? "60") * 60_000);
  // re-running this job alone skips verify and prepare: a newer release out since then must not be replaced
  await requireNewestRelease(requiredEnv("RELEASE_TAG"));
  const all = await versions(app);
  // the version's own record may hold a build already. A retry after Apple took the submission but its answer never
  // came finds this build in review: nothing to do. A newer build, in review or on a version still being prepared (a
  // later run of the same tag uploaded it), is never replaced by this one, nor is one that cannot be told.
  const holding = all.find((candidate) => candidate.versionString === version && (inReview(candidate) || (isEditable(candidate) && candidate.buildId !== undefined)));
  const held = holding && reviewedBuild(holding, found.id, build);
  if (held === "this" && inReview(holding!)) {
    console.log(`${version} (${build}) is already in App Review (${stateOf(holding!)}): nothing to do`);
    return;
  }
  if (held === "newer") throw new Error(`Version ${version} is ${stateOf(holding!)} with build ${holding!.buildNumber ?? "that cannot be told"}, not older than ${build}: this run does not replace it`);
  const { record, draft, cancel } = await reviewPlan(app, all, version);
  if (cancel && record) await withdraw(cancel, record);
  if (found.attributes?.["usesNonExemptEncryption"] == null) {
    await asc(`/v1/builds/${found.id}`, "PATCH", { data: { type: "builds", id: found.id, attributes: { usesNonExemptEncryption: false } } });
  }
  const versionId = record
    ? (await one(`/v1/appStoreVersions/${record.id}`, "PATCH", { data: { type: "appStoreVersions", id: record.id, attributes: { releaseType: "AFTER_APPROVAL" } } })).id
    : (await one("/v1/appStoreVersions", "POST", { data: { type: "appStoreVersions", attributes: { versionString: version, releaseType: "AFTER_APPROVAL", platform: "IOS" }, relationships: { app: { data: { type: "apps", id: app } } } } })).id;
  const localizations = await list(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?${query({ "fields[appStoreVersionLocalizations]": "locale", limit: "200" })}`);
  for (const localization of localizations.data) {
    await asc(`/v1/appStoreVersionLocalizations/${localization.id}`, "PATCH", { data: { type: "appStoreVersionLocalizations", id: localization.id, attributes: { whatsNew: whatsNew(text(localization, "locale") ?? "", notes) } } });
  }
  await asc(`/v1/appStoreVersions/${versionId}/relationships/build`, "PATCH", { data: { type: "builds", id: found.id } });
  const submission = draft ?? await one("/v1/reviewSubmissions", "POST", { data: { type: "reviewSubmissions", attributes: { platform: "IOS" }, relationships: { app: { data: { type: "apps", id: app } } } } });
  if (!draft?.items.includes(versionId)) {
    await one("/v1/reviewSubmissionItems", "POST", { data: { type: "reviewSubmissionItems", relationships: { reviewSubmission: { data: { type: "reviewSubmissions", id: submission.id } }, appStoreVersion: { data: { type: "appStoreVersions", id: versionId } } } } });
  }
  // App Store Connect can change while this runs: submit only what was checked, this version alone
  const now = await submissionItems(submission.id);
  if (!now.includes(versionId) || otherItems(now, versionId) > 0) throw new Error(`Review submission ${submission.id} changed during this run: it holds ${otherItems(now, versionId)} item(s) besides version ${version}${now.includes(versionId) ? "" : ", and not that version"}. Nothing was submitted: remove those items there, then re-run`);
  // and only this run's build: another run of the same version can attach its own meanwhile
  const attached = (await asc(`/v1/appStoreVersions/${versionId}/relationships/build`))?.data;
  const attachedId = attached && !Array.isArray(attached) ? attached.id : undefined;
  if (attachedId !== found.id) throw new Error(`Version ${version} holds build ${attachedId ?? "none"}, not this run's ${build} (${found.id}): another run attached it during this one. Nothing was submitted`);
  await one(`/v1/reviewSubmissions/${submission.id}`, "PATCH", { data: { type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } } });
  console.log(`Submitted ${version} (${build}) for App Review (review submission ${submission.id}); it is released once approved`);
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "prepare") await prepare();
  else if (command === "submit") await submit();
  else throw new Error(`Usage: bun scripts/app-store-connect.ts prepare|submit (got ${command ?? "nothing"})`);
}
