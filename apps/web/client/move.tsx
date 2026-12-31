import { Check } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { MoveEndPreviousOffer, MoveEndPreviousResponse, MoveLeft, MoveNode, MovePane, MovePlan, MovePlanResponse, MovePrevious, MoveReadinessCode, MoveStatus, MoveStopAllOffer } from "../../../packages/wire/runtime-move.ts";
import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import { agentDisplayName } from "../../../packages/wire/settings-agents.ts";
import { BTN, BTN_DANGER, BTN_GHOST, BTN_PRIMARY } from "./buttons.ts";
import { say } from "./move-words.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { linkTo } from "./pcs.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { Window } from "./window.tsx";
import { t } from "./words.ts";
import type { Sentence } from "./words/settings/move-en.ts";

const AGAIN_MS = 2_000, ASKS_MS = 15_000, /** An install loads a program from elsewhere. */ INSTALL_MS = 200_000;
type Answer = MovePlanResponse;
const wordsOf = (reason: unknown): string => reason instanceof Error && reason.name === "Refused" ? reason.message : t.maybeDone;

/** Asks the PC for the move, or for a step of it. The error has its own words. */
async function ask(own: PcView, path: string, { method = "POST", body, ms = ASKS_MS, signal }: { method?: "GET" | "POST" | "DELETE"; body?: object; ms?: number; signal?: AbortSignal } = {}): Promise<unknown> {
  const answer = await fetch(`${own.address}/api/runtime/move${path}`, { method, cache: "no-store", headers: { ...method !== "GET" && { [UPDATE_HEADER]: "1" }, ...body && { "content-type": "application/json" } }, ...body && { body: JSON.stringify(body) }, signal: within(ms, signal) });
  const said = await answer.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!answer.ok) throw Object.assign(new Error(said?.error?.message ?? `HTTP ${answer.status}`), { name: "Refused" });
  return said;
}
export const planOf = (own: PcView, signal?: AbortSignal): Promise<Answer> => ask(own, "", { method: "GET", ...signal && { signal } }) as Promise<Answer>;
/** Also where it was refused, or its answer did not come, the PC says what stands there now: it may be installed, and is not to be installed twice. */
export async function install(own: PcView): Promise<Answer> {
  try { await ask(own, "/install", { ms: INSTALL_MS }); } catch (refused) {
    const now = await planOf(own).catch(() => null);
    if (now?.available) return now;
    throw refused;
  }
  return planOf(own);
}
export const whyNot = (reason: unknown): string => say("Could not install: {detail}", { detail: wordsOf(reason) });

/** Reads the plan again and again while `on`, each time a while after the last answer, so that none comes after a later one; one that is still on its way when that ends says nothing. */
function useAgain(own: PcView, on: boolean, hears: (answer: Answer) => void, fails: (reason: unknown) => void): void {
  const now = useRef({ hears, fails });
  now.current = { hears, fails };
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const later = (): void => {
      timer = setTimeout(() => {
        planOf(own, stop.signal).then((answer) => { if (!stop.signal.aborted) now.current.hears(answer); }, (reason: unknown) => { if (!stop.signal.aborted) now.current.fails(reason); })
          .finally(() => { if (!stop.signal.aborted) later(); });
      }, AGAIN_MS);
    };
    later();
    return () => { stop.abort(); clearTimeout(timer); };
  }, [on, own.address]);
}

