import { Download, LoaderCircle, RotateCw } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useSyncExternalStore } from "react";
import type { AgentCatalogResponse, AgentCatalogRow, AgentTabStarted } from "../../../packages/wire/settings-agents.ts";
import { panesIn } from "../../../packages/wire/shape.ts";
import { go } from "./go.ts";
import { within } from "./outbox.ts";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo, paneOf } from "./pcs.ts";
import { pcApi, readError } from "./settings-parts.tsx";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";

/** An install that somebody began here: the vendor's own installer, which runs in a terminal of the PC. */
export interface Install {
  since: number;
  /** `asks`: the PC has not answered yet. `unsure`: it may run or be over, as no answer came, another window began it, or it takes too long. `failed`: nothing runs. */
  is: "asks" | "runs" | "unsure" | "failed";
  /** Its terminal, once the PC has said which. */
  pane: string | null;
  /** Why the agent is not there. */
  why: (w: AgentsSettingsWords) => string;
}
/** Whether it is there and starts. An installer may put its file in place first. */
export const agentRuns = ({ state }: AgentCatalogRow): boolean => state.installed === true && state.version_error !== "failed" && state.version_error !== "timeout";
/** So often it is looked whether the agent is there. After `LONGEST_MS` it is said that it takes too long, and it is looked for on. */
const LOOK_MS = 3_000, LONGEST_MS = 10 * 60_000;
/** So long an answer of the PC may take. */
const ANSWER_MS = 30_000;

/** By the address of the PC and the agent. They run on in their terminals while the settings are closed, and are found again here. */
const installs = new Map<string, Install>(), readers = new Set<() => void>();
let version = 0;
function keep(at: string, is: Install | null): void {
  if (is) installs.set(at, is); else installs.delete(at);
  version++;
  for (const read of readers) read();
}
const listen = (read: () => void): (() => void) => { readers.add(read); return () => { readers.delete(read); }; };

const read = (pc: PcView, over?: AbortSignal): Promise<AgentCatalogResponse | null> => fetch(pcApi(pc, "agent-catalog"), { signal: within(ANSWER_MS, over) }).then((r) => r.ok ? r.json() as Promise<AgentCatalogResponse> : null).catch(() => null);

/** The installs of one PC. `there`: what the PC has now, with the agent that has come. */
export function useInstalls(pc: PcView, catalog: AgentCatalogResponse | null, there: (found: AgentCatalogResponse, agent: string) => void): { of: (agent: string) => Install | undefined; begin: (agent: string) => void } {
  useSyncExternalStore(listen, () => version);
  const latest = useRef({ there, pc }), at = (agent: string): string => `${pc.address}|${agent}`, mine = (): [string, Install][] => [...installs].filter(([key]) => key.startsWith(at("")));
  latest.current = { there, pc };
  // Failed attempts no longer poll. Check again can find an agent the user finished installing by hand.
  useEffect(() => {
    for (const row of catalog?.agents ?? []) {
      const key = at(row.id);
      if (installs.get(key)?.is === "failed" && agentRuns(row)) keep(key, null);
    }
  }, [pc.address, catalog]);
  const looks = pc.connection === "live" && mine().some(([, { is }]) => is === "runs" || is === "unsure");
  useEffect(() => {
    if (!looks) return;
    const over = new AbortController();
    let asking = false;
    const look = async (): Promise<void> => {
      if (document.hidden || asking) return;
      asking = true;
      const watching = mine(), found = await read(pc, over.signal);
      asking = false;
      if (over.signal.aborted) return;
      for (const [key, on] of watching) {
        // A retry may have replaced this attempt while the PC was answering.
        if (installs.get(key) !== on || (on.is !== "runs" && on.is !== "unsure")) continue;
        const agent = key.slice(at("").length), row = found?.agents.find(({ id }) => id === agent);
        const installer = found?.installs?.[agent];
        if (found && row && agentRuns(row)) { keep(key, null); latest.current.there(found, agent); }
        else if (row && installer?.ended && installer.pane_id === on.pane) {
          keep(key, { ...on, is: "failed", why: (w) => row.state.installed ? w.agents.noStart : w.agents.ended });
        }
        // A closed terminal is absent from both lists. Older PCs omit installs altogether.
        else if (found?.installs && !installer && on.pane && !paneOf(latest.current.pc, on.pane)) keep(key, null);
        // while nobody looked at the page nothing was asked: the first answer after that decides
        else if (on.is === "runs" && Date.now() - on.since >= LONGEST_MS + (found ? 0 : ANSWER_MS)) keep(key, row?.state.installed ? { ...on, is: "failed", why: (w) => w.agents.noStart } : { ...on, is: "unsure", why: (w) => w.agents.tooLong });
      }
    };
    void look();
    const timer = setInterval(() => void look(), LOOK_MS), back = (): void => void look();
    document.addEventListener("visibilitychange", back);
    return () => { over.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, [pc.id, pc.address, looks]);
  const begin = async (agent: string): Promise<void> => {
    const key = at(agent), before = installs.get(key), since = Date.now();
    // the first one may have started the installer: no second one until the PC has answered
    if (before?.is === "asks") return;
    const tell = (is: Install["is"], pane: string | null, why: Install["why"] = () => t.notDone): void => keep(key, { since, is, pane, why });
    tell("asks", null);
    // it may have come since this page was told of it, by another window as well: no installer runs twice for nothing
    const found = await read(pc), row = found?.agents.find(({ id }) => id === agent), pane = before?.pane ?? null, unsure = before && before.is !== "failed" ? "unsure" : "failed";
    if (!found) return tell(unsure, pane, (w) => w.agents.catalogFailed);
    if (row && agentRuns(row)) {
      keep(key, null);
      // another PC may be looked at by now
      if (latest.current.pc.address === pc.address) latest.current.there(found, agent);
      return;
    }
    try {
      const r = await fetch(pcApi(pc, "agent-catalog/install"), { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ agent }), signal: within(ANSWER_MS) });
      if (r.ok) return tell("runs", (await r.json() as AgentTabStarted).pane_id);
      const { code, message } = await readError(r, r.status >= 500 ? t.maybeDone : t.notDone);
      if (code === "install_running") tell("unsure", pane, (w) => w.agents.elsewhere);
      // a PC on the way may have lost the answer of the one behind it
      else tell(r.status >= 500 ? "unsure" : unsure, pane, () => message);
    } catch { tell("unsure", pane, () => t.maybeDone); }
  };
  return { of: (agent) => installs.get(at(agent)), begin: (agent) => void begin(agent) };
}

