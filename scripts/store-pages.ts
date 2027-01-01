/**
 * Brings the app's pages in the stores to what apps/mobile/store says, for .github/workflows/store-pages.yml:
 *   ios      App Store Connect, on the version being prepared (made when there is none, as the submission makes it, which
 *            then ships into it): the descriptions, the pictures of the English page and of every other language that has
 *            its own, and the notes for App Review
 *   android  Google Play, sent for review together with what is in review there: the name, the descriptions and the
 *            pictures of each language
 * CHECK=true only says what differs. What a page has already is left alone, so a run that stopped halfway is run again.
 * A language that a store has and apps/mobile/store does not keeps its words.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appId, asc, isEditable, isLive, list, marketingVersion, one, query, refs, type Resource, stateOf, text, versionRecord, versions, type VersionState } from "./app-store-connect.ts";
import { accessToken, commitRefusal, inReviewBehavior, newEdit, PACKAGE, publisher, UPLOAD } from "./google-play.ts";
import { requestJson, StoreApiError } from "./store-api.ts";

const ROOT = join(import.meta.dir, "..");
const STORE = join(ROOT, "apps/mobile/store");
const LANGUAGE = "en-US";

/** The quotation that follows the line starting with `label`, its lines joined as they are read: a page breaks its own. */
export function quoted(markdown: string, label: string): string {
  const lines = markdown.split("\n");
  const at = lines.findIndex((line) => line.startsWith(label));
  const from = lines.findIndex((line, index) => index > at && line.startsWith(">"));
  if (at < 0 || from < 0 || lines.slice(at + 1, from).some((line) => line.trim() !== "")) throw new Error(`apps/mobile/store has no quotation after "${label}"`);
  const told: string[] = [];
  for (const line of lines.slice(from)) {
    if (!line.startsWith(">")) break;
    const words = line.slice(1).trim();
    const last = told.at(-1);
    if (words === "" || !last || /^[-•] /.test(words)) told.push(words);
    else told[told.length - 1] = `${last} ${words}`;
  }
  return told.join("\n").trim();
}

/** The code that follows `label` on its line. */
export function coded(markdown: string, label: string): string {
  const found = markdown.split("\n").find((line) => line.startsWith(label))?.slice(label.length).match(/`([^`]+)`/)?.[1];
  if (!found) throw new Error(`apps/mobile/store names nothing after "${label}"`);
  return found;
}

function within(what: string, words: string, most: number): string {
  if (words.length > most) throw new Error(`${what} is ${words.length} characters, above the ${most} the store takes`);
  return words;
}

export interface Picture { file: string; bytes: Buffer; sha256: string; width: number; height: number }

/** The PNGs of `folder` by name, which is the order a page shows them in. */
export function pictures(folder: string): Picture[] {
  return readdirSync(folder).filter((file) => file.endsWith(".png")).sort().map((file) => {
    const bytes = readFileSync(join(folder, file));
    return { file, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  });
}

const told = (file: string): string => readFileSync(join(STORE, file), "utf8");

/** Both stores have the same Korean text. */
const korean = (): string => within("The Korean description", quoted(told("ko.md"), "**Full description**"), 4000);

export function iosPage(): { descriptions: Record<string, string>; notes: string; pictures: Picture[] } {
  return {
    descriptions: { [LANGUAGE]: within("The description", quoted(told("ios.md"), "**Description:**"), 4000), ko: korean() },
    notes: within("The notes for App Review", quoted(told("ios.md"), "- Notes:"), 4000),
    pictures: pictures(join(STORE, "ios")),
  };
}

export interface Listing { words: { title: string; shortDescription: string; fullDescription: string }; pictures: Picture[] }

export function androidPages(): Record<string, Listing> {
  const file = told("android.md");
  const title = within("The app name", coded(file, "**App name**"), 30);
  const short = (from: string): string => within("The short description", quoted(from, "**Short description**"), 80);
  return {
    [LANGUAGE]: { words: { title, shortDescription: short(file), fullDescription: within("The full description", quoted(file, "**Full description:**"), 4000) }, pictures: pictures(join(STORE, "android/screenshots")) },
    "ko-KR": { words: { title, shortDescription: short(told("ko.md")), fullDescription: korean() }, pictures: pictures(join(STORE, "android/screenshots/ko-KR")) },
  };
}

const projectVersion = (): string => {
  const found = readFileSync(join(ROOT, "apps/mobile/ios/App/App.xcodeproj/project.pbxproj"), "utf8").match(/MARKETING_VERSION = ([\d.]+);/)?.[1];
  if (!found) throw new Error("The Xcode project names no MARKETING_VERSION");
  return found;
};

interface ReferenceData {
  imageSpecs?: { specId: string; dimensions: { minWidth: number; maxWidth: number; minHeight: number; maxHeight: number } }[];
  placementTypes?: { placementTypeId: string; specMappings: { placementGroupId: string; specs: string[] }[] }[];
}

/** The group of devices whose screenshots have the size of `picture`, as Apple's catalog has it today. */
export function groupOf(picture: Pick<Picture, "file" | "width" | "height">, catalog: ReferenceData): string {
  const specs = (catalog.imageSpecs ?? []).filter(({ dimensions: d }) => d.minWidth <= picture.width && picture.width <= d.maxWidth && d.minHeight <= picture.height && picture.height <= d.maxHeight).map((spec) => spec.specId);
  const groups = (catalog.placementTypes ?? []).filter((type) => type.placementTypeId === "APP_SCREENSHOT").flatMap((type) => type.specMappings).filter((mapping) => mapping.specs.some((spec) => specs.includes(spec))).map((mapping) => mapping.placementGroupId);
  if (groups.length !== 1) throw new Error(`${picture.file} (${picture.width} x ${picture.height}) fits ${groups.length === 0 ? "no device" : groups.join(" and ")} of App Store Connect's catalog`);
  return groups[0]!;
}

