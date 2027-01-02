import { ArrowDown, ArrowUp, Bot, Eye, EyeOff, Network, Plus, Trash2 } from "lucide-react";
import { type ComponentProps, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ACCOUNT_NAME, type Hub, isOfHub, SEVERAL, type UsageAccount, type UsageReport } from "../../../packages/wire/usage.ts";
import { serviceOf } from "./allowance.ts";
import { within } from "./outbox.ts";
import { Mark, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { cw } from "./settings-accounts-words.ts";
import { AlertBox, AT_ROW, BTN, BTN_GHOST, BTN_PRIMARY, Fold, INPUT, Part, readError, Row, Segmented } from "./settings-parts.tsx";
import { set, settingsVersion, subscribeSettings } from "./settings.ts";
import { sharedValue } from "./settings-sync.ts";
import { SignIn, type Whose } from "./signin.tsx";
import { Sure } from "./sure.tsx";
import { useTold } from "./told.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { Window as Dialog } from "./window.tsx";
import { t as words } from "./words.ts";
import { t } from "./limits-words.ts";

type Several = typeof SEVERAL[number];
const agentOf = (provider: string): string => provider === "antigravity" ? "agy" : provider;
const serviceNow = ({ id }: Pick<UsageAccount, "id">): string => serviceOf(agentOf(id)), nameOf = (one: UsageAccount): string => one.account ? `${serviceNow(one)} · ${one.account}` : serviceNow(one);
const LINE = "min-w-0 px-5 py-4 flex flex-col gap-4 overflow-y-auto", LABEL = "flex flex-col gap-1.5 font-medium text-strong";

/** A field and its name; what else there is to know of it is told after both. */
function Field({ label, hint, ...input }: { label: string; hint?: string } & ComponentProps<"input">) {
  const id = useId();
  return <label className={LABEL}>{label}<input autoComplete="off" {...input} aria-label={label} aria-describedby={hint && id} className={`${INPUT} w-full`} />{hint && <span id={id} className="text-xs font-normal text-dim">{hint}</span>}</label>;
}

/** What the PC answers, or a throw with why it did not do it. */
async function ask<T>(url: string, method: string, body?: unknown): Promise<T | null> {
  const r = await fetch(url, { method, cache: "no-store", signal: within(60_000), ...body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } });
  if (!r.ok) {
    const { code, message } = await readError(r, t.notDone);
    // the PC gives each refusal a code: without one, something on the way to it answered, and a 504 did not wait for it
    if (code === null || r.status === 504) throw new Error("Nobody knows whether the PC took it");
    // it knows no `shown`: an older Ovis than the one that told whose the account is
    if (code === "invalid_account") throw new Refused(words.tooOld);
    throw new Refused(code === "account_changed" || code === "account_not_found" || code === "cliproxy_changed" ? cw.changed : message);
  }
  return r.status === 204 ? null : await r.json() as T;
}
class Refused extends Error {}
/** What was pressed may stand far above it. */
const intoSight = (one: HTMLElement | null): void => one?.scrollIntoView({ block: "nearest" });
const saysOf = (error: unknown): string => error instanceof Refused ? error.message : t.maybeDone;

/** The PCs that a new key of their hub went to without an answer. No PC tells which key it has, so it is kept here, also while other settings are shown, until a key is taken or the hub is gone. */
const unsureOf = new Set<string>(), unsureSeen = new Set<() => void>();
const watchUnsure = (seen: () => void): (() => void) => { unsureSeen.add(seen); return () => { unsureSeen.delete(seen); }; };
function sureOf(address: string, sure: boolean): void {
  if (sure) unsureOf.delete(address); else unsureOf.add(address);
  for (const seen of unsureSeen) seen();
}