type Given = { pc: PcView; w: AgentsSettingsWords };
/** One press installs `agent`, and while that runs the ring leads to its terminal. */
export function InstallButton({ pc, agent, is: on, onInstall, w }: Given & { agent: AgentCatalogRow; is: Install | undefined; onInstall: () => void }) {
  const asks = on?.is === "asks", pane = on?.is === "runs" ? on.pane : null, turns = asks || pane !== null, tried = on !== undefined || agent.state.installed === true;
  const label = (asks ? w.agents.installing : turns ? w.agents.installingOpen : tried ? w.agents.installAgain : w.agents.installOne)(agent.name);
  return <button type="button" {...use("agent_install")} className="inline-flex min-h-8.5 flex-none items-center justify-center gap-1 rounded-md border border-line bg-box px-2 text-xs font-medium text-strong shadow-control hover:bg-hover disabled:opacity-50 touch:min-h-11 touch:min-w-11" data-agent={agent.id} aria-busy={turns || undefined} aria-disabled={asks || undefined} disabled={!turns && pc.connection !== "live"} aria-label={label} title={turns ? label : undefined} onClick={() => { if (pane !== null) go(linkTo(pc, pane, "terminal")); else if (!asks) onInstall(); }}>
    {turns ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : <>{tried ? <RotateCw size={13} aria-hidden="true" /> : <Download size={13} aria-hidden="true" />}<span className="sr-only wide:not-sr-only">{tried ? w.tryAgain : w.agents.install}</span></>}
  </button>;
}
/** An agent that is not there yet. */
export const InstallTile = (given: ComponentProps<typeof InstallButton>) => <div className="flex min-h-11 items-center gap-2 rounded-md border border-hair bg-frame px-3 py-2 shadow-edge sheet:gap-1.5 sheet:px-2">
  <Mark agent={{ id: given.agent.id, name: given.agent.name }} size={20} /><span className="min-w-0 flex-1 text-sm/tight font-medium text-dim wrap-break-word" title={given.agent.name}>{given.agent.name}</span>
  <InstallButton {...given} />
</div>;

/** The terminal that the PC opened for `agent`, also for another window: the last tab that it named so (apps/host/panes/agent-catalog-install.ts). */
const terminalOf = ({ entities }: PcView, { name }: AgentCatalogRow): string | undefined => [...entities.values()].flatMap((one) => one.kind === "tab" && one.name === `Install ${name}` ? panesIn(one.shape) : []).at(-1);
/** Why they did not come, for each that somebody tried, and where to look. */
export const NotInstalled = ({ pc, agents, of, w }: Given & { agents: readonly AgentCatalogRow[]; of: (agent: string) => Install | undefined }) => agents.map((agent) => {
  const on = of(agent.id);
  if (on?.is !== "failed" && on?.is !== "unsure") return null;
  const pane = on.pane !== null && paneOf(pc, on.pane) ? on.pane : on.is === "unsure" ? terminalOf(pc, agent) : undefined;
  return <p key={agent.id} className="mt-2 text-xs text-blocked" role="alert">{(on.is === "failed" ? w.agents.notCome : w.agents.unsure)(agent.name, on.why(w))}{pane !== undefined && <>{" "}<button type="button" {...use("agent_install")} className="inline-flex min-h-6 items-center text-accent underline touch:min-h-11" onClick={() => go(linkTo(pc, pane, "terminal"))}>{w.agents.openTerminal}</button></>}</p>;
});
