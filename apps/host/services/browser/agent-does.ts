/**
 * What an agent has its page do, by one action (packages/protocol/browser-control.ts AgentAction). Which agent may, and until when, is
 * known to whoever asks (browser-control.ts): it says so again before each thing that goes to the page.
 */
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { keepFieldScript, type ReplaceField, replaceFieldScript } from "../../../../packages/browser/field-scripts.ts";
import { axElementScript, axListScript, findElementScript, findListScript, findRefElementScript, focusedScript, keptScript, readRefsPageScript, type Script, selectScript } from "../../../../packages/browser/page-scripts.ts";
import { isKept } from "../../../../packages/browser/sites.ts";
import { type ActionResult, type AgentAction, type ControlAction, type OptionChoice, MAX_READ_ELEMENTS, MAX_READ_TEXT, type PageRead } from "../../../../packages/protocol/browser-control.ts";
import { ELEMENT_REFUSALS, FIELD_NOT_REPLACED, FILE_NOT_GIVEN } from "../../../../packages/protocol/browser-panel.ts";
import { BrowserPanelRefused } from "./browser-panels.ts";
import { inTime } from "./chrome-cdp.ts";
import { type ControlledPage, IsFile, type PageWindow } from "./controlled-page.ts";
import { type ActFacts, ActionFailed, type GoingAct, siteOf } from "./page-acts.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { TooLarge } from "./page-file-parts.ts";
import { clicked, hovered, type InputCall, isNamed, pressed, scrolled, stepsOf, typed } from "./page-input.ts";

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
const GONE = "That dialog is not open any more. browser.state says what is.";
/** How the gate of the person's own Chrome (gate.ts) begins to say that it has no such script: an extension there may be older than this Ovis. */
const NO_SCRIPT = /^Runtime\.(?:evaluate|callFunctionOn) is not for/;
/** How such an action asks something of the window that it was done in. */
type Asks = <T>(ask: (page: PageWindow) => Promise<T>) => Promise<T>;

/** The window that stands in front of the page, if one does. */
export const windowOf = (page: ControlledPage | null): PageWindow | undefined => page?.front() === page ? undefined : page?.front();

/** How large the page was as its agent looked at it last, and which window stood in front. */
export interface Saw { readonly width: number; readonly height: number; readonly window?: PageWindow | undefined }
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
}

/** What the page keeps by its node goes by this in place of a ref. */
const OF_TREE = "@tree";
/** An AX ref only addresses a backend node of this page's latest read. DOM reads keep
 * their own map in the isolated world and invalidate this one. */
const trees = new WeakMap<PageWindow, { snapshot: string; document: string; nodes: readonly number[] }>();

