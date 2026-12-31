/** What a page in one of the app's windows may do, and where what it opens goes. */
import { type BrowserWindow, type BrowserWindowConstructorOptions, clipboard, Menu, type MenuItemConstructorOptions, type Session, shell, type WebContents, type WebFrameMain } from "electron";
import { goesOutside } from "./links.ts";
import type { Words } from "./words.ts";

/** The page of every PC of an account, for whoever has their Ovis on another one. */
export const HOSTED = "https://app.ovis.sh";

const originOf = (url: string): string | null => { try { return new URL(url).origin; } catch { return null; } };

export class Pages {
  /** Where the Ovis of this PC answers, once that is known. */
  here: string | null = null;
  constructor(private readonly words: () => Words) {}

  /** Whether `url` is of Ovis: of this PC's, or of the page of an account. */
  isOvis(url: string): boolean { const origin = originOf(url); return origin !== null && (origin === HOSTED || (this.here !== null && origin === originOf(this.here))); }
  /**
   * Whether a page of Ovis itself asks, by the frame's own origin and not by its address alone: Ovis shows the HTML of a file at an
   * address of its own too, which has no origin.
   */
  asks(frame: WebFrameMain | null | undefined): boolean { return frame != null && frame.parent === null && frame.origin === originOf(frame.url) && this.isOvis(frame.url); }

  /** An address for the browser of the system; a scheme that runs a program is none. */
  outside = async (url: string): Promise<void> => { if (goesOutside(url)) await shell.openExternal(url).catch((error: unknown) => { console.error(`Opening ${originOf(url) ?? "an address"} failed: ${String(error)}`); }); };

  /**
   * More windows of Ovis open in the app, and everything else outside of it. A page may open an empty window first and send that
   * somewhere: where it leads outside, the browser has that and the window goes (`empty`).
   */
  keep(contents: WebContents, look: BrowserWindowConstructorOptions, empty?: BrowserWindow): void {
    contents.setWindowOpenHandler(({ url }) => {
      if (this.isOvis(url) || (url === "about:blank" && this.isOvis(contents.getURL()))) return { action: "allow", overrideBrowserWindowOptions: look };
      void this.outside(url);
      return { action: "deny" };
    });
    contents.on("did-create-window", (child, { url }) => this.keep(child.webContents, look, url === "about:blank" ? child : undefined));
    contents.on("will-navigate", (event) => {
      if (this.isOvis(event.url)) return;
      event.preventDefault();
      void this.outside(event.url);
      empty?.close();
    });
    contents.on("context-menu", (_, { x, y, isEditable, editFlags, selectionText, linkURL, srcURL, mediaType }) => {
      const words = this.words(), items: MenuItemConstructorOptions[] = [
        ...linkURL && goesOutside(linkURL) ? [{ label: words.copyLink, click: () => clipboard.writeText(linkURL) }] : [],
        ...mediaType === "image" && srcURL ? [{ label: words.copyImage, click: () => contents.copyImageAt(x, y) }] : [],
        ...isEditable ? [{ label: words.cut, role: "cut" as const, enabled: editFlags.canCut }] : [],
        ...isEditable || selectionText.trim() ? [{ label: words.copy, role: "copy" as const, enabled: editFlags.canCopy }] : [],
        ...isEditable ? [{ label: words.paste, role: "paste" as const, enabled: editFlags.canPaste }, { label: words.selectAll, role: "selectAll" as const }] : [],
      ];
      if (items.length > 0) Menu.buildFromTemplate(items).popup();
    });
  }

  /** The microphone for dictation and never the camera, the clipboard and a full screen; and nothing for a page that is not Ovis. */
  admit(session: Session): void {
    const may = new Set(["clipboard-sanitized-write", "clipboard-read", "notifications", "fullscreen"]);
    session.setPermissionRequestHandler((_contents, permission, answer, details) => {
      if (!this.isOvis(details.requestingUrl)) return answer(false);
      const kinds = "mediaTypes" in details ? details.mediaTypes ?? [] : [];
      answer(permission === "media" ? kinds.length > 0 && kinds.every((kind) => kind === "audio") : may.has(permission));
    });
    session.setPermissionCheckHandler((_contents, permission, origin, details) => this.isOvis(origin) && (permission === "media" ? details.mediaType === "audio" : may.has(permission)));
  }
}
