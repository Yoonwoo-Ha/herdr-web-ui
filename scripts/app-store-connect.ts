/**
 * App Store Connect for .github/workflows/ios-testflight.yml (apps/mobile/store/ios.md), as the API key in ASC_KEY_P8
 * (raw PEM or base64), ASC_KEY_ID and ASC_ISSUER_ID:
 *   prepare  before the archive: refuses RELEASE_TAG unless it is the newest release, picks the version (APP_VERSION
 *            if it is above the live one, else PROJECT_VERSION with its patch raised past every version of its X.Y
 *            that can no longer take a build) and the build number (APP_BUILD, else one above the highest build
 *            uploaded), and writes the active App Store profiles of sh.ovis.app and sh.ovis.app.notifications that
 *            hold the certificate in DIST_CERT_PEM to PROFILE_DIR.
 */
import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, isVersion, nextPatch, requestJson, requiredEnv, requireNewestRelease, signJwt, writeOutputs } from "./store-api.ts";

export const APP_BUNDLE_ID = "sh.ovis.app";
export const NOTIFICATIONS_BUNDLE_ID = "sh.ovis.app.notifications";
const API = "https://api.appstoreconnect.apple.com";
/** App Store version states in which the version can still take a build. */
const EDITABLE = new Set(["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY", "READY_FOR_REVIEW"]);

type Ref = { id: string; type: string };
interface Resource { id: string; type: string; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: Ref | Ref[] | null }> }
interface Page { data: Resource | Resource[]; included?: Resource[]; links?: { next?: string } }

export interface Profile { name: string; uuid: string; content: string; expires: string; bundleId: string; serials: string[] }
export interface VersionState { id: string; versionString: string; appStoreState?: string | undefined; appVersionState?: string | undefined }

const text = (resource: Resource | undefined, key: string): string | undefined => {
  const value = resource?.attributes?.[key];
  return typeof value === "string" ? value : undefined;
};
const refs = (resource: Resource, key: string): Ref[] => [resource.relationships?.[key]?.data ?? []].flat();
const serialOf = (serial: string): string => serial.replace(/^0+/, "").toUpperCase();
const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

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

/**
 * The version to upload: `requested` when given, else `project` with its patch raised past every version of its X.Y
 * that can no longer take a build (one still being prepared can). Either way it must be above every live version, as
 * Apple takes no build of a lower one.
 */
export function marketingVersion(requested: string, project: string, all: VersionState[]): string {
  const version = requested || nextPatch(project, all.filter((candidate) => !isEditable(candidate)).map((candidate) => candidate.versionString));
  const live = all.filter((candidate) => isLive(candidate) && isVersion(candidate.versionString)).map((candidate) => candidate.versionString).sort(compareVersions).at(-1);
  if (live !== undefined && compareVersions(version, live) <= 0) {
    throw new Error(requested
      ? `Version ${requested} is not above ${live}, the version on the App Store: pass a higher version input, or none`
      : `Version ${version} (the project's ${project}, raised) is not above ${live}, the version on the App Store: raise MARKETING_VERSION past it, or pass a version input`);
  }
  return version;
}

function keyPem(): string {
  const raw = requiredEnv("ASC_KEY_P8");
  const pem = raw.includes("BEGIN PRIVATE KEY") ? raw : Buffer.from(raw, "base64").toString("utf8");
  if (!pem.includes("BEGIN PRIVATE KEY")) throw new Error("ASC_KEY_P8 is neither a PEM private key nor its base64");
  return pem;
}

async function asc(path: string): Promise<Page | null> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt("ES256", keyPem(), { iss: requiredEnv("ASC_ISSUER_ID"), iat: now, exp: now + 600, aud: "appstoreconnect-v1" }, { kid: requiredEnv("ASC_KEY_ID") });
  return requestJson<Page>(path.startsWith("https://") ? path : `${API}${path}`, { headers: { Authorization: `Bearer ${jwt}` } });
}

async function list(path: string): Promise<{ data: Resource[]; included: Resource[] }> {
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

async function appId(): Promise<string> {
  const { data } = await list(`/v1/apps?${query({ "filter[bundleId]": APP_BUNDLE_ID, limit: "1" })}`);
  const id = data.find((app) => text(app, "bundleId") === APP_BUNDLE_ID)?.id;
  if (!id) throw new Error(`No App Store Connect app found for bundleId ${APP_BUNDLE_ID}`);
  return id;
}

async function versions(app: string): Promise<VersionState[]> {
  const { data } = await list(`/v1/apps/${app}/appStoreVersions?${query({ "filter[platform]": "IOS", "fields[appStoreVersions]": "versionString,appStoreState,appVersionState", limit: "200" })}`);
  return data.map((version) => ({ id: version.id, versionString: text(version, "versionString") ?? "", appStoreState: text(version, "appStoreState"), appVersionState: text(version, "appVersionState") }));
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

async function prepare(): Promise<void> {
  // re-running this job alone skips verify: a newer release out since then must not be replaced by this one
  await requireNewestRelease(requiredEnv("RELEASE_TAG"));
  const requested = process.env["APP_BUILD"] ?? "";
  const certificates = readFileSync(requiredEnv("DIST_CERT_PEM"), "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (certificates.length !== 1) throw new Error(`IOS_DIST_CERT_P12 must hold one distribution certificate, not ${certificates.length}`);
  const serial = new X509Certificate(certificates[0]!).serialNumber;
  const app = await appId();
  const version = marketingVersion(process.env["APP_VERSION"] ?? "", requiredEnv("PROJECT_VERSION"), await versions(app));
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

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "prepare") await prepare();
  else throw new Error(`Usage: bun scripts/app-store-connect.ts prepare (got ${command ?? "nothing"})`);
}
