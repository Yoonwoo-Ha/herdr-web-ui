/**
 * What an agent has its page do, by one action (packages/protocol/browser-control.ts AgentAction). Which agent may, and until when, is
 * known to whoever asks (browser-control.ts): it says so again before each thing that goes to the page.
 */
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { keepFieldScript, type ReplaceField, replaceFieldScript } from "../../../../packages/browser/field-scripts.ts";
import { axElementScript, axListScript, findElementScript, findListScript, findRefElementScript, focusedScript, keptScript, type Script, selectScript } from "../../../../packages/browser/page-scripts.ts";
import { itemsScript, toEndScript } from "../../../../packages/browser/read-scripts.ts";
import { isKept } from "../../../../packages/browser/sites.ts";
import { type ActionResult, type AgentAction, type Awaited, COLLECTS, type ControlAction, MOST_COLLECTED, type OptionChoice, SCROLLS, WAIT_MS } from "../../../../packages/protocol/browser-control.ts";
import { ELEMENT_REFUSALS, FIELD_NOT_REPLACED, FILE_NOT_GIVEN, PAGE_REFUSALS, unloaded } from "../../../../packages/protocol/browser-panel.ts";
import { BrowserPanelRefused } from "./browser-panels.ts";
import { inTime } from "./chrome-cdp.ts";
import { type ControlledPage, IsFile, type PageWindow } from "./controlled-page.ts";
import { type ActFacts, ActionFailed, type GoingAct, siteOf } from "./page-acts.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { TooLarge } from "./page-file-parts.ts";
import type { Framed } from "./page-frames.ts";
import { clicked, hovered, type InputCall, isNamed, pressed, scrolled, stepsOf, typed, wheeled } from "./page-input.ts";
import { captchaOn, forgets, frameOf, framesOf, hasThere, onPage, readParts } from "./page-parts.ts";

/** Characters typed at once: the person's input is honoured between two of them. */
const TYPE_CHUNK = 32;
/** How long the page has to take what an agent sent it, or today's screen. */
export const TAKES_MS = 30_000;
/** How long files may be on their way to it: to the person's own Chrome they go over the line to its computer. */
const GIVES_MS = 120_000;
/** How long it has to say where the keyboard is, for whoever is shown that. */
const SAYS_MS = 1_000;
/** So much is told of the names of the files that it gives. */
const MOST_NAMES = 200;
/** So long what an agent is to press has to come, to be seen, to be free and to be of use, and so often that is looked at. */
const COMES_MS = 5_000, LOOKS_MS = 100;
/** So often it is looked whether what an agent waits for is there. */
const WAITS_MS = 200;
/** A window that a page has asked for has so long to come: Chrome may keep the page from opening one. In the person's own Chrome it is there only once its site has answered. */
const OPENS_MS = 1_500, OPENS_OWN_MS = 10_000;
/** What Cloudflare asks before a page it mostly finds out by itself, in so long. */
const CLEARS_MS = 10_000, CLEARED_MS = 500;
/** Once a list was scrolled it has so long to be drawn anew, and at its end so long to get more. So near to that counts as there. A wheel that nobody hears has moved nothing by then. */
const DRAWN_MS = 120, FETCHED_MS = 3_000, NEAR_END = 50, UNMOVED_MS = 500;
/** So much of what was gathered is told at most. */
const MOST_GATHERED = 200_000;
/** How the gate of the person's own Chrome (gate.ts) begins to say that it has no such script: an extension there may be older than this Ovis. */
const NO_SCRIPT = /^Runtime\.(?:evaluate|callFunctionOn) is not for/;
/** How such an action asks something of the window that it was done in. */
type Asks = <T>(ask: (page: PageWindow) => Promise<T>) => Promise<T>;

/** The window that stands in front of the page, if one does. */
export const windowOf = (page: ControlledPage | null): PageWindow | undefined => page?.front() === page ? undefined : page?.front();

