import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

const pane = "attachment-preview-pane";
const draftKey = `ovis:composer-draft:${pane}`;
const frameGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver", "HTMLElement", "Element", "Node"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
const uploads = new Map<string, { resolve: (path: string) => void; reject: (error: unknown) => void }>();
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  for (const [key, value] of Object.entries({ languages: ["en"], userAgent: "test", maxTouchPoints: 0 })) {
    Object.defineProperty(page.window.navigator, key, { configurable: true, value });
  }
  for (const key of frameGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, writable: true, value: (frame: FrameRequestCallback) => { frame(0); return 1; } });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, writable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: page.window.ResizeObserver });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, writable: true, value: page.window.HTMLElement });
  Object.defineProperty(globalThis, "Element", { configurable: true, writable: true, value: page.window.Element });
  Object.defineProperty(globalThis, "Node", { configurable: true, writable: true, value: page.window.Node });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: { ...DEFAULT_SETTINGS, showUsage: false },
    resolvedLanguage: "en",
  }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
  uploads.clear();
});

async function open(): Promise<void> {
  const props: ComposerProps = {
    paneId: pane,
    agent: "claude",
    agentStatus: "idle",
    connected: true,
    autoFocus: false,
    onSend: () => true,
    onAbort() {},
    onUploadImage: (file) => new Promise<string>((resolve, reject) => {
      uploads.set(file.name, { resolve, reject });
    }),
  };
  await page.render(<Composer {...props} />);
}

async function attach(...files: File[]): Promise<void> {
  const input = page.one<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
  });
}

async function resolveUpload(name: string, path = `/work/.ovis/${name}`): Promise<void> {
  const pending = uploads.get(name);
  if (!pending) throw new Error(`No pending upload for ${name}`);
  await act(async () => { pending.resolve(path); });
}

const png = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
const txt = (name: string) => new File(["hello"], name, { type: "text/plain" });
const lightbox = () => document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Image viewer"]');

it("hides the Attached badge once uploaded while keeping accessibility labels and error/uploading states visible", async () => {
  await open();
  await attach(png("shot.png"));

  const tile = page.one<HTMLElement>(".composer-attachment");
  expect(tile.querySelector(".composer-attachment-state")?.textContent).toBe("Uploading");

  await resolveUpload("shot.png");
  expect(tile.classList.contains("is-ready")).toBe(true);
  expect(tile.querySelector(".composer-attachment-state")).toBeNull();

  const preview = tile.querySelector<HTMLButtonElement>(".composer-attachment-preview");
  expect(preview?.getAttribute("aria-label")).toBe("Preview shot.png (Attached)");
  expect(preview?.getAttribute("title")).toBe("shot.png · Attached");

  await attach(png("broken.png"));
  await act(async () => { uploads.get("broken.png")!.reject(new Error("offline")); });

  const failedTile = page.one<HTMLElement>(".composer-attachment.is-error");
  expect(failedTile.querySelector(".composer-attachment-state")?.textContent).toBe("Failed");
});

it("opens ImageLightbox when clicking an image chip, navigates only image attachments, and closes cleanly", async () => {
  await open();
  await attach(png("one.png"), txt("notes.txt"), png("two.png"));
  await resolveUpload("one.png");
  await resolveUpload("notes.txt");
  await resolveUpload("two.png");

  const twoPreview = page.one<HTMLButtonElement>('button[aria-label="Preview two.png (Attached)"]');
  await act(async () => { twoPreview.click(); });

  const dialog = lightbox();
  expect(dialog).not.toBeNull();
  expect(dialog!.querySelector(".image-lightbox-name")?.textContent).toBe("two.png");
  expect(dialog!.querySelector(".image-lightbox-count")?.textContent).toBe("2 of 2");

  const thumbs = [...dialog!.querySelectorAll<HTMLButtonElement>(".image-lightbox-thumb")];
  expect(thumbs).toHaveLength(2);
  expect(thumbs[1]?.getAttribute("aria-current")).toBe("true");

  await act(async () => { thumbs[0]!.click(); });
  expect(dialog!.querySelector(".image-lightbox-name")?.textContent).toBe("one.png");
  expect(dialog!.querySelector(".image-lightbox-count")?.textContent).toBe("1 of 2");
  expect(thumbs[0]?.getAttribute("aria-current")).toBe("true");

  await act(async () => { dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(); });
  expect(lightbox()).toBeNull();
});

it("removes an attachment when clicking × without opening ImageLightbox", async () => {
  await open();
  await attach(png("shot.png"));
  await resolveUpload("shot.png");

  const remove = page.one<HTMLButtonElement>('button[aria-label="Remove shot.png"]');
  await act(async () => { remove.click(); });

  expect(page.container.querySelector(".composer-attachment")).toBeNull();
  expect(lightbox()).toBeNull();
});