const panesIn = (node: MoveNode): string[] => "pane" in node ? [node.pane] : [...panesIn(node.first), ...panesIn(node.second)];
const agentIn = ({ verdict }: MovePane): string | null => verdict.kind === "shell" ? null : verdict.agent;
const runs = ({ verdict }: MovePane): boolean => verdict.kind === "busy" && verdict.reason === "command_running";
const nameOf = (pane: MovePane): string => { const agent = agentIn(pane); return pane.name ?? (agent === null ? say("Shell") : agentDisplayName(agent)); };
/** What becomes of a pane, and whether that is good, wants somebody, or is only so. */
function becomes({ verdict, conversation, cwd }: MovePane): [text: string, ink: string] {
  const GOOD = "text-done", WANTS = "text-blocked", IS = "text-dim", WARNS = "text-working";
  if (verdict.kind === "resume") return [say("Continues the same conversation"), GOOD];
  if (verdict.kind === "fresh") return [say("Starts new (no conversation found)"), WARNS];
  if (verdict.kind === "needs_you") return [say("End it yourself"), WANTS];
  if (verdict.kind === "shell") return conversation ? [say("Shell only (conversation stays behind)"), WARNS] : cwd === null ? [say("New shell at home"), WARNS] : [say("New shell in the same folder"), IS];
  return verdict.reason === "agent_working" ? [say("Answering"), IS] : verdict.reason === "agent_waiting" ? [say("Waiting for an answer"), WANTS] : [verdict.command === null ? say("A command is running") : say("{command} running", { command: verdict.command }), IS];
}
const READY: Record<MoveReadinessCode, Sentence> = {
  active_panes: "Some panes are still busy. The move waits until they are done.", agent_needs_you: "Some agents need your attention before they can move.", scrollback_not_moved: "Scrollback and programs running in shells do not come along.",
  pane_history_controls_change: "On herdr-core, each device searches, scrolls and selects its own copy of the terminal output.", herdr_plugins_unavailable: "herdr plugins are not carried into herdr-core.",
  agent_status_may_be_less_detailed: "Some agents may show “Status unknown” until they report their state.", fresh_start: "Agents marked Start new will lose their current context. Continue only if you want a new conversation.",
  session_not_reopened: "Some earlier conversations cannot reopen automatically. Check the marked shells first.", home_folder: "Missing folders will open in your home directory.",
};
const ready = (code: MoveReadinessCode): string => say(READY[code] ?? "Update Ovis to review this change before moving.");
const REASONS: Readonly<Record<string, Sentence>> = {
  agent_busy: "An agent started working again.", input_left: "Text was left in an agent's input box.", agent_did_not_exit: "An agent did not end in time.", no_exit_command: "An agent did not end in time.",
  plan_changed: "The panes changed since you looked: look again.", not_ready: "The panes changed since you looked: look again.", herdr_app: "The Herdr app arranges herdr-core on this PC.",
  switch_not_started: "The switch to herdr-core did not come up. Switch again in Settings.", core_taken: "The switch to herdr-core did not complete because another Ovis took that core. Ovis had already ended these agents in herdr.",
  resume_unconfirmed: "An agent did not reopen its conversation on herdr-core.", runtime_switching: "The server was switching its runtime.", previous_move_running: "An earlier move's terminals still run on herdr-core.",
  previous_move_unknown: "herdr-core could not be checked for an earlier move's terminals.", server_stopped: "A server stopped partway; nothing was put back. Check the agents listed below.",
  journal_unreadable: "Ovis could not read the record of the last move in its state folder. It is kept as it is: a new move sets it aside, never deleted.",
  "failed: journal_busy": "Another Ovis on this PC has a move under way. Look again once it ends.", "failed: journal_taken": "Another Ovis on this PC has a move under way. Look again once it ends.",
};
const reasonOf = (reason: string): string => REASONS[reason] ? say(REASONS[reason]) : reason.startsWith("switch_refused") ? say("The switch to herdr-core was refused.") : say("Something failed: {detail}", { detail: reason.replace(/^failed: /, "") });
const WHY: Readonly<Record<string, Sentence>> = { agent_still_there: "It is running again.", pane_gone: "Its pane is gone.", conversation_open_elsewhere: "Its conversation is open in another pane.", herdr_core_not_cleared: "What was started on herdr-core could not be ended." };
const whyOf = (why: string): string => WHY[why] ? say(WHY[why]) : say("It could not start: {detail}", { detail: why.replace(/^start_failed: /, "") });

const BOX = "divide-y divide-hair overflow-hidden rounded-lg border border-hair bg-frame", LINE = "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2", DIM = "text-xs text-dim wrap-anywhere", ALARM = "rounded-md bg-blocked/10 px-3 py-2 text-xs text-blocked wrap-anywhere";
const PaneLine = ({ pane, children }: { pane: MovePane; children?: ReactNode }): ReactNode => { const [text, ink] = becomes(pane); return <li data-moves={pane.pane_id} className={LINE}>
  <span className="flex min-w-0 flex-[1_1_9rem] flex-col"><span className="truncate text-strong">{nameOf(pane)}</span><span className="truncate font-mono text-xs text-dim">{pane.cwd ?? say("Home directory")}</span></span>
  <span className={`text-xs font-medium ${ink}`}>{text}</span>{children && <span className="ml-auto">{children}</span>}
</li>; };

