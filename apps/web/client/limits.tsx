import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, ChevronRight, Clock, Layers, Monitor, RefreshCw, RotateCw } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { type Account, type Choice, foldable, isCurrent, isFreshSlow, isOver, percentOf, serviceOf, SORTS, sourcesOf, type Tone, toneOf, type Window } from "./allowance.ts";
import { handy, useBack } from "./back.ts";
import { within } from "./outbox.ts";
import { SignIn } from "./signin.tsx";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { ownOf } from "./pcs.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { clock, percent, since, until } from "./times.ts";
import { language } from "./words.ts";
import { ageOf, hubProblemsOf, noteOf, t } from "./limits-words.ts";

/** What a finger presses is larger than what it sees. */
const SMALL = "relative flex h-6 flex-none items-center rounded-sm text-xs font-medium text-dim hover:bg-hover hover:text-text touch:after:absolute touch:after:-inset-x-1 touch:after:-inset-y-2.5 touch:after:content-['']";
const TEXT: Record<Tone, string> = { high: "text-blocked", warn: "text-notice", ok: "text-strong" }, BAR: Record<Tone, string> = { high: "bg-blocked", warn: "bg-notice", ok: "bg-primary" };

interface Shown { chosen: Choice; change: (some: Partial<Choice>) => void; now: number }

/** So long the server leaves an account alone after it was read, also where somebody signed in to it since. */
const QUIET_MS = 31_000;

/** Money, or credits of a service's own. */
function amount(sum: number, currency: string | null): string {
  try { return new Intl.NumberFormat(language, currency ? { style: "currency", currency } : { maximumFractionDigits: 0 }).format(sum); } catch { return `${sum} ${currency}`; }
}