type Doing = { at: "add"; agent?: Several; through?: boolean } | { at: "through"; agent: Several; tab: Window | null } | { at: "sign"; agent: string; whose: Whose } | { at: "remove"; one: UsageAccount } | { at: "hub"; then?: Several } | { at: "unhub"; url: string };
/** The subscriptions of this PC: one more, one again, one off the list, and the hub that lends it others. `lists`: the limits of the plans are shown; else nobody asks the vendors for them. */
export function Accounts({ own: { address, connection }, watchOnly, lists, more, title, rest, into, children }: { /** Where the agents stand whose limits are shown; null where none are. */ into: HTMLElement | null; /** What the rows beside the accounts are of. */ title: string; children: ReactNode; own: PcView; watchOnly: boolean; lists: boolean; /** What the fold is called, and what stands in it over the hub. */ more: string; rest: ReactNode }) {
  const off = connection !== "live", { told: report, failed: unlisted, read } = useTold<UsageReport>(lists ? `${address}/api/usage` : null, !off), { told: hub, failed: unread, read: readHub, change: changeHub } = useTold<Hub>(`${address}/api/cliproxy`, !off);
  const [doing, setDoing] = useState<Doing | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState<string | null>(null);
  const unsure = useSyncExternalStore(watchUnsure, () => unsureOf.has(address));
  const run = async (does?: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setFailed(null);
    try { await does?.(); } catch (error) { setFailed(saysOf(error)); }
    // the vendors may take their time for what is listed then
    setDoing(null);
    await Promise.all([read(), readHub()]);
    setBusy(false);
  };
  const close = (): void => setDoing(null), idle = busy || off;
  /** `shown`: what somebody said yes to. The PC takes nothing else off its list. */
  const list = (one: UsageAccount, method: "DELETE" | "POST"): Promise<void> => run(() => ask(`${address}/api/usage/accounts`, method, { account: one.key, ...method === "DELETE" && one.whose !== undefined && { shown: one.whose } }));
  const strings = (key: string): string[] => { const all = sharedValue(key); return Array.isArray(all) ? all.filter((one): one is string => typeof one === "string") : []; };
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const order = strings("usageOrder"), away = strings("usageHidden"), rank = ({ key }: UsageAccount): number => { const at = order.indexOf(key); return at < 0 ? order.length : at; };
  // those of one service stand together, as in the usage card, and each keeps the place it was given among them
  const services = [...new Set(report?.providers.map(({ id }) => id))], shown = services.flatMap((id) => report!.providers.filter((one) => one.id === id).sort((a, b) => rank(a) - rank(b)));
  const pc = { address, watch: watchOnly };
  const move = (one: UsageAccount, by: 1 | -1): void => {
    const keys = shown.map(({ key }) => key), at = keys.indexOf(one.key);
    [keys[at], keys[at + by]] = [keys[at + by]!, keys[at]!];
    set("usageOrder", [...keys, ...order.filter((key) => !keys.includes(key))], pc);
  };
  const face = (one: UsageAccount) => ({ mark: <Mark agent={{ id: agentOf(one.id), name: serviceNow(one) }} size={16} />, label: one.account ?? serviceNow(one) });
  return <>
    {into && services.length > 0 && createPortal(<Row mark={<Bot size={16} className="text-dim" />} label={cw.which} wide><span data-whole="" role="group" aria-label={cw.which} className="flex flex-wrap justify-end gap-1.5 sheet:justify-start">{services.map((id) => {
      const its = shown.filter((one) => one.id === id), keys = its.map(({ key }) => key), on = keys.some((key) => !away.includes(key)), name = serviceNow(its[0]!);
      return <button key={id} type="button" {...use("accounts_hide")} aria-pressed={on} disabled={watchOnly || idle} onClick={() => set("usageHidden", on ? [...new Set([...away, ...keys])] : away.filter((key) => !keys.includes(key)), pc)} className={`inline-flex min-h-8.5 items-center gap-2 rounded-md border px-2.5 text-sm touch:min-h-11 ${on ? "border-line bg-raised font-medium text-strong" : "border-dashed border-line text-dim"}`}><span className={`flex ${on ? "" : "opacity-40 grayscale"}`}><Mark agent={{ id: agentOf(id), name }} size={16} /></span>{name}</button>;
    })}</span></Row>, into)}
    <Fold title={more}><div className="flex flex-col gap-2">
      {(failed || unsure) && <div key={failed} ref={failed ? intoSight : undefined} className="px-4 py-3"><AlertBox message={failed ?? cw.keyUnsure} /></div>}
    <Part group="accounts" title={cw.accounts}>
      {lists && !report && !unlisted && !off && <p className="px-4 py-3 text-xs text-dim" role="status">{cw.loading}</p>}
      {shown.map((one, i) => <Row key={one.key} {...face(one)} wide={!watchOnly && shown.filter(({ id }) => id === one.id).length > 1} note={[serviceNow(one), one.plan, away.includes(one.key) && cw.hidden, isOfHub(one) && cw.ofHub, one.problem === "expired" ? cw.expired : one.problem ? cw.failed : one.recorded?.signed_in !== false && cw.signedIn].filter(Boolean).join(" · ")}>
        {!watchOnly && <>
          {([[-1, ArrowUp, cw.upOf], [1, ArrowDown, cw.downOf]] as const).map(([by, Icon, says]) => shown.filter(({ id }) => id === one.id).length > 1 && <button key={by} type="button" {...use("accounts_move")} className={`${AT_ROW} ${TOOL} text-dim disabled:opacity-50`} aria-label={says(nameOf(one))} title={says(nameOf(one))} disabled={idle || shown[i + by]?.id !== one.id} onClick={() => move(one, by)}><Icon size={16} aria-hidden="true" /></button>)}
          <button type="button" {...use("accounts_hide")} className={`order-last ${TOOL} text-dim disabled:opacity-50`} aria-label={cw.showOf(nameOf(one))} title={cw.showOf(nameOf(one))} aria-pressed={!away.includes(one.key)} disabled={idle} onClick={() => set("usageHidden", away.includes(one.key) ? away.filter((key) => key !== one.key) : [...away, one.key], pc)}>{away.includes(one.key) ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}</button>
        </>}
        {!watchOnly && !isOfHub(one) && <>
          {one.problem === "expired" && SEVERAL.some((id) => id === one.id) && <button type="button" {...use("accounts_sign_in")} className={BTN} aria-label={t.signInAgainTo(nameOf(one))} disabled={idle} onClick={() => setDoing({ at: "sign", agent: one.id, whose: { account: one.key } })}>{t.signInAgain}</button>}
          <button type="button" {...use("accounts_remove")} className={`${AT_ROW} ${TOOL} text-dim disabled:opacity-50`} aria-label={cw.removeOf(nameOf(one))} title={cw.removeOf(nameOf(one))} disabled={idle} onClick={() => setDoing({ at: "remove", one })}><Trash2 size={16} aria-hidden="true" /></button>
        </>}
      </Row>)}
      {!watchOnly && report?.removed?.map((one) => <Row key={one.key} {...face(one)} note={`${serviceNow(one)} · ${cw.removed}`}><button type="button" {...use("accounts_restore")} className={BTN_GHOST} aria-label={cw.restoreOf(nameOf(one))} disabled={idle} onClick={() => void list(one, "POST")}>{cw.restore}</button></Row>)}
      {(unlisted || unread) && !off && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{unlisted ? cw.unlisted : cw.hubUnread}</span><button type="button" {...use("trouble_again")} className={`${BTN} aria-disabled:opacity-50`} aria-disabled={busy || undefined} onClick={() => { if (!busy) void run(); }}>{cw.tryAgain}</button></div>}
      {!watchOnly && <Row label={cw.others} help={cw.addHelp} note={!lists && cw.limitsOff}><button type="button" {...use("accounts_add")} className={BTN} disabled={idle} onClick={() => setDoing({ at: "add" })}><Plus size={16} aria-hidden="true" />{cw.add}</button></Row>}
    </Part>
    <Part group="usage-more" title={title}>
      {rest}
      {hub && (hub.configured || !watchOnly) && <Row mark={<Network size={16} className="text-dim" />} label={cw.hub} help={cw.hubHelp} note={hub.configured && `${hub.url} · ${hub.ok ? cw.connected : hub.problem ?? cw.check}`}>{!watchOnly && <>
        {hub.configured && <button type="button" {...use("accounts_hub")} className={BTN_GHOST} aria-label={cw.hubRemove} disabled={idle} onClick={() => setDoing({ at: "unhub", url: hub.url })}>{cw.remove}</button>}
        <button type="button" {...use("accounts_hub")} className={BTN} aria-label={`${cw.hub}: ${hub.configured ? cw.edit : cw.connect}`} disabled={idle} onClick={() => setDoing({ at: "hub" })}>{hub.configured ? cw.edit : cw.connect}</button>
      </>}</Row>}
    </Part>
    {children}</div></Fold>
    {doing?.at === "add" && <Add from={doing} hub={hub?.ok === true} begin={(agent, name) => setDoing({ at: "sign", agent, whose: { name } })} beginThere={(agent, tab) => setDoing({ at: "through", agent, tab })} connect={(agent) => setDoing({ at: "hub", then: agent })} close={close} />}
    {doing?.at === "through" && <ThroughHub address={address} agent={doing.agent} tab={doing.tab} done={() => void run()} close={close} />}
    {doing?.at === "sign" && <SignIn agent={doing.agent} whose={doing.whose} done={() => void read()} close={close} />}
    {doing?.at === "remove" && <Sure title={cw.removeTitle(nameOf(doing.one))} text={cw.removeBody} yes={cw.remove} busy={busy} act={() => void list(doing.one, "DELETE")} onClose={close} />}
    {doing?.at === "hub" && hub && <Connect address={address} hub={hub} unsure={unsure} change={changeHub} readHub={readHub} read={read} close={() => setDoing(doing.then ? { at: "add", agent: doing.then, through: true } : null)} />}
    {doing?.at === "unhub" && <Sure title={cw.hubRemoveTitle} text={cw.hubRemoveBody(doing.url)} yes={cw.remove} busy={busy} act={() => void run(async () => { const tell = changeHub(); tell((await ask<Hub>(`${address}/api/cliproxy`, "DELETE", { url: doing.url }))!); sureOf(address, true); })} onClose={close} />}
  </>;
}

