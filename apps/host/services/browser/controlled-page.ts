/**
 * The page that an agent's control drives (browser-control.ts), in whichever browser it is (Browser): headless-page.ts has the
 * agent's own. The server speaks the Chrome DevTools Protocol to it. The page may be any web page, and goes wherever its links,
 * redirects and windows take it. An agent's own DevTools Protocol connection (agent-cdp.ts) gets sessions of its own on its page
 * (PageWire), beside the one the server draws the panel's frames on.
 *
 * A page may open windows, as one does for a sign-in. Each stays in this browser and is the page's: the newest that is open
 * stands in front, which is the one that is shown and driven, and then the one before it. They know each other as in any
 * browser (`opener`, `postMessage`, `close`), and end with the page. Chrome itself opens none that nobody pressed for.
 *
 * While a dialog of one of them is open (page-dialogs.ts) nothing is asked of any that only the page could answer: that fails
 * at once then (DialogOpen), and what it had been given before counts as taken.
 *
 * A page is CONTROL_VIEWPORT large, or as large and as sharp as it is shown to a person (`view`), and so is a window of it.
 */
import { type Barred, siteOf } from "../../../../packages/browser/gate.ts";
import { onAccessibleNode, readAccessibility } from "./page-accessibility.ts";
import { drawsScript, overScript, type Script, turnScript, whereScript, WORLD } from "../../../../packages/browser/page-scripts.ts";
import { CONTROL_VIEWPORT, type ControlFrame, type PageDialog, type PageFile } from "../../../../packages/protocol/browser-control.ts";
import { AGENT_CALL_WAIT_MS, CALL_WAIT_MS, type Cdp, type CdpEvent, type CdpReply, inTime } from "./chrome-cdp.ts";
import { DialogOpen, Dialogs, WindowDialogs } from "./page-dialogs.ts";
import type { Downloads, Saves } from "./page-downloads.ts";
import { Composing } from "./page-composing.ts";
import { LOAD_WAIT_MS, loaded } from "./page-loads.ts";
import { notesLists, openField, type OpenField } from "./page-fields.ts";
import { putFiles } from "./page-file-parts.ts";
import { PageFiles } from "./page-files.ts";
import { Drags } from "./page-drags.ts";
import { type Framed, Frames } from "./page-frames.ts";
import { inDots, type InputCall } from "./page-input.ts";
import { type News, Notes, type PageNote } from "./page-notes.ts";
import { BUSY, castOf, CLEAR, dotsOf, FRAME, frameOf, isOf, type FrameMime } from "./page-pictures.ts";

/** A window's size in CSS pixels, and how many dots of its screen are one of them across. */
export interface PageView { readonly width: number; readonly height: number; readonly sharpness: number }

/**
 * The DevTools Protocol of a page, or of a window of it, for an agent's own connection (agent-cdp.ts, which decides what
 * goes through): sessions of the agent's own on it, apart from the one this server draws the panel's frames on.
 */
export interface PageWire {
  readonly targetId: string;
  /** What `begins` makes of a new flat session on the page: it hears its ID in its place among the events, those of that session and its end included. */
  attach<T>(begins: (sessionId: string) => T): Promise<T>;
  detach(sessionId: string): void;
  /**
   * A call on a session; `answer` hears Chrome's reply in its place among the events, before the next one is heard. The
   * function returned cancels it: no answer is heard for it after that.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void): () => void;
  /** stops the page that is on its way, whichever session asked for it */
  stopLoading(): void;
  /** hears every event of the browser, those of this server's own session included: the listener keeps its own */
  listen(listener: (event: CdpEvent) => void): () => void;
  /** the browser's `Browser.getVersion` */
  version(): Promise<Record<string, unknown>>;
  /** the page's `Target.getTargetInfo` */
  info(): Promise<Record<string, unknown>>;
}

/** A page, or a window that it opened. What is begun in it goes on there, also once another one stands in front. */
export interface PageWindow {
  readonly targetId: string;
  readonly wire: PageWire;
  /** Has a window that has just come stand still until that is over too, but for SETS_UP_MS at most, and says whether it does: one that runs does not. */
  waitsFor(ready: Promise<unknown>): boolean;
  url(): string;
  title(): string;
  /** a name of the document in it: another one once another page has come there, or the same one anew */
  document(): string;
  /** whether it is on its way, and whether the page has others before it and after it to go to */
  way(): { readonly loading: boolean; readonly back: boolean; readonly forward: boolean };
  /** its size now, in CSS pixels */
  size(): { readonly width: number; readonly height: number };
  /**
   * Input to it, all sent at once and in this order: nothing comes between, and it waits for nothing, not for a page on its
   * way either. Over once Chrome has handed it to the page, or once another page has come, a dialog has opened or this one is
   * closed: Chrome says nothing of some that was under way then. It fails after `waitMs`, though the page may still take it;
   * without, it is waited for however long that takes. A page in the person's own Chrome that has just come gets it once something of that
   * is drawn: where one of those three comes first, or `given` ends it, nothing is sent, and it fails.
   */
  input(calls: readonly InputCall[], waitMs?: number, given?: AbortSignal): Promise<void>;
  /** has it go where a person wants it; over as `input` is, and not only once that page is there in whole */
  go(to: { readonly url: string } | "back" | "forward" | "reload"): Promise<void>;
  /** waits for the page's load, unless `signal` ends the wait first (the person took the page) */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  /** the same for what stands in a copy of another tab (PageOptions `of`), which goes there by itself */
  arrives(signal?: AbortSignal): Promise<void>;
  /** asks the page itself for its address and title, which waits for one on its way: what was just done there may have changed them */
  look(): Promise<void>;
  /**
   * Whoever does something there says so before, and waits with what this returns until the page that it leads to is there, if it leads to
   * one: a form is sent only a moment after it was pressed. One that takes long is waited for no longer than LANDS_MS, and then for what
   * belongs to it no longer than FILLS_MS: `way` says that it loads still. Says whether the page has asked for a window meanwhile, which may
   * be on its way still. It fails as `given` ends it, or a dialog opens.
   */
  follows?(/** also what it was about before that, as one that has just come */ all?: boolean): (given?: AbortSignal) => Promise<boolean>;
  /** runs on a Mac */
  readonly mac?: boolean;
  /** Viewer feedback affects only this window's motion frames. */
  setCongested?(congested: boolean): void;
  evaluate(script: string | Script): Promise<unknown>;
  /** Runs a host-owned script in Ovis's isolated world. `may` is asked right before it goes there, and it does not where that throws. `acts`: it does something there, as input does. */
  evaluateInWorld?: (script: Script, may?: () => void, acts?: boolean, /** in that frame of it */ frame?: Framed) => Promise<unknown>;
  /** The frame that the latest read has found there in that place, or in the frame `around`; undefined where it has gone. */
  framed?: (around: Framed | undefined, nth: number, looked?: boolean) => Promise<Framed | undefined>;
  accessibility?: () => ReturnType<typeof readAccessibility>;
  /** The same on a node of the accessibility tree, as a function. */
  onNode?: (node: number, script: Script, may: () => void) => Promise<unknown>;
  /** the viewport as a PNG of one pixel to each of its CSS pixels, base64, and its size in it */
  screenshot(): Promise<{ readonly data: string; readonly width: number; readonly height: number }>;
  /** The field there whose list or picker has just opened, which no picture shows and which is closed again: whoever opened it chooses elsewhere. None where somebody looks `anew` by the time it is found: it stays open for them. */
  opened(anew: () => boolean): Promise<OpenField | null>;
  close(): void;
}

