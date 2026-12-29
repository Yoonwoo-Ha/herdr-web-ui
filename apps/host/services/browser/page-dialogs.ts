/**
 * The dialogs that a page and its windows have open: what a script says or asks (`alert`, `confirm`, `prompt`), and whether
 * the page may be left (`beforeunload`). Chrome tells of each and shows it to nobody here. Until it is answered the page
 * stands still, and with it a window that runs beside it: they take no input, run no script and are not drawn. So all of
 * them are taken to wait for the first one that is open.
 */
import { nothingScript } from "../../../../packages/browser/page-scripts.ts";
import type { PageDialog } from "../../../../packages/protocol/browser-control.ts";
import { inTime } from "./chrome-cdp.ts";

/** So long the next page of another site waits for one that is left to come to the end of what it runs, or to ask again. */
const ENDS_MS = 250;

/** Why the page did not do or say what it was asked: it stands still in a dialog. */
export class DialogOpen extends Error {
  constructor() { super("a dialog of the page is open"); }
}

const KINDS: Readonly<Record<string, PageDialog["kind"]>> = { alert: "alert", confirm: "confirm", prompt: "prompt", beforeunload: "leave" };
/** So much of what a page says is told, and of what it wrote into the field of a prompt. */
const MOST_SAID = 2_000;
const short = (text: unknown): string => { const all = typeof text === "string" ? text : ""; return all.length > MOST_SAID ? `${all.slice(0, MOST_SAID)}…` : all; };
/** The site of an address. An empty frame, or one that is made of a text, has none. */
const siteOf = (url: unknown): string => typeof url === "string" && URL.canParse(url) ? new URL(url).host : "";

/** Pages of one site share what runs their scripts. By the last two parts of a name, which may take more for one site than are: a page of another one comes later then, where one of the same that is not known as such would never come. */
const nearOf = (url: string): string => {
  const name = URL.canParse(url) ? new URL(url).hostname : "";
  return /\.\d+$/.test(name) ? name : name.split(".").slice(-2).join(".");
};

let count = 0;
/** The dialog of a `Page.javascriptDialogOpening`. */
export function dialogOf({ type, url, message, defaultPrompt }: Record<string, unknown>): PageDialog {
  const kind = KINDS[String(type)] ?? "alert";
  return { id: `${++count}`, kind, from: siteOf(url), says: short(message), ...(kind === "prompt" && { value: short(defaultPrompt) }) };
}

type Answers = (accept: boolean, text: string | undefined) => Promise<unknown>;

export class Dialogs {
  /** by the target that has it open, in the order in which they came; `answered`: once an answer is on its way to it */
  private readonly all = new Map<string, { readonly dialog: PageDialog; readonly answers: Answers; answered?: boolean }>();

  constructor(/** told as one opens or closes, and whether one is open then */ private readonly changed: (open: boolean) => void) {}

  first(): PageDialog | undefined { return this.all.values().next().value?.dialog; }

  opens(targetId: string, dialog: PageDialog, answers: Answers): void {
    this.all.set(targetId, { dialog, answers });
    this.changed(true);
  }

  closes(targetId: string): void {
    if (this.all.delete(targetId)) this.changed(this.all.size > 0);
  }

  /**
   * Whoever answers what is open there says so first, and tells what this returns whether Chrome has taken it, once Chrome has said
   * that. There is nothing left to answer once somebody has: Chrome gives an answer to whatever is open by then, as the next one that
   * the page asks. So does a tool's that comes here late, as with Chrome itself: it does not say which it means.
   */
  answering(targetId: string): ((taken: boolean) => void) | undefined {
    const open = this.all.get(targetId);
    if (!open || open.answered) return undefined;
    open.answered = true;
    return (taken) => { open.answered = taken; };
  }

  /** Whether that one was the first still, and had no answer. It is over once Chrome has taken this one: the dialog is closed then. */
  async answer(id: string, accept: boolean, text?: string): Promise<boolean> {
    const [[targetId, first] = []] = this.all;
    return targetId !== undefined && first?.dialog.id === id && this.gives(targetId, accept, text);
  }

  /** Whether what is open there had no answer, and Chrome has taken this one. */
  async gives(targetId: string, accept: boolean, text?: string): Promise<boolean> {
    const open = this.all.get(targetId), over = this.answering(targetId);
    if (!open || !over) return false;
    const taken = await open.answers(accept, text).then(() => true, () => false);
    over(taken);
    return taken;
  }

  /** Whether the page there stands in one. */
  holds(targetId: string): boolean { return this.all.has(targetId); }
}

/** Those of one window, heard on its session until all of `offs` are called, and what becomes of them as its page is left. */
export class WindowDialogs {
  readonly offs: readonly (() => void)[];
  /** once a page is left in a dialog, until Chrome has it run something else, or refuses that as the next one comes */
  private left: Promise<unknown> | undefined;
  /** how often another page was asked for */
  private asked = 0;

  constructor(
    private readonly dialogs: Dialogs, private readonly targetId: string,
    private readonly call: (method: string, params?: Record<string, unknown>, waitMs?: number) => Promise<unknown>,
    on: (method: string, listener: (params: Record<string, unknown>) => void) => () => void,
  ) {
    this.offs = [
      on("Page.javascriptDialogOpening", (params) => {
        const dialog = dialogOf(params);
        // Of what the page wrote into the field of a prompt only so much is told. All of it goes back where nobody changed it; Chrome would give nothing
        const answers: Answers = (accept, text = dialog.value) => call("Page.handleJavaScriptDialog", { accept, ...(text !== undefined && { promptText: text === dialog.value ? params["defaultPrompt"] : text }) }, Infinity);
        if (!this.left || dialog.kind === "leave") return dialogs.opens(targetId, dialog, answers);
        this.stops();
        answers(false, undefined).catch(() => undefined);
      }),
      on("Page.javascriptDialogClosed", () => dialogs.closes(targetId)),
    ];
  }

  /** Ends the script that stands in a dialog, once that is closed. */
  private stops(): void { this.call("Runtime.terminateExecution").catch(() => undefined); }

  /**
   * Somebody has the page left for the address `to`: what it asks is answered with no, as Chrome does with the next page, and
   * nobody hears of what it asks after that. A script that asks on would not hear that it is left. With a page of another site
   * it would run on, and tell the browser of each question until that has no memory left and ends, with all its pages. One of
   * its own site would never come: that waits for the script, and what this asks can be answered no more once Chrome has the
   * next page ready. So the script is ended. Where it does nothing but ask, that takes some hundred questions, on a Mac many
   * seconds. Over once the next page can be asked for, with whether that is to come still: the last one that somebody asked for
   * does. Undefined where it can at once.
   */
  leaves(from: string, to: string): Promise<boolean> | undefined {
    if (this.dialogs.holds(this.targetId)) {
      void this.dialogs.gives(this.targetId, false);
      const ends: Promise<unknown> = this.call("Runtime.evaluate", { expression: nothingScript }).catch(() => undefined).finally(() => { if (this.left === ends) this.left = undefined; });
      this.left = ends;
    }
    const nth = ++this.asked, over = this.left && (nearOf(from) === nearOf(to) ? this.left : inTime(this.left, ENDS_MS).catch(() => undefined));
    return over?.then(() => nth === this.asked);
  }

  /** The window is closed. */
  ends(): void {
    if (this.dialogs.holds(this.targetId)) this.stops();
    this.dialogs.closes(this.targetId);
  }
}