/** Whose account comes, and what its place on the PC is called. The program's own sign-in goes on in its own window. One in the hub is made there, and needs no place here. */
function Add({ from, hub, begin, beginThere, connect, close }: { from: { agent?: Several; through?: boolean }; hub: boolean; begin: (agent: Several, name: string) => void; beginThere: (agent: Several, tab: Window | null) => void; connect: (agent: Several) => void; close: () => void }) {
  const [agent, choose] = useState<Several>(from.agent ?? "claude"), [through, setThrough] = useState(from.through ?? false), hw = cw.hubSign;
  return <Dialog title={cw.add} onClose={close} foot={through && !hub ? <button type="button" {...use("accounts_hub")} className={BTN_PRIMARY} onClick={() => connect(agent)}>{hw.hubFirst}</button> : <button {...use("accounts_sign_in")} form="add-account" className={BTN_PRIMARY}>{cw.start}</button>}>
    <form id="add-account" className={LINE} onSubmit={(event) => {
      event.preventDefault();
      if (!through) return begin(agent, (event.currentTarget.elements.namedItem("name") as HTMLInputElement).value);
      // an Enter in no field comes here too
      if (hub) beginThere(agent, blankTab());
    }}>
      <div className={LABEL}>{cw.provider}<Segmented label={cw.provider} value={agent} options={SEVERAL.map((id) => ({ value: id, label: serviceOf(id) }))} onChange={choose} /></div>
      <div className={LABEL}>{hw.method}<Segmented label={hw.method} value={through ? "hub" : "pc"} options={[{ value: "pc", label: hw.onPc }, { value: "hub", label: hw.through }]} onChange={(way) => setThrough(way === "hub")} /></div>
      {!through && <><Field label={cw.name} hint={cw.nameRule} name="name" required pattern={ACCOUNT_NAME} maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="work" />
        <p className="text-dim">{cw.showsHere}</p></>}
    </form>
  </Dialog>;
}