/** How large the page was as its agent looked at it last, and which window stood in front. `moved`: a person has scrolled it since. */
export interface Saw { readonly width: number; readonly height: number; readonly window?: PageWindow | undefined; readonly moved?: true }
export interface Doing {
  /** the page, for as long as this agent may go on with it: it throws after that */
  readonly turn: () => ControlledPage;
  /** whether it is this agent's still, or somebody else has it by now */
  readonly isIts: () => boolean;
  /** ends what goes on */
  readonly signal: AbortSignal;
  readonly act: GoingAct;
  /** in the person's own Chrome */
  readonly own: boolean;
  /** where the file at that path of this PC stands: it fails where no page may be given that */
  readonly hands: (path: string) => Promise<string>;
  readonly saw: () => Saw;
  readonly seen: (saw: Saw) => void;
  /** over as the page has taken what was sent there */
  readonly sends: (sent: Promise<void>) => void;
  /** that is done, and what of it anybody is told */
  readonly did: (kind: ControlAction["kind"], extra?: Omit<ControlAction, "by" | "kind" | "at">) => void;
  /** what is to be pressed has so long to come, where that is not COMES_MS */
  readonly comesMs?: number | undefined;
}

/** What the page keeps by its node goes by this in place of a ref. */
const OF_TREE = "@tree";
/** An AX ref only addresses a backend node of this page's latest read. DOM reads keep
 * their own map in the isolated world and invalidate this one. */
const trees = new WeakMap<PageWindow, { snapshot: string; document: string; nodes: readonly number[] }>();

export async function does(action: AgentAction, its: Doing): Promise<ActionResult> {
  try { return await doesIt(action, its); } catch (error) {
    throw its.own && error instanceof Error && NO_SCRIPT.test(error.message) ? new ActionFailed(ELEMENT_REFUSALS.extension) : error;
  }
}