function Plan({ plan }: { plan: MovePlan }): ReactNode {
  const byId = new Map(plan.panes.map((pane) => [pane.pane_id, pane])), { blockers = [], warnings = [] } = plan.readiness ?? {}, told = warnings.filter((code) => code !== "scrollback_not_moved");
  return <>
    {blockers.length > 0 && <ul className={`${ALARM} list-disc pl-7`} role="alert">{blockers.map((code) => <li key={code}>{ready(code)}</li>)}</ul>}
    {told.length > 0 && <ul className={`${DIM} list-disc pl-4`}>{told.map((code) => <li key={code}>{ready(code)}</li>)}</ul>}
    <p className={DIM}>{say("Scrollback and programs running in shells do not come along. herdr itself stays as it is.")} {say("Each pane opens a new shell from your login profile: variables set by hand in a pane stay behind.")}</p>
    {plan.workspaces.map((workspace) => <section key={workspace.workspace_id} className="flex flex-col gap-1.5"><h3 className="text-sm font-semibold text-strong">{workspace.name}</h3>
      {workspace.tabs.map((tab) => <div key={tab.tab_id} className="flex flex-col gap-1"><span className="px-1 text-xs text-dim">{tab.name}</span>
        <ul className={BOX}>{panesIn(tab.root).flatMap((id) => { const pane = byId.get(id); return pane ? [<PaneLine key={id} pane={pane} />] : []; })}</ul></div>)}
    </section>)}
  </>;
}

const STEPS = [["ending_agents", "Ending the agents in herdr"], ["building", "Rebuilding the workspaces, tabs and splits on herdr-core"], ["starting_agents", "Reopening the agents on herdr-core"], ["switching", "Switching Ovis to herdr-core"]] as const;
function Moving({ status: { step, done, total } }: { status: Extract<MoveStatus, { state: "moving" }> }): ReactNode {
  const at = STEPS.findIndex(([name]) => name === step);
  return <ol className={BOX} aria-live="polite">{STEPS.map(([name, text], i) => <li key={name} data-step={i < at ? "done" : i === at ? "now" : "later"} className={`${LINE} ${i === at ? "font-medium text-strong" : "text-dim"}`}>
    <span className="grid size-4 flex-none place-items-center" aria-hidden="true">{i < at ? <Check size={16} className="text-done" /> : <i className={`size-2 rounded-full ${i === at ? "bg-working" : "bg-line-strong"}`} />}</span>
    <span className="min-w-0 flex-1">{say(text)}</span>{i === at && <span className="font-mono text-xs tabular-nums">{done}/{total}</span>}</li>)}</ol>;
}

/** What the PC found of the agents of a move that was cut off, each group with its words, in this order. */
const FOUND: Readonly<Record<string, string>> = { herdr_core_copy_ended: "ended", running_on_herdr_core: "running", herdr_core_unknown: "unknown", unchecked: "unknown", reopened: "reopened", reopen_unconfirmed: "unconfirmed" };
function Result({ plan, status }: { plan: MovePlan; status: Extract<MoveStatus, { state: "rolled_back" | "interrupted" }> }): ReactNode {
  const names = new Map(plan.panes.map((pane) => [pane.pane_id, pane.name])), offered = new Set(status.state === "interrupted" ? status.reopen?.panes : []);
  const list = (title: string, all: readonly MoveLeft[], why: boolean): ReactNode => all.length > 0 && <section key={title} className="flex flex-col gap-1.5"><p className={DIM}>{title}</p><ul className={BOX}>{all.map((one) => <li key={one.pane_id} className={LINE}><span className="flex min-w-0 flex-col"><span className="truncate text-strong">{names.get(one.pane_id) ?? agentDisplayName(one.agent)}</span>{why && <span className={DIM}>{whyOf(one.why)}</span>}</span></li>)}</ul></section>;
  const uncleared = status.uncleared === true && <p className={DIM}>{say("Some terminals the move started on herdr-core may still run.")}</p>;
  if (status.state === "rolled_back") return <><p className="text-strong" role="status">{say("Could not move. Ovis put back what it could; anything it could not is listed below.")}</p><p className="wrap-anywhere">{reasonOf(status.reason)}</p>{list(say("Not reopened in herdr:"), status.left, true)}{uncleared}</>;
  const groupOf = ({ why, pane_id }: MoveLeft): string => { const group = FOUND[why] ?? "other"; return group === "ended" && offered.has(pane_id) ? "reopenable" : group; };
  const groups: readonly (readonly [string, string])[] = [
    ["reopenable", say("Their copy on herdr-core has ended, and no herdr pane holds their conversation. Ovis can reopen these in their own panes:")], ["ended", say("Their copy on herdr-core has ended:")],
    ["running", say(status.reason === "core_taken" ? "Still running on herdr-core, which another Ovis now serves:" : "Still running on herdr-core:")], ["unknown", say("Ovis could not check whether these still run on herdr-core.")], ["reopened", say("Reopened in herdr:")],
    ["unconfirmed", say("Ovis began reopening these in herdr and could not confirm it. Check each one's herdr pane before you start it yourself:")], ["other", say("Not reopened in herdr:")],
  ];
  return <><p className="wrap-anywhere" role="status">{reasonOf(status.reason)}</p>{groups.map(([group, title]) => list(title, status.left.filter((one) => groupOf(one) === group), group === "other"))}{uncleared}
    <p className={DIM}>{say("To reach the agents still running, open the Ovis that serves herdr-core. To go on with an ended conversation, reopen it from herdr yourself.")}</p></>;
}

