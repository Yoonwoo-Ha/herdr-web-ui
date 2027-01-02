/**
 * The pages of the agent's browser as the new Ovis shows them beside its panes (packages/api/browser.ts), and what a person
 * does there, in the words of packages/wire/v1.ts, as input of the DevTools Protocol. Who has a page is
 * browser-control.ts's to say: what a person does makes it theirs, for as long as `keepsFor` says (page-turns.ts).
 */
import type { Answer, Deed, Pages } from "../../../../packages/api/browser.ts";
import { markedScript, shapeScript } from "../../../../packages/browser/page-scripts.ts";
import { isKept } from "../../../../packages/browser/sites.ts";
import { type ControlFrame, ONE_CHARACTER } from "../../../../packages/protocol/browser-control.ts";
import type { BrowserControls } from "./browser-control.ts";
import { BrowserPanelRefused, type PanelRefusal } from "./browser-panels.ts";
import { inTime } from "./chrome-cdp.ts";
import { type ControlledPage, NotStarted, type PageWindow } from "./controlled-page.ts";
import type { OpenField } from "./page-fields.ts";
import type { InputCall } from "./page-input.ts";
import { bytesOf } from "./page-pictures.ts";
import { KEEPS, type Keeps } from "./page-turns.ts";

const WHY: Partial<Record<PanelRefusal, Extract<Answer, { type: "failed" }>["why"]>> = {
  browser_control_unavailable: "browser", browser_panels_full: "full", browser_not_web: "address", browser_control_ended: "gone", pane_not_found: "gone",
  browser_own_away: "chrome", browser_own_none: "chrome", browser_own_address: "near",
};
const whyOf = (error: unknown): Extract<Answer, { type: "failed" }>["why"] => error instanceof BrowserPanelRefused ? WHY[error.code] ?? "failed"
  : isKept(error) ? "near" : "failed";
const failedBy = (error: unknown): Extract<Answer, { type: "failed" }> => ({ type: "failed", why: whyOf(error), ...error instanceof Error && error.cause instanceof NotStarted && { name: error.cause.browser } });
/** A mouse's buttons, as a browser numbers them; the bits of those that are down go by the second list. */
const BUTTONS = ["left", "middle", "right", "back", "forward"], DOWN = ["left", "right", "middle", "back", "forward"];
const SHIFT = 8, COMMAND = 4, MODIFIERS = { alt: 1, ctrl: 2, shift: SHIFT };
/**
 * What these do with ⌘, and with ⌥, where somebody writes on a Mac. Its system says that to the windows of its own screen
 * alone: a browser without one is told it with the key, and so is that of another PC, which has it otherwise. The names are
 * WebKit's, of its editor's commands. A letter goes by its number: that is the same however its keys are laid out.
 */
const ON_A_MAC: Record<string, readonly [command?: string | undefined, option?: string]> = {
  ArrowLeft: ["moveToLeftEndOfLine", "moveWordLeft"], ArrowRight: ["moveToRightEndOfLine", "moveWordRight"],
  ArrowUp: ["moveToBeginningOfDocument", "moveParagraphBackward"], ArrowDown: ["moveToEndOfDocument", "moveParagraphForward"],
  Backspace: ["deleteToBeginningOfLine", "deleteWordBackward"], Delete: [undefined, "deleteWordForward"],
  A: ["selectAll"], C: ["copy"], X: ["cut"], Z: ["undo"],
};

/** What a key does where somebody writes, by the keyboard they have, if that is a Mac's or this PC is one: else its browser knows that by itself. */
function writes({ code, number, held = [], mac: ofMac }: Extract<Deed, { type: "key" }>, mac: boolean): string | undefined {
  const [by, more] = held.filter((one) => one !== "shift"), [command, option] = ON_A_MAC[code] ?? ON_A_MAC[String.fromCharCode(number)] ?? [];
  if (more || !(ofMac || mac)) return undefined;
  // with Ctrl others go by the word, as a Mac does with ⌥
  const name = by === "command" ? ofMac ? command : option ?? command : by === "alt" && ofMac ? option : undefined;
  if (!name || !held.includes("shift")) return name;
  return name.startsWith("move") ? `${name}AndModifySelection` : name === "undo" ? "redo" : undefined;
}