/** What the asset library calls `picture`: another picture of the same file name is another name. */
export const referenceName = (picture: Pick<Picture, "file" | "sha256">): string => `${picture.file} ${picture.sha256.slice(0, 16)}`;

const PROCESSING = ["AWAITING_UPLOAD", "UPLOAD_COMPLETE"];
const UNUSABLE = ["AWAITING_UPLOAD", "FAILED", "REJECTED", "ARCHIVED"];

/** Uploads `picture` to the app's asset library, and returns its id there once Apple has read it. */
async function uploaded(picture: Picture, library: string): Promise<string> {
  const image = await one("/v1/appAssetLibraryImages", "POST", { data: {
    type: "appAssetLibraryImages",
    attributes: { fileName: picture.file, fileSize: picture.bytes.length, category: "APP_SCREENSHOTS_AND_PREVIEWS", referenceName: referenceName(picture) },
    relationships: { assetLibrary: { data: { type: "appAssetLibraries", id: library } } },
  } });
  const parts = (image.attributes?.["uploadOperations"] ?? []) as { method: string; url: string; offset: number; length: number; requestHeaders?: { name: string; value: string }[] }[];
  if (parts.length === 0) throw new Error(`App Store Connect says nowhere to send ${picture.file}`);
  for (const part of parts) {
    // the address is a secret of its own for as long as it lasts: it stays out of the message
    const answer = await fetch(part.url, { method: part.method, headers: Object.fromEntries((part.requestHeaders ?? []).map(({ name, value }) => [name, value])), body: new Uint8Array(picture.bytes.subarray(part.offset, part.offset + part.length)), signal: AbortSignal.timeout(120_000) });
    if (!answer.ok) throw new Error(`Sending ${picture.file} to App Store Connect returned HTTP ${answer.status}`);
  }
  await one(`/v1/appAssetLibraryImages/${image.id}`, "PATCH", { data: { type: "appAssetLibraryImages", id: image.id, attributes: { uploaded: true } } });
  return image.id;
}