async function doesIt(action: AgentAction, its: Doing): Promise<ActionResult> {
  const { signal, act, seen, did, comesMs = COMES_MS } = its, whole = its.turn(), page = whole.front(), window = windowOf(whole), said = window && { window: true as const };
  if (whole.dialog() && action.kind !== "answer-dialog" && action.kind !== "close-window") throw new DialogOpen();
  const { promise: over, reject } = Promise.withResolvers<never>();
  over.catch(() => undefined);
  signal.addEventListener("abort", () => reject(new Error("the agent has the page no more")), { once: true });
  /** What is asked of the page goes there in the turn in which the agent is found to have it still, and is waited for no longer than it has. */
  const asks: Asks = (ask) => {
    its.turn();
    return Promise.race([ask(page), over]);
  };
  /** sent whole */
  const send = (...calls: InputCall[]): Promise<void> => asks(() => {
    const sent = page.input(calls, TAKES_MS, signal);
    its.sends(sent.catch(() => undefined));
    return sent;
  });
  const done = (captcha?: string): ActionResult => {
    const front = whole.front(), dialog = whole.dialog(), file = whole.file();
    return { kind: "done", url: front.url(), title: front.title(), ...(windowOf(whole) && { window: true as const }), ...(dialog && { dialog }), ...(file && { file }), ...(front.way().loading && { loading: true as const }), ...(captcha !== undefined && { captcha }) };
  };
  /** Who asks there whether somebody is a person, once it is clear that they go on asking. */
  const captchaThere = async (): Promise<string | undefined> => {
    for (const until = Date.now() + CLEARS_MS; ;) {
      const captcha = whole.dialog() ? undefined : await asks(() => captchaOn(whole.front()));
      if (captcha !== "Cloudflare" || Date.now() >= until) return captcha;
      await asks(() => Bun.sleep(CLEARED_MS));
    }
  };
  const lands = page.follows?.(), stood = page.document();
  /** done, once the page that this has led to is there, or another window, and has said where it is by now */
  const led = async (): Promise<ActionResult> => {
    // a dialog that it has opened is what this answers with
    const opens = await asks(() => (lands?.(signal) ?? Promise.resolve(false)).catch(() => false));
    for (const until = Date.now() + (its.own ? OPENS_OWN_MS : OPENS_MS); opens && whole.front() === page && !whole.dialog() && Date.now() < until;) await asks(() => Bun.sleep(LOOKS_MS / 2));
    await asks(() => page.look().catch(() => undefined));
    const front = whole.front();
    if (front !== page) {
      await asks(async () => { await front.follows?.(true)(signal).catch(() => undefined); });
      await asks(() => front.look().catch(() => undefined));
    }
    return done(whole.front() !== page || page.document() !== stood ? await captchaThere() : undefined);
  };
  const { targetId: front } = page, knows = (facts: ActFacts): void => { act.knows({ ...facts, front, document: page.document() }); };
  /** Where the next letters go. It is asked before they are sent, and nobody waits for the answer. */
  const goesThere = (tells: (field: ActFacts) => ActFacts): void => {
    void inTime(page.evaluate(focusedScript), SAYS_MS).then((said) => said as ActFacts | null, () => ({ secret: true as const })).then((field) => {
      // by then the keyboard may be where a person writes
      if (its.isIts()) knows(tells(field ?? {}));
    });
  };
  switch (action.kind) {
    case "read": {
      if (action.accessibility) {
        const snapshotId = randomUUID(), document = page.document();
        if (!page.accessibility) throw new ActionFailed(PAGE_REFUSALS.no_tree);
        const tree = await asks(() => page.accessibility!());
        if (its.turn().front() !== page || page.document() !== document) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
        trees.set(page, { snapshot: snapshotId, document, nodes: tree.nodesByRef });
        forgets(page);
        knows({});
        did("read");
        return { kind: "read", page: { url: page.url(), title: page.title(), text: "", cut: tree.cut, elements: [], snapshot: tree.snapshot, snapshot_id: snapshotId, document_id: document, ...said } };
      }
      const { selector = null, visible = false } = action, reads = () => readParts(page, { selector, visible }, asks);
      // another page may come just as this one is read: that one is read then
      const read = await reads().catch(async (error: unknown) => {
        its.turn();
        if (error instanceof DialogOpen || !page.follows) throw error;
        await asks(() => page.follows!(true)(signal).catch(() => undefined));
        return reads();
      });
      if ("error" in read) throw new ActionFailed(ELEMENT_REFUSALS.not_found, "missing");
      its.turn();
      trees.delete(page);
      knows(read.facts);
      did("read");
      return { kind: "read", page: { ...read.page, ...said } };
    }
    case "wait": {
      const { for: sought, gone = false, ms = WAIT_MS } = action;
      for (const until = Date.now() + ms; ;) {
        const is = await isThere(sought, (ask) => { const now = its.turn(); return asks(() => ask(now.front())); }, () => { its.turn(); });
        // while another page is on its way nobody can tell
        if (is !== undefined && is !== gone) break;
        if (Date.now() >= until) throw new ActionFailed(PAGE_REFUSALS[gone ? "not_gone" : "not_there"], gone ? undefined : "missing");
        await asks(() => Bun.sleep(WAITS_MS));
      }
      knows({});
      did("read");
      await asks(() => whole.front().look().catch(() => undefined));
      return done();
    }
    case "collect": {
      const { items, fields = {}, limit = COLLECTS, scrolls: most = SCROLLS } = action, rows = new Map<string, Row>();
      const looks = async (all: boolean, pushes = false): Promise<Items> => {
        const script = itemsScript({ items, fields, most: all ? MOST_COLLECTED : 0, pushes }), said = await asks((page) => page.evaluateInWorld?.(script, () => { its.turn(); }, pushes) ?? page.evaluate(script)) as Items | { error: "selector" | "field" };
        if ("error" in said) throw new ActionFailed(PAGE_REFUSALS[said.error]);
        return said;
      };
      let now = await looks(true), scrolls = 0, end = false, size = 0, pushes = false;
      // a list that has just come may have nothing in it yet
      for (const until = Date.now() + comesMs; now.rows.length === 0 && Date.now() < until; now = await looks(true)) await asks(() => Bun.sleep(LOOKS_MS));
      if (now.rows.length === 0) throw new ActionFailed(ELEMENT_REFUSALS.not_found, "missing");
      for (;;) {
        for (const row of now.rows) {
          const key = JSON.stringify(row);
          if (rows.has(key) || rows.size >= limit || size + key.length > MOST_GATHERED) continue;
          rows.set(key, row);
          size += key.length;
        }
        if (end || rows.size >= limit || size >= MOST_GATHERED || scrolls >= most) break;
        const before = now, began = Date.now();
        if (pushes) now = await looks(false, true); else await send(wheeled(before.x, before.y, 0, before.by));
        scrolls += 1;
        // what has changed is taken at once: there is more to come only at the end of what is there, which takes longest
        for (;;) {
          await asks(() => Bun.sleep(LOOKS_MS / 2));
          now = await looks(false);
          const took = Date.now() - began, moved = now.top !== before.top;
          if (now.says !== before.says) break;
          if (!moved && before.left > NEAR_END) {
            if (took < UNMOVED_MS) continue;
            // it is scrolled by the page itself from here on, and where that does nothing either there is nothing more
            end = pushes;
            pushes = true;
            break;
          }
          if (now.left > NEAR_END ? took >= DRAWN_MS : took >= FETCHED_MS) {
            end = now.left <= NEAR_END;
            break;
          }
        }
        now = await looks(true);
      }
      knows({});
      did("read");
      return { kind: "collected", url: page.url(), rows: [...rows.values()], scrolls, end };
    }
    case "close-window":
      if (window === undefined) throw new ActionFailed(PAGE_REFUSALS.no_window);
      window.close();
      did("close-window");
      return led();
    case "answer-dialog":
      if (!await asks(() => whole.answer(action.dialog, action.accept, action.text))) throw new ActionFailed(PAGE_REFUSALS.answered);
      did("answer-dialog");
      return led();
    case "give-files": {
      const { file: id, paths } = action, file = whole.file();
      if (file?.id !== id) throw new ActionFailed(FILE_NOT_GIVEN.gone);
      if (file.folder) throw new ActionFailed(FILE_NOT_GIVEN.folder);
      if (paths.length > 1 && !file.many) throw new ActionFailed(FILE_NOT_GIVEN.one);
      const name = paths.map((path) => basename(path)).join(", ").slice(0, MOST_NAMES), files: string[] = [];
      knows({ name });
      for (const path of paths) files.push(await asks(() => its.hands(path)));
      const late = AbortSignal.any([signal, AbortSignal.timeout(GIVES_MS)]);
      const has = await asks(() => inTime(whole.gives(id, files, () => undefined, late), GIVES_MS)).catch((error: unknown) => { throw error instanceof TooLarge ? new ActionFailed(FILE_NOT_GIVEN.large) : error; });
      if (!has) throw new ActionFailed(FILE_NOT_GIVEN[whole.file()?.id === id ? "kept" : "gone"]);
      did("give-files", { target: name });
      return led();
    }
    case "screenshot": {
      knows({});
      const { data, ...size } = await asks(() => page.screenshot());
      its.turn();
      seen({ ...size, window });
      did("screenshot");
      return { kind: "screenshot", mime: "image/png", data, ...said };
    }
    case "navigate":
      knows(siteOf(action.url));
      await page.navigate(action.url, signal).catch((error: unknown) => {
        // the person took the page while it loaded: that is why the wait ended
        its.turn();
        // the page asks something as it comes, or the one before as it is to go
        if (error instanceof DialogOpen) return;
        throw error instanceof IsFile ? new BrowserPanelRefused("browser_leads_to_file") : its.own && isKept(error) ? new BrowserPanelRefused("browser_own_address") : new ActionFailed(unloaded(error), "unloaded");
      });
      did("navigate", { target: action.url });
      return done(await captchaThere());
    case "hover":
    case "click": {
      if ("selector" in action || "ref" in action) {
        const { name } = await pointAt(asks, action, send, knows, signal, comesMs);
        did(action.kind, { target: name });
      } else {
        const { width, height } = page.size();
        const saw = its.saw();
        if (window !== saw.window) throw new ActionFailed(PAGE_REFUSALS.windows);
        if (saw.moved) throw new ActionFailed(PAGE_REFUSALS.moved);
        if (width !== saw.width || height !== saw.height || action.x >= width || action.y >= height) throw new ActionFailed(PAGE_REFUSALS.resized);
        knows({ box: { x: action.x / width, y: action.y / height, width: 0, height: 0 } });
        await send(...clicked(action.x, action.y));
        did("click");
      }
      return led();
    }
    case "type": {
      let most = action.text.length, field: ActFacts | undefined;
      const goesTo = (facts: ActFacts): ActFacts => ({ ...field = facts, chars: most });
      const selector = "selector" in action ? action.selector : undefined;
      const ref = "ref" in action ? action.ref : undefined;
      const snapshot = "snapshot_id" in action ? action.snapshot_id : undefined;
      const target = selector !== undefined ? { selector } : ref !== undefined ? { ref, ...snapshot !== undefined && { snapshot_id: snapshot } } : undefined;
      const document = page.document(), id = randomUUID(), /** a ref of the accessibility tree: the field is kept in the page by its node, and never looked for among refs of a read before */ node = action.clear === true && ref !== undefined ? nodeOf(page, ref, snapshot) : undefined;
      const verify = (): void => {
        its.turn();
        if (page.document() !== document || (node && !node.still())) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
      };
      const framed = ref === undefined ? undefined : frameOf(page, ref);
      /** One step of what has the text replace all that the field has; undefined where a dialog has opened, which is what this answers with then. */
      const replaces = async (step: "looks" | "marks" | "took"): Promise<ReplaceField | undefined> => {
        try {
          if (page.document() !== document) throw new ActionFailed(FIELD_NOT_REPLACED[step === "took" ? "untaken" : "elsewhere"]);
          const script = replaceFieldScript(selector ?? null, node ? OF_TREE : ref ?? null, snapshot ?? "", document, id, step);
          if (step === "looks" && node) {
            const kept = await asks((page) => onNode(page, node, keepFieldScript(id), verify)) as { error?: "stale" } | null;
            if (kept?.error) return { error: kept.error };
          }
          const said = await asks((page) => {
            const said = inTime(page.evaluateInWorld?.(script, () => { its.turn(); }, false, framed) ?? page.evaluate(script), TAKES_MS);
            // it changes what is marked there: a person who takes the page over comes after that
            its.sends(said.then(() => undefined, () => undefined));
            return said;
          }) as ReplaceField;
          if ("error" in said && said.error in FIELD_NOT_REPLACED) throw new ActionFailed(FIELD_NOT_REPLACED[said.error as keyof typeof FIELD_NOT_REPLACED]);
          return said;
        } catch (error) {
          if (step !== "looks" && error instanceof DialogOpen && whole.dialog()) return undefined;
          if (field && its.isIts()) knows({ ...field, chars: 0 });
          throw its.own && error instanceof Error && NO_SCRIPT.test(error.message) ? new ActionFailed(FIELD_NOT_REPLACED.old) : error;
        }
      };
      let name: string | undefined;
      if (action.clear === true) {
        // how much is typed is told once it is known what kind of field it is by then
        const tells = (facts: ActFacts): void => { knows(field = facts); }, looks = async (): Promise<Found | { facts: ActFacts }> => {
          const found = await replaces("looks") as Found | { facts: ActFacts };
          return "x" in found ? asks((page) => placed(page, framed, found, verify)) : found;
        };
        let found = await looks();
        for (const until = Date.now() + comesMs; target && mayCome(found, selector !== undefined) && Date.now() < until; found = await looks()) await asks(() => Bun.sleep(LOOKS_MS));
        if (target) name = await pointed({ ...target, kind: "click" }, found as Found, send, tells, verify);
        else tells(found.facts ?? {});
        // What stands there is marked, and goes as the first of the text comes: a page hears of one change, as when a person types over it. Nothing is lost where that text never comes.
        const marked = whole.dialog() ? undefined : await replaces("marks");
        if (marked) {
          knows(goesTo(marked.facts ?? {}));
          // another page may have come as that was answered: the text is not for that one
          if (page.document() !== document) { most = 0; knows(goesTo(field ?? {})); throw new ActionFailed(FIELD_NOT_REPLACED.elsewhere); }
        }
      } else if (target) {
        const its = await pointAt(asks, { ...target, kind: "click" }, send, (facts) => knows(goesTo(facts)), signal, comesMs);
        ({ name } = its);
        // the click has put the caret somewhere in what the field has. An extension from before does not know how to move it, and the text goes in there
        if (!whole.dialog()) await asks((page) => (page.evaluateInWorld?.(toEndScript, verify, false, its.frame) ?? Promise.resolve()).catch(() => undefined));
      } else goesThere(goesTo);
      // a dialog that it opens is what it answers with, and what it had left to do is not done
      let chars = 0;
      // what replaces something goes at once: a page may have the keyboard elsewhere after a part of it, or keep the rest out
      const chunk = action.clear === true ? action.text.length : TYPE_CHUNK;
      for (; chars < action.text.length && !whole.dialog(); chars = Math.min(chars + chunk, action.text.length)) await send(typed(action.text.slice(chars, chars + chunk)));
      const took = action.clear === true && chars > 0 && !whole.dialog() ? await replaces("took") : undefined;
      if (took && field) knows(goesTo({ ...field, ...took.facts }));
      if (action.submit === true && took && (("left" in took && took.left) || page.document() !== document)) throw new ActionFailed(FIELD_NOT_REPLACED.left);
      if (chars < most) { most = chars; if (field) knows(goesTo(field)); }
      if (action.submit === true && !whole.dialog()) await send(...pressed("Enter"));
      did("type", { chars, ...(name === undefined ? {} : { target: name }) });
      return led();
    }
    case "select": {
      type Said = { name?: string; facts?: ActFacts; error?: keyof typeof ELEMENT_REFUSALS; x?: number; y?: number };
      const framed = "ref" in action ? frameOf(page, action.ref) : undefined;
      /** What the page says to one of the scripts for it, each of which goes there only while the agent has the page. */
      const says = async (script: Script, may?: () => void, node?: Node): Promise<Said> => {
        const said = await asks(() => {
          const asksFirst = may ?? ((): void => { its.turn(); });
          const runs = node ? onNode(page, node, script, asksFirst) : page.evaluateInWorld?.(script, asksFirst, may !== undefined, framed) ?? (asksFirst(), page.evaluate(script));
          its.sends(runs.then(() => undefined, () => undefined));
          return runs;
        }).catch((error: unknown) => {
          throw its.own && error instanceof Error && NO_SCRIPT.test(error.message) ? new ActionFailed(ELEMENT_REFUSALS.extension) : error;
        }) as Said;
        if (said.facts) knows(said.facts);
        return said;
      };
      const lets = (said: Said): Said => {
        const { error } = said;
        if (error) throw new ActionFailed(ELEMENT_REFUSALS[error], error === "stale" || error === "not_found" ? "missing" : error === "hidden" || error === "covered" ? error : undefined);
        return said;
      };
      // a dialog that opens here is in the way of it: nothing is chosen, now or once that is answered
      const node = "ref" in action ? nodeOf(page, action.ref, action.snapshot_id) : undefined;
      // that read has told of no option where it stands
      if (node && "index" in action) throw new ActionFailed(ELEMENT_REFUSALS.no_index);
      const looks = async (): Promise<Said> => {
        const said = await says(node ? axListScript : findListScript("ref" in action ? [action.ref, action.snapshot_id ?? "", page.document()] : [action.selector]), undefined, node);
        // what lies over a frame knows nothing of the lists in it
        const at = framed && said.x !== undefined ? await asks((page) => onPage(page, framed, { x: said.x!, y: said.y! }, () => { its.turn(); })) : said;
        return "error" in at ? { ...said, error: at.error } : said;
      };
      let found = await looks();
      for (const until = Date.now() + comesMs; (/^(?:hidden|covered|disabled)$/.test(found.error ?? "") || (found.error === "not_found" && "selector" in action)) && Date.now() < until; found = await looks()) await asks(() => Bun.sleep(LOOKS_MS));
      const { name } = lets(found);
      const option: OptionChoice = "value" in action ? { value: action.value } : "label" in action ? { label: action.label } : { index: action.index };
      /** it is on its way: a dialog that opens from then on is what came of it, and answers for it */
      let sent = false;
      await says(selectScript(option), () => { its.turn(); sent = true; }).then(lets).catch((error: unknown) => { if (!sent || !(error instanceof DialogOpen)) throw error; });
      // a page that goes elsewhere for it, or asks something, has taken it
      if (!whole.dialog() && await asks(() => (page.evaluateInWorld?.(keptScript, undefined, false, framed) ?? page.evaluate(keptScript)).catch(() => true)) === false) throw new ActionFailed(ELEMENT_REFUSALS.kept);
      did("select", name ? { target: name } : {});
      return led();
    }
    case "press":
      goesThere((field) => isNamed(action.key) ? { secret: field.secret, name: action.key } : field);
      await send(...pressed(action.key, page.mac));
      // a letter is what was typed
      did("press", isNamed(action.key) ? { target: action.key } : {});
      return led();
    case "scroll": {
      const dx = action.dx ?? 0;
      knows({ across: dx, down: action.dy });
      const steps = stepsOf(dx, action.dy);
      for (let step = 0; step < steps && !whole.dialog(); step++) await send(scrolled(page, dx / steps, action.dy / steps));
      did("scroll");
      return done();
    }
  }
}