/** The page of a control. Its windows are closed with it. */
export interface ControlledPage extends PageWindow {
  /** the windows of it that are open, the newest last */
  windows(): readonly PageWindow[];
  /** the one that is shown and driven: the one that somebody chose, else the newest of those, else the page itself */
  front(): PageWindow;
  /** those that a person is shown side by side, the page itself first unless they closed it alone */
  tabs(): readonly PageWindow[];
  /** Has that one stand in front, until it closes or another one opens. */
  shows(targetId: string): void;
  /** Closes that one alone: its windows stay as the page itself is closed. False where nothing would be left: then the page is to end. */
  drops(targetId: string): boolean;
  /** the dialog that is open in one of them, the first of several */
  dialog(): PageDialog | undefined;
  /** Answers it, and says whether it was open still. It fails where Chrome says nothing for CALL_WAIT_MS: it may take the answer yet, and no other is given. */
  answer(dialog: string, accept: boolean, text?: string): Promise<boolean>;
  /** the file that a field in one of them asks for, the first of several. Other input to that one than to give it leaves the field without */
  file(): PageFile | undefined;
  /**
   * Gives the field that asked for it these files of this PC, or none, whatever stands in front by now, and says whether it asked for
   * them still and has them. Over once it has, however long that takes: while a dialog is open Chrome gives it none. `gone` is told once
   * the page has no more use for them.
   */
  gives(file: string, paths: readonly string[], gone: () => void, /** an agent gives them, for as long as that lasts */ agent?: AbortSignal): Promise<boolean>;
  /** whether a file that one of them saves is on its way */
  isSaving(): boolean;
  /** the last thing that one of them did and no picture shows, until somebody has read it */
  note(): PageNote | undefined;
  /** has that `note` stand there from now on */
  tells(note: Omit<PageNote, "id">): void;
  /** Somebody has read that `note`. Without its name: a person goes on there, who has read what has stood for a while. */
  reads(note?: string): void;
  /** Somebody looks at it from now on, or for `ms` alone, or nobody does any more. Of one that is far away (`Browser.far`) pictures come for whoever looks, and for nobody else. */
  looked(is: boolean, ms?: number): void;
  /** gives the one in front the size of what shows it, or with null its own again; over as `input` is */
  view(view: PageView | null): Promise<void>;
}

export interface PageEvents {
  /** each frame the browser draws of the one in front, the address that this had then and the `document` it is of, or null while it has drawn none yet */
  readonly onFrame: (frame: ControlFrame | null, at?: string, document?: string) => void;
  /** its address, its title or its way changed, another one stands in front, a dialog has opened or closed, a field asks for a file or does no more, or there is another note */
  readonly onChange?: (() => void) | undefined;
  /** The page opened a window. Whoever is to see it begin has it wait for that at once (waitsFor). */
  readonly onWindow?: ((window: PageWindow) => void) | undefined;
  /** The page or its browser ended without being closed. */
  readonly onExit: (barred?: Barred) => void;
}

export interface PageOptions {
  /** an empty profile of the page's own, gone with it, instead of the agent profile */
  readonly fresh?: boolean | undefined;
  /** In the person's own browser: a copy of that tab of theirs, in place of an empty page. */
  readonly of?: string | undefined;
}

export type OpenPage = (events: PageEvents, options?: PageOptions) => Promise<ControlledPage>;

/** The browser of that name, in which a page was to open, did not start. */
export class NotStarted extends Error {
  constructor(readonly browser: string, why: unknown) { super(`${browser} did not start: ${why instanceof Error ? why.message : String(why)}`, { cause: why }); }
}

/**
 * What somebody does in a page may lead to another one. That has so long to begin with it, so long to come, and what belongs to it, as its pictures, so
 * long after that. One whose address somebody gave is waited for as long as it may take, but once it is there so long for the rest.
 */
const BEGINS_MS = 1_000, LANDS_MS = 15_000, FILLS_MS = 5_000, RESTS_MS = 10_000;
/**
 * How long the acknowledgement of a frame is held back. Chrome sends FRAMES_AHEAD frames that wait for theirs and drops
 * what it draws meanwhile: at 100 ms three came at once and then none for a tenth of a second, 22 a second, and a page
 * that moved was seen to jerk. So it is shown at up to 45 a second, on a Mac at some 20 to 25. A letter in a terminal beside
 * it comes as fast as beside a page that rests; at Chrome's own rate (up to 60) it once took twice as long.
 */
const FRAME_GAP_MS = 33;
const FRAMES_AHEAD = 3;
const CATCH_UP_FRAME = { format: "webp" };
/** What is done in a page that has just come waits so long at most for the first that is drawn of it. */
const DRAWS_MS = 1_000;
/**
 * How long a page rests before it is taken as it is (catchUp), and how long at most where that showed nothing new again and
 * again: a page that draws the same picture anew every quarter of a second was taken 3.5 times a second, for a sixth of
 * a processor.
 */
const REST_MS = 200;
const MOST_REST_MS = 8 * REST_MS;
/** So many windows a page has open at a time. One more is closed as it comes. */
const MOST_WINDOWS = 5;
/** So long a window that names no opener is waited for, once a page has asked for one (a busy PC: 32 ms). */
const ASKED_MS = 2_000;
/** So long a window stands still at most for a tool that is to see it begin, and with it the page that opened it if they know each other. */
const SETS_UP_MS = 5_000;
/** So many dots a frame has at most, for which a very large window is less sharp: a device's connection takes no message over 3 MiB. */
const MOST_DOTS = 4_000_000;
/** How long after a page has shown something new the browser is asked for its title and its way: they may be others with it. */
const ASK_MS = 200;
/** How long after another page has come a picture of the one before may still come (measured: 124 ms); every second one never does. */
const LATE_MS = 500;
/** So long after a page has come Chrome may draw the one before, by its own time: a 60th of a second (measured: 15 ms; the new one from 14 on, mostly later). */
const STILL_MS = 17;
/**
 * How long at most a page has to draw itself anew after a picture in another scale than its own (drawsScript). Until then Chrome takes a press
 * in a frame of another site for one beside what is there, and says nothing of that.
 */
const REDRAWS_MS = 1_000;
/** How long the page has to say where it is scrolled to (a very busy one: 120 ms), before its last frame is taken at its word. */
const SAYS_MS = 200;
/** The page's own size and sharpness, while no window gives it another. */
const OWN_VIEW: PageView = { ...CONTROL_VIEWPORT, sharpness: 1 };

/** A page of the browser with a session of this server on it. It stands still until that has it run, and with it the page that opens it. */
export interface Came { readonly targetId: string; readonly sessionId: string; readonly openerId?: string | undefined; /** it cannot reach that one, as one that a link opens */ readonly apart?: boolean | undefined }