export async function does(action: AgentAction, its: Doing): Promise<ActionResult> {
  const { signal, act, seen, did } = its, whole = its.turn(), page = whole.front(), window = windowOf(whole), said = window && { window: true as const };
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
  const done = (): ActionResult => {
    const front = whole.front(), dialog = whole.dialog(), file = whole.file();
    return { kind: "done", url: front.url(), title: front.title(), ...(windowOf(whole) && { window: true as const }), ...(dialog && { dialog }), ...(file && { file }) };
  };
  /** done, once the page itself has said where it is by now: what was sent may have led elsewhere, or to another window */
  const led = async (): Promise<ActionResult> => {
    await asks(() => page.look().catch(() => undefined));
    if (whole.front() !== page) await asks(() => whole.front().look().catch(() => undefined));
    return done();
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
      const snapshotId = randomUUID(), document = page.document();
      if (action.accessibility) {
        if (!page.accessibility) throw new ActionFailed("The accessibility tree is unavailable.");
        const tree = await asks(() => page.accessibility!());
        if (its.turn().front() !== page || page.document() !== document) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
        trees.set(page, { snapshot: snapshotId, document, nodes: tree.nodesByRef });
        knows({});
        did("read");
        return { kind: "read", page: { url: page.url(), title: page.title(), text: "", cut: tree.cut, elements: [], snapshot: tree.snapshot, snapshot_id: snapshotId, document_id: document, ...said } };
      }
      const readScript = readRefsPageScript(action.selector ?? null, MAX_READ_TEXT, MAX_READ_ELEMENTS, snapshotId, page.document());
      const read = await asks(() => page.evaluateInWorld?.(readScript) ?? page.evaluate(readScript)) as PageRead & { facts?: ActFacts } | { error: string };
      if ("error" in read) throw new ActionFailed(`No element matches ${action.selector}.`, "missing");
      its.turn();
      trees.delete(page);
      const { facts, ...what } = read;
      knows(facts ?? {});
      did("read");
      return { kind: "read", page: { ...what, ...said } };
    }
    case "close-window":
      if (window === undefined) throw new ActionFailed("No window stands in front of the page.");
      window.close();
      did("close-window");
      return led();
    case "answer-dialog":
      if (!await asks(() => whole.answer(action.dialog, action.accept, action.text))) throw new ActionFailed(GONE);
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
        throw error instanceof IsFile ? new BrowserPanelRefused("browser_leads_to_file") : its.own && isKept(error) ? new BrowserPanelRefused("browser_own_address") : new ActionFailed(`The page at ${action.url} did not load.`, "unloaded");
      });
      did("navigate", { target: action.url });
      return done();
    case "hover":
    case "click": {
      if ("selector" in action || "ref" in action) {
        const name = await pointAt(asks, action, send, knows, signal);
        did(action.kind, { target: name });
      } else {
        const { width, height } = page.size();
        const saw = its.saw();
        if (window !== saw.window) throw new ActionFailed("A window has opened or closed since. Take a screenshot, and click by that one.");
        if (width !== saw.width || height !== saw.height || action.x >= width || action.y >= height) {
          throw new ActionFailed(`The page is ${width}x${height} now. Take a screenshot, and click by that one.`);
        }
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
            const said = inTime(page.evaluateInWorld?.(script, () => { its.turn(); }) ?? page.evaluate(script), TAKES_MS);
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
        const found = await replaces("looks") as Found | { facts: ActFacts }, tells = (facts: ActFacts): void => { knows(field = facts); };
        if (target) name = await pointed({ ...target, kind: "click" }, found as Found, send, tells, verify);
        else tells(found.facts ?? {});
        // What stands there is marked, and goes as the first of the text comes: a page hears of one change, as when a person types over it. Nothing is lost where that text never comes.
        const marked = whole.dialog() ? undefined : await replaces("marks");
        if (marked) {
          knows(goesTo(marked.facts ?? {}));
          // another page may have come as that was answered: the text is not for that one
          if (page.document() !== document) { most = 0; knows(goesTo(field ?? {})); throw new ActionFailed(FIELD_NOT_REPLACED.elsewhere); }
        }
      } else if (target) name = await pointAt(asks, { ...target, kind: "click" }, send, (facts) => knows(goesTo(facts)), signal);
      else goesThere(goesTo);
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
      type Said = { name?: string; facts?: ActFacts; error?: keyof typeof ELEMENT_REFUSALS };
      /** What the page says to one of the scripts for it, each of which goes there only while the agent has the page. */
      const says = async (script: Script, may?: () => void, node?: Node): Promise<Said> => {
        const said = await asks(() => {
          const asksFirst = may ?? ((): void => { its.turn(); });
          const runs = node ? onNode(page, node, script, asksFirst) : page.evaluateInWorld?.(script, asksFirst, may !== undefined) ?? (asksFirst(), page.evaluate(script));
          its.sends(runs.then(() => undefined, () => undefined));
          return runs;
        }).catch((error: unknown) => {
          throw its.own && error instanceof Error && NO_SCRIPT.test(error.message) ? new ActionFailed(ELEMENT_REFUSALS.extension) : error;
        }) as Said, { facts, error } = said;
        if (facts) knows(facts);
        if (error) throw new ActionFailed(ELEMENT_REFUSALS[error], error === "stale" || error === "not_found" ? "missing" : error === "hidden" || error === "covered" ? error : undefined);
        return said;
      };
      // a dialog that opens here is in the way of it: nothing is chosen, now or once that is answered
      const node = "ref" in action ? nodeOf(page, action.ref, action.snapshot_id) : undefined;
      // that read has told of no option where it stands
      if (node && "index" in action) throw new ActionFailed(ELEMENT_REFUSALS.no_index);
      const { name } = await says(node ? axListScript : findListScript("ref" in action ? [action.ref, action.snapshot_id ?? "", page.document()] : [action.selector]), undefined, node);
      const option: OptionChoice = "value" in action ? { value: action.value } : "label" in action ? { label: action.label } : { index: action.index };
      /** it is on its way: a dialog that opens from then on is what came of it, and answers for it */
      let sent = false;
      await says(selectScript(option), () => { its.turn(); sent = true; }).catch((error: unknown) => { if (!sent || !(error instanceof DialogOpen)) throw error; });
      // a page that goes elsewhere for it, or asks something, has taken it
      if (!whole.dialog() && await asks(() => (page.evaluateInWorld?.(keptScript) ?? page.evaluate(keptScript)).catch(() => true)) === false) throw new ActionFailed(ELEMENT_REFUSALS.kept);
      did("select", name ? { target: name } : {});
      return led();
    }
    case "press":
      goesThere((field) => isNamed(action.key) ? { secret: field.secret, name: action.key } : field);
      await send(...pressed(action.key));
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
type Found = { x: number; y: number; name?: string; facts?: ActFacts } | { error: "not_found" | "stale" | "hidden" | "covered"; facts?: ActFacts };