/** A node that a ref of the accessibility tree names, for as long as that is the latest read of this document. */
interface Node { readonly id: number; readonly still: () => boolean }
/** None where the latest read was of the page itself, which knows its refs. */
function nodeOf(page: PageWindow, ref: string, snapshot = ""): Node | undefined {
  const tree = trees.get(page);
  if (!tree) return undefined;
  const id = tree.nodes[Number(ref.slice(2)) - 1], still = (): boolean => trees.get(page) === tree && tree.document === page.document();
  if (!page.onNode || !id || (snapshot && tree.snapshot !== snapshot) || !still()) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
  return { id, still };
}
const onNode = (page: PageWindow, { id, still }: Node, script: Script, may: () => void): Promise<unknown> => page.onNode!(id, script, () => {
  may();
  if (!still()) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
});

type Target = Extract<AgentAction, { kind: "click" | "hover" } & ({ selector: string } | { ref: string })>;
type Found = { x: number; y: number; name?: string; facts?: ActFacts; /** no click does anything there, but it can be pointed at */ disabled?: true } | { error: "not_found" | "stale" | "hidden" | "covered"; facts?: ActFacts };
type Row = Record<string, string | null>;
/** What a list has by now, and what scrolls it (read-scripts.ts, itemsScript). */
interface Items { readonly rows: readonly Row[]; readonly x: number; readonly y: number; readonly by: number; readonly top: number; readonly left: number; readonly says: string }

