/**
 * The field of a page whose list, calendar or palette Chrome has open for a person. Chrome shows those in a window of its
 * own, which is in no picture of the page. So it is closed again, and what there is to choose from is told instead: their
 * own screen shows it, and the page gets what they choose there.
 */
import { chooseScript, closeFieldScript, foundFrameScript, noteListsScript, openFieldScript, type Script, toldFieldScript, WORLD } from "../../../../packages/browser/page-scripts.ts";
import type { Chrome, Frames } from "./page-frames.ts";

export interface PagePick {
  /** a list, or the type of an `input` */
  readonly kind: "list" | "date" | "time" | "datetime-local" | "month" | "week" | "color";
  /** where what is seen of the field is, as parts of what the page shows from its left and its top */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** what it has now: in a list the place of that option, from 0 on, or "" */
  readonly value: string;
  readonly min?: string | undefined;
  readonly max?: string | undefined;
  readonly step?: string | undefined;
  readonly options?: { label: string; group?: string | undefined; off?: true | undefined }[] | undefined;
  /** how many options more it has, which are not told */
  readonly more?: number | undefined;
}

export interface OpenField {
  readonly pick: PagePick;
  /** gives the field that value, as `pick` tells one, if it takes it: the page hears of it as of a choice of the person's own */
  choose(value: string): Promise<void>;
}

const part = (at: number, of: number): number => Math.min(1, Math.max(0, at / of));

/** On a Mac: has every frame of that session note its lists as they open. */
export function notesLists(chrome: Chrome, sessionId: string): void {
  void chrome.call("Page.addScriptToEvaluateOnNewDocument", { source: noteListsScript, worldName: WORLD, runImmediately: true }, sessionId).catch(() => undefined);
}

/** What is open in the frame that has the keyboard, on a page of that size; null where nothing is, and where somebody looks `anew` by then: it may be what they opened, and stays open for them. */
export async function openField(frames: Frames, { width, height }: { width: number; height: number }, mac: boolean, anew: () => boolean): Promise<OpenField | null> {
  const { chrome, page } = frames, whole = frames.session(page)!;
  let frameId = page, sessionId = whole, x = 0, y = 0, wide = 1, high = 1;
  for (;;) {
    const on = sessionId, { executionContextId: contextId } = await chrome.call("Page.createIsolatedWorld", { frameId, worldName: WORLD }, on);
    const runs = async (expression: Script, returnByValue = true): Promise<{ value?: unknown; objectId?: string } | null> => {
      const { result, exceptionDetails } = await chrome.call("Runtime.evaluate", { expression, contextId, returnByValue, userGesture: true }, on);
      return exceptionDetails === undefined ? result as { value?: unknown; objectId?: string } : null;
    };
    // a Chrome before 133 does not know what is open
    const field = (await runs(openFieldScript))?.value as PagePick | { x: number; y: number; wide: number; high: number } | null | undefined;
    if (!field || anew()) return null;
    x += field.x * wide;
    y += field.y * high;
    if ("kind" in field) {
      // all that is done to the page, and to that field alone: they may press the next one right now
      await runs(mac && field.kind === "list" ? toldFieldScript : closeFieldScript);
      const [left, right] = [part(x, width), part(x + field.width * wide, width)], [top, bottom] = [part(y, height), part(y + field.height * high, height)];
      const pick = { ...field, x: left, y: top, width: right - left, height: bottom - top };
      return { pick, choose: async (value) => { await runs(chooseScript(value)); } };
    }
    wide *= field.wide;
    high *= field.high;
    const { node } = await chrome.call("DOM.describeNode", { objectId: (await runs(foundFrameScript, false))?.objectId }, on);
    ({ frameId } = node as { frameId: string });
    sessionId = frames.session(frameId) ?? on;
  }
}