async function pointAt(asks: Asks, target: Target, send: (...calls: InputCall[]) => Promise<void>, knows: (facts: ActFacts) => void, signal: AbortSignal): Promise<string> {
  const selector = "selector" in target ? target.selector : null, ref = "ref" in target ? target.ref : "", snapshot = "snapshot_id" in target ? target.snapshot_id ?? "" : "";
  let verify: (() => void) | undefined;
  const found = await asks(async (page) => {
    const node = ref ? nodeOf(page, ref, snapshot) : undefined, document = page.document();
    verify = () => {
      signal.throwIfAborted();
      if (page.document() !== document || (node && !node.still())) throw new ActionFailed(ELEMENT_REFUSALS.stale, "missing");
    };
    if (node) return onNode(page, node, axElementScript(null), verify);
    const script = selector === null ? findRefElementScript(ref, snapshot, page.document()) : findElementScript(selector);
    return page.evaluateInWorld?.(script, verify) ?? page.evaluate(script);
  }) as Found;
  return pointed(target, found, send, knows, verify);
}

/** Does with what was found of that element what is to be done, and says how the page calls it. */
async function pointed(target: Target, found: Found, send: (...calls: InputCall[]) => Promise<void>, knows: (facts: ActFacts) => void, verify?: () => void): Promise<string> {
  const ref = "ref" in target ? target.ref : "", name = "selector" in target ? target.selector : ref;
  if (found.facts) knows(found.facts);
  if ("error" in found) {
    const message = found.error === "stale" || (ref && found.error === "not_found") ? ELEMENT_REFUSALS.stale
      : found.error === "covered" ? "Another element covers " + name + "."
        : found.error === "hidden" ? name + " is not shown." : "No element matches " + name + ".";
    throw new ActionFailed(message, found.error === "covered" ? "covered" : found.error === "hidden" ? "hidden" : "missing");
  }
  verify?.();
  if (target.kind === "hover") await send(hovered(found.x, found.y));
  if (target.kind === "click") await send(...clicked(found.x, found.y));
  return found.facts ? found.facts.name ?? "" : found.name ?? "";
}