/** Closes a page, which runs first: closed before that, a window would leave the page that opens it standing still for good. */
export function shut(cdp: Cdp, { targetId, sessionId }: Came): Promise<unknown> {
  void cdp.call("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
  return cdp.call("Target.closeTarget", { targetId }).catch(() => undefined);
}

/** The page of a control as the browser's own windows are given to it, and what it saves. */
export interface Tab extends Saves {
  /** the page, and each window that it ever had */
  readonly known: ReadonlySet<string>;
  /** when it asked last for a window that names no opener, as a link does that is pressed with Ctrl or the middle button */
  asked: number;
  takes(came: Came): void;
  /** its browser has news, or none any more */
  hears(): void;
}

/** What a page is drawn on, with its windows. */
export interface Screen {
  /** whether it can be sharper than one dot to a pixel */
  sharp: boolean;
  /** how many dots it has to a pixel by now */
  readonly ratio: number;
  /** It is to show a page that is so sharp. `fails` is told where it cannot. */
  shows(sharpness: number, fails: () => void): void;
  /** A frame of it says how many it has: only where nobody here chooses that, as for a window that a person may take to another screen. */
  is?(ratio: number): void;
}

/** A page that was made for a control, and what it has for itself. */
export interface Made {
  readonly page: Came;
  readonly screen: Screen;
  /** the profile of its own that it is in, if it has one */
  readonly context: string | undefined;
  /** all of that goes too, once its `windows` are closed */
  leaves(windows: readonly Promise<unknown>[]): void;
}

/** A browser as its pages need it. */
export interface Browser extends News {
  readonly cdp: Cdp;
  /** what it draws comes over a network, and is told only while somebody looks */
  readonly far?: true;
  /** it runs on this PC and has windows, though nobody sees them */
  readonly windowed?: true;
  /** runs on a Mac */
  readonly mac: boolean;
  readonly tabs: Set<Tab>;
  /** what is told as it ends on its own */
  readonly exits: Set<() => void>;
  readonly downloads: Pick<Downloads, "begins" | "saves">;
  /** makes an empty page, in a profile of its own where it is to be `fresh`, or a copy `of` another one */
  makes(fresh: boolean, of?: string): Promise<Made>;
}

/** A window goes to the page that opened it. One that names none goes to the only page that has just asked for one: of two it might be the other's. */
export function comes({ cdp, tabs }: Pick<Browser, "cdp" | "tabs">, page: Came): void {
  const { openerId } = page, [whose, another] = [...tabs].filter((tab) => openerId === undefined ? Date.now() - tab.asked < ASKED_MS : tab.known.has(openerId));
  if (whose && !another) whose.takes(page);
  else void shut(cdp, page);
}

/** What the windows of a page have in common. */
interface Common extends Pick<Browser, "mac" | "far" | "windowed"> { readonly screen: Screen; readonly dialogs: Dialogs; /** somebody looks at the page */ readonly isLooked: () => boolean }

/** A window as its page has it, and what a field in it asks for. */
interface Driven extends PageWindow, Pick<ControlledPage, "file" | "gives"> {
  /** has it run, once all is over that it waits for; over once it does */
  runs(): Promise<void>;
  view(view: PageView): Promise<void>;
  /** It comes in front, and has that size there. */
  shows(view: PageView): void;
  /** Another one stands in front of it. */
  hides(): void;
  /** Somebody looks again, after a while in which nobody did. */
  looks(): void;
  /** A dialog has opened, for which it stands still, or the last one has closed. */
  stands(still: boolean): void;
  /** It is closed, whoever began that; over once Chrome has heard of it. */
  ends(): Promise<unknown>;
}

/** What a page hears of its windows. */
interface Hears extends Pick<PageEvents, "onFrame" | "onChange"> {
  /** it asks for a window that will name no opener */
  readonly onAsk: () => void;
  /** it, or a frame in it, begins to save a file, by Chrome's `Page.downloadWillBegin` */
  readonly onDownload: (params: Record<string, unknown>) => void;
  /** somebody does something there: a press, a key, another address */
  readonly onAct: () => void;
  readonly onClose: () => void;
}

/** An address that leads to a file: that is saved, and the page stays what it was. */
export class IsFile extends Error {}

/** Lets a page that came run, in front and in the size `first`, and does there what is asked. It tells what it looks like and where it is for as long as it stands in front. */
function drive(cdp: Cdp, came: Came, { screen, dialogs, mac, far, windowed, isLooked }: Common, first: PageView, { onFrame, onChange, onAsk, onDownload, onAct, onClose }: Hears): Driven {
  const { targetId, sessionId, apart } = came;
  const gone = new AbortController();
  /** Chrome for it and its frames: a call fails at once where it has closed, as Chrome does not answer what comes as it closes. */
  const chrome = { on: cdp.on.bind(cdp), call: async (...given: Parameters<Cdp["call"]>) => { gone.signal.throwIfAborted(); return cdp.call(...given); } };
  const files = new PageFiles(chrome, targetId, (params, on, agent) => far ? puts(params, on, agent) : does("DOM.setFileInputFiles", { ...params }, Infinity, on, true), () => onChange?.());
  const frames = new Frames(chrome, targetId, sessionId, (on) => {
    if (mac) notesLists(chrome, on);
    const heard = [
      // a session that has gone answers nothing any more
      ...files.hears(on), () => { for (const [over, its] of under) if (its === on) over(false); }, cdp.on("Page.downloadWillBegin", onDownload, on),
      cdp.on("Page.windowOpen", ({ windowFeatures }) => {
        windows += 1;
        // a headless one takes the keyboard for a tab alone
        if (windowed || (!far && (windowFeatures as string[] | undefined)?.includes("toolbar"))) writes.disturbs();
      }, on),
      // the load of the page may never end, and all that it shows may stand in a frame of it
      cdp.on("Page.lifecycleEvent", ({ name, frameId, loaderId }) => {
        if (name !== "firstPaint") return;
        if (loaderId === document) drew();
        if (frameId === targetId || !scrolled) paints();
      }, on),
    ];
    void chrome.call("Page.setLifecycleEventsEnabled", { enabled: true }, on).catch(() => undefined);
    return heard;
  });
  const offs: (() => void)[] = [() => frames.ends(), () => files.ends()];
  const call = (method: string, params?: Record<string, unknown>, waitMs?: number): Promise<Record<string, unknown>> => chrome.call(method, params, sessionId, waitMs);
  /** a call whose answer nobody waits for */
  const ask = (method: string, params?: Record<string, unknown>): void => { void call(method, params).catch(() => undefined); };
  const questions = new WindowDialogs(dialogs, targetId, call, (method, listener) => cdp.on(method, listener, sessionId));
  let front = true;
  const changed = (): void => { if (front) onChange?.(); };
  /** what the page was asked and has not answered yet: Chrome says nothing of some that is under way as another page comes, or as this one is closed, nor while a `dialog` is open */
  const under = new Map<(dialog: boolean) => void, /** the session that it was asked on */ string>();
  /**
   * what a person asks for, or a window: over once Chrome has taken it, however long that takes, unless it is to fail after `waitMs`.
   * Where another page comes meanwhile it is over as well, or `surely` only by Chrome's own answer, which is there LATE_MS after that
   */
  const does = async (...given: Parameters<typeof told>): Promise<void> => { await told(...given); };
  /** the same, with what Chrome answers: nothing where it was over before that */
  const told = async (method: string, params: Record<string, unknown> = {}, waitMs = Infinity, on = sessionId, surely = false): Promise<Record<string, unknown> | undefined> => {
    gone.signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown> | undefined>();
    const over = (dialog: boolean): void => { if (dialog || !surely) resolve(undefined); else setTimeout(() => reject(new Error("another page came")), LATE_MS); };
    const drop = cdp.forward(method, params, on, (reply) => { if ("error" in reply) reject(new Error(reply.error.message)); else resolve(reply.result); }, waitMs);
    under.set(over, on);
    return promise.finally(() => { under.delete(over); drop(); });
  };
  /** Files for a field in a Chrome that is far away. A person's go on their way behind a dialog that opens meanwhile; an agent has to answer that first, and gives them anew. */
  const puts = ({ files, objectId }: { readonly files: readonly string[]; readonly objectId: string }, on: string, agent?: AbortSignal): Promise<void> => putFiles(files, async (script) => {
    const answer = await told("Runtime.callFunctionOn", { objectId, functionDeclaration: script, returnByValue: true }, Infinity, on, true);
    if (answer?.["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
    return (answer?.["result"] as { value?: unknown } | undefined)?.value;
  }, () => {
    agent?.throwIfAborted();
    if (agent && dialogs.first()) throw new DialogOpen();
  });
  /** what only the page itself can say or draw */
  const said = async <T>(ask: () => Promise<T>): Promise<T> => {
    if (dialogs.first()) throw new DialogOpen();
    const { promise, reject } = Promise.withResolvers<never>(), over = (dialog: boolean): void => { if (dialog) reject(new DialogOpen()); };
    under.set(over, sessionId);
    try { return await Promise.race([ask(), promise]); } finally { under.delete(over); }
  };
  /** a picture, or undefined where there is none LATE_MS after another page has come */
  const answered = <T>(given: Promise<T>): Promise<T | undefined> => {
    const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
    const over = (dialog: boolean): void => { if (!dialog) setTimeout(() => resolve(undefined), LATE_MS); };
    under.set(over, sessionId);
    void given.then(resolve, reject).finally(() => under.delete(over));
    return promise;
  };
  /**
   * What takes a picture of the page, and what sizes it, one after another: Chrome draws the page another way for a picture,
   * and at its end sets it back to what it was at the beginning, whatever size it was given meanwhile.
   */
  let turns: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => T | Promise<T>): Promise<T> => {
    const done = turns.then(() => run());
    turns = done.catch(() => undefined);
    return done;
  };
  /** how the page is drawn by now, and how it is to be once all before that have had their turn */
  let view = first, wanted = first;
  /** what its screen had to a pixel as it was sized, and the dots of that which Chrome counts for one of the page, where it takes a point */
  let ratio = screen.ratio, dots = 1;
  const plain = (): void => {
    screen.sharp = false;
    void inTurn(setView);
  };
  const casts = (reduced: boolean) => castOf(far ? FRAME : reduced ? BUSY : CLEAR, windowed && view), roomOf = (cast: ReturnType<typeof casts>): string => `${cast.maxWidth}x${cast.maxHeight}`;
  /** the room that they come in by now, once they have begun, and whether that or how good they are is just being changed */
  let room: string | undefined, low = false, changing = false, castAt = -Infinity, loadAt = 0;
  /**
   * Has them come another way. Chrome acknowledges a second start without changing anything of them: a stop goes before it, both together,
   * and never during a load, after which it would not start again, or while a dialog is up.
   */
  const recast = (reduced: boolean): boolean => {
    if (loading || dialogs.first() || changing || gone.signal.aborted) return false;
    const start = (reduced: boolean) => { const its = casts(reduced); return call("Page.startScreencast", its).then(() => { low = reduced; room = roomOf(its); }); }, before = low;
    changing = true;
    castAt = Date.now();
    ask("Page.stopScreencast");
    void start(reduced).catch(() => { if (!gone.signal.aborted) return start(before); }).then(() => true, () => false).then((is) => { changing = false; if (is) recasts(); });
    return true;
  };
  /** Another size asks for it as soon as that can be: until then the page is taken as it is, as its frames do not fit. */
  function recasts(): void { if (windowed && room !== undefined && room !== roomOf(casts(low))) recast(low); }
  /** the dots that it is drawn with for each pixel */
  const drawnAt = (): number => windowed ? screen.ratio : view.sharpness;
  /** Takes effect at once: no turn waits until it is `done`, which Chrome says with the next page where one is on its way. */
  const setView = (next = view): { done: Promise<unknown> } => {
    const most = screen.sharp ? windowed ? screen.ratio : Infinity : 1;
    view = next.sharpness <= most ? next : { ...next, sharpness: most };
    const { width, height, sharpness } = view;
    screen.shows(sharpness, () => { if (view.sharpness > 1) plain(); });
    ({ ratio } = screen);
    // in a window it has as many as the screen, whose pictures alone are made smaller (casts): else Chrome loses each press on a frame of another site that has round corners
    const has = drawnAt(), scale = dots = has / ratio, metrics = { width, height, deviceScaleFactor: has, mobile: false };
    recasts();
    return { done: Promise.all([
      does("Emulation.setDeviceMetricsOverride", scale === 1 ? metrics : { ...metrics, scale, dontSetVisibleSize: true }),
      ...(scale === 1 ? [] : [does("Emulation.setVisibleSize", { width: Math.round(width * scale), height: Math.round(height * scale) })]),
    ]).catch(() => undefined) };
  };
  /** a picture as `asked` would have it by its turn, and how large the page is in it. One that a dialog comes in the way of ends with that: its turn lasts so long. One that `waits` comes once the dialog is closed, as Chrome has it */
  const taken = (asked: () => Record<string, unknown> | Promise<Record<string, unknown>>, waits = false) => {
    const takes = () => inTurn(async () => {
      if (dialogs.first() && !waits) throw new DialogOpen();
      const { width, height } = view, params = await asked(), picture = await answered(call("Page.captureScreenshot", params, dialogs.first() && AGENT_CALL_WAIT_MS));
      if (picture) return { data: typeof picture["data"] === "string" ? picture["data"] : "", mime: params["format"] === "webp" ? "image/webp" as const : "image/jpeg" as const, width, height };
      // Chrome does not set the page back then either
      setView();
      throw new Error("another page came");
    });
    return waits ? takes() : said(takes);
  };
  let url = "about:blank";
  let title = "";
  let document = "";
  let loading = false;
  /** so often it was about to go elsewhere, so often it has begun to, or is there, and who waits for what becomes of that */
  let moves = 0, starts = 0, windows = 0;
  const heeds = new Set<() => void>(), tellsHeeds = (): void => { for (const heed of [...heeds]) heed(); };
  /** Whether that `is` so within `ms`, looked at anew with each step of the page. */
  const comesTrue = async (is: () => boolean, ms: number, given?: AbortSignal): Promise<boolean> => {
    const { promise, resolve } = Promise.withResolvers<void>(), looks = (): void => { if (is() || dialogs.first() || gone.signal.aborted || given?.aborted) resolve(); }, late = setTimeout(resolve, ms);
    heeds.add(looks);
    given?.addEventListener("abort", looks, { once: true });
    looks();
    try { await promise; } finally {
      clearTimeout(late);
      heeds.delete(looks);
    }
    given?.throwIfAborted();
    if (dialogs.first()) throw new DialogOpen();
    return is();
  };
  let past: { currentIndex: number; entries: readonly { id: number; url: string }[] } = { currentIndex: 0, entries: [] };
  const beside = (step: -1 | 1): { id: number; url: string } | undefined => {
    const entry = past.entries[past.currentIndex + step];
    // the empty page that the tab began on is none to go back to
    return step < 0 && past.currentIndex === 1 && entry?.url === "about:blank" ? undefined : entry;
  };
  const way = () => ({ loading, back: beside(-1) !== undefined, forward: beside(1) !== undefined });
  const look = async (): Promise<void> => {
    await said(async () => {
      const others = Promise.race([frames.answered(), Bun.sleep(SAYS_MS)]), said = await call("Runtime.evaluate", { expression: whereScript, returnByValue: true });
      // a file that it asks for since what was done there last is known then, too, also one of a frame of another site, unless that is busy
      // the address as it was said: by the time that the others have answered the page may have told of another
      [url, title] = (said["result"] as { value: [string, string] }).value;
      await others;
      await files.known();
    });
  };
  const is = ({ targetInfo }: Record<string, unknown>): void => {
    const info = targetInfo as { targetId: string; url: string; title: string };
    if (info.targetId !== targetId || (info.url === url && info.title === title)) return;
    if (info.url !== url) soon();
    // of the same site it may be the page that is here still, which gave itself another, or that one is here before its address is told
    if (info.url !== url && siteOf(info.url) !== siteOf(home)) files.leaves();
    ({ url, title } = info);
    changed();
  };
  // the browser tells of each change of the page's address (setDiscoverTargets), whoever made it: an agent's own
  // DevTools Protocol connection, or the page itself
  offs.push(cdp.on("Target.targetInfoChanged", is));
  /** What it does not tell by itself: another title than the page came with, and what there is before the page and after it. */
  const asks = (): void => {
    void cdp.call("Target.getTargetInfo", { targetId }).then(is, () => undefined);
    void call("Page.getNavigationHistory").then((history) => {
      const before = way();
      past = history as typeof past;
      const now = way();
      if (now.back !== before.back || now.forward !== before.forward) changed();
    }, () => undefined);
  };
  let later: ReturnType<typeof setTimeout> | undefined;
  const soon = (): void => {
    later ??= setTimeout(() => { later = undefined; asks(); }, ASK_MS);
  };
  offs.push(() => clearTimeout(later));
  const loads = (now: boolean) => ({ frameId }: Record<string, unknown>): void => {
    if (frameId !== targetId) return;
    loading = now;
    if (now) {
      loadAt = Date.now();
      moves += 1;
      starts += 1;
    }
    tellsHeeds();
    changed();
    if (now) return;
    // one that was begun just as this load was may not have started
    if (windowed && castAt > loadAt - LATE_MS) recast(low); else recasts();
    asks();
    // an empty one paints nothing
    if (document && !scrolled) paints();
  };
  offs.push(
    cdp.on("Page.frameNavigated", ({ frame, type }) => {
      const { id, loaderId, url: from, urlFragment = "" } = frame as { id: string; loaderId: string; url: string; urlFragment?: string };
      if (id !== targetId) return;
      for (const over of under.keys()) over(false);
      [former, left, document, home, until] = [document, home, loaderId, from + urlFragment, Date.now() + STILL_MS];
      moves += 1;
      starts += 1;
      // one that Chrome had kept is there in whole
      if (type === "BackForwardCacheRestore") loading = false;
      tellsHeeds();
      files.comes(document);
      if (drags) drags.ends();
      changed();
      scrolled = undefined;
      if ((far || windowed) && type !== "BackForwardCacheRestore") awaits();
      rests();
      // one that Chrome had kept is there as it was, and nothing more is told of it
      if (type === "BackForwardCacheRestore") paints();
    }, sessionId),
    ...questions.offs,
    cdp.on("Page.frameStartedLoading", loads(true), sessionId), cdp.on("Page.frameStoppedLoading", loads(false), sessionId),
    cdp.on("Page.navigatedWithinDocument", ({ frameId, url: now }) => {
      if (frameId !== targetId) return;
      home = now as string;
      starts += 1;
      tellsHeeds();
      soon();
    }, sessionId),
    cdp.on("Page.frameRequestedNavigation", ({ disposition, frameId }) => {
      if (disposition === "newTab" || disposition === "newWindow") {
        windows += 1;
        if (!far) writes.disturbs();
        onAsk();
      }
      if (disposition !== "currentTab" || frameId !== targetId) return;
      moves += 1;
      tellsHeeds();
    }, sessionId),
  );
  /**
   * A Chrome with a window lets no press into a page of which it has drawn nothing yet, and says nothing of that. What is done in one that
   * has just come waits for it, and no longer than so: an empty one draws nothing.
   */
  let undrawn: Promise<void> | undefined, drew = (): void => { /* nobody waits */ };
  const awaits = (): void => {
    drew();
    const { promise, resolve } = Promise.withResolvers<void>(), late = setTimeout(() => drew(), DRAWS_MS);
    undrawn = promise;
    drew = () => {
      clearTimeout(late);
      undrawn = undefined;
      resolve();
    };
  };
  offs.push(() => drew());
  /** What was meant for this page waits for that here, and fails where it is not to go there any more. */
  const untilDrawn = async (given?: AbortSignal): Promise<void> => {
    const its = document, { promise, resolve } = Promise.withResolvers<void>(), over = (): void => { resolve(); };
    under.set(over, sessionId);
    given?.addEventListener("abort", over, { once: true });
    try { await Promise.race([undrawn, promise]); } finally { under.delete(over); }
    given?.throwIfAborted();
    if (dialogs.first()) throw new DialogOpen();
    if (document !== its) throw new Error("another page came first");
  };
  let last = "";
  /** its newest picture, in front or not, where it was then, and the document it is of */
  let drawn: ControlFrame | undefined, at = "", of = "";
  /** the document before and the address that it had last, as this one has `home`, and until when Chrome may draw it still */
  let former = "", left = "", home = url, until = 0;
  /** how long the page is to rest before it is taken as it is: longer each time that has shown nothing new */
  let patience = REST_MS;
  /** since when each picture has come in a size that nobody gave the page: Chrome may forget that as another page comes, and one that moves never rests, to be taken as it is */
  let strays: number | undefined;
  const show = (data: string, its = document, { width, height }: { width: number; height: number } = view, mime: FrameMime = "image/jpeg"): void => {
    strays = undefined;
    if (data === last && its === of) return;
    last = data;
    patience = REST_MS;
    drawn = frameOf(Buffer.from(data, "base64"), mime, width, height);
    [at, of] = [its === document ? url : left, its];
    if (front) onFrame(drawn, at, of);
    soon();
  };
  /** Whether a picture is of the size a window gave the page: as that changes, and as a tool takes a picture of its own, others come between. */
  const fits = (data: string): boolean => view === OWN_VIEW || isOf(data, view);
  /** how many in a row were not, though the page has long had that size */
  let astray = 0;
  /** the frames that wait for their acknowledgement, and whether Chrome may have dropped what it drew after them */
  let waiting = 0;
  let crowded = false;
  /** the acknowledgements of those that came while another one stood in front, or nobody looked: without them Chrome draws no fourth */
  const owed: (() => void)[] = [];
  let rest: ReturnType<typeof setTimeout> | undefined;
  /** where the page was scrolled to in its last frame, at first to its top: undefined until there is something to see of it, as it answers nothing before */
  let scrolled: { x: number; y: number } | undefined;
  /** its frames began anew, and none has come yet */
  let afresh = false;
  /**
   * What Chrome dropped of a page that rests by now never comes by itself: shows the page as it is, unless a frame comes
   * first. The screencast runs on: stopped as another page comes, it does not start again.
   */
  const catchUp = (): void => {
    // Taken in a window, a list closes that has just been opened there. Its frames begin anew with one of the page as it is
    if (windowed && !afresh && recast(low)) {
      crowded = false;
      afresh = true;
      patience = Math.min(2 * patience, MOST_REST_MS);
      clearTimeout(rest);
      // if none comes
      rest = setTimeout(catchUp, 2 * REST_MS);
      return;
    }
    // they may have stopped
    crowded = afresh;
    afresh = false;
    const before = last;
    let had = view, its = document;
    patience = Math.min(2 * patience, MOST_REST_MS);
    void taken(async () => {
      [had, its] = [view, document];
      const { width, height, sharpness } = view, scale = sharpness / drawnAt();
      return { ...(far ? FRAME : CATCH_UP_FRAME), ...scale !== 1 && { clip: { ...await place(), width, height, scale } } };
    }).then(({ data, mime }) => {
      if (had !== view || its !== document) return;
      astray = fits(data) ? 0 : astray + 1;
      if (!astray) { if (last === before) show(data, its, had, mime); if (crowded) rests(); return; }
      // a Chrome that took it and yet draws the page no sharper
      if (astray > 1 && view.sharpness > 1) plain();
      crowded = true;
      rests();
    }, () => { if (!gone.signal.aborted) rests(); });
  };
  const rests = (): void => {
    clearTimeout(rest);
    // its only frame may have been taken for one of the page before
    if ((crowded || of !== document) && front && scrolled && isLooked()) rest = setTimeout(catchUp, patience);
  };
  /**
   * There is something to see of the page. Chrome may lose the only frame of one that is there at once: it is taken as it is
   * unless one comes. A busy PC takes a while for that, so it has longer where there is a picture and none was dropped.
   */
  const paints = (): void => {
    scrolled ??= { x: 0, y: 0 };
    clearTimeout(rest);
    if (front && isLooked()) rest = setTimeout(catchUp, drawn && !crowded ? 2 * REST_MS : REST_MS);
  };
  /** so long what stood in front before may still be seen */
  let late: ReturnType<typeof setTimeout> | undefined;
  offs.push(() => { clearTimeout(rest); clearTimeout(late); });
  offs.push(cdp.on("Page.screencastFrame", (params) => {
    const data = params["data"] as string;
    if (afresh) {
      afresh = false;
      clearTimeout(rest);
    }
    const metadata = params["metadata"] as Record<"deviceWidth" | "deviceHeight" | "scrollOffsetX" | "scrollOffsetY" | "timestamp", number>;
    const its = metadata.timestamp * 1_000 < until ? former : document;
    // one of the page before says nothing of this one, nor an empty one
    if (scrolled || !document) scrolled = { x: metadata.scrollOffsetX, y: metadata.scrollOffsetY };
    waiting += 1;
    // frames that show nothing new take their places too; a busy server may never see three wait at once
    crowded ||= waiting === FRAMES_AHEAD || (waiting > 1 && data !== last);
    const has = screen.is ? (dotsOf(data)?.width ?? NaN) / metadata.deviceWidth : ratio;
    if (Math.abs(has - ratio) > 0.01) {
      // it was sized for another one, and comes in that size once more
      screen.is!(ratio = has);
      void inTurn(setView);
    }
    if (view === OWN_VIEW) show(data, its, { width: metadata.deviceWidth / dots, height: metadata.deviceHeight / dots });
    else if (fits(data)) show(data, its);
    else if (front && its === document && Date.now() - (strays ??= Date.now()) > patience) {
      strays = undefined;
      // Chrome goes back to the size that was given as it takes a picture, also where it does not as it is given that once more
      catchUp();
    }
    const acknowledge = (): void => {
      waiting -= 1;
      ask("Page.screencastFrameAck", { sessionId: params["sessionId"] });
    };
    setTimeout(() => { if (front && isLooked()) acknowledge(); else owed.push(acknowledge); }, FRAME_GAP_MS);
    rests();
  }, sessionId));
  /** the agent's own sessions on the page itself, and not on a frame or a worker of it */
  const tools = new Set<string>();
  /** Where the page is scrolled to by now. It does not say while another one is on its way. */
  const place = (): Promise<{ x: number; y: number }> => Promise.race([
    call("Page.getLayoutMetrics").then(({ cssVisualViewport }) => { const { pageX: x, pageY: y } = cssVisualViewport as { pageX: number; pageY: number }; return { x, y }; }),
    new Promise<{ x: number; y: number }>((resolve) => { setTimeout(() => resolve(scrolled ?? { x: 0, y: 0 }), SAYS_MS); }),
  ]);
  /** A picture as an agent asks for it, of one pixel to each of the page's where a window has it sharper: what it sees there is where it clicks. */
  const seen = async (params: Record<string, unknown>, waits?: boolean) => {
    let scaled = false, its = document;
    const picture = await taken(async () => {
      const { width, height } = view, sharpness = drawnAt(), given = params["clip"] as Record<string, unknown> | undefined;
      its = document;
      scaled = sharpness !== 1 || (typeof given?.["scale"] === "number" && given["scale"] !== 1);
      if (sharpness === 1) return params;
      const clip = given ?? { ...await place(), width, height };
      return { ...params, clip: { ...clip, scale: (typeof clip["scale"] === "number" ? clip["scale"] : 1) / sharpness } };
    }, waits);
    // whoever has it presses by it, and that is not to be lost
    const draws = (): Promise<unknown> => Promise.race([call("Runtime.evaluate", { expression: drawsScript, awaitPromise: true }).catch(() => gone.signal.aborted ? undefined : new Promise(() => undefined)), Bun.sleep(REDRAWS_MS)]);
    if (scaled) await (waits ? draws() : said(draws));
    if (gone.signal.aborted) throw new Error("the window closed");
    if (document !== its) throw new Error("another page came");
    return picture;
  };
  const wire: PageWire = {
    targetId,
    attach: (begins) => new Promise((resolve, reject) => {
      cdp.forward("Target.attachToTarget", { targetId, flatten: true }, undefined, (reply) => {
        if ("error" in reply) return reject(new Error(reply.error.message));
        const session = reply.result["sessionId"] as string;
        tools.add(session);
        resolve((async () => begins(session))());
      }, CALL_WAIT_MS);
    }),
    detach: (session) => {
      tools.delete(session);
      void cdp.call("Target.detachFromTarget", { sessionId: session }).catch(() => undefined);
      // a session that had set the view's size takes this server's with it as it ends
      void inTurn(setView);
    },
    forward: (method, params, session, answer) => {
      if (files.passes(method, params) || method === "Page.navigate") onAct();
      // while a window shows the page it has that one's size, whatever a tool sets
      if ((windowed || wanted !== OWN_VIEW) && (method === "Emulation.setDeviceMetricsOverride" || method === "Emulation.clearDeviceMetricsOverride")) {
        answer({ result: {} });
        return () => undefined;
      }
      const answers = method === "Page.handleJavaScriptDialog", { frameId = targetId, url: to, entryId } = params;
      const left = /^Page\.(?:navigate|reload)/.test(method) && frameId === targetId ? questions.leaves(url, typeof to === "string" ? to : past.entries.find(({ id }) => id === entryId)?.url ?? url) : undefined;
      if (!answers && !left && (method !== "Page.captureScreenshot" || !tools.has(session))) return cdp.forward(method, inDots(method, params, dots), session, answer);
      // heard to its end though nobody waits for it any more
      let waits = true;
      const hear = (reply: CdpReply): void => { if (waits) answer(reply); };
      if (answers) {
        const over = dialogs.answering(targetId);
        if (over) cdp.forward(method, params, session, (reply) => { over("result" in reply); hear(reply); }, Infinity);
        // in Chrome's own words, here and below
        else hear({ error: { code: -32602, message: "No dialog is showing" } });
      } else if (left) {
        void left.then((comes) => { if (comes) cdp.forward(method, params, session, hear); else hear({ result: { frameId, errorText: "net::ERR_ABORTED" } }); });
      // one on the tool's own session leaves the page no size but Chrome's own, one on this server's leaves it the window's
      } else if (!windowed && wanted === OWN_VIEW) cdp.forward(method, params, session, (reply) => {
        hear(reply);
        if (view !== OWN_VIEW) void inTurn(setView);
      });
      else void seen(params, true).then(({ data }) => hear({ result: { data } }), ({ message }: Error) => hear({ error: { code: -32000, message } }));
      return () => { waits = false; };
    },
    stopLoading: () => ask("Page.stopLoading"),
    listen: (listener) => cdp.tap(listener),
    version: () => cdp.call("Browser.getVersion"),
    info: async () => (await cdp.call("Target.getTargetInfo", { targetId }))["targetInfo"] as Record<string, unknown>,
  };
  const sized = async (next: PageView): Promise<void> => {
    if ((next === OWN_VIEW) === (wanted === OWN_VIEW) && next.width === wanted.width && next.height === wanted.height && next.sharpness === wanted.sharpness) return;
    wanted = next;
    // Chrome may draw nothing for it, or stop at a size on the way to it
    crowded = true;
    patience = REST_MS;
    rests();
    const { done } = await inTurn(() => setView(next));
    await done;
  };
  const send = (one: InputCall, waitMs?: number): Promise<void> => does(one[0], inDots(...one, dots), waitMs), drags = windowed && new Drags(send);
  const writes = new Composing((one, waitMs) => drags ? drags.sends(one, waitMs) : send(one, waitMs), (text) => frames.everywhere(overScript(text)));
  if (drags) offs.push(cdp.on("Input.dragIntercepted", ({ data }) => { drags.begins(data); }, sessionId));
  // all of it before it runs, for which whoever opened it stands still: it has its size and is heard from its first script on
  const begins = [call("Emulation.setFocusEmulationEnabled", { enabled: true })];
  setView();
  if (windowed) begins.push(call("Input.setInterceptDrags", { enabled: true }));
  const cast = casts(false);
  room = roomOf(cast);
  begins.push(call("Page.startScreencast", cast));
  let nextChange = -Infinity;
  // The next frame reconsiders feedback that arrived during the cooldown.
  const setCongested = (wanted: boolean): void => {
    if (far || !front || wanted === low || performance.now() < nextChange) return;
    if (recast(wanted)) nextChange = performance.now() + 2_000;
  };
  // it may be closed before it runs
  for (const one of begins) one.catch(() => undefined);
  /** what is to be over before it runs */
  const waits: Promise<unknown>[] = [];
  let begun = false;
  return {
    targetId,
    wire,
    waitsFor(ready) {
      if (!begun) waits.push(ready);
      return !begun;
    },
    async runs() {
      const run = (): Promise<unknown> => call("Runtime.runIfWaitingForDebugger");
      if (waits.length > 0) {
        // Chrome answers nobody in a window apart before its page has come, which may ask something at once: it goes there, and stands still before its first
        // script. That is surely so where the page opened it. One that a press with Ctrl opens Chrome does not hold, though it says so: now and then its script is first
        if (apart) {
          const comes = run();
          ask("Page.waitForDebugger");
          await comes.catch(() => undefined);
        }
        // each tool adds to these as it gets its session there
        await inTime((async () => { for (const ready of waits) await ready; })(), SETS_UP_MS).catch(() => undefined);
      }
      begun = true;
      await Promise.all([...begins, run()]);
    },
    url: () => url,
    title: () => title,
    document: () => document,
    way,
    size: () => ({ width: view.width, height: view.height }),
    view: sized,
    setCongested,
    shows(next) {
      front = true;
      ask("Page.bringToFront");
      for (const acknowledge of owed.splice(0)) acknowledge();
      // what it looked like, until it is drawn anew: Chrome draws nothing of one that rests. Most that are new have a picture in less than a moment
      if (drawn) onFrame(drawn, at, of); else late = setTimeout(() => { if (!drawn) onFrame(null); }, REST_MS);
      crowded = true;
      patience = REST_MS;
      rests();
      void sized(next);
    },
    hides() {
      front = false;
      clearTimeout(rest);
      clearTimeout(late);
    },
    looks() {
      if (!front) return;
      for (const acknowledge of owed.splice(0)) acknowledge();
      // it is taken as it is at once: nothing may have changed there since, which draws nothing
      patience = REST_MS;
      clearTimeout(rest);
      if (scrolled) rest = setTimeout(catchUp);
    },
    stands(still) {
      tellsHeeds();
      if (still) for (const over of under.keys()) over(true);
      else {
        recasts();
        // what it had drawn before may not have been shown
        crowded = true;
        patience = REST_MS;
        rests();
      }
    },
    ends() {
      for (const off of offs) off();
      for (const over of under.keys()) over(false);
      questions.ends();
      gone.abort(new Error("the window closed"));
      tellsHeeds();
      const over = shut(cdp, came);
      cdp.leave(sessionId);
      return over;
    },
    async input(calls, waitMs, given) {
      if (dialogs.first()) throw new DialogOpen();
      if (undrawn) await untilDrawn(given);
      for (const one of calls) if (files.passes(...one)) onAct();
      await Promise.all(calls.map((one) => writes.sends(one, waitMs)));
    },
    async go(to) {
      onAct();
      const entry = to === "back" ? beside(-1) : to === "forward" ? beside(1) : undefined, next = typeof to === "object" ? to.url : to === "reload" ? url : entry?.url;
      // there is none that way, and this one is not left
      if (next === undefined) return;
      const left = questions.leaves(url, next);
      if (left && !await left) return;
      if (entry) return does("Page.navigateToHistoryEntry", { entryId: entry.id });
      return to === "reload" ? does("Page.reload") : does("Page.navigate", { url: next });
    },
    look,
    mac,
    follows(all = false) {
      const [before, had, its, open] = all ? [0, 0, "", windows] : [moves, starts, document, windows];
      return async (given) => {
        // a form goes on its way only once the page is through with what was done
        if (moves === before) await said(() => call("Runtime.evaluate", { expression: turnScript, returnByValue: true, awaitPromise: true })).catch(() => undefined);
        if ((moves !== before || dialogs.first()) && await comesTrue(() => starts !== had, BEGINS_MS, given) && loading) {
          // it may lead to a file, or nowhere: then it only stops
          if (await comesTrue(() => !loading || document !== its, LANDS_MS, given)) await comesTrue(() => !loading, FILLS_MS, given);
        }
        return windows !== open;
      };
    },
    async navigate(to, given) {
      onAct();
      const signal = given ? AbortSignal.any([given, gone.signal]) : gone.signal;
      // the person took the page: the load is stopped, and its answer (a slow server's headers) is not waited for
      const stopped = new Promise<never>((_, reject) => {
        const stop = (): void => { ask("Page.stopLoading"); reject(new Error("the wait for the page was stopped")); };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      stopped.catch(() => undefined);
      await said(async () => {
        // none is open by now, but the page may be on its way out of one still
        if (await Promise.race([questions.leaves(url, to), stopped]) === false) throw new Error("net::ERR_ABORTED");
      });
      const load = loaded(cdp, sessionId, signal);
      await said(async () => {
        const answer = await Promise.race([call("Page.navigate", { url: to }), stopped]);
        if (typeof answer["errorText"] === "string" && answer["errorText"] !== "") {
          await look().catch(() => undefined);
          throw answer["isDownload"] === true ? new IsFile() : new Error(answer["errorText"]);
        }
        const next = answer["loaderId"], isThere = (): boolean => document === next;
        // a change of the address within the same document fires no load. One that is there is of use before all that belongs to it is, which may never come
        if (next !== undefined) await Promise.race([load.promise, comesTrue(isThere, LOAD_WAIT_MS, signal).then(() => inTime(load.promise, RESTS_MS))]).catch((error: unknown) => { if (signal.aborted || !isThere()) throw error; });
        await look();
      }).finally(() => load.stop());
    },
    async arrives(given) {
      const signal = given ? AbortSignal.any([given, gone.signal]) : gone.signal, load = loaded(cdp, sessionId, signal);
      // where it is there already nothing more is told of it
      try { if (document === "" || loading) await load.promise; } catch (error) { if (signal.aborted || document === "") throw error; } finally { load.stop(); }
      await look();
    },
    async evaluate(script) {
      const answer = await said(() => call("Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true }));
      if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
      return (answer["result"] as { value?: unknown }).value;
    },
    accessibility: () => said(() => readAccessibility(call)),
    onNode: (node, script, may) => said(() => onAccessibleNode(call, targetId, node, script, may)),
    framed: (around, nth, looked) => said(() => frames.within(around, nth, looked)),
    async evaluateInWorld(script, may, acts = false, frame) {
      const { on, frameId } = frame ?? { on: sessionId, frameId: targetId }, { executionContextId: contextId } = await said(() => chrome.call("Page.createIsolatedWorld", { frameId, worldName: WORLD }, on));
      const answer = await said(() => {
        may?.();
        if (acts) {
          files.goesOn();
          onAct();
        }
        return chrome.call("Runtime.evaluate", { expression: script, contextId, returnByValue: true, awaitPromise: true, userGesture: true }, on);
      });
      if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
      return (answer["result"] as { value?: unknown }).value;
    },
    screenshot: () => seen({ format: "png" }),
    opened: (anew) => said(() => openField(frames, view, mac, anew)),
    file: () => files.asked(),
    gives: (id, paths, gone, agent) => files.gives(id, paths, document, gone, agent),
    close: onClose,
  };
}

/** A page of the browser for one control, with the windows that it opens; `released` is told once it is closed. */
export async function openTab(browser: Browser, { onFrame, onChange, onWindow, onExit }: PageEvents, fresh: boolean, released: () => void, of?: string): Promise<ControlledPage> {
  const { cdp } = browser, made = await browser.makes(fresh, of);
  const offs: (() => void)[] = [];
  const pages = new Map<string, Driven>(), known = new Set<string>();
  let closed = false;
  const exit = (barred?: Barred): void => { if (!closed) onExit(barred); };
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    browser.exits.delete(exit);
    for (const off of offs) off();
    made.leaves([...pages.values()].reverse().map((page) => page.ends()));
  };
  const close = (): void => {
    if (closed) return;
    teardown();
    released();
  };
  try {
    const dialogs = new Dialogs((open) => {
      if (closed) return;
      for (const window of pages.values()) window.stands(open);
      onChange?.();
    });
    /** somebody looks at it, or one does who asks for it now and then, until that moment */
    let looks = !browser.far, until = 0;
    const isLooked = (): boolean => looks || Date.now() < until, common: Common = { screen: made.screen, dialogs, mac: browser.mac, ...browser.far && { far: browser.far }, ...browser.windowed && { windowed: browser.windowed }, isLooked };
    /** how large the one in front is to be */
    let view = OWN_VIEW;
    /** the files that it began to save since somebody did something there */
    let saves = 0;
    // nobody was signed in to anything in an empty profile
    const notes = new Notes(() => onChange?.(), fresh ? undefined : browser);
    const tab: Tab = {
      known, asked: -Infinity, context: made.context,
      begins: () => ++saves,
      notes: (note) => notes.tells(note),
      hears: () => onChange?.(),
      takes(window) {
        if (pages.size > MOST_WINDOWS) {
          notes.tells({ kind: "windows", most: MOST_WINDOWS });
          return void shut(cdp, window);
        }
        const opened = keeps(window, () => goes(window));
        onWindow?.(opened);
        // before it comes in front, for which Chrome takes some milliseconds: one that was opened with Ctrl is on its way already. It may be closed before it runs
        opened.runs().catch(() => undefined);
        chosen = undefined;
        turns();
      },
    };
    const keeps = (page: Came, onClose: () => void): Driven => {
      known.add(page.targetId);
      const driven = drive(cdp, page, common, view, {
        onFrame, onChange, onClose, onAsk: () => { tab.asked = Date.now(); }, onDownload: (params) => browser.downloads.begins(params, tab), onAct: () => { saves = 0; notes.acts(); },
      });
      pages.set(page.targetId, driven);
      return driven;
    };
    const main = keeps(made.page, close);
    /** `chosen`: by a person, among several. `dropped`: they have closed the page itself, which its windows may still speak to */
    let shown = main, chosen: Driven | undefined, dropped = false;
    const tabs = (): Driven[] => [...pages.values()].slice(dropped ? 1 : 0);
    /** The one that was chosen stands in front, else the newest. */
    const turns = (): void => {
      const next = chosen ?? [...pages.values()].at(-1)!;
      if (next === shown) return;
      shown.hides();
      shown = next;
      next.shows(view);
      onChange?.();
    };
    /** A window is closed: by itself, by whoever has the page, or as it crashed. */
    const goes = ({ targetId, barred }: { targetId: string; barred?: Barred }): void => {
      const window = pages.get(targetId);
      if (window === undefined) return;
      // there is no page left to drive
      if (window === main) return exit(barred);
      pages.delete(targetId);
      void window.ends();
      if (barred) notes.tells({ kind: barred });
      // what it opened last may still come
      setTimeout(() => known.delete(targetId), ASKED_MS);
      if (window === chosen) chosen = undefined;
      // the page itself is closed already
      if (tabs().length === 0) return exit(barred);
      turns();
      // one that stood behind is gone from the tabs all the same
      onChange?.();
    };
    const ended = (params: Record<string, unknown>): void => goes(params as { targetId: string; barred?: Barred });
    offs.push(cdp.on("Target.targetDestroyed", ended), cdp.on("Target.targetCrashed", ended));
    browser.tabs.add(tab);
    offs.push(() => browser.tabs.delete(tab));
    await main.runs();
    browser.exits.add(exit);
    const page: ControlledPage = {
      ...main,
      windows: () => [...pages.values()].slice(1),
      front: () => shown === main ? page : shown,
      tabs: () => tabs().map((one) => one === main ? page : one),
      shows(targetId) {
        const one = tabs().find((one) => one.targetId === targetId);
        if (!one) return;
        chosen = one;
        turns();
      },
      drops(targetId) {
        const left = tabs(), one = left.find((one) => one.targetId === targetId);
        if (!one) return true;
        if (left.length === 1) return false;
        if (one === main) {
          dropped = true;
          if (chosen === main) chosen = undefined;
          turns();
          onChange?.();
        } else one.close();
        return true;
      },
      dialog: () => dialogs.first(),
      answer: (...given) => inTime(dialogs.answer(...given), CALL_WAIT_MS),
      // the name of each begins with the next number
      file: () => [...pages.values()].flatMap((one) => one.file() ?? []).sort((one, other) => parseInt(one.id) - parseInt(other.id))[0],
      gives: async (file, ...what) => await [...pages.values()].find((one) => one.file()?.id === file)?.gives(file, ...what) ?? false,
      isSaving: () => browser.downloads.saves(tab),
      note: () => notes.last(),
      tells: (note) => notes.tells(note),
      reads: (note) => notes.reads(note),
      looked(is, ms) {
        if (!browser.far) return;
        const did = isLooked();
        if (ms === undefined) looks = is; else until = Date.now() + ms;
        if (!did && isLooked()) shown.looks();
      },
      view(given) {
        view = given === null ? OWN_VIEW : { ...given, sharpness: Math.min(given.sharpness, Math.sqrt(MOST_DOTS / (given.width * given.height))) };
        return shown.view(view);
      },
    };
    return page;
  } catch (error) {
    teardown();
    throw error;
  }
}
