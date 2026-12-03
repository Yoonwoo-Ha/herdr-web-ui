import { imageMentions } from "./chatImages.ts";
import { followMention, mentionWhole, type PlacedMention, type TextEdit } from "./compose.ts";

/** Never localized: it is the box's own text, which goes out as the image's path. */
export const imageLabel = (n: number): string => `[Image #${n}]`;

/** An upload's file name (server/paste.ts: `<name>-<YYYYMMDD>-<HHMMSS>-<8 hex>.<ext>`): another image path stays the user's text. */
const UPLOAD = /[\\/][^\s\\/]*-\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpe?g|gif|webp)$/i;
/** the box texts and history states kept for the labels an undo or redo brings back */
const KEPT = 100;

/** Whether the box shows the uploaded file at `path` as a label: another file goes in as its path. */
export function labelsUpload(machineId: string, path: string): boolean {
  return UPLOAD.test(path) && imageMentions(machineId, `@${path}`).length === 1;
}

/** How the box went from one text to the next: the edit it made, read from its selection, or an undo or redo. */
export interface BoxEdit { readonly edit?: TextEdit; readonly history?: "undo" | "redo" }

/** Whether `edit` turns `before` into `after`. */
function turns(before: string, after: string, { start, removed, inserted }: TextEdit): boolean {
  return after.length - before.length === inserted - removed && before.slice(0, start) === after.slice(0, start)
    && before.slice(start + removed) === after.slice(start + inserted);
}

/** A label in the box and the image it stands for. */
interface Label extends PlacedMention { readonly path: string }

/**
 * The edit that turned `before` into `after`, by the text both keep at each end. A text only put in or
 * only taken out could have been at several places: it is read at the last one that cuts none of the
 * `labels` in `before`, so taking out the first of `[Image #1] [Image #2] ` takes out its label, not the
 * end of one and the start of the next.
 */
function changed(before: string, after: string, labels: readonly Label[]): TextEdit {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let kept = 0;
  while (kept < most - start && before[before.length - 1 - kept] === after[after.length - 1 - kept]) kept++;
  const removed = before.length - start - kept, inserted = after.length - start - kept;
  const moved = removed === 0 ? after : inserted === 0 ? before : null;
  const size = removed + inserted;
  const cuts = (at: number): boolean => labels.some((label) => removed === 0 ? label.start < at && at < label.end
    : at < label.end && at + removed > label.start && !(at <= label.start && at + removed >= label.end));
  for (let at = start; moved !== null; at--) {
    if (!cuts(at)) return { start: at, removed, inserted };
    if (at === 0 || moved[at - 1] !== moved[at - 1 + size]) break;
  }
  return { start, removed, inserted };
}

/**
 * The images of one message box's draft as `[Image #n]` labels, as Claude Code's prompt labels a pasted
 * image. The saved draft keeps each upload's `@path` (lib/composerDraft.ts), so a reload, another tab, a
 * queued or held send and the agent read exactly what they read before; only the box shows the label.
 * A label stands for its image only where the box put it, followed through the user's edits: one typed by
 * hand, or one left after its image was deleted, is text. An image keeps its number while the box is open.
 */
export class ImageLabels {
  /** each image's number */
  private readonly numbers = new Map<string, number>();
  /** the labels of each box text shown lately */
  private readonly shown = new Map<string, readonly Label[]>();
  /**
   * The box's texts in the order its edits made them, with their labels, as the browser's undo history
   * holds them: an undo or redo goes to the nearest one of its text before or after `now`, so the same
   * text typed again by hand keeps its labels text through them
   */
  private readonly history: { box: string; labels: readonly Label[] }[] = [];
  private now = -1;
  /** the box text an image's label was just put in, which the box writes next */
  private placed: { box: string; labels: readonly Label[] } | null = null;

  constructor(private readonly machineId: string) {}

  /** The box's text for the saved draft: each upload's path as its label, a new one numbered as the sent message numbers it. */
  box(saved: string): string {
    const found = imageMentions(this.machineId, saved);
    const taken = new Set(found.flatMap(({ path }) => this.numbers.get(path) ?? []));
    const labels: Label[] = [];
    let box = "", from = 0;
    for (const { start, end, path, n: order } of found) {
      if (!UPLOAD.test(path)) continue;
      let n = this.numbers.get(path);
      if (n === undefined) {
        n = taken.has(order) ? Math.max(...taken) + 1 : order;
        this.numbers.set(path, n);
        taken.add(n);
      }
      box += saved.slice(from, start);
      const bare = imageLabel(n);
      labels.push({ start: box.length, end: box.length + bare.length, bare, lead: false, trail: false, path });
      box += bare;
      from = end;
    }
    box += saved.slice(from);
    this.remember(box, labels);
    this.step(box, labels);
    return box;
  }

