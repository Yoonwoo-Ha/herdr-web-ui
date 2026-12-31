import { ArrowLeft, ChevronRight, Ellipsis, Laptop, Link2, LoaderCircle, Plus, QrCode, SquareTerminal, UserRound, X } from "lucide-react";
import { type FormEvent, type ReactNode, StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useAsks, wantSignIn } from "./asks.ts";
import { AsksCard } from "./asks-card.tsx";
import { BTN, BTN_PRIMARY } from "./buttons.ts";
import { FRESH_MS, useMeant } from "./card.tsx";
import { askable, useOn } from "./first-on.ts";
import { More } from "./more.tsx";
import { ProviderIcon } from "./provider-icon.tsx";
import { w } from "./first-words.ts";
import { followTheme } from "./settings.ts";
import { AccountCard, SignInWays, type Told } from "./settings-account.tsx";
import { Sure } from "./sure.tsx";
import { Window } from "./window.tsx";
import { PROVIDERS, w as accountWords } from "./settings-account-words.ts";
import type { Account, SignedIn, SignInEnd } from "./way.ts";
import { language, learn, t } from "./words.ts";
import "./style.css";

/** Why somebody is not where they wanted to go; what is said of each stands in first-words.ts. */
export type Refused = keyof typeof w.why;
/** What a pairing that failed is told as. What is not here is `failed`. */
export const FAILURES: Readonly<Record<string, Refused>> = {
  forged: "forged", "identity-changed": "forged", "bad-offer": "damaged", "code-expired": "code", "pair-declined": "code", sign_in: "sign_in", account: "account", link: "link",
  "pc-offline": "off", "pc-unresponsive": "off", "pair-unanswered": "off", "relay-unreachable": "relay", "relay-refused": "relay", "new-devices-refused": "full", "pc-full": "full",
  "pc-older": "older", "needs-update": "older", "app-older": "app_older", revoked: "removed", "account-unreachable": "failed",
};

/** Something on the way to a PC changed what the two agree on for their security, so nothing was opened. It is final until somebody tries again: they are told it on a page of its own. */
export interface Blocked { readonly blocked: "relay" | "network"; readonly name: string }
type Ended = Refused | Blocked | null;

/** What stands before any PC is known, as apps/web/bridge/first.ts gives it. */
export interface Entrance {
  /** null where nobody can sign in. It may take long to come: all else is there without it. */ readonly account: Promise<Account | null>;
  /** Whom a link wants one to sign in with. */ readonly begins: string | null;
  /** Why the sign-in that somebody comes back from did not finish. */ readonly ended: Exclude<SignInEnd, "done" | "leaves"> | undefined;
  /** They come back from adding a way to sign in: to the account, or with why it was not added. */ readonly manages: boolean; readonly notAdded: Told | null;
  /** The link that led here cannot be read. */ readonly damaged: boolean;
  /** Whether the browser had pairings or a sign-in here, and has cleared them by itself. Nothing waits for it. */ readonly cleared: Promise<boolean>;
  /** A tab of Safari on an iPhone or iPad, which clears them after a week without a visit; the app on the Home Screen keeps them. */ readonly mayClear: boolean;
  /** What kept this device from the PC of the address a moment ago: nobody but a person tries that again. */ readonly blocked: Blocked | null;
  /** The PC of the address, which is opened at once. */ readonly here: string | null;
  /** The PC that a link or a QR code wants to pair with. Nothing is done before somebody says so. */ readonly asked: () => { readonly name: string; /** null for one that is opened by its address. */ readonly id: string | null; readonly wantsAccount: boolean } | null;
  readonly drop: () => void;
  /** `forget`: of one that this device was paired with. False where that is another pairing by now. */ readonly pcs: () => readonly { readonly id: string; readonly name: string; /** The beginning of its id, where another one is called the same. */ readonly tail?: string | undefined; /** It has a page of its own, and neither the account nor a pairing here has a part in it. */ readonly byAddress?: true; readonly forget?: () => Promise<boolean> }[]; readonly follow: (changed: () => void) => void;
  /** Whether that PC answers just now, without anything of it being opened; null where nobody can tell. */ readonly isOn: (id: string, signal: AbortSignal) => Promise<boolean | null>;
  /** Each leads on, or says why not. `as` is the sign-in that the card named, or null for none. `waits` hears that the PC cannot tell yet whether it lets this device in, and is asked again and again for some minutes. */
  readonly visit: (id: string, signal: AbortSignal, waits: () => void) => Promise<Ended>; readonly pair: (as: string | null, signal: AbortSignal) => Promise<Ended>; readonly open: (text: string, signal: AbortSignal, waits: () => void) => Promise<Ended>;
  /** The page of this app in the store of its phone. */ readonly store?: string;
  /** Leads to the app's own screen that adds a PC over SSH. */ readonly ssh?: () => Promise<Ended>;
  /** Reads a QR code by the app's own camera. */ readonly scan?: (says: string) => Promise<string | null>;
}

