import { Network, Plus, Trash2, UserPlus } from "lucide-react";
import { type ComponentProps, useId, useState, useSyncExternalStore } from "react";
import { ACCOUNT_NAME, type Hub, isOfHub, SEVERAL, type UsageAccount, type UsageReport } from "../protocol/usage.ts";
import { serviceOf } from "./allowance.ts";
import { within } from "./outbox.ts";
import { Mark, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { cw } from "./settings-accounts-words.ts";
import { AlertBox, BTN, BTN_GHOST, BTN_PRIMARY, Card, INPUT, readError, Row, Segmented } from "./settings-parts.tsx";
import { SignIn, type Whose } from "./signin.tsx";
import { Sure } from "./sure.tsx";
import { useTold } from "./told.ts";
import { fetch } from "./way.ts";
import { Window } from "./window.tsx";
import { t as words } from "./words.ts";
import { t } from "./limits-words.ts";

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

type Doing = { at: "add" } | { at: "sign"; agent: string; whose: Whose } | { at: "remove"; one: UsageAccount } | { at: "hub" } | { at: "unhub"; url: string };
/** The subscriptions of this PC: one more, one again, one off the list, and the hub that lends it others. `lists`: the limits of the plans are shown; else nobody asks the vendors for them. */
export function Accounts({ own: { address, connection }, watchOnly, lists }: { own: PcView; watchOnly: boolean; lists: boolean }) {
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
  const face = (one: UsageAccount) => ({ mark: <Mark agent={{ id: agentOf(one.id), name: serviceNow(one) }} size={16} />, label: one.account ?? serviceNow(one) });
  return <>
    <Card title={cw.accounts}>
      {lists && !report && !unlisted && !off && <p className="px-4 py-3 text-xs text-dim" role="status">{cw.loading}</p>}
      {report?.providers.map((one) => <Row key={one.key} {...face(one)} note={[serviceNow(one), one.plan, isOfHub(one) && cw.ofHub, one.problem === "expired" ? cw.expired : one.problem ? cw.failed : one.recorded?.signed_in !== false && cw.signedIn].filter(Boolean).join(" · ")}>
        {!watchOnly && !isOfHub(one) && <>
          {one.problem === "expired" && SEVERAL.some((id) => id === one.id) && <button type="button" className={BTN} aria-label={t.signInAgainTo(nameOf(one))} disabled={idle} onClick={() => setDoing({ at: "sign", agent: one.id, whose: { account: one.key } })}>{t.signInAgain}</button>}
          <button type="button" className={`${TOOL} text-dim disabled:opacity-50`} aria-label={cw.removeOf(nameOf(one))} title={cw.removeOf(nameOf(one))} disabled={idle} onClick={() => setDoing({ at: "remove", one })}><Trash2 size={16} aria-hidden="true" /></button>
        </>}
      </Row>)}
      {!watchOnly && report?.removed?.map((one) => <Row key={one.key} {...face(one)} note={`${serviceNow(one)} · ${cw.removed}`}><button type="button" className={BTN_GHOST} aria-label={cw.restoreOf(nameOf(one))} disabled={idle} onClick={() => void list(one, "POST")}>{cw.restore}</button></Row>)}
      {(failed || unsure) && <div key={failed} ref={failed ? intoSight : undefined} className="px-4 py-3"><AlertBox message={failed ?? cw.keyUnsure} /></div>}
      {(unlisted || unread) && !off && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{unlisted ? cw.unlisted : cw.hubUnread}</span><button type="button" className={`${BTN} aria-disabled:opacity-50`} aria-disabled={busy || undefined} onClick={() => { if (!busy) void run(); }}>{cw.tryAgain}</button></div>}
      {!watchOnly && <Row icon={UserPlus} label={cw.others} help={cw.addHelp} note={!lists && cw.limitsOff}><button type="button" className={BTN} disabled={idle} onClick={() => setDoing({ at: "add" })}><Plus size={16} aria-hidden="true" />{cw.add}</button></Row>}
      {hub && (hub.configured || !watchOnly) && <Row icon={Network} label={cw.hub} help={cw.hubHelp} note={hub.configured && `${hub.url} · ${hub.ok ? cw.connected : hub.problem ?? cw.check}`}>{!watchOnly && <>
        {hub.configured && <button type="button" className={BTN_GHOST} aria-label={cw.hubRemove} disabled={idle} onClick={() => setDoing({ at: "unhub", url: hub.url })}>{cw.remove}</button>}
        <button type="button" className={BTN} aria-label={`${cw.hub}: ${hub.configured ? cw.edit : cw.connect}`} disabled={idle} onClick={() => setDoing({ at: "hub" })}>{hub.configured ? cw.edit : cw.connect}</button>
      </>}</Row>}
    </Card>
    {doing?.at === "add" && <Add begin={(agent, name) => setDoing({ at: "sign", agent, whose: { name } })} close={close} />}
    {doing?.at === "sign" && <SignIn agent={doing.agent} whose={doing.whose} done={() => void read()} close={close} />}
    {doing?.at === "remove" && <Sure title={cw.removeTitle(nameOf(doing.one))} text={cw.removeBody} yes={cw.remove} busy={busy} act={() => void list(doing.one, "DELETE")} onClose={close} />}
    {doing?.at === "hub" && hub && <Connect address={address} hub={hub} unsure={unsure} change={changeHub} readHub={readHub} read={read} close={close} />}
    {doing?.at === "unhub" && <Sure title={cw.hubRemoveTitle} text={cw.hubRemoveBody(doing.url)} yes={cw.remove} busy={busy} act={() => void run(async () => { const tell = changeHub(); tell((await ask<Hub>(`${address}/api/cliproxy`, "DELETE", { url: doing.url }))!); sureOf(address, true); })} onClose={close} />}
  </>;
}

/** Whose account comes, and what its place on the PC is called. The program's own sign-in goes on in its own window. */
function Add({ begin, close }: { begin: (agent: string, name: string) => void; close: () => void }) {
  const [agent, choose] = useState<typeof SEVERAL[number]>("claude");
  return <Window title={cw.add} onClose={close} foot={<button form="add-account" className={BTN_PRIMARY}>{cw.start}</button>}>
    <form id="add-account" className={LINE} onSubmit={(event) => { event.preventDefault(); begin(agent, (event.currentTarget.elements.namedItem("name") as HTMLInputElement).value); }}>
      <div className={LABEL}>{cw.provider}<Segmented label={cw.provider} value={agent} options={SEVERAL.map((id) => ({ value: id, label: serviceOf(id) }))} onChange={choose} /></div>
      <Field label={cw.name} hint={cw.nameRule} name="name" required pattern={ACCOUNT_NAME} maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="work" />
      <p className="text-dim">{cw.showsHere}</p>
    </form>
  </Window>;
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
  return <Window title={cw.hubTitle} busy={busy} onClose={close} foot={<button form="connect-hub" className={BTN_PRIMARY} disabled={busy}>{busy ? cw.connecting : cw.connect}</button>}>
    <form id="connect-hub" className={LINE} onSubmit={(event) => { event.preventDefault(); const { elements } = event.currentTarget; void connect((elements.namedItem("url") as HTMLInputElement).value, elements.namedItem("key") as HTMLInputElement); }}>
      <Field label={cw.url} name="url" type="url" required readOnly={busy} defaultValue={hub.url} placeholder="http://localhost:8317" />
      <Field label={cw.key} hint={cw.keyStays} name="key" type="password" required={unsure} readOnly={busy} placeholder={hub.configured && !unsure ? cw.keepsKey : undefined} />
      {!busy && (failed || unsure) && <p className="text-blocked wrap-anywhere" role="alert">{failed ?? cw.keyUnsure}</p>}
    </form>
  </Window>;
}