async function ready(image: string, file: string): Promise<void> {
  const end = Date.now() + 10 * 60_000;
  for (;;) {
    const found = await one(`/v1/appAssetLibraryImages/${image}?${query({ "fields[appAssetLibraryImages]": "state,stateDetails" })}`, "GET", undefined);
    const state = text(found, "state") ?? "";
    if (state === "FAILED") throw new Error(`App Store Connect refused ${file}: ${JSON.stringify(found.attributes?.["stateDetails"] ?? null)}`);
    if (!PROCESSING.includes(state)) return;
    if (Date.now() > end) throw new Error(`App Store Connect was still reading ${file} after 10 minutes`);
    await Bun.sleep(3000);
  }
}

interface Placed { id: string; group: string; image: string; name: string }

/** The screenshots of a language's page, in the order it shows them. */
async function placements(localization: string): Promise<Placed[]> {
  const { data, included } = await list(`/v1/appStoreVersionLocalizations/${localization}/placements?${query({ "filter[placementType]": "APP_SCREENSHOT", sort: "placementGroupPosition", include: "image", "fields[appAssetLibraryPlacements]": "placementGroup,image", "fields[appAssetLibraryImages]": "referenceName,fileName", limit: "200" })}`);
  return data.map((placement) => {
    const image = refs(placement, "image")[0]?.id ?? "";
    const shown = included.find((candidate) => candidate.type === "appAssetLibraryImages" && candidate.id === image);
    return { id: placement.id, group: text(placement, "placementGroup") ?? "", image, name: text(shown, "referenceName") ?? text(shown, "fileName") ?? image };
  });
}

/** The details for App Review of `version`, or undefined where it has none yet. */
async function reviewDetail(version: string): Promise<Resource | undefined> {
  try {
    return [(await asc(`/v1/appStoreVersions/${version}/appStoreReviewDetail`))?.data ?? []].flat()[0];
  } catch (error) {
    if (error instanceof StoreApiError && error.status === 404) return undefined;
    throw error;
  }
}

/** The version whose page is written: the one being prepared, else the one the next submission would make. */
async function prepared(app: string, all: VersionState[], check: boolean): Promise<{ id: string; name: string }> {
  const open = all.find(isEditable);
  if (open) return { id: open.id, name: `${open.versionString} (${stateOf(open)})` };
  const live = all.find(isLive);
  const version = marketingVersion("", projectVersion(), all);
  const other = versionRecord(all, version);
  if (other) throw new Error(`Version ${version} is ${stateOf(other)} on App Store Connect: its page takes no change`);
  if (check) {
    if (!live) throw new Error("App Store Connect has no version to compare with");
    return { id: live.id, name: `${live.versionString}, on sale; ${version} would be made` };
  }
  const made = await one("/v1/appStoreVersions", "POST", { data: { type: "appStoreVersions", attributes: { versionString: version, releaseType: "AFTER_APPROVAL", platform: "IOS" }, relationships: { app: { data: { type: "apps", id: app } } } } });
  return { id: made.id, name: `${version}, new` };
}