/** The window itself scrolls nowhere (style.css), so each of these pages does: on a small phone, or one on its side, it is longer than that. */
const PAGE = "h-full overflow-y-auto bg-panel text-sm text-text";
const FIELD = "h-11 w-full min-w-0 rounded-md border border-edge bg-input px-3 text-field text-strong shadow-sunk", NOTE = "text-xs/normal text-dim wrap-anywhere", HEAD = "text-lg font-semibold text-strong wrap-anywhere";

/** So long the PCs of the account may take to come after a sign-in. */
const SHUT_MS = 8_000;

/** A keyboard makes the page itself lower (the apps, Android) or lies over it (Safari): these pages end above it either way, and what somebody writes in is brought there, which no browser does in a box that scrolls by itself. No bar of a browser takes as much as the lowest keyboard, and a phone that is being turned may tell of less than a line. */
function endsAboveKeyboard(): void {
  const view = window.visualViewport, { documentElement: page } = document;
  let before = view?.height ?? 0;
  const fit = (): void => {
    if (!view) return;
    // to look closer makes what is seen lower too, and is no keyboard: it is narrower then. Safari's own zoom of a page leaves it as wide as that
    const tall = view.height * page.clientWidth / view.width, room = page.clientHeight - tall > 120 && tall >= 48 ? tall : 0;
    if (room) { page.style.setProperty("--height", `${room}px`); window.scrollTo(0, 0); } else page.style.removeProperty("--height");
    if (tall < before - 1 && document.activeElement?.matches("input")) document.activeElement.scrollIntoView({ block: "center" });
    before = tall;
  };
  view?.addEventListener("resize", fit);
  view?.addEventListener("scroll", fit);
}

/** The app itself, over what it says. */
const Sheep = () => <img src="/icons/icon-192.png?v=sheep2" alt="" width="72" height="72" className="mt-[max(0px,6vh)] self-center rounded-xl wide:mt-0" />;