/** Whether what an agent waits for is there, in the page or a frame of it. Undefined where the page cannot say so, as it is on its way. */
async function isThere(sought: Awaited, asks: <T>(ask: (page: PageWindow) => Promise<T>) => Promise<T>, may: () => void): Promise<boolean | undefined> {
  if ("url" in sought) return asks(async (page) => {
    await page.look().catch((error: unknown) => { if (error instanceof DialogOpen) throw error; });
    return page.url().includes(sought.url);
  });
  return asks((page) => hasThere(page, sought, may));
}

/** Whether what cannot be used now may be of use a moment later: an element that a selector names may not be there yet, but the one that a ref names has gone. */
const mayCome = (found: Found | { facts: ActFacts }, bySelector: boolean, clicks = true): boolean => "error" in found ? found.error === "not_found" ? bySelector : found.error !== "stale" : clicks && "disabled" in found;

/** What was found in that frame, by where it is on the page. */
async function placed(page: PageWindow, frame: Framed | undefined, found: Found, may?: () => void): Promise<Found> {
  if ("error" in found || frame === undefined) return found;
  const at = await onPage(page, frame, found, may), { width, height } = page.size(), { box: _, ...facts } = found.facts ?? {};
  return "error" in at ? { ...at, facts } : { ...found, ...at, facts: { ...facts, box: { x: at.x / width, y: at.y / height, width: 0, height: 0 } } };
}

