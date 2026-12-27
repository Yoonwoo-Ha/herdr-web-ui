/**
 * The dialogs that a page and its windows have open: what a script says or asks (`alert`, `confirm`, `prompt`), and whether
 * the page may be left (`beforeunload`). Chrome tells of each and shows it to nobody here. Until it is answered the page
 * stands still, and with it a window that runs beside it: they take no input, run no script and are not drawn. So all of
 * them are taken to wait for the first one that is open.
 */
import type { PageDialog } from "../../../../packages/protocol/browser-control.ts";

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
    const [[targetId, first] = []] = this.all, over = targetId !== undefined && first?.dialog.id === id && this.answering(targetId);
    if (!over) return false;
    const taken = await first.answers(accept, text).then(() => true, () => false);
    over(taken);
    return taken;
  }
}