export async function ios(check: boolean): Promise<string[]> {
  const page = iosPage();
  const said: string[] = [];
  const say = (line: string): void => { said.push(line); console.log(line); };
  const app = await appId();
  // everything that could stop the run is asked before the first change
  const catalog = (await list(`/v1/appAssetLibraryRefData?${query({ "fields[appAssetLibraryRefData]": "imageSpecs,placementTypes" })}`)).data[0]?.attributes as ReferenceData | undefined;
  const groups = Map.groupBy(page.pictures, (picture) => groupOf(picture, catalog ?? {}));
  const library = (await one(`/v1/apps/${app}/assetLibrary`, "GET", undefined)).id;
  const all = await versions(app);
  const version = await prepared(app, all, check);
  say(`Version ${version.name}`);

  const detail = await reviewDetail(version.id);
  if (text(detail, "notes") === page.notes) say("Notes for App Review: as they should be");
  else {
    say(`Notes for App Review: ${check ? "differ" : "written"}`);
    if (!check && detail) await one(`/v1/appStoreReviewDetails/${detail.id}`, "PATCH", { data: { type: "appStoreReviewDetails", id: detail.id, attributes: { notes: page.notes } } });
    else if (!check) {
      const live = all.find(isLive);
      const before = (live && await reviewDetail(live.id))?.attributes ?? {};
      const contact = Object.fromEntries(["contactFirstName", "contactLastName", "contactPhone", "contactEmail"].map((key) => [key, before[key]]));
      if (Object.values(contact).some((value) => !value)) throw new Error("The version on sale names no contact for App Review to take over: fill in App Review Information in App Store Connect, then run this again");
      await one("/v1/appStoreReviewDetails", "POST", { data: { type: "appStoreReviewDetails", attributes: { ...contact, demoAccountRequired: false, notes: page.notes }, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: version.id } } } } }).catch((error: unknown) => {
        // Apple's answer may repeat the name and the phone number, and this log is public
        throw error instanceof StoreApiError ? new Error(`App Store Connect took no details for App Review (HTTP ${error.status}): fill in App Review Information there, then run this again`) : error;
      });
    }
  }

  const kept = (await list(`/v1/appAssetLibraries/${library}/images?${query({ "filter[category]": "APP_SCREENSHOTS_AND_PREVIEWS", "fields[appAssetLibraryImages]": "referenceName,state", limit: "200" })}`)).data;
  const images = new Map(kept.filter((image) => !UNUSABLE.includes(text(image, "state") ?? "")).map((image) => [text(image, "referenceName") ?? "", image.id]));
  const languages = (await list(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?${query({ "fields[appStoreVersionLocalizations]": "locale,description", limit: "200" })}`)).data;
  if (!languages.some((language) => text(language, "locale") === LANGUAGE)) throw new Error(`Version ${version.name} has no page in ${LANGUAGE}`);
  for (const language of languages) {
    const locale = text(language, "locale") ?? language.id;
    const description = page.descriptions[locale];
    if (description === undefined) say(`${locale} description: not in apps/mobile/store, left as it is`);
    else {
      const same = text(language, "description") === description;
      say(`${locale} description: ${same ? "as it should be" : check ? "differs" : "written"}`);
      if (!same && !check) await one(`/v1/appStoreVersionLocalizations/${language.id}`, "PATCH", { data: { type: "appStoreVersionLocalizations", id: language.id, attributes: { description } } });
    }
    const before = await placements(language.id);
    for (const group of new Set(before.map((placed) => placed.group))) if (!groups.has(group)) say(`${locale} ${group}: ${before.filter((placed) => placed.group === group).length} picture(s) that apps/mobile/store does not have, left as they are`);
    for (const [group, wanted] of groups) {
      const names = wanted.map(referenceName);
      const old = before.filter((placed) => placed.group === group);
      // a language without pictures of its own shows the English ones
      if (locale !== LANGUAGE && old.length === 0) continue;
      if (Bun.deepEquals(old.map((placed) => placed.name), names)) { say(`${locale} ${group}: as it should be`); continue; }
      say(`${locale} ${group}: ${old.map((placed) => placed.name).join(", ") || "nothing"} ${check ? "instead of" : "replaced by"} ${names.join(", ")}`);
      if (check) continue;
      for (const picture of wanted.filter((candidate) => !images.has(referenceName(candidate)))) images.set(referenceName(picture), await uploaded(picture, library));
      for (const picture of wanted) await ready(images.get(referenceName(picture))!, picture.file);
      const placed = new Map(old.map(({ name, id }) => [name, id]));
      for (const name of names) {
        if (placed.has(name)) continue;
        placed.set(name, (await one("/v1/appAssetLibraryPlacements", "POST", { data: {
          type: "appAssetLibraryPlacements",
          attributes: { placementType: "APP_SCREENSHOT", placementGroup: group },
          relationships: { image: { data: { type: "appAssetLibraryImages", id: images.get(name)! } }, appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: language.id } } },
        } })).id);
      }
      // the old ones go last, so the page has pictures wherever a run stops
      for (const { id } of old.filter((candidate) => !names.includes(candidate.name))) await asc(`/v1/appAssetLibraryPlacements/${id}`, "DELETE");
      await asc("/v1/appAssetLibraryPlacementOrderingRequests", "POST", { data: {
        type: "appAssetLibraryPlacementOrderingRequests",
        attributes: { placementGroup: group },
        relationships: { orderedPlacements: { data: names.map((name) => ({ type: "appAssetLibraryPlacements", id: placed.get(name)! })) }, appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: language.id } } },
      } });
      const after = (await placements(language.id)).filter((candidate) => candidate.group === group).map((candidate) => candidate.name);
      if (!Bun.deepEquals(after, names)) throw new Error(`${locale} ${group} shows ${after.join(", ") || "nothing"} and not ${names.join(", ")}`);
    }
  }
  return said;
}

export async function android(check: boolean): Promise<string[]> {
  const pages = androidPages();
  const said: string[] = [];
  const say = (line: string): void => { said.push(line); console.log(line); };
  const token = await accessToken();
  const play = publisher(token);
  const edit = await newEdit(play);
  let changed = false;
  try {
    const languages = ((await play<{ listings?: { language: string }[] }>(`/edits/${edit}/listings`))?.listings ?? []).map(({ language }) => language);
    for (const language of languages) if (!(language in pages)) say(`${language}: not in apps/mobile/store, left as it is`);
    for (const [language, page] of Object.entries(pages)) {
      if (!languages.includes(language)) throw new Error(`Google Play has no page in ${language}: add it in Play Console, then run this again`);
      const listing = `/edits/${edit}/listings/${language}`;
      const now: Record<string, unknown> = await play<Record<string, unknown>>(listing) ?? {};
      const different = Object.fromEntries(Object.entries(page.words).filter(([key, words]) => now[key] !== words));
      say(`${language} texts: ${Object.keys(different).length === 0 ? "as they should be" : `${Object.keys(different).join(", ")} ${check ? "differ" : "written"}`}`);
      if (Object.keys(different).length > 0) {
        changed = true;
        if (!check) await play(listing, "PATCH", { language, ...different });
      }
      const shown = (await play<{ images?: { sha256?: string }[] }>(`${listing}/phoneScreenshots`))?.images ?? [];
      if (Bun.deepEquals(shown.map((image) => image.sha256), page.pictures.map((picture) => picture.sha256))) { say(`${language} phone pictures: as they should be`); continue; }
      say(`${language} phone pictures: ${shown.length} ${check ? "instead of" : "replaced by"} ${page.pictures.map((picture) => picture.file).join(", ")}`);
      changed = true;
      if (check) continue;
      await play(`${listing}/phoneScreenshots`, "DELETE");
      for (const picture of page.pictures) {
        const sent = await requestJson<{ image?: { sha256?: string } }>(`${UPLOAD}${listing}/phoneScreenshots?uploadType=media`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" }, body: new Uint8Array(picture.bytes), timeoutMs: 120_000 });
        if (sent?.image?.sha256 !== picture.sha256) throw new Error(`Google Play read ${picture.file} as ${sent?.image?.sha256 ?? "nothing"}, not ${picture.sha256}`);
      }
    }
    if (check || !changed) await play(`/edits/${edit}`, "DELETE");
    else {
      await play(`/edits/${edit}:commit?${new URLSearchParams({ changesInReviewBehavior: inReviewBehavior("production") })}`, "POST");
      say(`Sent the page of ${PACKAGE} for review`);
    }
  } catch (error) {
    await play(`/edits/${edit}`, "DELETE").catch(() => undefined);
    // the edit takes every change, and only its commit asks whether the account may make them
    if (error instanceof StoreApiError && error.status === 403 && error.body.includes("PERMISSION_DENIED")) throw new Error("Google Play does not let this service account change the store page, and nothing was changed: in Play Console > Users and permissions give it Manage store presence for this app, then run this again", { cause: error });
    const refusal = commitRefusal(error);
    throw refusal ? new Error(refusal, { cause: error }) : error;
  }
  return said;
}

if (import.meta.main) {
  const check = process.env["CHECK"] === "true";
  const store = process.argv[2];
  if (store === "ios") await ios(check);
  else if (store === "android") await android(check);
  else throw new Error(`Usage: bun scripts/store-pages.ts ios|android (got ${store ?? "nothing"})`);
}