/** Finds what is to be pressed, and does that once it is there, can be seen, is free and is of use, for which it has `comesMs`: a page may draw it a moment later, or show something over it as it loads. Says how the page calls it, and in which frame it stands. */
async function pointAt(asks: Asks, target: Target, send: (...calls: InputCall[]) => Promise<void>, knows: (facts: ActFacts) => void, signal: AbortSignal, comesMs: number): Promise<{ name: string; frame: Framed | undefined }> {
  const selector = "selector" in target ? target.selector : null, ref = "ref" in target ? target.ref : "", snapshot = "snapshot_id" in target ? target.snapshot_id ?? "" : "";
  for (const until = Date.now() + comesMs; ;) {
    let verify: (() => void) | undefined, left = false, around: Framed | undefined;
    const found = await asks(async (page): Promise<Found> => {
      const node = ref ? nodeOf(page, ref, snapshot) : undefined, document = page.document();
      verify = () => {
        signal.throwIfAborted();
        if (page.document() === document && (!node || node.still())) return;
        left = true;
        throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
      };
      if (node) return await onNode(page, node, axElementScript(null), verify) as Found;
      const looks = async (script: Script, frame?: Framed): Promise<Found> => placed(page, frame, await (page.evaluateInWorld?.(script, verify, false, frame) ?? page.evaluate(script)) as Found, verify);
      if (selector === null) return looks(findRefElementScript(ref, snapshot, document), around = frameOf(page, ref));
      const itself = await looks(findElementScript(selector));
      if (!("error" in itself) || itself.error !== "not_found") return itself;
      // it may stand in a frame, which the latest read has told of
      for (const frame of framesOf(page)) {
        const its = await looks(findElementScript(selector), frame).catch((): Found => ({ error: "not_found" }));
        if ("error" in its && its.error === "not_found") continue;
        around = frame;
        return its;
      }
      return itself;
    }).catch((error: unknown): Found => {
      // another page has come as this one was looked through: a selector may be of that one
      if (selector === null || !left || signal.aborted) throw error;
      return { error: "not_found" };
    });
    if (!mayCome(found, selector !== null, target.kind === "click") || Date.now() >= until) return { name: await pointed(target, found, send, knows, verify), frame: around };
    await asks(() => Bun.sleep(LOOKS_MS));
  }
}

/** Does with what was found of that element what is to be done, and says how the page calls it. */
async function pointed(target: Target, found: Found, send: (...calls: InputCall[]) => Promise<void>, knows: (facts: ActFacts) => void, verify?: () => void): Promise<string> {
  if (found.facts) knows(found.facts);
  if ("error" in found) {
    const { error } = found, isOld = error === "stale" || (error === "not_found" && "ref" in target);
    throw new ActionFailed(isOld ? ELEMENT_REFUSALS.stale : error === "hidden" || error === "covered" ? PAGE_REFUSALS[error] : ELEMENT_REFUSALS.not_found, error === "hidden" || error === "covered" ? error : "missing");
  }
  if (found.disabled && target.kind === "click") throw new ActionFailed(PAGE_REFUSALS.disabled);
  verify?.();
  if (target.kind === "hover") await send(hovered(found.x, found.y));
  if (target.kind === "click") await send(...clicked(found.x, found.y));
  return found.facts?.name ?? found.name ?? "";
}
