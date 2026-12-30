import { uuid } from "./outbox.ts";

/** What somebody writes in the form of a workspace, or of new work, and has not begun: it stays in this tab, for whoever looks something up in between. */
export interface Written { folder?: string | undefined; /** The address it begins at, where that is no folder. */ git?: string | undefined; name?: string; first?: string; /** The agent that takes this first message, and the branch that was proposed beside it: a form that is opened anew calls its worktree the same before it knows the agents. */ hearer?: { agent: string; branch: string } | undefined; /** What the agent may do and what it runs at, where that was chosen here: a draft begins as it was, or not at all. */ may?: { agent: string; permission: string } | undefined; how?: { agent: string; model?: string; effort?: string } | undefined; group?: { name: string | null } | undefined; /** Who was to do it, where it was begun and came back. */ agent?: string | undefined }
/** Something that was begun in a form. Its end changes this record and nothing else: the form is about other work by then. */
export interface Attempt { form: string; /** The address or the folder it is about, as `subject` says it. */ of: string; /** It goes on; it is there, and only its message is on its way; nobody answered for it; or it did not come to be, or was only written. */ state: "goes" | "there" | "unsure" | "refused"; /** What is to be given back; null where that was thrown away, or stands in the form again. */ wrote: Written | null; /** Only who chooses its address again gets it back or hears of it: whoever began other work since was told. */ told?: boolean }
/** What an address was called that is not known any more: no form is about that. */
const ADDRESS = "git:";
const WRITTEN = "ovis:next-new-work";
/** What stood in a form when links filled it in, the last one last, until the form is empty again; `said`: what the link itself put there, while that is what the form is about. */
interface Under { said?: string | undefined; wrote: Written[] }
const stored = ((): { forms?: [string, Written][]; under?: [string, Under][]; attempts?: [string, Attempt][] } => { try { return JSON.parse(sessionStorage.getItem(WRITTEN) ?? "{}"); } catch { return {}; } })();
const written = new Map(stored.forms), under = new Map(stored.under), attempts = new Map(stored.attempts);
export const writtenIn = (form: string): Written | undefined => written.get(form);
/** What work is about: the address it begins at, or else its folder; empty for the usual one. */
export const subject = (one: Written | null | undefined): string => one?.git ? `git:${one.git}` : one?.folder ?? "";
/** What two wrote for the same work: none of the words is lost, and else the newer goes. */
const joined = (was: Written | null, since: Written | null | undefined): Written => ({ ...was, ...since, first: [...new Set([was?.first, since?.first])].filter(Boolean).join("\n\n") });
/** What an agent may do and what it runs at. */
const runsOf = (was: Written): Written => ({ ...was.may && { may: was.may }, ...was.how && { how: was.how }, ...was.agent !== undefined && { agent: was.agent } });
/** A first message goes with those of its agent. */
export const wordsOf = (was: Written): Written => was.first?.trim() ? { first: was.first, ...runsOf(was) } : {};
/** Without the name where nobody knows whether the start came through: it would leak into the next work. */
const nameless = (was: Written | null): Written | null => was && { ...was.folder && { folder: was.folder }, ...was.git && { git: was.git }, ...wordsOf(was), ...runsOf(was) };
/** Whether somebody writes an address where a folder is asked for. */
const isAddress = (folder: string): boolean => folder.includes("://") || (folder.includes("@") && folder.includes(":"));
/** An address may hold a secret, so none is written down: it stays as long as this page. */
const withoutAddress = (one: Written): Written => ({ ...one, git: undefined, folder: one.folder && isAddress(one.folder) ? undefined : one.folder });
const listeners = new Set<() => void>();
export const hear = (tell: () => void): () => void => { listeners.add(tell); return () => { listeners.delete(tell); }; };
/** Whether nobody knows what came of it. */
export const isOut = ({ state }: Attempt): boolean => state === "goes" || state === "unsure";
function save(): void {
  // a phone may throw the page away before the PC answers: then nobody knows what came of it. Of an address only that is kept, and which it was is not
  const kept = [...attempts].flatMap(([id, one]): [string, Attempt][] => {
    const at = /^git:/.test(one.of) || isAddress(one.of), state = one.state === "there" ? "goes" : one.state;
    if (at) return one.told || one.state === "there" || !isOut(one) ? [] : [[id, { ...one, of: ADDRESS, wrote: null }]];
    return [[id, { ...one, state, wrote: one.wrote && withoutAddress(state === "refused" ? one.wrote : nameless(one.wrote)!) }]];
  });
  try { sessionStorage.setItem(WRITTEN, JSON.stringify({ forms: [...written].map(([form, one]) => [form, withoutAddress(one)]), under: [...under].map(([form, one]) => [form, { ...one, wrote: one.wrote.map(withoutAddress) }]), attempts: kept })); } catch { /* until the page is closed */ }
}
const changed = (): void => { save(); for (const tell of listeners) tell(); };
export function write(form: string, now: Written | null): void {
  const all = Object.entries({ ...now && written.get(form), ...now }).filter(([name, value]) => value || /* a plain terminal, where that was chosen */ (name === "agent" && value === ""));
  if (all.length > 0) written.set(form, Object.fromEntries(all)); else written.delete(form);
  changed();
}
for (const one of attempts.values()) if (one.state === "goes") one.state = "unsure";
save();
export const ofForm = (form: string): Attempt[] => [...attempts.values()].filter((one) => one.form === form);
const hasBack = ({ state, wrote }: Attempt): boolean => wrote !== null && (state === "unsure" || state === "refused");
/** Takes out of the attempts at one address what they have to give back; null for nothing. */
export function giveBack(form: string, of: string): Written | null {
  let back: Written | null = null;
  for (const [id, one] of attempts) {
    if (one.form !== form || one.of !== of || !hasBack(one)) continue;
    back = joined(back, one.wrote);
    one.wrote = null;
    if (one.state === "refused") attempts.delete(id);
  }
  return back;
}
/** What stands in a form that is opened: what was written there, with what came back for the same work. One that is empty takes the last that came back, or else what stood there before a link. */
export function opens(form: string): void {
  const now = written.get(form), of = now ? subject(now) : ofForm(form).findLast((one) => !one.told && hasBack(one))?.of, back = of === undefined ? null : giveBack(form, of);
  if (back) written.set(form, joined(back, now)); else if (!now) uncover(form);
  save();
}
/** What stood there before a link is there again. */
function uncover(form: string): void {
  const was = under.get(form)?.wrote.pop();
  if (was) written.set(form, was);
  if (under.get(form)?.wrote.length) under.get(form)!.said = undefined; else under.delete(form);
}
/** Also what is on its way with the same work: it does not come back when the PC refuses that. True where a link had filled the form in, also one that was begun and refused since: what somebody had written before it is there again. */
export function throwAway(form: string): boolean {
  const isLink = under.has(form);
  for (const [id, one] of attempts) if (one.form === form && one.of === subject(written.get(form))) if (one.state === "refused") attempts.delete(id); else one.wrote = null;
  written.delete(form);
  uncover(form);
  changed();
  return isLink;
}
/** Whether anything of that form waits for somebody. */
export const waits = (form: string): boolean => written.has(form) || !!under.get(form)?.wrote.length || ofForm(form).some(({ told, state }) => !told && state !== "there");
/** What is to begin at an address takes the place of what stands in the form. What was written for it comes back, and else that stays; its own address keeps it too. */
export function turnTo(form: string, git: string): void {
  const was = written.get(form), of = subject(was);
  if (was && of !== subject({ git })) {
    const own = ofForm(form).find((one) => one.of === of && one.state === "unsure");
    if (own) own.wrote = joined(own.wrote, was); else attempts.set(uuid(), { form, of, state: "refused", wrote: was, told: true });
    const back = giveBack(form, subject({ git }));
    if (back) written.set(form, back);
  }
  write(form, { git, folder: undefined });
}
/** What a link says takes the place of what stands in the form, which is there again once that was begun or put away. */
export function fillIn(form: string, now: Written): void {
  opens(form);
  const was = written.get(form), { said, wrote } = under.get(form) ?? { wrote: [] }, back = giveBack(form, subject(now));
  // words of a link that nobody has touched are nobody's
  under.set(form, { wrote: [...back ? [back] : [], ...wrote, ...was && JSON.stringify(was) !== said ? [was] : []] });
  written.delete(form);
  write(form, now);
  under.get(form)!.said = JSON.stringify(written.get(form) ?? {});
  save();
}
export interface Taken { id: string; own: Attempt; /** Those for the same work that nobody had answered for by then: who began this was told of them. */ warned: readonly string[] }
/** Takes what stands in a form out of it for what `agent` begins now. */
export function take(form: string, agent: string | null): Taken {
  const stood = written.get(form), of = subject(stood), own: Attempt = { form, of, state: "goes", wrote: stood ? { ...stood, ...agent && { agent } } : null }, warned: string[] = [], id = uuid();
  for (const [id, one] of attempts) if (one.form === form && isOut(one)) if (one.of !== of) one.told = true; else if (one.state === "unsure") warned.push(id);
  attempts.set(id, own);
  if (under.has(form)) under.get(form)!.said = undefined;
  write(form, null);
  return { id, own, warned };
}
/** Writes down what came of it: it is there and its message is on its way, it is there with its message told or `untold`, nobody answered, or it was refused. */
export function end({ id, own, warned }: Taken, came: "there" | "told" | "untold" | "unsure" | "refused"): void {
  if (came === "there" || came === "told" || came === "untold") for (const id of warned) {
    const one = attempts.get(id);
    // only then: a refusal says nothing of those before. Words that nobody has seen again are not lost with them
    if (one?.wrote?.first?.trim() && one.wrote.first !== own.wrote?.first) Object.assign(one, { state: "refused", told: false } satisfies Partial<Attempt>); else attempts.delete(id);
  }
  const wrote = came === "untold" ? own.wrote && wordsOf(own.wrote) : came === "unsure" ? nameless(own.wrote) : own.wrote;
  if (came === "there" || came === "unsure") Object.assign(own, { state: came, wrote } satisfies Partial<Attempt>);
  else if (came !== "told" && wrote && (came === "refused" || wrote.first)) Object.assign(own, { state: "refused", wrote, told: false } satisfies Partial<Attempt>);
  else attempts.delete(id);
  changed();
}
/** Its message is told, or waits where all messages do. */
export function forget({ id }: Taken): void { attempts.delete(id); changed(); }