  /**
   * The saved draft for the box's `box`, edited from `from`: each label still standing for its image as that
   * image's path. `how`: the edit the box made, read from its selection, or an undo or redo. Only an undo
   * or redo brings back the labels a text had: the same text typed again keeps them text.
   */
  draft(box: string, from?: string, how: BoxEdit = {}): string {
    const labels = from === undefined || box === from ? this.shown.get(box) ?? [] : this.edited(box, from, how);
    let saved = "", at = 0;
    for (const { start, end, path } of labels) {
      saved += `${box.slice(at, start)}@${path}`;
      at = end;
    }
    return saved + box.slice(at);
  }

  /** The number for an image put in the saved draft `saved`: after the images in it, so the sent message numbers it the same when it goes last. */
  next(saved: string): number {
    const paths = new Set(imageMentions(this.machineId, saved).map(({ path }) => path));
    return Math.max(paths.size, ...[...paths].map((path) => this.numbers.get(path) ?? 0)) + 1;
  }

  /** The box's edit from `from` to `box` that put the label `label` in for the image at `path`, numbered `n`. */
  place(from: string, box: string, label: PlacedMention, path: string, n: number): void {
    this.numbers.set(path, n);
    const labels = [...this.follow(box, from), { ...label, path }].sort((a, b) => a.start - b.start);
    this.placed = { box, labels };
  }

  /** Its label, typed again or brought back by an undo, is text from now on. */
  forget(path: string): void {
    this.numbers.delete(path);
    const kept = (labels: readonly Label[]) => labels.filter((label) => label.path !== path);
    for (const [box, labels] of this.shown) this.shown.set(box, kept(labels));
    for (const state of this.history) state.labels = kept(state.labels);
  }

  /** The label of the image at `path` in the box's text `box`, as the box's last edit left it. */
  label(box: string, path: string): PlacedMention | undefined {
    const state = this.history[this.now];
    return state?.box === box ? state.labels.find((label) => label.path === path) : undefined;
  }

  /** Forgets every image the saved draft `saved` no longer holds (a send, or a draft replaced from elsewhere). */
  keepOnly(saved: string): void {
    const kept = new Set(imageMentions(this.machineId, saved).map(({ path }) => path));
    for (const path of [...this.numbers.keys()]) if (!kept.has(path)) this.forget(path);
  }

  /** The labels of `box`, which the box's edit `how` made from `from`; the text it made, now in the history. */
  private edited(box: string, from: string, how: BoxEdit): readonly Label[] {
    const placed = this.placed?.box === box ? this.placed.labels : undefined;
    this.placed = null;
    if (how.history !== undefined) {
      const back = how.history === "undo";
      for (let at = this.now + (back ? -1 : 1); at >= 0 && at < this.history.length; at += back ? -1 : 1) {
        const state = this.history[at]!;
        if (state.box !== box) continue;
        this.now = at;
        this.remember(box, state.labels);
        return state.labels;
      }
    }
    const labels = placed ?? this.follow(box, from, how.edit);
    this.remember(box, labels);
    this.step(box, labels, true);
    return labels;
  }

  /** `box` is the box's text now: a new edit drops the history after it, as the browser's undo does. */
  private step(box: string, labels: readonly Label[], edit = false): void {
    if (!edit && this.history[this.now]?.box === box) {
      this.history[this.now]!.labels = labels;
      return;
    }
    this.history.splice(this.now + 1, Infinity, { box, labels });
    if (this.history.length > KEPT) this.history.shift();
    this.now = this.history.length - 1;
  }

  private follow(box: string, from: string | undefined, made?: TextEdit): readonly Label[] {
    const before = from === undefined ? undefined : this.shown.get(from);
    if (from === undefined || before === undefined) return [];
    const edit = made !== undefined && turns(from, box, made) ? made : changed(from, box, before);
    const labels = before.flatMap((label) => {
      const moved = followMention(label, edit);
      return moved !== null && mentionWhole(box, moved) ? [{ ...moved, path: label.path }] : [];
    });
    return labels;
  }

  private remember(box: string, labels: readonly Label[]): void {
    this.shown.delete(box);
    this.shown.set(box, labels);
    if (this.shown.size > KEPT) this.shown.delete(this.shown.keys().next().value!);
  }
}