const NONE: MovePlan = { workspaces: [], panes: [], ready: false, revision: "" };
/** Shows what becomes of every pane, begins the move, and stays with it until it is over. `hears` keeps the PC's last answer for the row that opened this. */
export function Move({ own, answer, hears, moved, onSwitch, onClose }: { own: PcView; answer: Answer; hears: (answer: Answer) => void; /** It is done: the PC begins anew on herdr-core. */ moved: () => void; onSwitch: () => void; onClose: () => void }): ReactNode {
  const [busy, setBusy] = useState(false), [looks, setLooks] = useState(false), /** Something is asked of the PC, which the window stays with; a plan that is only asked for anew holds nobody, nor does what the PC goes on with by itself: the row leads back to that. */ stays = busy && !looks, [failed, setFailed] = useState<string | null>(null), [seen, setSeen] = useState(false), [all, setAll] = useState<MoveStopAllOffer | null>(null), [agreed, setAgreed] = useState<string | null>(null);
  const { status } = answer, { state } = status, ended = state === "rolled_back" || state === "interrupted";
  const view = state === "waiting" || state === "moving" || state === "done" ? state : ended && !seen ? "result" : "plan", plan = answer.available ? answer.plan : NONE;
  // what a press has just read is not put back by an answer from before it
  useAgain(own, !busy, (next) => { hears(next); setFailed(null); }, (reason) => setFailed(wordsOf(reason)));
  useEffect(() => { if (state === "done") moved(); }, [state]);
  useEffect(() => { if (view !== "waiting") setAll(null); }, [view]);
  const isOver = !answer.available && !ended && state === "idle";
  useEffect(() => { if (isOver) onClose(); }, [isOver]);
  const act = async (deed: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setFailed(null);
    // also where it was refused what stands there now is shown
    try { await deed(); } catch (reason) { setFailed(wordsOf(reason)); }
    try { hears(await planOf(own)); } catch (reason) { setFailed((had) => had ?? wordsOf(reason)); }
    setBusy(false);
  };
  // consent is for the plan that is shown, and none other
  const asks = view === "plan" && plan.panes.some(({ verdict }) => verdict.kind === "fresh"), agrees = !asks || agreed === plan.revision;
  // nor for the same one once another was shown in between
  if (agreed !== null && (!asks || agreed !== plan.revision)) setAgreed(null);
  const stopping = state === "waiting" ? status.stopping ?? [] : [], held = plan.panes.filter(({ verdict }) => verdict.kind === "busy" || verdict.kind === "needs_you"), untried = plan.panes.some((pane) => runs(pane) && !stopping.some(({ pane_id }) => pane_id === pane.pane_id));
  const offer = state === "interrupted" ? status.reopen : undefined;
  const does = (pane: MovePane): ReactNode => {
    if (runs(pane)) {
      const tried = stopping.find(({ pane_id }) => pane_id === pane.pane_id), command = pane.verdict.kind === "busy" ? pane.verdict.command : null;
      // the command that is shown: another one that runs there by now is not ended
      const stop = (force: boolean): void => void act(() => ask(own, "/stop", { body: { pane_id: pane.pane_id, ...command !== null && { command }, ...force && { force } } }));
      return tried && !tried.force ? <button type="button" className={BTN} disabled>{say("Ending…")}</button> : <button type="button" {...use("move_end_agent")} className={tried ? BTN_DANGER : BTN} disabled={busy} onClick={() => stop(tried !== undefined)}>{say(tried ? "Force end" : "End")}</button>;
    }
    return agentIn(pane) !== null && <a {...use("move_open_pane")} className={BTN} href={linkTo(own, pane.pane_id)}>{say("Open the agent's pane")}</a>;
  };
  const no = <button type="button" className={BTN} disabled={stays} onClick={onClose}>{say(view === "plan" ? "Cancel" : "Close")}</button>;
  // what a press does may put another button in its place, which the second press of a double one is not for
  const once = (event: MouseEvent): void => { if (event.detail > 1) { event.preventDefault(); event.stopPropagation(); } };
  return <Window wide title={say("Move everything to herdr-core")} busy={stays} onClose={onClose} foot={<div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2" onClickCapture={once}>{
    view === "plan" ? <><button type="button" {...use("move_switch_only")} className={`${BTN_GHOST} mr-auto`} disabled={busy} onClick={onSwitch}>{say("Switch the view only, without moving")}</button>{no}
      <button type="button" {...use("runtime_move")} className={BTN_PRIMARY} disabled={busy || !agrees || !answer.available} onClick={() => void act(async () => { await ask(own, "", { body: { revision: plan.revision } }); setSeen(false); })}>{say(plan.ready ? "Move everything" : "Move everything once all work is done")}</button></>
    : view === "waiting" ? all ? <><button type="button" className={BTN} disabled={busy} onClick={() => setAll(null)}>{say("Back")}</button><button type="button" {...use("move_end_all")} className={BTN_DANGER} disabled={busy} onClick={() => { const { token } = all; setAll(null); void act(() => ask(own, "/stop-all", { body: { token } })); }}>{say("End and move")}</button></>
      : <><button type="button" {...use("move_cancel")} className={BTN} disabled={busy} onClick={() => void act(() => ask(own, "", { method: "DELETE" }))}>{say("Cancel")}</button>
        <button type="button" {...use("move_end_all")} className={BTN_PRIMARY} disabled={busy || !untried} onClick={() => void act(async () => { const asked = await ask(own, "/stop-all", { body: {} }) as MoveStopAllOffer; if (asked.panes.length > 0) setAll(asked); })}>{say(untried ? "End all and move now" : "Waiting for work to finish…")}</button></>
    : view === "result" ? <>{no}{offer && offer.panes.length > 0 && <button type="button" {...use("move_reopen")} className={BTN} disabled={busy} onClick={() => void act(() => ask(own, "/reopen", { body: offer }))}>{offer.panes.length === 1 ? say("Reopen 1 agent in herdr") : say("Reopen {n} agents in herdr", { n: offer.panes.length })}</button>}
      {answer.available && <button type="button" {...use("trouble_again")} className={BTN_PRIMARY} disabled={busy} onClick={() => { setLooks(true); void act(async () => setSeen(true)).finally(() => setLooks(false)); }}>{say("Try again")}</button>}</>
    : no}</div>}>
    <div data-move={view} onClickCapture={once} className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
      {view === "plan" && <Plan plan={plan} />}
      {asks && <label className="flex items-start gap-2 text-strong"><input type="checkbox" className="mt-1" checked={agrees} onChange={(event) => setAgreed(event.target.checked ? plan.revision : null)} />{say("I agree to start new conversations for the agents marked as starting new.")}</label>}
      {view === "waiting" && <>
        <p className="text-strong" role="status">{held.length === 1 ? say("One pane is at work. Everything moves at once when it is done.") : say("{n} panes are at work. Everything moves at once when they are done.", { n: held.length })}</p>
        <ul className={BOX}>{held.map((pane) => <PaneLine key={pane.pane_id} pane={pane}>{does(pane)}</PaneLine>)}</ul>
        {all ? <div className={ALARM} role="alert">{all.panes.length === 1 ? say("Ends 1 running command. Unsaved work may be lost.") : say("Ends {n} running commands. Unsaved work may be lost.", { n: all.panes.length })}
          <ul className="mt-1 font-mono">{all.panes.map(({ pane_id, command }) => { const pane = plan.panes.find((one) => one.pane_id === pane_id), where = pane?.name ?? pane?.cwd; return <li key={pane_id}>{where ? `${command} · ${where}` : command}</li>; })}</ul></div>
          : <p className={DIM}>{say("End an agent marked above yourself; the move goes on by itself once nothing runs.")}</p>}
      </>}
      {status.state === "moving" && <Moving status={status} />}
      {view === "done" && <p className="text-strong" role="status">{say("Now running on herdr-core. To go back to herdr, switch the runtime again.")}</p>}
      {view === "result" && (status.state === "rolled_back" || status.state === "interrupted") && <Result plan={plan} status={status} />}
      {failed && <p className="text-xs text-blocked wrap-anywhere" role="alert">{failed}</p>}
    </div>
  </Window>;
}