function First({ to }: { to: Entrance }) {
  const [account, setAccount] = useState<Account | null>(), { again: renews } = useAsks(), [who, setWho] = useState<SignedIn | null>(), [pcs, setPcs] = useState(to.pcs), [asked, setAsked] = useState(to.asked);
  const [busy, setBusy] = useState<string | null>(null), [isUnread, setUnread] = useState(false), [why, setWhy] = useState<Refused | null>(to.damaged ? "damaged" : null), [blocked, setBlocked] = useState<Blocked & { readonly again: () => void } | null>(() => to.blocked && { ...to.blocked, again: () => comes() }), [manages, setManages] = useState(to.manages), [notAdded, setNotAdded] = useState(to.notAdded), [forgets, setForgets] = useState<{ readonly name: string; readonly forget: () => Promise<boolean>; readonly byAddress: true | undefined; readonly busy: boolean } | null>(null), under = useRef<AbortController>(null), field = useRef<HTMLInputElement>(null);
  const reached = pcs.filter(({ byAddress }) => !byAddress).length;
  const [cleared, setCleared] = useState(false);
  useEffect(() => { void to.cleared.then(setCleared); }, [to]);
  // what somebody takes away here themselves was not cleared
  useEffect(() => { if (who || reached > 0) setCleared(false); }, [who, reached]);
  const look = useCallback(() => { if (account !== undefined) void (account?.who() ?? Promise.resolve(null)).then(setWho, () => setWho(null)); }, [account]);
  const manage = useCallback(() => to.account, [to]);
  useEffect(() => { void to.account.then(setAccount); const now = (): void => setPcs(to.pcs()); to.follow(now); now(); }, [to]);
  useEffect(() => { look(); return account?.follow(look); }, [account, look]);

  /** Of an account that has none here: that it has none at all, or that this device cannot open them, as where its key was not registered. */
  const [sheet, setSheet] = useState<"open" | "signIn" | null>(null), [none, setNone] = useState<"noPcs" | "shut" | null>(null);
  // signing in from another tab closes the sign-in sheet without disturbing an open address sheet
  useEffect(() => { if (who) setSheet((now) => now === "signIn" ? null : now); }, [who]);
  useEffect(() => {
    setNone(null);
    if (!who || reached > 0) return;
    let over = false, timer: ReturnType<typeof setTimeout> | undefined;
    const tell = (now: "noPcs" | "shut"): void => { if (!over) setNone(now); };
    // right after a sign-in they are on their way
    who.pcs().then((all) => { if (all.every(({ waits }) => waits)) tell("noPcs"); else if (!over) timer = setTimeout(() => { tell("shut"); }, SHUT_MS); }, () => { /* the service said nothing of them */ });
    return () => { over = true; clearTimeout(timer); };
  }, [who, reached]);

  /** One at a time. `at` names what is under way. */
  const run = async (at: string, act: (signal: AbortSignal, waits: () => void) => Promise<Ended>): Promise<void> => {
    if (under.current) return;
    const mine = under.current = new AbortController();
    setBusy(at); setUnread(false); setWhy(null); setBlocked(null);
    const refused = await act(mine.signal, () => { if (under.current === mine) setUnread(true); }).catch(() => mine.signal.aborted ? null : "failed" as const);
    if (under.current !== mine) return;
    under.current = null;
    setBusy(null); setAsked(to.asked());
    // what came of it is said there; what goes on leaves it behind
    if (typeof refused !== "string") setSheet(null);
    if (refused !== null && typeof refused === "object") return setBlocked({ ...refused, again: () => void run(at, act) });
    setWhy(refused);
    if (refused === "changed") look();
  };
  const stop = (): void => { under.current?.abort(); under.current = null; setBusy(null); };
  const visits = (id: string): void => void run(id, (signal, waits) => to.visit(id, signal, waits));
  const comes = (): void => { if (to.here) visits(to.here); };
  const came = useRef(to.blocked !== null);
  useEffect(() => { if (!came.current) { came.current = true; comes(); } });
  /** Somebody signed in on this very page: the PC of the address is opened then, as soon as the account has it. */
  const signed = useRef(false), signedIn = (): void => { wantSignIn(false); signed.current = true; look(); };
  useEffect(() => {
    if (!signed.current || !who || asked || blocked || under.current || !pcs.some(({ id }) => id === to.here)) return;
    signed.current = false;
    comes();
  }, [who, pcs]);
  // a link that says whom to sign in with is as one press on that
  const begun = useRef(false);
  useEffect(() => {
    if (!account || !to.begins || begun.current || !account.ways.includes(to.begins)) return;
    begun.current = true;
    void account.who().then(async (now) => { if (now === null && await account.signIn(to.begins!, new AbortController().signal, () => {}) === "done") signedIn(); });
  }, [account]);
  const on = useOn(askable(pcs), to.isOn, asked !== null || blocked !== null || busy !== null);
  const { isMeant } = useMeant(asked && `${asked.id ?? asked.name} ${asked.wantsAccount ? who?.as : ""}`);

  /** As wide and high as a phone, and a card on a larger screen. `inside` begins with the sheep, unless it has a head of its own. */
  const frame = (inside: ReactNode, head = true) => <main className={PAGE}><div className="flex min-h-full flex-col pt-safe pb-safe wide:p-6"><div className={`flex w-full max-w-110 flex-1 flex-col gap-5 self-center px-5 pt-8 pb-5 wide:my-auto wide:min-h-0 wide:flex-none wide:rounded-xl wide:border wide:border-hair wide:bg-frame wide:p-7 wide:shadow-edge`}>{head && <Sheep />}{inside}</div></div><AsksCard pcs={null} /></main>;
  const said = <>{to.ended && accountWords.ends[to.ended] && <p role="alert" className="text-xs/normal text-blocked wrap-anywhere">{accountWords.ends[to.ended]}</p>}{why && <p role="alert" className="text-xs/normal text-blocked wrap-anywhere">{w.why[why]}</p>}{why === "app_older" && to.store && <a className={BTN_PRIMARY} href={to.store} target="_blank" rel="noreferrer">{w.store}</a>}</>;
  const signIn = account && <div className="-mx-4 -my-3"><SignInWays of={account} done={() => { setSheet(null); signedIn(); }} /></div>;

  if (blocked) {
    const { title, text } = w.blocked[blocked.blocked];
    return frame(<>
      <h1 className={HEAD} data-offer-changed={blocked.blocked}>{title}</h1>
      <p role="alert">{text(blocked.name)}</p>
      <div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN} onClick={() => { to.drop(); setAsked(null); setBlocked(null); }}>{w.others}</button><button type="button" className={BTN_PRIMARY} onClick={blocked.again}>{t.tryAgain}</button></div>
    </>);
  }
  if (manages && account) return <main className={PAGE}><div className="flex min-h-full justify-center px-4 pt-safe pb-safe"><div className="flex w-full max-w-140 flex-col gap-5 py-4">
    <div className="flex items-center gap-2"><button type="button" className={BTN} onClick={() => { setManages(false); setNotAdded(null); look(); }}><ArrowLeft size={16} aria-hidden="true" />{t.back}</button><h1 className={HEAD}>{accountWords.title}</h1></div>
    <AccountCard inAccount={undefined} changed={look} load={manage} told={notAdded} />
  </div></div><AsksCard pcs={null} /></main>;
  if (asked) {
    const wants = asked.wantsAccount && !who, anew = why === "sign_in";
    return frame(<>
      <h1 className={HEAD}>{w.pair(asked.name)}</h1>
      <div className="flex flex-col gap-1.5">{asked.id && <><p className={NOTE}>{w.pcId(asked.id.slice(0, 8))}</p><p>{asked.wantsAccount ? who ? w.toAccount(PROVIDERS[who.provider] ?? who.provider, who.account.slice(0, 12)) : w.needsAccount : w.alone}</p></>}<p className={NOTE}>{w.only}</p></div>
      {said}
      {(wants || anew) && (account ? signIn : <p className="text-notice">{account === null ? accountWords.none : accountWords.loading}</p>)}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN} onClick={() => { stop(); to.drop(); setAsked(null); setWhy(null); }}>{t.cancel}</button>
        {(!asked.wantsAccount || who) && <button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={(event) => { if (event.detail < 2 && isMeant(FRESH_MS)) void run("pair", (signal) => to.pair(asked.wantsAccount ? who!.as : null, signal)); }}>{busy ? w.pairing : w.yes}</button>}
      </div>
      {to.mayClear && asked.id && <p className={`border-t border-hair pt-4 ${NOTE}`}>{w.mayClear}</p>}
    </>);
  }
  if (busy !== null && (isUnread || busy === to.here)) return frame(<><p role="status">{isUnread ? w.unread : t.connection.connecting}</p><button type="button" className={BTN} onClick={stop}>{w.others}</button></>);
  const forget = async (): Promise<void> => {
    if (!forgets || forgets.busy) return;
    setForgets({ ...forgets, busy: true }); setWhy(null);
    const isGone = await forgets.forget().catch((error: unknown) => { console.warn("Ovis: the PC was not forgotten", error instanceof Error ? error.name : ""); return false; });
    setForgets(null);
    // one that the account has too stays
    setPcs(to.pcs());
    if (!isGone) setWhy("failed");
  };
  const submit = (event: FormEvent): void => { event.preventDefault(); const text = field.current?.value.trim(); if (text) void run("open", (...how) => to.open(text, ...how)); else field.current?.focus(); };
  const scan = to.scan && ((): void => void run("open", async (...how) => { const text = await to.scan!(w.point).catch(() => undefined); return text === undefined ? "camera" : text === null ? null : to.open(text, ...how); }));
  const opens = (what: "open" | "signIn"): void => { setWhy(null); setSheet(what); }, by = who ? PROVIDERS[who.provider] ?? who.provider : null;
  const again = to.here && why && !sheet && <button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={comes}>{t.tryAgain}</button>;
  const over = <>
    {sheet === "open" && <Window title={pcs.length > 0 ? w.add : w.direct} onClose={() => { stop(); setSheet(null); setWhy(null); }}>
      <form className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-5 pt-1 pb-5" onSubmit={submit}>
        <label htmlFor="to" className="text-xs font-medium text-dim">{w.link}</label>
        <input id="to" ref={field} className={FIELD} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} placeholder="https://" />
        {why && said}
        <button type="submit" className={`${BTN_PRIMARY} min-h-11!`} disabled={busy !== null}>{busy === "open" && <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />}{w.open}</button>
        <p className={NOTE}>{w.where}</p>
        {to.ssh && <button type="button" className={`${BTN} min-h-11!`} disabled={busy !== null} onClick={() => void run("ssh", () => to.ssh!())}><SquareTerminal size={16} className="text-dim" aria-hidden="true" />{w.ssh}</button>}
      </form>
    </Window>}
    {sheet === "signIn" && !who && <Window title={accountWords.signIn} onClose={() => setSheet(null)}><div className="px-5 pt-1 pb-5">{signIn}</div></Window>}
    {forgets && <Sure title={w.forgetTitle(forgets.name)} text={forgets.byAddress ? w.forgetAddress : w.forgetText} yes={w.forget} busy={forgets.busy} act={() => void forget()} onClose={() => setForgets(null)} />}
  </>;
  if (pcs.length === 0) return frame(<>
    <h1 className="text-center text-[1.375rem]/tight font-semibold tracking-tight text-strong wrap-anywhere">{w.title}</h1>
    {cleared && who === null && <p role="status" className={`text-center ${NOTE}`}>{w.cleared}</p>}
    {!(sheet && why) && said}
    {again}
    {scan && <button type="button" className={`${BTN_PRIMARY} mt-3 min-h-13! text-base`} disabled={busy !== null} onClick={scan}><QrCode size={18} aria-hidden="true" />{w.scan}</button>}
    {account && who !== undefined && <section className="flex flex-col gap-3">
      {who ? <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5 shadow-sunk">
        <div className="flex flex-col gap-1.5 rounded-md bg-frame px-3.5 py-3"><p className="flex items-center gap-2 font-medium text-strong"><ProviderIcon of={who.provider} />{accountWords.signedIn(by!)}</p>{none && <p className={NOTE}>{w[none]}</p>}</div>
        <div className="flex flex-wrap gap-2"><button type="button" className={`${BTN} flex-1`} onClick={() => setManages(true)}>{accountWords.manage}</button><button type="button" className={`${BTN} flex-1`} onClick={() => { who.signOut().catch(() => { setWhy("failed"); }); }}>{accountWords.signOut}</button></div>
      </div> : <p className="flex items-center gap-3 text-xs text-dim before:h-px before:flex-1 before:bg-hair after:h-px after:flex-1 after:bg-hair">{accountWords.signIn}</p>}
      {(!who || renews || none === "shut") && signIn}
    </section>}
    <button type="button" className={`${BTN} mt-auto min-h-14! justify-start px-4`} aria-haspopup="dialog" disabled={busy !== null} onClick={() => opens("open")}><Link2 size={18} className="flex-none text-dim" aria-hidden="true" /><span className="min-w-0 flex-1 text-left">{w.byAddress}</span><ChevronRight size={16} className="flex-none text-dim" aria-hidden="true" /></button>
    {over}
  </>);
  return frame(<>
    <header className="-mt-3 flex items-center gap-3 wide:mt-0"><img src="/icons/icon-192.png?v=sheep2" alt="" width="36" height="36" className="flex-none rounded-md" /><h1 className="min-w-0 flex-1 text-[1.375rem]/tight font-semibold tracking-tight text-strong wrap-anywhere">{w.pcs}</h1>
      {account && who !== undefined && (who ? <button type="button" className={`${BTN} rounded-full!`} aria-label={accountWords.manage} title={accountWords.signedIn(by!)} onClick={() => setManages(true)}><span className="size-2 rounded-full bg-done" aria-hidden="true" /><ProviderIcon of={who.provider} size={16} /></button>
        : <button type="button" className={`${BTN} rounded-full!`} aria-haspopup="dialog" onClick={() => opens("signIn")}><UserRound size={15} aria-hidden="true" />{accountWords.signIn}</button>)}</header>
    {!(sheet && why) && said}
    {again}
    <ul className="flex flex-col gap-1.5 rounded-xl bg-well p-2 shadow-sunk">{pcs.map(({ id, name, tail, byAddress, forget }) => { const whole = tail ? `${name} · ${tail}` : name, isHere = id === to.here; return <li key={id} className={`flex items-center rounded-lg border bg-frame shadow-edge ${isHere ? "border-accent/50" : "border-hair"}`}>
      <div className="relative min-w-0 flex-1"><button type="button" className="flex min-h-15 w-full items-center gap-3 rounded-lg pr-24 pl-4 text-left font-medium text-strong hover:bg-hover disabled:opacity-50" aria-current={isHere || undefined} disabled={busy !== null} onClick={() => visits(id)}><Laptop size={17} className="flex-none text-dim" aria-hidden="true" /><span className="min-w-0 truncate">{name}</span>{tail && <span className="flex-none text-dim"> · {tail}</span>}</button>
        <span role="status" className="pointer-events-none absolute inset-y-0 right-8 flex items-center gap-1.5 text-xs text-dim">{busy === id ? t.connection.connecting : on.has(id) && <><i aria-hidden="true" className={`size-2 rounded-full ${on.get(id) ? "bg-done" : "border border-dim"}`} />{on.get(id) ? w.on : w.off}</>}</span><ChevronRight size={16} className="pointer-events-none absolute inset-y-0 right-2.5 my-auto text-faint" aria-hidden="true" /></div>
      {forget && <span className="flex-none border-l border-hair p-1"><More label={w.actions(whole)} head={<span className="font-sans">{whole}</span>} trigger={<Ellipsis size={17} aria-hidden="true" />} choices={[{ icon: X, label: w.forget, uses: null, ends: true, off: busy !== null, act: () => setForgets({ name: whole, forget, byAddress, busy: false }) }]} /></span>}
    </li>; })}</ul>
    {(renews || none === "shut") && signIn}
    <div className="sticky bottom-0 mt-auto flex gap-2 pt-2 pb-1"><button type="button" className={`${BTN} min-h-13! flex-1`} aria-haspopup="dialog" disabled={busy !== null} onClick={() => opens("open")}><Plus size={17} aria-hidden="true" />{w.add}</button>
      {scan && <button type="button" className={`${BTN_PRIMARY} min-h-13! w-13 flex-none px-0`} aria-label={w.scan} title={w.scan} disabled={busy !== null} onClick={scan}><QrCode size={20} aria-hidden="true" /></button>}</div>
    {over}
  </>, false);
}

/** Draws it. The words come first. */
export async function showFirst(to: Entrance): Promise<void> {
  document.documentElement.lang = language;
  void followTheme();
  endsAboveKeyboard();
  await learn();
  createRoot(document.getElementById("root")!).render(<StrictMode><First to={to} /></StrictMode>);
}