/** Opened in the press itself, as a browser lets no page open one later; the page that comes into it has no hold on this one. Null where the browser did not let it, and in an app or from the home screen, where only a link leads to the browser: there somebody presses that. */
function blankTab(): Window | null {
  if ("Capacitor" in window || (navigator as { standalone?: boolean }).standalone === true || matchMedia("(display-mode: standalone), (display-mode: minimal-ui)").matches) return null;
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  return tab;
}

/** As long as the PC keeps such a sign-in (apps/host/routes/cliproxy-routes.ts), and how often it is asked. */
const THROUGH_MS = 5 * 60_000, LOOK_MS = 1_500;
/** A sign-in that the hub asks for, in `tab`, or by a link where there is none. To close this ends it there. */
function ThroughHub({ address, agent, tab, done, close }: { address: string; agent: Several; tab: Window | null; done: () => void; close: () => void }) {
  const hw = cw.hubSign, at = `${address}/api/cliproxy/login`, run = useRef({ state: null as string | null, closed: false }).current;
  const [login, setLogin] = useState<{ url: string; state: string } | null>(null), [failed, setFailed] = useState<string | null>(null), [wrong, setWrong] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    run.closed = false;
    const of = (state: string): string => `${at}?state=${encodeURIComponent(state)}`;
    const stop = (): void => { const { state } = run; run.state = null; if (state !== null) void ask(of(state), "DELETE").catch(() => {}); };
    const follow = async (): Promise<void> => {
      const begun = await ask<{ url: string; state: string }>(at, "POST", { provider: agent }).catch((error: unknown) => { tab?.close(); throw error; });
      run.state = begun!.state;
      if (run.closed) { tab?.close(); return stop(); }
      if (tab) tab.location.href = begun!.url;
      setLogin(begun);
      for (const until = Date.now() + THROUGH_MS; ;) {
        await new Promise((next) => setTimeout(next, LOOK_MS));
        if (run.closed) return;
        if (Date.now() > until) throw new Refused(hw.slow);
        // an answer that is lost says nothing of the sign-in
        const told = await ask<{ status: string }>(of(begun!.state), "GET").catch((error: unknown) => { if (error instanceof Refused) throw error; return null; });
        if (run.closed) return;
        if (told?.status === "ok") { run.state = null; return done(); }
      }
    };
    // React runs this twice while the client is written: only the one that stays may start
    const start = setTimeout(() => void follow().catch((error: unknown) => { if (run.closed) return; stop(); setLogin(null); setFailed(saysOf(error)); }));
    return () => { clearTimeout(start); run.closed = true; stop(); };
  }, []);
  const send = async (field: HTMLInputElement): Promise<void> => {
    const { value } = field;
    // it has a code in it that counts once: nothing keeps it, also where it is not known whether it came
    field.value = "";
    setBusy(true); setWrong(null);
    try { await ask(`${address}/api/cliproxy/callback`, "POST", { provider: agent, state: login!.state, redirect_url: value }); } catch (error) { setWrong(saysOf(error)); }
    setBusy(false);
  };
  return <Dialog title={t.signInTo(serviceOf(agent))} onClose={close} foot={!failed && <button type="button" className={BTN_GHOST} onClick={close}>{words.cancel}</button>}>
    <div className={LINE}>
      {failed ? <p className="text-blocked wrap-anywhere" role="alert">{failed}</p> : <p role="status">{login ? hw.waits : t.signInStarts}</p>}
      {login && <>
        <a {...use("accounts_sign_in")} className={tab ? "self-start text-accent hover:underline" : `${BTN_PRIMARY} self-start`} href={login.url} target="_blank" rel="noreferrer">{tab ? hw.again : t.openSignInPage}</a>
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void send(event.currentTarget.elements.namedItem("landed") as HTMLInputElement); }}>
          <Field label={hw.elsewhere} name="landed" type="url" required readOnly={busy} />
          {wrong && <p className="text-blocked wrap-anywhere" role="alert">{wrong}</p>}
          <button {...use("accounts_sign_in")} className={`${BTN} self-start`} disabled={busy}>{hw.submit}</button>
        </form></>}
    </div>
  </Dialog>;
}

