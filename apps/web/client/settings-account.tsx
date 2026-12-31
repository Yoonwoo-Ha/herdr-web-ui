import { Laptop, Smartphone } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useAsks, wantSignIn } from "./asks.ts";
import { useStands } from "./later.ts";
import { ProviderIcon } from "./provider-icon.tsx";
import { PROVIDERS, w } from "./settings-account-words.ts";
import { AlertBox, Badge, BTN, BTN_DANGER, BTN_PRIMARY, Card, Found, Row } from "./settings-parts.tsx";
import { Sure } from "./sure.tsx";
import { use } from "./used.ts";
import { type Account, type AccountDevice, accountPage, type AccountPc, type AccountRefusal, type SignedIn, type SignInWaysNow } from "./way.ts";
import { since } from "./times.ts";
import { whileSeen } from "./while-seen.ts";
import { language, t } from "./words.ts";

/** How a provider's account is taken off another Ovis account first. */
const IN_USE = "https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#a-sign-in-method-that-belongs-to-another-account";
/** Whoever waits for a yes on another device is asked about so often. */
const TAKES_MS = 5_000;
type Lists = { devices: readonly AccountDevice[] | null; pcs: readonly AccountPc[] };
type Ends = Awaited<ReturnType<SignedIn["ends"]>>;
type Why = keyof typeof w.why | "relay_off";
type Waits = Exclude<Awaited<ReturnType<NonNullable<SignedIn["addThisPc"]>>>, string>;
type Asks = { title: string; text: string; yes: string; act: () => Promise<AccountRefusal | null>; /** What is said once it is done, and where somebody else is signed in by then. */ done?: string; other?: string };

/** The buttons that sign in, and what is to be done meanwhile. None of them leads: what does is on the page around them. */
export function SignInWays({ of, done }: { of: Account; done: () => void }) {
  const [step, setStep] = useState<{ page: string | null; code: string | null } | null>(null), [said, setSaid] = useState(""), under = useRef<AbortController>(null);
  useEffect(() => () => under.current?.abort(), []);
  const begin = (way: string): void => {
    under.current?.abort();
    const mine = under.current = new AbortController();
    setSaid("");
    setStep({ page: null, code: null });
    void of.signIn(way, mine.signal, (shown) => { if (!mine.signal.aborted) setStep(shown); }).then((end) => {
      // it may have been done already as somebody called it off. They are signed in then, and what was begun after it can be kept no more (signInFor)
      if (end === "done") { under.current?.abort(); setStep(null); done(); return; }
      if (mine.signal.aborted || end === "leaves") return;
      setStep(null);
      setSaid(w.ends[end]);
    });
  };
  if (step) return <div role="status" className="flex flex-col items-start gap-2.5 px-4 py-3 text-sm">
    <p>{w.signingIn}</p>
    {step.code && <p>{w.code} <output className="font-mono font-semibold tracking-widest text-strong select-all">{step.code}</output></p>}
    <div className="flex flex-wrap gap-2">
      {step.page && <a {...use("account_sign_in")} className={BTN_PRIMARY} href={step.page} target="_blank" rel="noopener noreferrer">{w.open}</a>}
      <button type="button" className={BTN} onClick={() => { under.current?.abort(); setStep(null); }}>{t.cancel}</button>
    </div>
  </div>;
  return <div className="flex flex-col gap-2 px-4 py-3">
    <div className="grid w-full max-w-100 grid-cols-2 gap-2 rounded-xl bg-well p-2.5 shadow-sunk">{of.ways.map((way, i) => <button key={way} type="button" {...use("account_sign_in")} className={`${BTN} min-h-11! ${i === 0 || (i === of.ways.length - 1 && i % 2 === 1) ? "col-span-2" : ""}`} aria-label={PROVIDERS[way] ? w.with(PROVIDERS[way]) : w.signIn} onClick={() => begin(way)}><ProviderIcon of={way} />{PROVIDERS[way] ?? w.signIn}</button>)}</div>
    {said && <p role="alert" className="text-xs text-blocked">{said}</p>}
  </div>;
}

/** Why something was not done before this page came, and which sign-in (`SignedIn.as`) had asked for it. */
export interface Told { readonly why: AccountRefusal; readonly as: string }