/** What a person does with the mouse, the wheel and the keyboard, in a page of that size on a PC with that system. */
export function inputOf(deed: Extract<Deed, { type: "pointer" | "wheel" | "key" | "text" | "composing" }>, { width, height }: { width: number; height: number }, mac = process.platform === "darwin"): InputCall {
  switch (deed.type) {
    case "text": return ["Input.insertText", { text: deed.text }];
    case "composing": return ["Input.imeSetComposition", { text: deed.text, selectionStart: deed.text.length, selectionEnd: deed.text.length }];
    case "pointer": case "wheel": case "key":
  }
  const held = deed.held ?? [], modifiers = held.reduce((all, one) => all | (one === "command" ? mac ? COMMAND : MODIFIERS.ctrl : MODIFIERS[one]), 0);
  if (deed.type === "key") {
    const { key, code, number, again } = deed, down = deed.do === "down";
    // a key with one of the others is a shortcut and types nothing
    const text = !down || modifiers & ~SHIFT ? undefined : key === "Enter" ? "\r" : ONE_CHARACTER.test(key) ? key : undefined;
    const command = down ? writes(deed, mac) : undefined;
    return ["Input.dispatchKeyEvent", {
      type: !down ? "keyUp" : text === undefined ? "rawKeyDown" : "keyDown", key, code, modifiers, windowsVirtualKeyCode: number, isKeypad: code.startsWith("Numpad"),
      ...text !== undefined && { text, unmodifiedText: text }, ...again && down && { autoRepeat: true }, ...command !== undefined && { commands: [command] },
    }];
  }
  const at = { x: Math.min(deed.x * width, width - 1), y: Math.min(deed.y * height, height - 1), modifiers };
  if (deed.type === "wheel") return ["Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: deed.across, deltaY: deed.down }];
  const { buttons } = deed, moves = deed.do === "move";
  return ["Input.dispatchMouseEvent", {
    type: moves ? "mouseMoved" : deed.do === "down" ? "mousePressed" : "mouseReleased", ...at, buttons,
    button: moves ? DOWN.find((_, bit) => buttons & 1 << bit) ?? "none" : BUTTONS[deed.button], ...!moves && { clickCount: deed.clicks },
  }];
}

/** A text is copied up to so many characters: those that one may be pasted with. */
const MOST_COPIED = 100_000;
/** So long the page has to say what is marked there: Safari holds the place in the clipboard for 2 s. */
const COPIES_MS = 1_000;
/** So long after the page has said what the mouse looks like it is asked again at the earliest, and so long it has for that. */
const LOOKS_MS = 50, SAYS_MS = 1_000;

/** What opens the list of a field, or its picker, by the time the page has it: a press, and these keys, one as it goes down and another as it comes up. */
const opens = (deed: Deed): boolean => deed.type === "pointer" ? deed.do === "up" : deed.type === "key" && !deed.again && /^(?:Enter|F4|Arrow(?:Up|Down)| )$/.test(deed.key);
/** What closes it: whatever else somebody does in the page. */
const closesOne = (deed: Deed): boolean => deed.type === "pointer" || deed.type === "key" ? deed.do === "down" : !/^(?:copy|pick|read)$/.test(deed.type);
/** A mouse that only goes over the page, with no button down. */
const isOnItsWay = (deed: Deed): boolean => deed.type === "pointer" && deed.do === "move" && !deed.buttons;
/** A key that does nothing by itself: with one of these somebody may be about to leave this window, and the page is not theirs for that. */
const isHeld = ({ key }: Extract<Deed, { type: "key" }>): boolean => /^(?:Shift|Control|Alt|Meta)$/.test(key);
/** For how long what somebody does there keeps the page theirs, and whether it is with that; undefined for what says itself whose it is, or nothing of that. */
function keepsFor(deed: Deed): Keeps | undefined {
  switch (deed.type) {
    // the page has a button until that comes up
    case "pointer": return KEEPS[deed.do === "down" ? "middle" : deed.buttons ? "on" : deed.do === "up" ? "end" : "way"];
    // with ⌘ or Ctrl a letter is none that they write
    case "key": return KEEPS[deed.do === "up" || isHeld(deed) ? "way" : /^(?:Enter|Escape)$/.test(deed.key) || deed.held?.includes("command") ? "deed" : "write"];
    case "composing": return KEEPS[deed.text ? "write" : "way"];
    case "text": return KEEPS.write;
    case "wheel": case "copy": return KEEPS[deed.type];
    case "use": case "back": case "forward": case "reload": case "answer": case "pick": case "close_window": return KEEPS.deed;
    case "open": case "take": case "give": case "close": case "show": case "close_tab": case "read": return undefined;
  }
}

/** What the last press or key may have opened, in that document of the page: with another one it is gone. */
interface Field { readonly id: string; readonly document: string; open?: OpenField }

/** What is known of the mouse in a page: its shape, where it is to be asked for next, and until when it is too early for that. */
interface Mouse { shape?: string | undefined; at?: readonly [x: number, y: number] | undefined; asked?: boolean; again?: ReturnType<typeof setTimeout> }

/** The empty page that every one begins as has no name. Its title stays for a while once the address of the first one is told. */
const named = (name = ""): string => name === "about:blank" ? "" : name;
/** What stands in front, by its name: a window has one also while it is empty. */
const nameOf = (page: ControlledPage | null): { url: string; title: string } => {
  const front = page?.front() ?? null, url = front?.url() ?? "", title = front?.title() ?? "";
  return front === page ? { url: named(url), title: named(title) } : { url, title };
};

export function nextPages(controls: BrowserControls): Pages {
  /** Told of what the controls do not know: the shape of a mouse, and what a field has open. */
  let changed = (): void => {};
  /** By page, as by each window of one: what was sent to it last, and what is read there now or was sent by its agent, for which the next waits. */
  const sent = new WeakMap<PageWindow, Promise<unknown>>(), read = new WeakMap<PageWindow, Promise<unknown>>();
  const mice = new WeakMap<PageWindow, Mouse>(), fields = new WeakMap<PageWindow, Field>();
  /** By whose mouse it is, the buttons of it that are down since a press on the picture of a page that was gone by then, as the bits of `buttons`. */
  const missed = new WeakMap<object, number>();
  let found = 0;
  /** The field that is open there now. */
  const openIn = (page: PageWindow | undefined): { readonly id: string; readonly open: OpenField } | undefined => {
    const { id, document, open } = page && fields.get(page) || {};
    return id !== undefined && open && document === page!.document() ? { id, open } : undefined;
  };
  /** Each picture once, for all who are shown it. */
  const bytes = (frame: ControlFrame): Uint8Array => bytesOf(frame);
  /**
   * What of that is for the page that is there by now: not a press on a picture of the one before, nor the button of that press
   * until the same mouse lets go of it. What did go down in a page comes up in the next one, too.
   */
  function meant(page: PageWindow, deed: Extract<Deed, { type: "pointer" }>, by: object): typeof deed | undefined {
    const { do: does, button, document } = deed, bit = does === "move" ? 0 : 1 << DOWN.indexOf(BUTTONS[button]!), before = missed.get(by) ?? 0, now = before & ~bit;
    // an older client does not say what its picture is of
    const misses = does === "down" && document !== undefined && document !== page.document();
    missed.set(by, misses ? now | bit : now);
    return misses || (does === "up" && now !== before) ? undefined : { ...deed, buttons: deed.buttons & ~now };
  }
  /** Asks what the mouse looks like where it is by now, once at a time. */
  async function look(page: PageWindow, at: NonNullable<Mouse["at"]>): Promise<void> {
    const mouse = mice.get(page) ?? {};
    mice.set(page, mouse);
    if (mouse.asked) { mouse.at = at; return; }
    mouse.asked = true;
    const said = await inTime(page.evaluate(shapeScript(...at)), SAYS_MS).catch(() => undefined);
    if (mice.get(page) !== mouse) return;
    const shape = typeof said === "string" && /^[a-z-]{1,20}$/.test(said) && said !== "default" ? said : undefined;
    if (shape !== mouse.shape) {
      mouse.shape = shape;
      changed();
    }
    mouse.again = setTimeout(() => {
      const next = mouse.at;
      mouse.asked = false;
      mouse.at = undefined;
      if (next) void look(page, next);
    }, LOOKS_MS);
  }
  /** Nobody has a mouse there any more, or a field that is open. */
  function leaves(id: string): void {
    const page = controls.takenBy(id);
    for (const one of page ? [page, ...page.windows()] : []) {
      clearTimeout(mice.get(one)?.again);
      mice.delete(one);
      closes(one);
    }
  }
  /** The next one that a press or a key there may open. */
  function begins(page: PageWindow): Field {
    const field = { id: `${++found}`, document: page.document() };
    fields.set(page, field);
    return field;
  }
  /** Looks whether what was just done there has opened a field: it is told of unless something else is done there before it is found. Where that may open one itself, it is left to that one's look. */
  async function finds(id: string, page: PageWindow): Promise<void> {
    const last = fields.get(page), field = last?.document === page.document() ? last : begins(page);
    const open = await page.opened(() => (fields.get(page) ?? field) !== field).catch(() => null);
    if (!open || fields.get(page) !== field) return;
    field.open = open;
    // they have yet to choose
    controls.uses(id, KEEPS.open);
    changed();
  }
  function closes(page: PageWindow): void {
    const field = fields.get(page);
    fields.delete(page);
    if (field?.open) changed();
  }
  /** What is marked in the page once all that was sent to it before is there. */
  function copied(page: PageWindow): Promise<string | null> {
    const before = Promise.all([sent.get(page), read.get(page)]);
    // once nobody waits for it any more the page hears of no copy: what came after that one is done there by then
    let over = false;
    const text = inTime(before.then(() => over ? null : page.evaluate(markedScript(MOST_COPIED))), COPIES_MS).then((said) => typeof said === "string" ? said : null, () => null).finally(() => { over = true; });
    read.set(page, text);
    return text;
  }
  /** The pages beside a pane with their windows, as the tabs of a browser. One that an agent has is one tab: only it says which window stands in front there. */
  const tabsOf = (pane: string) => controls.allBeside(pane).flatMap(({ id, page, front, free, asks }) => {
    const windows = page && free ? page.tabs() : [], whole = { panel: id, page, free, asks };
    // each keeps its name, whatever opens or closes beside it
    const idOf = (window?: PageWindow): string => !window || window === page ? id : `${id} ${window.targetId}`;
    return windows.length < 2 ? [{ ...whole, id: idOf(windows[0]), window: windows[0], on: front, ...nameOf(page) }]
      : windows.map((window) => ({ ...whole, id: idOf(window), window, on: front && page!.front() === window, url: named(window.url()), title: named(window.title()) }));
  });
  function turnsTo(pane: string, deed: Extract<Deed, { type: "show" | "close_tab" }>): void {
    const tab = tabsOf(pane).find(({ id }) => id === deed.tab);
    if (!tab) return;
    const { panel, page, window, free } = tab;
    if (deed.type === "show") {
      if (window) page!.shows(window.targetId);
      controls.choose(pane, panel);
    } else if (free && !(window && page!.drops(window.targetId))) {
      leaves(panel);
      controls.close(panel);
    }
  }
  async function done(pane: string, deed: Deed, by: object, within?: string): Promise<Answer | undefined> {
    if (deed.type === "show" || deed.type === "close_tab") { turnsTo(pane, deed); return; }
    const { id = "", page: there = null } = controls.beside(pane) ?? {}, keeps = keepsFor(deed), /** A mouse goes over one that nobody is at work in as well. */ passes = (): boolean => isOnItsWay(deed) && controls.beside(pane)?.free === true;
    const has = (): ControlledPage | null => controls.takenBy(id) ?? (passes() ? there : null), had = controls.takenBy(id), whole = (keeps && controls.uses(id, keeps)) ?? has();
    const page = within === undefined || !whole ? whole?.front() : [whole, ...whole.windows()].find(({ targetId }) => targetId === within);
    // the page is theirs with this, and has still to get what its agent sent there last
    if (page && !had && controls.takenBy(id)) read.set(page, controls.sentTo(id));
    const times = controls.times(id);
    const acts = (): void => {
      if (!page || !closesOne(deed)) return;
      closes(page);
      if (deed.type === "pointer" || opens(deed)) begins(page);
      whole!.reads();
    };
    // whether a press is for this page is seen once its turn comes
    if (deed.type !== "pointer") acts();
    if (deed.type === "open") { await controls.openBeside(pane, deed.url, deed.chrome, deed.tab === "new"); return; }
    switch (deed.type) {
      case "use": return;
      case "take": controls.take(id); return;
      case "give": leaves(id); controls.handBack(id); return;
      case "close": leaves(id); controls.close(id); return;
      case "answer": await whole?.answer(deed.dialog, deed.accept, deed.text); return;
      // also of a page that its agent has
      case "read": controls.beside(pane)?.page?.reads(deed.note); return;
      case "close_window": whole?.windows().find(({ targetId }) => targetId === deed.window)?.close(); return;
      case "pick": {
        const field = openIn(page);
        if (field?.id !== deed.pick) return;
        // a date may be written digit by digit
        if (deed.value === undefined || field.open.pick.options) closes(page!);
        if (deed.value !== undefined) await field.open.choose(deed.value);
        return;
      }
      case "back": case "forward": case "reload": await page?.go(deed.type); return;
      case "copy": return { type: "copied", n: deed.n, text: page ? await copied(page) : null };
      case "pointer": case "wheel": case "key": case "text": case "composing":
    }
    if (page && read.has(page)) await read.get(page);
    // it may have gone back meanwhile, and be theirs again: the caret is where its agent left it then
    if (!page || has() !== whole || controls.times(id) !== times) return;
    const its = deed.type === "pointer" ? meant(page, deed, by) : deed;
    if (!its) return;
    if (deed.type === "pointer") acts();
    const { width, height } = page.size(), given = page.input([inputOf(its, { width, height }, controls.beside(pane)?.own?.mac)]).catch(() => undefined);
    sent.set(page, given);
    // whoever presses or writes hears no answer: what came of it is what the page shows
    await given;
    if (controls.takenBy(id) === whole && opens(deed)) void finds(id, page);
    if (deed.type === "pointer" || deed.type === "wheel") void look(page, [deed.x * width, deed.y * height]);
  }
  return {
    of(pane) {
      const beside = controls.beside(pane);
      if (!beside) return null;
      const { id, page, frame, drawnAt, drawnIn, drawnOf, past, taken, held, free, waits, driven, other, reason, acts, own } = beside, { url, title } = nameOf(page), front = page?.front();
      const pictured = drawnAt === undefined || named(drawnAt) === named(url) ? undefined : named(drawnAt), shape = free && front ? mice.get(front)?.shape : undefined;
      const field = taken ? openIn(front) : undefined, pick = field && { id: field.id, ...field.open.pick }, file = free ? page?.file() : undefined;
      // one that is being opened is on its way
      const way = front?.way() ?? { loading: true, back: false, forward: false }, window = page && front !== page ? true : undefined;
      return { id, held, page: { url, title, pictured, wide: front?.size().width, document: drawnOf, ...way, shared: true, taken, waits: waits || undefined, driven, other: other || undefined, reason, shape, front: front?.targetId, window, dialog: page?.dialog(), pick, file, note: page?.note(), blank: frame ? undefined : true, chrome: own && { name: own.name, browser: own.browser, away: own.away || undefined } }, acts, picture: frame && bytes(frame), drawnIn, past: past || undefined };
    },
    tabs: (pane) => tabsOf(pane).map(({ id, url, title, on, free, asks }) => ({ id, url, title, on: on || undefined, agent: free ? undefined : true, asks: asks || undefined })),
    ended: (pane) => controls.endedBeside(pane),
    left: () => controls.left().map(({ id, pane, page }) => ({ id, pane, ...nameOf(page) })),
    listen(hear) {
      changed = hear;
      controls.listen(hear);
    },
    shows(panes) {
      // told as the failed press of an address is
      controls.shows(() => new Map([...panes()].map(([pane, fails]) => [pane, (error: unknown) => { fails(failedBy(error)); }])));
    },
    looked: (pages, congested) => controls.looked(pages, congested),
    size(page, room) {
      const front = controls.takenBy(page)?.front();
      if (!room) leaves(page);
      // it stands somewhere else by then
      else if (front) closes(front);
      return controls.resize(page, room);
    },
    gives: async (pane, ...what) => await controls.uses(controls.beside(pane)?.id ?? "", KEEPS.deed)?.gives(...what) ?? false,
    does: (...what) => done(...what).catch((error: unknown) => ({ ...failedBy(error), ...controls.beside(what[0])?.own?.away && { why: "chrome" } })),
  };
}