/** Where the hub is and its key, which goes from its field to the PC and is kept nowhere here. `change` and `readHub`: as useTold's; `read`: that of the accounts. */
function Connect({ address, hub, unsure, change, readHub, read, close }: { address: string; hub: Hub; unsure: boolean; change: () => (hub: Hub) => void; readHub: () => Promise<void>; read: () => Promise<void>; close: () => void }) {
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState<string | null>(null);
  const connect = async (url: string, field: HTMLInputElement): Promise<void> => {
    const key = field.value.trim();
    field.value = "";
    setBusy(true); setFailed(null);
    const tell = change();
    try {
      const now = (await ask<Hub>(`${address}/api/cliproxy`, "PUT", { url, ...key && { management_key: key } }))!;
      sureOf(address, true); tell(now); void read();
      if (now.ok) return close();
      setFailed(now.problem ?? cw.check);
    } catch (error) {
      // that the hub answers is no proof: the key from before may open it as well
      if (key && !(error instanceof Refused)) sureOf(address, false); else setFailed(saysOf(error));
      void readHub(); void read();
    }
    setBusy(false);
  };
  return <Dialog title={cw.hubTitle} busy={busy} onClose={close} foot={<button {...use("accounts_hub")} form="connect-hub" className={BTN_PRIMARY} disabled={busy}>{busy ? cw.connecting : cw.connect}</button>}>
    <form id="connect-hub" className={LINE} onSubmit={(event) => { event.preventDefault(); const { elements } = event.currentTarget; void connect((elements.namedItem("url") as HTMLInputElement).value, elements.namedItem("key") as HTMLInputElement); }}>
      <Field label={cw.url} name="url" type="url" required readOnly={busy} defaultValue={hub.url} placeholder="http://localhost:8317" />
      <Field label={cw.key} hint={cw.keyStays} name="key" type="password" required={unsure} readOnly={busy} placeholder={hub.configured && !unsure ? cw.keepsKey : undefined} />
      {!busy && (failed || unsure) && <p className="text-blocked wrap-anywhere" role="alert">{failed ?? cw.keyUnsure}</p>}
    </form>
  </Dialog>;
}
