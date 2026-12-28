import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { accountsOf, choice, choose, type Choice, glanceAt, glanceOf, isCurrent, isOver, percentOf, serviceOf, sourcesOf, toneOf, type Window } from "./allowance.ts";
import { ageOf, hubProblemsOf, noteOf, t } from "./limits-words.ts";
import { Limits } from "./limits.tsx";
import { Mark, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { pending, settings, settingsVersion, subscribeSettings } from "./settings.ts";
import { use } from "./used.ts";
import { percent, since } from "./times.ts";

const TEXT = { high: "text-blocked", warn: "text-notice", ok: "text-text" }, BAR = { high: "bg-blocked", warn: "bg-notice", ok: "bg-dim" };

/** What is left of the accounts, at the foot of the list: one entry for each service, as many as have room. A press opens all there is to know. */
export function Usage({ pcs }: { pcs: readonly PcView[] }) {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const now = useNow(30_000), glance = glanceAt(), chosen = choice();
  const services = accountsOf(sourcesOf(pcs, chosen.source), chosen.sort, glance, now);
  const change = (some: Partial<Choice>): void => { choose(some); };

  // the ones without room go to a second line, which is not seen
  const [hidden, setHidden] = useState(0), line = useRef<HTMLSpanElement>(null);
  const count = useCallback(() => {
    const strip = line.current, entries = [...strip?.children ?? []] as HTMLElement[], more = strip?.nextElementSibling as HTMLElement | null | undefined;
    // the "+1" takes room that the last one may do with
    const room = !strip ? 0 : more ? more.getBoundingClientRect().right - strip.getBoundingClientRect().left : strip.clientWidth, needed = entries.reduce((width, entry) => width + entry.offsetWidth + 4, -4);
    setHidden(needed <= room ? 0 : entries.filter(({ offsetTop }) => offsetTop > entries[0]!.offsetTop).length);
  }, []);
  // a longer number may leave no room for the last one, and the line stays as wide as it was
  useLayoutEffect(count);
  const strip = useCallback((span: HTMLSpanElement) => {
    line.current = span;
    const watch = new ResizeObserver(count);
    watch.observe(span);
    return () => { line.current = null; watch.disconnect(); };
  }, [count]);

  // a PC that is off cannot take back what it told before they were turned off. One that was chosen has its choice, though it tells of no account
  if (!(pending.has("showUsage") ? settings.usage : (pcOf(ownOf(pcs))?.usage ?? settings.usage)) || (services.length === 0 && !pcs.some(({ entities }) => [...entities.values()].some(({ kind }) => kind === "limit")))) return null;
  const said = [...hubProblemsOf(services).map((kind) => t.usageProblem[kind]()), ...services.flatMap(([agent, accounts]) => accounts.map((account) => {
    const window = glanceOf(account, glance), short = account.windows.find((other) => other !== window && !isOver(other, now) && toneOf(other.used) === "high");
    const say = ({ used }: Window): string => t.counted(percent(percentOf(used, chosen.count)), chosen.count), note = noteOf(account, now), age = ageOf(account, now);
    const offAge = account.off && account.pc !== null && account.read !== null && account.problem !== "slow_down" ? t.readOn(account.pc, since(account.read, now)) : null;
    const value = !window ? "—" : isOver(window, now) ? `— (${t.resetSince})` : say(window), tail = [note?.text, age ?? offAge].filter(Boolean).join(" · ");
    return `${serviceOf(agent)} · ${account.account || t.hubAccount} ${value}${short ? ` (${[t.spans[short.span], short.of].filter(Boolean).join(" · ")} ${say(short)})` : ""}${tail ? ` — ${tail}` : ""}`;
  }))].join(", ");
  return <Limits {...{ pcs, services, chosen, change, now }}><button type="button" {...use("usage_open")} aria-label={said ? `${t.usage}: ${said}` : t.usage} title={said || t.usage}
    className="usage flex h-7.5 min-w-0 items-center gap-1 overflow-hidden rounded-md px-1 hover:bg-row-hover aria-expanded:bg-hover touch:h-11">
    {services.length === 0 ? <span className="truncate px-1 text-xs text-dim">{t.usage}</span> : <span ref={strip} className="flex h-5.5 min-w-0 flex-wrap justify-end gap-1 overflow-hidden pt-0.5">{services.map(([agent, [first, ...more]]) => {
      const window = glanceOf(first!, glance), over = !window || isOver(window, now), part = over ? 0 : percentOf(window.used, chosen.count), tone = over ? "ok" : toneOf(window.used), old = first!.off || !isCurrent(first!, now);
      return <span key={agent} className={`relative flex h-5 flex-none items-center px-0.75 pb-0.5 ${more.length > 0 ? "gap-1.5" : "gap-0.75"} ${old ? "opacity-55" : ""}`}>
        <span className="relative"><Mark agent={{ id: agent, name: serviceOf(agent) }} size={14} />
          {more.length > 0 && <small className="absolute -top-1 -right-1.25 grid h-3.25 min-w-3.25 place-items-center rounded-full border border-line-strong bg-panel px-0.5 font-mono text-2xs/none font-semibold text-strong tabular-nums">{more.length + 1}</small>}</span>
        <span className={`font-mono text-2xs/none tabular-nums ${over || old ? "text-dim" : TEXT[tone]}`}>{over ? "—" : percent(part)}</span>
        <i className="absolute inset-x-0.75 bottom-0 h-0.5 overflow-hidden rounded-full bg-line-strong"><i className={`block h-full ${old ? BAR.ok : BAR[tone]}`} style={{ width: `${part}%` }} /></i>
      </span>;
    })}</span>}
    {hidden > 0 && <small className="flex-none font-mono text-2xs/none text-dim tabular-nums">+{hidden}</small>}
  </button></Limits>;
}