/** The account somebody is signed in to on this device: in and out, its devices and PCs, and the PC of this page. `inAccount`: which account that PC is in, null for none, undefined where nobody knows or may change it. `load`: the account as this page has it. */
export function AccountCard({ inAccount, changed: onChange, load = accountPage, told: toTell = null, children }: { inAccount: string | null | undefined; changed: () => void; load?: (() => Promise<Account | null>) | undefined; told?: Told | null; children?: ReactNode }) {
  const [of, setOf] = useState<Account | null>(), [who, setWho] = useState<SignedIn | null>(), [lists, setLists] = useState<Lists | "failed" | null>(null), [isOlder, setOlder] = useState(false), [ends, setEnds] = useState<Ends | null>(null), [ways, setWays] = useState<SignInWaysNow | null>(null), [said, setSaid] = useState<Pick<Asks, "done" | "other"> & { /** The sign-in it was done for. */ was: string | undefined } | null>(null), by = useRef<string | null | undefined>(toTell?.as);
  const [why, setWhy] = useState<Why | null>(toTell?.why ?? null), [asks, setAsks] = useState<Asks | null>(null), [busy, setBusy] = useState(false), [adds, setAdds] = useState<"busy" | Waits | null>(null), wanted = useAsks().again, told = useRef(onChange), looks = useRef(0), shown = useRef<string>(undefined);

  useStands(of !== undefined);
  // the same one through every news of the PC, which may come more often than somebody is asked about
  useEffect(() => { told.current = onChange; });
  const changed = useCallback((): void => told.current(), []);
  const look = useCallback(async (): Promise<void> => {
    const mine = looks.current += 1, isOld = (): boolean => mine !== looks.current;
    try {
      const all = await load?.() ?? null, now = await all?.who() ?? null;
      if (isOld()) return;
      setOf(all);
      // what was shown of one account is not shown of the next
      if (shown.current !== now?.account) { shown.current = now?.account; setLists(null); setAdds(null); }
      // what one sign-in was asked, may do or was refused is nothing to the next
      const as = now?.as ?? null;
      if (by.current !== as) { if (by.current !== undefined && now) setWhy(null); by.current = as; setAsks(null); setEnds(null); setWays(null); }
      setWho(now);
      if (!now) return;
      // what may be ended stands also where the lists cannot be read
      // both at once, so that neither moves the other under a finger
      void Promise.all([now.ends().catch(() => null), now.ways().catch(() => null)]).then(([may, all]) => { if (!isOld()) { setEnds(may); setWays(all); } });
      const [devices, pcs] = await Promise.all([now.devices(), now.pcs()]);
      if (!isOld()) { setLists({ devices, pcs }); setOlder(false); }
    } catch {
      if (isOld()) return;
      setOf((before) => before ?? null);
      setWho((before) => before ?? null);
      setLists((before) => before ?? "failed"); setOlder(true);
    }
  }, [load]);
  useEffect(() => { void look(); const stop = looks; return () => { stop.current += 1; }; }, [look]);
  useEffect(() => of?.follow(() => void look()), [of, look]);
  // a device or a PC may come to the account, or be removed from it, elsewhere. Where that cannot be read just now nothing is said: what stands here is none the worse
  useEffect(() => who ? whileSeen(() => {
    const mine = looks.current;
    Promise.all([who.devices(), who.pcs()]).then(([devices, pcs]) => { if (mine === looks.current) { setLists({ devices, pcs }); setOlder(false); } }, () => {});
  }) : undefined, [who]);
  // what may not be changed yet can be from then on
  useEffect(() => {
    if (ways?.settles == null) return;
    const timer = setTimeout(() => void look(), Math.max(5_000, ways.settles - Date.now()));
    return () => clearTimeout(timer);
  }, [ways, look]);
  // whoever leaves without signing in anew did not want it after all
  useEffect(() => { if (wanted) return () => wantSignIn(false); }, [wanted]);

  const add = async (): Promise<void> => {
    if (!who?.addThisPc || adds) return;
    setAdds("busy"); setWhy(null);
    const added = await who.addThisPc();
    if (typeof added !== "string") return setAdds(added);
    setAdds(null);
    if (added === "done") { changed(); void look(); } else setWhy(added);
  };
  useEffect(() => {
    if (adds === null || adds === "busy") return;
    let timer: ReturnType<typeof setTimeout>, over = false;
    // one after the other: a slow answer is not overtaken
    const ask = async (): Promise<void> => {
      const now = await adds.taken().catch(() => "waits" as const);
      if (over) return;
      if (now === "waits") { timer = setTimeout(() => void ask(), TAKES_MS); return; }
      setAdds(null);
      if (now !== "done" && now !== "stopped") setWhy(now);
      changed(); void look();
    };
    timer = setTimeout(() => void ask(), TAKES_MS);
    return () => { over = true; clearTimeout(timer); };
  }, [adds, changed, look]);

  const run = async (): Promise<void> => {
    if (!asks || busy) return;
    setBusy(true); setSaid(null);
    const was = by.current, refused = await asks.act().catch((): AccountRefusal => "failed");
    setBusy(false); setAsks(null);
    // why it was refused is nothing to whoever signed in here meanwhile
    if (by.current === was || by.current === null) setWhy(refused);
    if (refused === null && asks.done) { setSaid({ ...asks, was: was ?? undefined }); changed(); }
    void look();
  };
  const addWay = async (add: () => Promise<"done" | "leaves" | AccountRefusal | null>): Promise<void> => {
    if (busy) return;
    setBusy(true); setWhy(null);
    const was = by.current, came = await add().catch((): AccountRefusal => "failed");
    // the page is on its way to the provider's own
    if (came === "leaves") return;
    setBusy(false);
    if (came !== "done" && (by.current === was || by.current === null)) setWhy(came);
    void look();
  };
  const taken = ({ id, name, remove }: { id: string; name: string; remove?: () => Promise<AccountRefusal | null> }, text: string): ReactNode => remove && <button key={id} type="button" {...use("account_remove")} className={BTN_DANGER} aria-label={w.removeOne(name)} onClick={() => setAsks({ title: w.removeTitle(name), text, yes: w.remove, act: remove })}>{w.remove}</button>;
  const again = why === "old_sign_in" || why === "other_sign_in" || why === "signed_out" || why === "expired" || wanted;
  if (of === undefined) return <Card title={w.title}><Row label={w.title} note={w.loading} /></Card>;
  if (of === null) return <Card title={w.title}>{children}{inAccount && <Row label={w.isIn(inAccount.slice(0, 12))} />}<Row label={w.title} note={w.none} /></Card>;
  return <>
    <Card title={w.title}>
      {children}
      {who ? <Row label={w.signedIn(PROVIDERS[who.provider] ?? who.provider)} note={w.id(who.account.slice(0, 12))}><button type="button" {...use("account_sign_out")} className={BTN} onClick={() => setAsks({ title: w.signOutTitle, text: w.signOutText, yes: w.signOut, act: async () => { await who.signOut(); return null; } })}>{w.signOut}</button></Row>
        : <Row label={w.title} note={w.out} />}
      {inAccount && <Row label={!who ? w.isIn(inAccount.slice(0, 12)) : inAccount === who.account ? w.mine : w.other} />}
      {who?.addThisPc && inAccount === null && <Row label={w.addThis} note={adds !== null && adds !== "busy" ? w.waits : undefined}><button type="button" {...use("account_add_pc")} className={BTN_PRIMARY} disabled={adds !== null} onClick={() => void add()}>{adds === "busy" ? w.adding : w.add}</button></Row>}
      {said && (!who || who.as === said.was || said.other) && <p role="status" className="px-4 py-2 text-xs text-text">{who && who.as !== said.was ? said.other : said.done}</p>}
      {why && <p role="alert" className="px-4 py-2 text-xs text-blocked">{why === "relay_off" ? w.relayOff : w.why[why]}{why === "in_use" && <> <a {...use("account_how")} className="underline" href={IN_USE} target="_blank" rel="noopener noreferrer">{w.how}</a></>}</p>}
      {(!who || again) && <SignInWays of={of} done={() => { setWhy(null); setSaid(null); wantSignIn(false); void look(); }} />}
    </Card>
    {who && (lists === "failed" ? <Card><AlertBox message={w.failed} retryLabel={w.again} onRetry={() => void look()} /></Card> : <>
      {isOlder && lists !== null && <Card><AlertBox message={w.failed} retryLabel={w.again} onRetry={() => void look()} /></Card>}
      {lists?.devices !== null && <Card title={w.devices}>
        {lists === null ? <Row label={w.loading} /> : lists.devices!.length === 0 ? <Row label={w.noDevices} /> : [...lists.devices!].sort((a, b) => Number(b.current) - Number(a.current)).map((device) => { const name = device.name || w.unnamed(device.no); return <Row key={device.id} mark={/^(?:iOS|Android)$/.test(device.os ?? "") ? <Smartphone size={16} className="text-dim" /> : <Laptop size={16} className="text-dim" />}
          label={<>{name}{device.current && <> <Badge tone="accent">{w.here}</Badge></>}</>} note={[device.os, device.lastUse ? w.used(new Date(device.lastUse).toLocaleDateString(language, { timeZone: "UTC" })) : device.current ? null : w.useUnknown].filter(Boolean).join(" · ")}>{taken({ ...device, name }, w.deviceText)}</Row>; })}
      </Card>}
      <Card title={w.pcs}>
        {lists === null ? <Row label={w.loading} /> : lists.pcs.length === 0 ? <Row label={w.noPcs} /> : lists.pcs.map((pc) => <Row key={pc.id} label={pc.name} note={pc.waits ? w.notAdded : pc.seen === null ? w.neverSeen : w.seen(since(pc.seen, Date.now()))}>{taken(pc, w.pcText)}</Row>)}
      </Card>
    </>)}
    {who && ways && <Card title={w.ways}>
      {ways.ways.map(({ provider, remove }) => { const name = PROVIDERS[provider] ?? provider; return <Row key={provider} label={name} note={provider === who.provider ? w.thisWay : undefined}>{taken({ id: provider, name, ...remove && { remove } }, w.wayText(name))}</Row>; })}
      {ways.settles !== null && <Row label={w.settles(new Date(ways.settles).toLocaleString(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))} />}
      {ways.adds === null ? <Row label={w.addAt} /> : ways.adds.length > 0 && <div className="flex flex-wrap gap-2 px-4 py-3">{ways.adds.map(({ provider, add }) => <button key={provider} type="button" {...use("account_add_way")} className={BTN} disabled={busy} onClick={() => void addWay(add)}>{w.addWay(PROVIDERS[provider] ?? provider)}</button>)}</div>}
      {ways.changes.length > 0 && <Row label={w.recent} note={ways.changes.slice(0, 3).map(({ kind, provider, how, at, device }, i) => <span key={i} className="block">{[new Date(at).toLocaleDateString(language, { month: "short", day: "numeric" }), w.changes[how === "email" || how === "not_me" ? how : kind](PROVIDERS[provider] ?? provider), device === null ? null : w.unnamed(device)].filter(Boolean).join(" · ")}</span>)} />}
    </Card>}
    {who && ends && ends !== "later" && <Card>
      {ends === "elsewhere" ? <Row label={w.erase} note={w.elsewhere} /> : <Found text={[w.everywhere, w.erase]}><div className="flex flex-wrap gap-2 px-4 py-3">
        <button type="button" {...use("account_sign_out")} className={BTN} onClick={() => setAsks({ title: w.everywhereTitle, text: w.everywhereText, yes: w.everywhere, act: ends.signOutEverywhere, done: w.everywhereDone })}>{w.everywhere}</button>
        <button type="button" {...use("account_erase")} className={BTN_DANGER} onClick={() => setAsks({ title: w.eraseTitle, text: w.eraseText, yes: w.erase, act: ends.deleteAccount, done: w.eraseDone, other: w.eraseOther })}>{w.erase}</button>
      </div></Found>}
    </Card>}
    {asks && <Sure title={asks.title} text={asks.text} yes={asks.yes} busy={busy} act={() => void run()} onClose={() => setAsks(null)} />}
  </>;
}
