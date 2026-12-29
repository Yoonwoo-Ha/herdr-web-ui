import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { add, asName, MOST_GROUPS, MOST_LETTERS, move, rename } from "./group-edit.ts";
import { groupsIn } from "./groups.ts";
import { composes } from "./keys.ts";
import { TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { BTN, INPUT } from "./settings-parts.tsx";
import { sharedValue } from "./settings-sync.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";

/** The names of the groups: written anew, put in another order, taken away and added. */
export function GroupNames({ own, disabled, w }: { own: PcView; disabled: boolean; w: AgentsSettingsWords["experimental"] }) {
  const { names } = groupsIn({ agentGroupNames: sharedValue("agentGroupNames") }), [news, setNews] = useState(""), [failed, setFailed] = useState<string | null>(null);
  const run = async (done: Promise<string | null>): Promise<boolean> => { setFailed(null); const why = await done; if (why !== null) setFailed(why); return why === null; };
  /** By its row what somebody writes for one, until it has that name or keeps its own. */
  const [written, setWritten] = useState<Readonly<Record<number, string | undefined>>>({}), write = (row: number, text?: string): void => setWritten((all) => ({ ...all, [row]: text }));
  /** By its name the row it is: one that has got another stays that row, and keeps the keyboard and what is written in it. */
  const rows = useRef({ last: 0, by: new Map<string, number>(), to: new Map<string, string>(), names });
  const was = rows.current.names, [other, ...others] = was.length === names.length ? was.filter((name, i) => name !== names[i]) : [];
  // so it is with one that another window or device has given another name
  if (other !== undefined && others.length === 0) rows.current.to.set(other, names[was.indexOf(other)]!);
  rows.current.names = names;
  // the row of one that is gone is no other's that gets its name later
  for (const name of rows.current.by.keys()) if (!was.includes(name)) rows.current.by.delete(name);
  const rowOf = (name: string): number => {
    const { by, to } = rows.current, from = by.has(name) ? undefined : [...to].find(([before, now]) => now === name && !names.includes(before))?.[0];
    if (!by.has(name)) by.set(name, (from === undefined ? undefined : by.get(from)) ?? ++rows.current.last);
    if (from !== undefined) { by.delete(from); to.delete(from); }
    return by.get(name)!;
  };
  // a row that goes to another place loses the keyboard on its way, and one that goes for good takes it along
  const list = useRef<HTMLOListElement>(null), goes = useRef<{ row: number; by: 1 | -1 } | { at: number } | null>(null), order = names.join("\n");
  useLayoutEffect(() => {
    const now = document.activeElement, went = goes.current, all = (which: string): HTMLButtonElement[] => [...list.current!.querySelectorAll<HTMLButtonElement>(`${which}:enabled`)];
    goes.current = null;
    if (!went || !(now === document.body || list.current!.contains(now))) return;
    ("at" in went ? all("[data-goes$=' 0']").slice(0, went.at + 1).at(-1) : [went.by, -went.by].flatMap((by) => all(`[data-goes="${went.row} ${by}"]`))[0])?.focus();
  }, [order]);
  /** What somebody does here one after the other is done so: of two on their way at once the PC may hear in either order, and a move finds no group that has another name by then. */
  const last = useRef<Promise<unknown>>(Promise.resolve()), inTurn = <T,>(act: () => Promise<T>): Promise<T> => { const done = last.current.then(act); last.current = done; return done; };
  /** Whoever goes from a field to a button has written another name first: what the button does is done to the one it has then. */
  const naming = useRef(new Map<string, Promise<string>>());
  const give = (name: string): void => {
    const row = rowOf(name), to = asName(written[row] ?? name);
    if (to === "" || to === name || names.includes(to)) return write(row);
    write(row, to);
    rows.current.to.set(name, to);
    const named = run(inTurn(() => rename(own, name, to))).then((done) => { rows.current.to.delete(name); naming.current.delete(name); write(row); return done ? to : name; });
    naming.current.set(name, named);
  };
  const change = (name: string, act: (name: string) => Promise<string | null>, to: NonNullable<typeof goes.current>): void => {
    const named = naming.current.get(name) ?? name;
    void run(inTurn(async () => { const now = await named; goes.current = to; return act(now); })).then((done) => { if (!done) goes.current = null; });
  };
  return <div className="flex flex-col gap-2 px-4 py-3">
    <ol ref={list} className="flex flex-col gap-1.5">{names.map((name, i) => <li key={rowOf(name)} className="flex items-center gap-1.5">
      <input className={`${INPUT} flex-1`} value={written[rowOf(name)] ?? name} maxLength={MOST_LETTERS} disabled={disabled} aria-label={w.groupName(name)} autoComplete="off" onKeyDown={(event) => { if (event.key === "Enter" && !composes(event.nativeEvent)) event.currentTarget.blur(); }} onChange={({ target }) => write(rowOf(name), target.value)} onBlur={() => give(name)} />
      {([[-1, ArrowUp, w.groupUp(name)], [1, ArrowDown, w.groupDown(name)]] as const).map(([by, Icon, label]) => <button key={by} type="button" data-goes={`${rowOf(name)} ${by}`} className={`${TOOL} text-dim disabled:opacity-40`} disabled={disabled || names[i + by] === undefined} aria-label={label} title={label} onClick={() => change(name, (name) => move(own, name, by), { row: rowOf(name), by })}><Icon size={14} aria-hidden="true" /></button>)}
      <button type="button" data-goes={`${rowOf(name)} 0`} className={`${TOOL} text-dim`} disabled={disabled} aria-label={w.removeGroup(name)} title={w.removeGroup(name)} onClick={() => change(name, (name) => rename(own, name, null), { at: i })}><X size={14} aria-hidden="true" /></button>
    </li>)}</ol>
    <form className="flex items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); const name = asName(news); if (name !== "" && !names.includes(name)) void run(inTurn(() => add(own, name))).then((done) => { if (done) setNews(""); }); }}>
      <input className={`${INPUT} flex-1`} value={news} maxLength={MOST_LETTERS} disabled={disabled} placeholder={w.newGroup} aria-label={w.newGroup} autoComplete="off" onChange={({ target }) => setNews(target.value)} />
      <button type="submit" className={BTN} disabled={disabled || asName(news) === "" || names.length >= MOST_GROUPS}><Plus size={14} aria-hidden="true" />{w.addGroup}</button>
    </form>
    {failed !== null && <p className="text-xs text-blocked" role="alert">{failed}</p>}
  </div>;
}