/** What earlier moves left on herdr-core holds the next one back: its shells are ended after a question that names each, and all else by the person. */
export function Earlier({ own, previous, hears }: { own: PcView; previous: MovePrevious; hears: (answer: Answer) => void }): ReactNode {
  const [offer, setOffer] = useState<MoveEndPreviousOffer | null>(null), [busy, setBusy] = useState(false), [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  useAgain(own, !busy, hears, () => {});
  if (!previous.checked) return <p className={`${DIM} px-4 py-2.5`}>{say("Ovis could not check herdr-core for terminals an earlier move left there, so it does not move now. Look again in a moment.")}</p>;
  const { shells, running, others } = previous, left = shells + running.length + others;
  const act = async (deed: () => Promise<void>): Promise<void> => {
    setBusy(true); setSaid(null);
    try { await deed(); } catch (reason) { setOffer(null); setSaid({ text: wordsOf(reason), failed: true }); }
    await planOf(own).then(hears, () => {});
    setBusy(false);
  };
  return <div className="flex flex-col gap-2 px-4 py-2.5 text-xs">
    <p>{left === 1 ? say("An earlier move left one terminal running on herdr-core. Move again once it is ended, so nothing is copied twice.") : say("An earlier move left {n} terminals running on herdr-core. Move again once they are ended, so nothing is copied twice.", { n: left })}</p>
    {running.length > 0 && <><p className={DIM}>{say("A program runs in these, so Ovis leaves them alone. End them on herdr-core first, for example after switching the view to herdr-core:")}</p><ul className="font-mono wrap-anywhere">{running.map(({ command, cwd }, i) => <li key={i}>{command} · {cwd}</li>)}</ul></>}
    {others > 0 && <p className={DIM}>{others === 1 ? say("One of them was left by a move from another Ovis on this PC: end it on herdr-core yourself.") : say("{n} of them were left by moves from another Ovis on this PC: end those on herdr-core yourself.", { n: others })}</p>}
    {offer && <div className={ALARM} role="alert">{say("Ends these shells on herdr-core. When Ovis last looked, only the shell was in front in each; a line typed there and not run is lost:")}<ul className="mt-1 font-mono">{offer.shells.map(({ cwd }, i) => <li key={i}>{cwd}</li>)}</ul></div>}
    {said && <p className={said.failed ? "text-blocked wrap-anywhere" : DIM} role={said.failed ? "alert" : "status"}>{said.text}</p>}
    {shells > 0 && <div className="flex justify-end gap-2" onClickCapture={(event) => { if (event.detail > 1) event.stopPropagation(); }}>{offer ? <><button type="button" className={BTN} disabled={busy} onClick={() => setOffer(null)}>{say("Cancel")}</button><button type="button" {...use("move_end_shells")} className={BTN_DANGER} disabled={busy} onClick={() => void act(async () => {
      const { skipped } = await ask(own, "/end-previous", { body: { token: offer.token } }) as MoveEndPreviousResponse;
      setOffer(null);
      if (skipped > 0) setSaid({ text: skipped === 1 ? say("One changed since you looked and was left running.") : say("{n} changed since you looked and were left running.", { n: skipped }), failed: false });
    })}>{say("End")}</button></> : <button type="button" {...use("move_end_shells")} className={BTN} disabled={busy} onClick={() => void act(async () => setOffer(await ask(own, "/end-previous", { body: {} }) as MoveEndPreviousOffer))}>{shells === 1 ? say("End the shell…") : say("End {n} shells…", { n: shells })}</button>}</div>}
  </div>;
}
