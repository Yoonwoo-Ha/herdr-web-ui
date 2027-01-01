import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundProblems, parseWorkflow, root, scriptProblems } from "./shell-workflow-rules.ts";
import { android, androidPages, coded, groupOf, ios, iosPage, quoted, referenceName } from "./store-pages.ts";

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
const saved = { fetch: globalThis.fetch, env: { ...process.env } };
const folders: string[] = [];
function standIn(env: Record<string, string>, answer: (method: string, url: URL, init: RequestInit) => Response | Promise<Response>): void {
  Object.assign(process.env, env);
  globalThis.fetch = (async (url: string, init?: RequestInit) => answer(init?.method ?? "GET", new URL(url), init ?? {})) as typeof globalThis.fetch;
}
afterEach(() => {
  globalThis.fetch = saved.fetch;
  for (const name of Object.keys(process.env)) if (!(name in saved.env)) delete process.env[name];
  Object.assign(process.env, saved.env);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("what apps/mobile/store says", () => {
  test("joins the lines of a quotation as they are read, and keeps its paragraphs and its list", () => {
    const told = "**Words:**\n\n> One line\n> and its rest.\n>\n> How:\n> - first\n>   and more\n> - second\n\n> Another\n";
    expect(quoted(told, "**Words:**")).toBe("One line and its rest.\n\nHow:\n- first and more\n- second");
    expect(quoted("**Words:**\n\n> • first\n>   and more\n> • second\n", "**Words:**")).toBe("• first and more\n• second");
    expect(() => quoted(told, "**Name:**")).toThrow('no quotation after "**Name:**"');
    expect(() => quoted("**Words:**\n\nNone here.\n\n> Another\n", "**Words:**")).toThrow("no quotation");
    expect(coded("**App name** (30 at most): `Ovis for herdr`\n", "**App name**")).toBe("Ovis for herdr");
  });

  test("gives each page whole texts within the store's limits, and pictures of a size the store takes", () => {
    const [apple, google] = [iosPage(), androidPages()];
    expect(apple.descriptions["en-US"]).toStartWith("Ovis puts the herdr terminal multiplexer on your phone. See every coding agent running on your PC, read its conversation,");
    expect(apple.descriptions["en-US"]!.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(3);
    expect(apple.notes).not.toContain("\n");
    expect(Object.entries(google).map(([language, { words }]) => [language, words.title, words.fullDescription.split("\n").filter((line) => line.startsWith("• ")).length])).toEqual([["en-US", "Ovis for herdr", 5], ["ko-KR", "Ovis for herdr", 5]]);
    // one Korean text for both stores
    expect(apple.descriptions["ko"]).toBe(google["ko-KR"]!.words.fullDescription);
    expect(google["ko-KR"]!.words.fullDescription).toContain("요청을 승인하고, 질문에 답하고");
    expect(apple.pictures.map(({ file, width, height }) => `${file} ${width}x${height}`)).toEqual(["ipad-1-connect.png 2064x2752", "ipad-2-chat.png 2064x2752", "iphone-1-connect.png 1320x2868", "iphone-2-chat.png 1320x2868", "iphone-3-workspaces.png 1320x2868"]);
    for (const { pictures } of Object.values(google)) expect(pictures.map(({ file, width, height }) => `${file} ${width}x${height}`)).toEqual(["phone-1-chat.png 1080x1920", "phone-2-workspaces.png 1080x1920", "phone-3-connect.png 1080x1920"]);
    // neither store takes a transparent screenshot: a PNG's colour type is 2 for plain RGB
    for (const { file, bytes } of [...apple.pictures, ...Object.values(google).flatMap(({ pictures }) => pictures)]) expect([file, bytes.subarray(1, 4).toString(), bytes[25]]).toEqual([file, "PNG", 2]);
  });

  test("names the button that leads to the demo as the first screen does", () => {
    const [english, korean] = [...readFileSync(join(root, "apps/web/client/first-words.ts"), "utf8").matchAll(/byAddress: "([^"]+)"/g)].map(([, name]) => name!);
    const [apple, google] = [iosPage(), androidPages()];
    for (const words of [apple.descriptions["en-US"]!, google["en-US"]!.words.fullDescription]) expect(words).toContain(`On the first screen, tap ${english} and type demo`);
    expect(google["ko-KR"]!.words.fullDescription).toContain(`첫 화면에서 "${korean}"를 누르고 demo를 입력하면`);
    // what App Review and Google Play's reviewers are told
    for (const words of [apple.notes, readFileSync(join(root, "apps/mobile/store/android.md"), "utf8")]) expect(words).toContain(`tap ${english} (the last button), type demo in the field`);
  });
});

const IPHONE = "IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE", IPAD = "IPAD_13_PROFILE";
const size = (specId: string, width: number, height: number) => ({ specId, dimensions: { minWidth: width, maxWidth: width, minHeight: height, maxHeight: height } });
const CATALOG = {
  imageSpecs: [size("s-iphone", 1320, 2868), size("s-iphone-old", 1290, 2796), size("s-ipad", 2064, 2752)],
  placementTypes: [
    { placementTypeId: "APP_SCREENSHOT", specMappings: [{ placementGroupId: IPHONE, specs: ["s-iphone-old", "s-iphone"] }, { placementGroupId: IPAD, specs: ["s-ipad"] }] },
    { placementTypeId: "IMESSAGE_APP_SCREENSHOT", specMappings: [{ placementGroupId: "IMESSAGE", specs: ["s-iphone"] }] },
  ],
};

describe("the App Store page against a stand-in App Store Connect", () => {
  const KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  interface Image { id: string; referenceName: string | null; fileName: string; state: string; bytes: number; size: number }
  interface Version { id: string; versionString: string; appVersionState: string; notes?: string | null; contact?: string; pages: { id: string; locale: string; description: string; placed: { id: string; group: string; image: string }[] }[] }
  interface Store { versions: Version[]; images: Image[]; refuses?: string; contactAnswer?: Response }

  /** What the stand-in made so far: no two things have one number, in whichever run they came. */
  let made = 0;

  /** 1.0.8 on sale, and with `next` a 1.0.9 being prepared: both show the pictures of before, which carry no name. */
  function store(next?: string, more: Partial<Store> = {}): Store {
    const old = ["iphone-1-connect.png", "iphone-2-chat.png", "ipad-1-connect.png"].map((fileName, at): Image => ({ id: `old${at}`, referenceName: null, fileName, state: "APPROVED", bytes: 1, size: 1 }));
    const page = (version: string, locale: string) => ({ id: `${version}-${locale}`, locale, description: "As it was.", placed: locale === "ja" ? [] : old.map((image, at) => ({ id: `${version}-${locale}-${at}`, group: image.fileName.startsWith("ipad") ? IPAD : IPHONE, image: image.id })) });
    const version = (id: string, versionString: string, appVersionState: string): Version => ({ id, versionString, appVersionState, notes: "Tap the Tailscale tab.", contact: "+82 10 0000 0000", pages: ["en-US", "ko", "ja"].map((locale) => page(id, locale)) });
    return { versions: [version("v8", "1.0.8", "READY_FOR_DISTRIBUTION"), ...(next ? [version("v9", "1.0.9", next)] : [])], images: old, ...more };
  }

  /** Runs the page against `at`, and returns what it said, each change it made as "METHOD path", and the error. */
  async function run(at: Store, check = false): Promise<{ said: string[]; changes: string[]; error?: Error }> {
    const changes: string[] = [];
    const pageOf = (id: string | undefined) => at.versions.flatMap((version) => version.pages).find((page) => page.id === id)!;
    standIn({ ASC_KEY_P8: KEY, ASC_KEY_ID: "KEY", ASC_ISSUER_ID: "ISSUER" }, (method, url, init) => {
      if (url.hostname === "upload.test") {
        // the address is the whole permission: the token of the account never goes there
        expect(new Headers(init.headers).get("authorization")).toBeNull();
        at.images.find((image) => image.id === url.pathname.slice(1))!.bytes += (init.body as Uint8Array).length;
        return json(null);
      }
      const path = url.pathname.replace("/v1/", ""), [kind, id, part] = path.split("/");
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as { data: { attributes: Record<string, unknown>; relationships: Record<string, { data: { id: string } & { id: string }[] }> } }).data : undefined;
      if (method !== "GET") changes.push(`${method} ${path}`);
      const version = at.versions.find((candidate) => candidate.id === id), image = at.images.find((candidate) => candidate.id === id);
      if (path === "apps") return json({ data: [{ id: "app", type: "apps", attributes: { bundleId: "sh.ovis.app" } }] });
      if (path === "apps/app/assetLibrary") return json({ data: { id: "lib", type: "appAssetLibraries" } });
      if (path === "apps/app/appStoreVersions") return json({ data: at.versions.map(({ id: one, versionString, appVersionState }) => ({ id: one, type: "appStoreVersions", attributes: { versionString, appVersionState } })) });
      if (path === "appAssetLibraryRefData") return json({ data: [{ id: "ref", type: "appAssetLibraryRefData", attributes: CATALOG }] });
      if (path === "appAssetLibraries/lib/images") return json({ data: at.images.map(({ id: one, referenceName: name, state }) => ({ id: one, type: "appAssetLibraryImages", attributes: { referenceName: name, state } })) });
      if (path === "appStoreVersions" && method === "POST") {
        const before = at.versions[0]!;
        at.versions.push({ ...before, id: "made", versionString: String(body!.attributes["versionString"]), appVersionState: "PREPARE_FOR_SUBMISSION", notes: null, pages: before.pages.map((page) => ({ ...page, id: `made-${page.locale}`, placed: page.placed.map((one) => ({ ...one, id: `made-${one.id}` })) })) });
        return json({ data: { id: "made", type: "appStoreVersions" } });
      }
      if (kind === "appStoreVersions" && part === "appStoreReviewDetail") return version!.notes === null ? json({ errors: [] }, 404) : json({ data: { id: `d-${id}`, type: "appStoreReviewDetails", attributes: { notes: version!.notes, contactFirstName: "A", contactLastName: "B", contactPhone: version!.contact, contactEmail: "a@b.c" } } });
      if (path === "appStoreReviewDetails" && method === "POST") {
        if (at.contactAnswer) return at.contactAnswer;
        expect(body!.attributes).toMatchObject({ contactPhone: "+82 10 0000 0000", demoAccountRequired: false });
        at.versions.find((candidate) => candidate.id === body!.relationships["appStoreVersion"]!.data.id)!.notes = String(body!.attributes["notes"]);
        return json({ data: { id: "d-made", type: "appStoreReviewDetails" } });
      }
      if (kind === "appStoreReviewDetails") { at.versions.find((candidate) => `d-${candidate.id}` === id)!.notes = String(body!.attributes["notes"]); return json({ data: { id, type: kind } }); }
      if (kind === "appStoreVersions" && part === "appStoreVersionLocalizations") return json({ data: version!.pages.map(({ id: one, locale, description }) => ({ id: one, type: "appStoreVersionLocalizations", attributes: { locale, description } })) });
      if (kind === "appStoreVersionLocalizations" && part === "placements") {
        expect([url.searchParams.get("sort"), url.searchParams.get("filter[placementType]")]).toEqual(["placementGroupPosition", "APP_SCREENSHOT"]);
        const placed = pageOf(id).placed;
        return json({ data: placed.map((one) => ({ id: one.id, type: "appAssetLibraryPlacements", attributes: { placementGroup: one.group }, relationships: { image: { data: { id: one.image, type: "appAssetLibraryImages" } } } })), included: at.images.map(({ id: one, referenceName: name, fileName }) => ({ id: one, type: "appAssetLibraryImages", attributes: { referenceName: name, fileName } })) });
      }
      if (kind === "appStoreVersionLocalizations") { pageOf(id).description = String(body!.attributes["description"]); return json({ data: { id, type: kind } }); }
      if (path === "appAssetLibraryImages") {
        expect(body!.attributes["category"]).toBe("APP_SCREENSHOTS_AND_PREVIEWS");
        const fresh: Image = { id: `new${made += 1}`, referenceName: String(body!.attributes["referenceName"]), fileName: String(body!.attributes["fileName"]), state: "AWAITING_UPLOAD", bytes: 0, size: Number(body!.attributes["fileSize"]) };
        at.images.push(fresh);
        const half = Math.floor(fresh.size / 2);
        return json({ data: { id: fresh.id, type: "appAssetLibraryImages", attributes: { uploadOperations: [[0, half], [half, fresh.size - half]].map(([offset, length]) => ({ method: "PUT", url: `https://upload.test/${fresh.id}`, offset, length, requestHeaders: [{ name: "Content-Type", value: "image/png" }] })) } } });
      }
      if (kind === "appAssetLibraryImages" && method === "PATCH") {
        expect(body!.attributes).toEqual({ uploaded: true });
        // Apple checks what arrived against the size that was announced
        expect(image!.bytes).toBe(image!.size);
        image!.state = image!.fileName === at.refuses ? "FAILED" : "PREPARE_FOR_SUBMISSION";
        return json({ data: { id, type: kind } });
      }
      if (kind === "appAssetLibraryImages") return json({ data: { id, type: kind, attributes: { state: image!.state, stateDetails: image!.state === "FAILED" ? { errors: [{ code: "ALPHA" }] } : null } } });
      if (path === "appAssetLibraryPlacements") {
        const placed = { id: `p${made += 1}`, group: String(body!.attributes["placementGroup"]), image: body!.relationships["image"]!.data.id };
        pageOf(body!.relationships["appStoreVersionLocalization"]!.data.id).placed.push(placed);
        return json({ data: { id: placed.id, type: "appAssetLibraryPlacements" } });
      }
      if (kind === "appAssetLibraryPlacements" && method === "DELETE") { for (const page of at.versions.flatMap((one) => one.pages)) page.placed = page.placed.filter((one) => one.id !== id); return json(null, 204); }
      if (path === "appAssetLibraryPlacementOrderingRequests") {
        const page = pageOf(body!.relationships["appStoreVersionLocalization"]!.data.id), order = body!.relationships["orderedPlacements"]!.data.map((one) => one.id);
        const rest = page.placed.filter((one) => one.group !== body!.attributes["placementGroup"]);
        page.placed = [...rest, ...order.map((one) => page.placed.find((candidate) => candidate.id === one)!)];
        return json({ data: { id: "order", type: path } });
      }
      return json({ errors: [{ detail: `no route for ${method} ${path}` }] }, 400);
    });
    try {
      return { said: await ios(check), changes };
    } catch (error) {
      return { said: [], changes, error: error as Error };
    }
  }
  const shown = (at: Store, version: string, locale: string, group: string) => at.versions.find((one) => one.id === version)!.pages.find((page) => page.locale === locale)!.placed.filter((one) => one.group === group).map((one) => { const image = at.images.find((candidate) => candidate.id === one.image)!; return image.referenceName ?? image.fileName; });
  const page = iosPage();
  const names = (start: string) => page.pictures.filter((picture) => picture.file.startsWith(start)).map(referenceName);

  test("writes the notes, the description and the pictures on the version being prepared, each picture sent once", async () => {
    const at = store("PREPARE_FOR_SUBMISSION");
    const { error, changes } = await run(at);
    expect(error).toBeUndefined();
    const [sold, next] = at.versions as [Version, Version];
    expect([next.notes, next.pages[0]!.description, next.pages[1]!.description]).toEqual([page.notes, page.descriptions["en-US"]!, page.descriptions["ko"]!]);
    for (const locale of ["en-US", "ko"]) expect([shown(at, "v9", locale, IPHONE), shown(at, "v9", locale, IPAD)]).toEqual([names("iphone"), names("ipad")]);
    // a language with words of its own keeps them, and one without pictures of its own shows the English ones
    expect([next.pages[2]!.description, next.pages[2]!.placed]).toEqual(["As it was.", []]);
    // what is on sale stays as it was
    expect([sold.notes, sold.pages[0]!.description, shown(at, "v8", "en-US", IPHONE)]).toEqual(["Tap the Tailscale tab.", "As it was.", ["iphone-1-connect.png", "iphone-2-chat.png"]]);
    expect(changes.filter((change) => change === "POST appAssetLibraryImages")).toHaveLength(5);
    expect(changes.some((change) => change.startsWith("POST appStoreVersions"))).toBe(false);
    // the page has pictures at every moment: the old ones of a group go once the new ones are there
    const english = changes.slice(0, changes.indexOf("POST appAssetLibraryPlacementOrderingRequests") + 1);
    expect(english.findLastIndex((change) => change === "POST appAssetLibraryPlacements")).toBeLessThan(english.findIndex((change) => change.startsWith("DELETE appAssetLibraryPlacements/")));
    const again = await run(at);
    expect([again.error, again.changes]).toEqual([undefined, []]);
    expect(again.said.every((line) => /^Version|as (it|they) should be$|left as/.test(line))).toBe(true);
  });

  test("makes the version the submission would make where none is being prepared, with the contact of the one on sale", async () => {
    const at = store();
    const { error } = await run(at);
    expect(error).toBeUndefined();
    expect(at.versions.map((version) => version.versionString)).toEqual(["1.0.8", "1.0.9"]);
    expect(at.versions[1]!.notes).toBe(page.notes);
    expect(shown(at, "made", "en-US", IPHONE)).toEqual(names("iphone"));
    // what Apple says to a contact it does not take stays out of the log
    const refused = await run(store(undefined, { contactAnswer: json({ errors: [{ detail: "+82 10 0000 0000 is no phone number" }] }, 409) }));
    expect(refused.error?.message).toContain("took no details for App Review (HTTP 409)");
    expect(refused.error?.message).not.toContain("+82");
  });

  test("only says what differs when it checks, and touches no version in review", async () => {
    for (const at of [store(), store("PREPARE_FOR_SUBMISSION")]) {
      const before = structuredClone(at);
      const { said, changes, error } = await run(at, true);
      expect([error, changes, at]).toEqual([undefined, [], before]);
      expect(said).toContain("Notes for App Review: differ");
      expect(said).toContain("en-US description: differs");
    }
    const reviewed = await run(store("WAITING_FOR_REVIEW"));
    expect(reviewed.error?.message).toContain("1.0.9");
    expect(reviewed.changes).toEqual([]);
  });

  test("keeps the old pictures when Apple refuses a new one, and goes on from there the next time", async () => {
    const at = store("PREPARE_FOR_SUBMISSION", { refuses: "iphone-3-workspaces.png" });
    const first = await run(at);
    expect(first.error?.message).toBe('App Store Connect refused iphone-3-workspaces.png: {"errors":[{"code":"ALPHA"}]}');
    expect(shown(at, "v9", "en-US", IPHONE)).toEqual(["iphone-1-connect.png", "iphone-2-chat.png"]);
    delete at.refuses;
    const second = await run(at);
    expect(second.error).toBeUndefined();
    // only the refused one is sent again
    expect(second.changes.filter((change) => change === "POST appAssetLibraryImages")).toHaveLength(1);
    expect(shown(at, "v9", "en-US", IPHONE)).toEqual(names("iphone"));
  });

  test("finds the devices of a picture in Apple's catalog, and refuses a size that none or several have", () => {
    const picture = (width: number, height: number) => ({ file: "a.png", width, height });
    expect([groupOf(picture(1320, 2868), CATALOG), groupOf(picture(2064, 2752), CATALOG)]).toEqual([IPHONE, IPAD]);
    expect(() => groupOf(picture(1000, 1000), CATALOG)).toThrow("a.png (1000 x 1000) fits no device");
    const twice = { ...CATALOG, placementTypes: [{ placementTypeId: "APP_SCREENSHOT", specMappings: [{ placementGroupId: "A", specs: ["s-ipad"] }, { placementGroupId: "B", specs: ["s-ipad"] }] }] };
    expect(() => groupOf(picture(2064, 2752), twice)).toThrow("fits A and B");
  });
});

describe("the Google Play page against a stand-in Google Play", () => {
  const ACCOUNT = { client_email: "ci@ovis.iam.gserviceaccount.com", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(), token_uri: "https://oauth2.test/token" };
  type Page = { words: Record<string, string>; pictures: string[] };
  interface Play { pages: Record<string, Page>; commit?: Response; reads?: string }

  async function run(at: Play, check = false): Promise<{ said: string[]; calls: string[]; error?: Error }> {
    const calls: string[] = [];
    const edit = structuredClone(at.pages);
    const folder = mkdtempSync(join(tmpdir(), "store-pages-"));
    folders.push(folder);
    writeFileSync(join(folder, "account.json"), JSON.stringify(ACCOUNT));
    standIn({ PLAY_SERVICE_ACCOUNT_PATH: join(folder, "account.json") }, (method, url, init) => {
      if (url.hostname === "oauth2.test") return json({ access_token: "token" });
      const path = url.pathname.replace(/^.*\/applications\/sh\.ovis\.app/, "");
      calls.push(`${method} ${path}${url.search}`);
      if (path === "/edits") return json({ id: "e1" });
      if (path === "/edits/e1/listings") return json({ listings: Object.keys(edit).map((language) => ({ language })) });
      const [, language, pictures] = /^\/edits\/e1\/listings\/([\w-]+)(\/phoneScreenshots)?$/.exec(path) ?? [], page = language ? edit[language] : undefined;
      if (page && !pictures) { if (method === "PATCH") Object.assign(page.words, JSON.parse(init.body as string)); return json(page.words); }
      if (page) {
        if (method === "DELETE") { page.pictures = []; return json({}); }
        if (method === "GET") return json({ images: page.pictures.map((sha256) => ({ sha256 })) });
        const sha256 = at.reads ?? new Bun.CryptoHasher("sha256").update(init.body as Uint8Array).digest("hex");
        page.pictures.push(sha256);
        return json({ image: { sha256 } });
      }
      if (path === "/edits/e1:commit") { if (at.commit) return at.commit; at.pages = edit; return json({ id: "e1" }); }
      if (path === "/edits/e1" && method === "DELETE") return json(null, 204);
      return json({ error: { message: `no route for ${method} ${path}` } }, 404);
    });
    try {
      return { said: await android(check), calls };
    } catch (error) {
      return { said: [], calls, error: error as Error };
    }
  }
  const pages = androidPages();
  /** The English page has an older text, the Korean one older pictures, and a third language is the store's alone. */
  const old = (): Play => ({ pages: {
    "en-US": { words: { language: "en-US", ...pages["en-US"]!.words, fullDescription: "As it was." }, pictures: pages["en-US"]!.pictures.map((picture) => picture.sha256) },
    "ko-KR": { words: { language: "ko-KR", ...pages["ko-KR"]!.words }, pictures: ["a", "b"] },
    "ja-JP": { words: { language: "ja-JP", fullDescription: "As it was." }, pictures: ["c"] },
  } });
  const changed = (calls: string[]) => calls.filter((call) => !call.startsWith("GET "));

  test("writes what differs of each language in one edit, sends it with what is in review, and finds nothing to do after that", async () => {
    const at = old();
    const { said, calls, error } = await run(at);
    expect(error).toBeUndefined();
    const korean = "/edits/e1/listings/ko-KR/phoneScreenshots", upload = `POST ${korean}?uploadType=media`;
    expect(changed(calls)).toEqual(["POST /edits", "PATCH /edits/e1/listings/en-US", `DELETE ${korean}`, upload, upload, upload, "POST /edits/e1:commit?changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT"]);
    expect(said).toEqual(["ja-JP: not in apps/mobile/store, left as it is", "en-US texts: fullDescription written", "en-US phone pictures: as they should be", "ko-KR texts: as they should be", "ko-KR phone pictures: 2 replaced by phone-1-chat.png, phone-2-workspaces.png, phone-3-connect.png", "Sent the page of sh.ovis.app for review"]);
    for (const [language, page] of Object.entries(pages)) expect(at.pages[language]).toEqual({ words: { language, ...page.words }, pictures: page.pictures.map((picture) => picture.sha256) });
    expect(at.pages["ja-JP"]).toEqual(old().pages["ja-JP"]!);
    const again = await run(at);
    expect([again.error, changed(again.calls)]).toEqual([undefined, ["POST /edits", "DELETE /edits/e1"]]);
  });

  test("leaves the page as it is when it checks, when a picture arrives broken and when Google Play refuses", async () => {
    const at = old();
    const check = await run(at, true);
    expect([check.error, changed(check.calls), at]).toEqual([undefined, ["POST /edits", "DELETE /edits/e1"], old()]);
    expect(check.said).toContain("en-US texts: fullDescription differ");
    const broken = await run({ ...old(), reads: "0".repeat(64) });
    expect(broken.error?.message).toContain("Google Play read phone-1-chat.png as 0000");
    expect(broken.calls.some((call) => call.includes(":commit"))).toBe(false);
    const refused = await run({ ...old(), commit: json({ error: { message: "changesNotSentForReview" } }, 400) });
    expect(refused.error?.message).toContain("Nothing was committed");
    // what an account with release rights alone is told
    const forbidden = await run({ ...old(), commit: json({ error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" } }, 403) });
    expect(forbidden.error?.message).toContain("give it Manage store presence for this app");
    // a 403 for another reason keeps its own words
    const limited = await run({ ...old(), commit: json({ error: { code: 403, message: "Quota exceeded", errors: [{ reason: "quotaExceeded" }] } }, 403) });
    expect(limited.error?.message).toContain("Quota exceeded");
    expect(limited.error?.message).not.toContain("Manage store presence");
    const { "ko-KR": _, ...rest } = old().pages;
    const missing = await run({ pages: rest });
    expect(missing.error?.message).toContain("no page in ko-KR");
    for (const { calls } of [broken, refused, forbidden, limited, missing]) expect(calls.at(-1)).toBe("DELETE /edits/e1");
  });
});

describe("store-pages.yml", () => {
  const workflow = parseWorkflow(join(root, ".github/workflows/store-pages.yml"));
  const other = (name: string) => parseWorkflow(join(root, `.github/workflows/${name}.yml`));

  test("writes each page in the environment of its store, and never beside the workflow that ships there", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(scriptProblems(workflow)).toEqual([]);
    for (const [name, environment, beside] of [["ios", "ios-release", "ios-testflight"], ["android", "android-release", "android-play"]] as const) {
      const job = workflow.jobs[name]! as (typeof workflow.jobs)[string] & { concurrency?: unknown };
      expect([job["runs-on"], job.environment, job.permissions, backgroundProblems(name, job)]).toEqual(["ubuntu-24.04", environment, {}, []]);
      expect(job.concurrency).toEqual(other(beside).concurrency);
      expect(job.steps?.some((step) => /\bbun install\b/.test(step.run ?? ""))).toBe(false);
    }
  });

  test("checks out every file the script reads", () => {
    const imports = (file: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(file)) return seen;
      seen.add(file);
      for (const [, next] of readFileSync(join(root, file), "utf8").matchAll(/from "\.\/([\w-]+\.ts)"/g)) imports(`scripts/${next}`, seen);
      return seen;
    };
    for (const [name, more] of [["ios", ["apps/mobile/ios/App/App.xcodeproj/project.pbxproj"]], ["android", []]] as const) {
      const files = String(workflow.jobs[name]!.steps?.[0]?.with?.["sparse-checkout"]).trim().split("\n");
      expect(files).toEqual([...more, "apps/mobile/store", ...[...imports("scripts/store-pages.ts")].sort()]);
      for (const file of files) expect([file, existsSync(join(root, file))]).toEqual([file, true]);
    }
  });
});