/** Every account with all its limits and when they come back, over the button that has the short of it. */
export function Limits({ pcs, services, chosen, change, now, children }: Shown & { pcs: readonly PcView[]; services: readonly [agent: string, accounts: Account[]][]; children: ReactElement }) {
  const [asking, setAsking] = useState(false), shown = sourcesOf(pcs, chosen.source), read = Math.max(0, ...services.flatMap(([, accounts]) => accounts.map((account) => account.read ?? 0)));
  const askAgain = (): void => {
    setAsking(true);
    void Promise.allSettled(shown.filter(({ connection }) => connection === "live").map(({ address }) => fetch(`${address}/v1/limits`, { cache: "no-store", signal: within(45_000) }))).then(() => setAsking(false));
  };
  // whoever signs in takes minutes: what is connected then counts
  const again = useRef(askAgain);
  useEffect(() => { again.current = askAgain; });
  /** The account that somebody signs in to again. */
  const [renewed, renew] = useState<Account | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useBack(() => setOpen(false), open && handy());
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger ref={button} render={children} />
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={12} className="z-10">
          <Popover.Popup initialFocus={false} className="flex max-h-[min(var(--available-height),calc(var(--height,100vh)-10rem))] w-95 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-lg border border-hair-strong bg-panel shadow-menu outline-none">
            <div className="flex flex-none flex-col gap-2 border-b border-hair px-3 py-2.5">
              <header className="flex items-center gap-1 touch:gap-2">
                <Popover.Title className="mr-auto min-w-0 truncate text-sm/tight font-semibold tracking-tight text-strong">{t.usage}</Popover.Title>
                {pcs.length > 1 && <Source pcs={pcs} source={shown.length === pcs.length ? "*" : shown[0]!.address} change={change} />}
                <button type="button" {...use("limits_count")} className={`${SMALL} border border-hair px-2`} onClick={() => change({ count: chosen.count === "left" ? "used" : "left" })}>{t.counts[chosen.count]}</button>
                <button type="button" {...use("limits_reload")} className={`${SMALL} w-6 justify-center`} aria-label={t.readAgain} title={t.readAgain} aria-busy={asking} onClick={() => { if (!asking) askAgain(); }}><RefreshCw size={12} className={asking ? "animate-spin" : ""} /></button>
              </header>
              {services.some(([, accounts]) => accounts.length > 1) && <div role="group" aria-label={t.sortAccounts} className="flex gap-0.5 rounded-md border border-hair bg-chrome p-px">{SORTS.map((sort) =>
                <button key={sort} type="button" {...use("limits_sort")} aria-pressed={chosen.sort === sort} className="h-6 min-w-0 flex-1 truncate rounded-sm px-2 text-xs font-medium text-dim aria-pressed:bg-tab aria-pressed:font-semibold aria-pressed:text-strong aria-pressed:shadow-[0_1px_2px_#0000002e] touch:h-7" onClick={() => change({ sort })}>{t.sorts[sort]}</button>)}</div>}
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain bg-well p-3">
              {hubProblemsOf(services).map((kind) => <p key={kind} className="rounded-md border border-hair bg-frame px-3 py-2 text-xs text-blocked">{t.usageProblem[kind]()}</p>)}
              {services.length === 0 && <p className="py-4 text-center text-xs text-dim">{t.noAccounts}</p>}
              {services.map(([agent, accounts]) => <section key={agent} className="flex flex-col gap-2">
                <h3 className="flex items-center gap-1.5 px-0.5 text-xs/none font-semibold tracking-tight text-strong"><Mark agent={{ id: agent, name: serviceOf(agent) }} size={15} />{serviceOf(agent)}</h3>
                <ul className="flex flex-col gap-2.5">{accounts.map((account) => <Card key={account.id} {...{ account, chosen, now }} renew={ownOf(pcs).watch ? undefined : renew} />)}</ul>
              </section>)}
            </div>
            {read > 0 && <p className="flex flex-none items-center gap-1 border-t border-hair px-3 py-1.5 text-2xs text-dim"><Clock size={11} />{since(read, now)}</p>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    {renewed?.renew && <SignIn agent={renewed.agent} whose={{ account: renewed.renew }} done={() => { again.current(); setTimeout(() => again.current(), QUIET_MS); }} close={() => { renew(null); button.current?.focus(); }} />}
  </>;
}

/** Whose reading is shown: that of all PCs together, or of one. */
function Source({ pcs, source, change }: { pcs: readonly PcView[]; source: string; change: Shown["change"] }) {
  const all = [{ address: "*", name: t.allPcs, icon: Layers }, ...pcs.map((pc) => ({ address: pc.address, name: pc.name, icon: Monitor }))], { name, icon: Icon } = all.find(({ address }) => address === source)!, [open, setOpen] = useState(false);
  useBack(() => setOpen(false), open && handy());
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger className={`${SMALL} min-w-0 max-w-34 shrink gap-1 border border-hair px-2`} aria-label={`${t.readFrom}: ${name}`}><Icon size={11} className="flex-none" /><span className="truncate">{name}</span><ChevronDown size={10} className="flex-none" /></Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-20">
          <Menu.Popup className="max-h-(--available-height) min-w-45 overflow-y-auto overscroll-contain rounded-lg border border-hair-strong bg-raised p-1 shadow-menu outline-none">
            <Menu.RadioGroup {...use("limits_source")} value={source} onValueChange={(address: string) => change({ source: address === "*" ? address : pcs.find((pc) => pc.address === address)?.id ?? "" })}>{all.map(({ address, name, icon: Icon }) =>
              <Menu.RadioItem key={address} value={address} closeOnClick className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none data-highlighted:bg-hover touch:min-h-11">
                <Icon size={14} className="flex-none text-dim" /><span className="min-w-0 flex-1 truncate">{name}</span><Menu.RadioItemIndicator><Check size={14} /></Menu.RadioItemIndicator>
              </Menu.RadioItem>)}</Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Card({ account: whole, chosen: { count }, now, renew }: { account: Account; chosen: Choice; now: number; renew: ((account: Account) => void) | undefined }) {
  const { agent, account, plan, windows, extra, spare, problem, pc, off, read, renew: name } = whole;
  const label = account || t.hubAccount, [open, folded] = foldable(windows, now), [unfolded, setUnfolded] = useState(false), at = label.lastIndexOf("@"), old = off || !isCurrent(whole, now), note = noteOf(whole, now), age = ageOf(whole, now);
  // the first of them is over by now, where nothing newer came
  const left = !spare ? 0 : spare.count - (spare.ends !== null && spare.ends <= now ? 1 : 0);
  const row = (window: Window, label = window.of === null ? t.spans[window.span] : `${t.spans[window.span]} · ${partOf(window)}`): ReactNode => {
    const over = isOver(window, now), part = over ? 0 : percentOf(window.used, count);
    return <Row key={`${label} ${windows.indexOf(window)}`} label={label} value={over ? "—" : t.counted(percent(part), count)} part={part} tone={over ? null : toneOf(window.used)} old={old}
      back={over ? t.resetSince : window.resets !== null && <Back at={window.resets} now={now} say={t.resetsIn} />} />;
  };
  const showNote = note && !(off && pc !== null && isFreshSlow(whole, now));
  return (
    <li className="flex flex-col gap-2.5 rounded-md border border-hair bg-frame px-3 py-2.5 shadow-edge" aria-label={`${serviceOf(agent)} · ${label}`}>
      <p className="flex min-w-0 items-center gap-1.5">
        {/* a long address keeps its end, which tells two of them apart */}
        <b className="flex min-w-0 flex-1 text-xs font-medium tracking-tight text-strong" title={label}><span className="truncate">{at > 0 ? label.slice(0, at) : label}</span>{at > 0 && <span className="max-w-[65%] flex-none truncate">{label.slice(at)}</span>}</b>
        {plan && <Badge><span className="text-text capitalize">{plan}</span></Badge>}{pc !== null && <Badge>{pc}</Badge>}
      </p>
      {off && pc !== null && read !== null && <p className="text-xs text-dim">{t.readOn(pc, since(read, now))}</p>}
      {showNote && <p className={`text-xs ${note.quiet ? "text-dim" : "text-blocked"}`}>{note.quiet && age ? `${note.text} · ${age}` : note.text}</p>}
      {age && !(showNote && note.quiet) && <p className="text-xs text-dim">{age}</p>}
      {name && renew && problem === "signed_out" && <Popover.Close {...use("limits_sign_in")} className="relative min-h-7 self-start rounded-md border border-line-strong bg-raised px-3 text-xs font-medium text-strong hover:bg-hover touch:min-h-9 touch:after:absolute touch:after:-inset-1 touch:after:content-['']" aria-label={t.signInAgainTo(`${serviceOf(agent)} · ${label}`)} onClick={() => renew(whole)}>{t.signInAgain}</Popover.Close>}
      {open.map((window) => row(window))}
      {folded.length > 0 && <div className="flex flex-col gap-1.5 border-t border-hair pt-1.5">
        <button type="button" {...use("limits_models")} aria-expanded={unfolded} aria-label={t.modelLimits} className={`${SMALL} -mx-1 min-w-0 gap-1 px-1 text-left`} onClick={() => setUnfolded(!unfolded)}>{unfolded ? <ChevronDown size={12} className="flex-none" /> : <ChevronRight size={12} className="flex-none" />}
          <span className="truncate font-normal">{unfolded ? t.modelLimits : folded.map((window) => `${partOf(window)} ${isOver(window, now) ? "—" : percent(percentOf(window.used, count))}`).join(" · ")}</span></button>
        {unfolded && <div className="ml-0.5 flex flex-col gap-2 border-l-2 border-hair pl-2.5">{folded.map((window) => row(window, folded.filter(({ of }) => of === window.of).length > 1 ? undefined : partOf(window)))}</div>}
      </div>}
      {extra && <div className={windows.length > 0 ? "border-t border-hair pt-2" : ""}><Extra extra={extra} count={count} old={old} /></div>}
      {left > 0 && <div className={windows.length > 0 && !extra ? "border-t border-hair pt-2" : ""}><Row label={t.spare} value={t.spareLeft(left)} tone="ok" old={old} back={spare?.ends && spare.ends > now && <Back at={spare.ends} now={now} say={t.endsIn} />} /></div>}
      {windows.length === 0 && !extra && left === 0 && !problem && <p className="text-xs text-dim">{t.noLimits}</p>}
    </li>
  );
}

const partOf = ({ of }: Window): string => t.parts[of!] ?? of!;

/** How long until something begins anew or ends. */
const Back = ({ at, now, say }: { at: number; now: number; say: (time: string) => string }) => <span className="flex items-center gap-0.75" title={`${say(until(at, now))} · ${clock(at)}`}><RotateCw size={9} className="flex-none opacity-65" />{until(at, now)}</span>;

const Badge = ({ children }: { children: ReactNode }) => <span className="flex h-4.5 max-w-28 flex-none items-center truncate rounded-sm bg-raised px-1.5 text-2xs/none font-medium text-dim">{children}</span>;

function Extra({ extra: { currency, used, most, left, unlimited }, count, old }: { extra: NonNullable<Account["extra"]>; count: Choice["count"]; old: boolean }) {
  if (currency === null) return <Row label={t.credits} value={unlimited ? t.unlimited : left === null ? t.available : t.creditsLeft(amount(left, null))} tone="ok" old={old} />;
  if (used === null && left !== null) return <Row label={t.credits} value={t.creditsLeft(amount(left, currency))} tone={left > 0 ? "ok" : "high"} old={old} />;
  const part = most && used !== null ? used / most : null, spent = used === null ? "—" : amount(used, currency);
  return <Row label={t.extraUse} value={most !== null ? `${spent} / ${amount(most, currency)}` : used === null ? t.unlimited : t.spent(spent)} tone={part === null ? "ok" : toneOf(part)} old={old} {...part === null ? {} : { part: percentOf(part, count) }} />;
}

/** One limit: its name, when it comes back, how much, and the same as a bar. Without a `tone` nobody knows how much. */
function Row({ label, back, value, part, tone, old }: { label: string; back?: ReactNode; value: string; part?: number; tone: Tone | null; old: boolean }) {
  // less than half a percent is an empty bar, and nearly all of it a full one
  const width = part === undefined || part < .5 ? 0 : part >= 99.5 ? 100 : part;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-2 gap-y-1.5 text-xs/4">
      <span className={`truncate font-medium ${old ? "text-dim" : "text-text"}`}>{label}</span>
      <span className="text-2xs/none text-dim tabular-nums">{back}</span>
      <b className={`min-w-[5.2em] text-right font-semibold tracking-tight tabular-nums ${old || !tone ? "text-dim" : TEXT[tone]}`}>{value}</b>
      {part !== undefined && <i className={`col-span-full h-1 overflow-hidden rounded-full bg-key ${old ? "opacity-55" : ""}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={part} aria-valuetext={value}>
        <i className={`block h-full rounded-full ${old || !tone ? "bg-dim" : BAR[tone]}`} style={{ width: `${width}%` }} /></i>}
    </div>
  );
}
