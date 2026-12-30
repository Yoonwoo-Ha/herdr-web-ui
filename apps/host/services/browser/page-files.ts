/**
 * The field of a page, or of a window of it, that asks for a file. Chrome would open a window of its own for that, which
 * nobody sees here: it only tells of it. The page does not wait for the files. Whoever has it may be given them, as a person
 * picks them, and the field has them then as if they had been picked there. Whatever else is begun in the page leaves the field
 * without one, as closing Chrome's own window does.
 */
import { begins } from "../../../../packages/browser/cdp.ts";
import { fileFieldScript, noFileScript, WORLD } from "../../../../packages/browser/page-scripts.ts";
import type { PageFile } from "../../../../packages/protocol/browser-control.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { TooLarge } from "./page-file-parts.ts";
import type { Chrome } from "./page-frames.ts";

/** What a field takes is told up to so many letters: one that takes more kinds is said to take any. */
const MOST_KINDS = 500;
/**
 * So long a file is kept after the document that got it has gone. A form has sent it by then, but whoever goes back there finds it
 * in its field still, and may send that once more.
 */
const KEPT_MS = 10 * 60_000;

interface Asking {
  readonly frameId: string;
  readonly sessionId: string;
  readonly backendNodeId: unknown;
  /** over once the field itself has said what it wants, or asks no more */
  readonly said: ReturnType<typeof Promise.withResolvers<void>>;
  file?: PageFile;
  objectId?: string;
  /** once files are on their way to it: it asks no more then, unless Chrome refuses these */
  answered?: boolean;
}

/** Files that were given, and to which document. */
interface Given { readonly document: string; readonly gone: () => void; late?: ReturnType<typeof setTimeout> | undefined }

let count = 0;

export class PageFiles {
  private asking: Asking | undefined;
  private readonly given = new Set<Given>();

  constructor(
    private readonly chrome: Chrome,
    /** its own frame */
    private readonly page: string,
    /** has a field take files: over once Chrome says that it has, or as a dialog opens, until which is closed Chrome says nothing: the field has them by then. It fails where that field has gone with its page */
    private readonly takes: (params: { readonly files: readonly string[]; readonly objectId: string }, sessionId: string, agent?: AbortSignal) => Promise<void>,
    /** told as one asks, or does no more */
    private readonly changed: () => void,
  ) {}

  /** What is asked for now. It is known a moment after Chrome has told of it: `known` is over then. */
  asked(): PageFile | undefined { return this.asking?.answered ? undefined : this.asking?.file; }
  known(): Promise<void> | undefined { return this.asking?.said.promise; }

  /** Hears of the fields in what a session is on, until all that this returns are called: Chrome tells it to each session apart. */
  hears(sessionId: string): (() => void)[] {
    const { chrome } = this, leaves = (frameId: unknown): void => { if (frameId === this.page || frameId === this.asking?.frameId) this.drops(); };
    const offs = [
      chrome.on("Page.fileChooserOpened", ({ frameId, backendNodeId }) => {
        // a script that has no field for it (`showOpenFilePicker`) has been told by Chrome that it gets none
        if (backendNodeId !== undefined) void this.asks({ frameId: frameId as string, sessionId, backendNodeId, said: Promise.withResolvers() });
      }, sessionId),
      chrome.on("Page.frameNavigated", ({ frame }) => leaves((frame as { id: string }).id), sessionId), chrome.on("Page.frameDetached", ({ frameId }) => leaves(frameId), sessionId),
      () => { if (this.asking?.sessionId === sessionId) this.drops(); },
    ];
    for (const [method, params] of [["Page.enable", {}], ["Page.setInterceptFileChooserDialog", { enabled: true }]] as const) void chrome.call(method, params, sessionId).catch(() => undefined);
    return offs;
  }

  private async asks(asking: Asking): Promise<void> {
    const { frameId, sessionId, backendNodeId } = asking, call = (method: string, params: Record<string, unknown>) => this.chrome.call(method, params, sessionId);
    this.drops();
    this.asking = asking;
    try {
      const { executionContextId } = await call("Page.createIsolatedWorld", { frameId, worldName: WORLD });
      const { objectId } = (await call("DOM.resolveNode", { backendNodeId, executionContextId }))["object"] as { objectId: string };
      const { from, takes, many, folder } = ((await call("Runtime.callFunctionOn", { objectId, functionDeclaration: fileFieldScript, returnByValue: true }))["result"] as { value: { from: string; takes: string; many: boolean; folder: boolean } }).value;
      if (this.asking !== asking) return;
      asking.objectId = objectId;
      // what is on its way for one outlives a start of Ovis, with which the count begins anew
      asking.file = { id: `${++count}-${crypto.randomUUID()}`, from, ...(takes && takes.length <= MOST_KINDS && { takes }), ...(many && { many }), ...(folder && { folder }) };
      asking.said.resolve();
      this.changed();
    } catch { if (this.asking === asking) this.drops(); }
  }

  private drops(): void {
    const { asking } = this;
    this.asking = undefined;
    asking?.said.resolve();
    if (asking?.file && !asking.answered) this.changed();
  }

  /** The field gets none. */
  private cancel(): void {
    const { asking } = this;
    this.drops();
    if (asking?.objectId && !asking.answered) void this.chrome.call("Runtime.callFunctionOn", { objectId: asking.objectId, functionDeclaration: noFileScript }, asking.sessionId).catch(() => undefined);
  }

  /** Input goes to the page. Whether that begins something there. */
  passes(method: string, params: Record<string, unknown>): boolean {
    const is = begins(method, params);
    if (is) this.goesOn();
    return is;
  }

  /** Somebody goes on in the page: a field that asks still gets none. */
  goesOn(): void { if (this.asking) this.cancel(); }

  /**
   * Gives those files to the field that asks with that `id`, or none, in the `document` that is there now, and says whether it has
   * them. The page reads them from the disk whenever it wants to: `gone` is told once it has no more use for them.
   * `agent`: an agent gives them, for as long as that lasts. It fails where a dialog is in the way of that, or they are too large to go there.
   */
  async gives(id: string, files: readonly string[], document: string, gone: () => void, agent?: AbortSignal): Promise<boolean> {
    const { asking } = this, file = this.asked(), given: Given = { document, gone };
    if (!asking || file?.id !== id || (files.length > 1 && !file.many)) return false;
    if (files.length === 0) {
      this.cancel();
      return true;
    }
    asking.answered = true;
    this.changed();
    // before it has them: it may be gone with them by the time that Chrome says so
    this.given.add(given);
    // the field itself, and not its number: another site counts from the beginning, and a field there may have that one by now
    try { await this.takes({ files, objectId: asking.objectId! }, asking.sessionId, agent); } catch (error) {
      asking.answered = false;
      this.given.delete(given);
      if (this.asking === asking) this.changed();
      if (error instanceof DialogOpen || error instanceof TooLarge) throw error;
      return false;
    }
    if (this.asking === asking) this.drops();
    return true;
  }

  /** Another site is there, which may be told before its page is: what the one before asked for is over. */
  leaves(): void { this.drops(); }

  /** That document is there now, which may be one from before. */
  comes(document: string): void {
    for (const given of this.given) {
      if (given.document === document) {
        clearTimeout(given.late);
        given.late = undefined;
      } else given.late ??= setTimeout(() => { this.given.delete(given); given.gone(); }, KEPT_MS).unref();
    }
  }

  /** The page is closed. */
  ends(): void {
    for (const { late, gone } of this.given) { clearTimeout(late); gone(); }
    this.given.clear();
  }
}
