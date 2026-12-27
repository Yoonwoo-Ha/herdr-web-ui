import { Dialog } from "@base-ui/react/dialog";
import { ArrowUpDown, BookOpen, Bot, Box, CalendarClock, Check, ChevronDown, Compass, Gauge, Hand, History, Lock, type LucideIcon, MessageSquare, MessagesSquare, Monitor, MousePointer2, Plus, RotateCw, ShieldOff, SignalHigh, SquareTerminal, Tags, Users, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { UPDATE_HEADER } from "../protocol/preferences.ts";
import { AGENT_PERMISSIONS, agentDisplayName, ALL_USAGE_MACHINES, CLAUDE_LAUNCH_MODES, CODEX_LAUNCH_MODES, MIN_HC_VERSION, MODEL_ALIASES, MODEL_NAME, modelCapability, PERMISSION_ON, skipPermission, SUPPORTED_AGENT_KINDS, supportedHcVersion, type AgentCatalogResponse, type AgentCatalogRow, type AgentIntegration, type AgentModelsResponse, type AgentSkillsChange, type AgentSkillsResponse, type RuntimeHealth, type RuntimeName, type StatuslineState } from "../protocol/settings-agents.ts";
import type { Limit } from "../protocol/v1.ts";
import { copy } from "./copy.ts";
import { agentRuns, InstallButton, InstallTile, NotInstalled, useInstalls } from "./install.tsx";
import { later } from "./later.ts";
import { within } from "./outbox.ts";
import { Mark, matching, settingsLink, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { pcOf } from "./pcs.ts";
import { pending, saved, set, settings } from "./settings.ts";
import { BTN, BTN_GHOST, BTN_PRIMARY, Card, Choice, Fold, Found, INPUT, pcApi, Row, says, Segmented, Sought, SwitchRow, Toggle, StillRow } from "./settings-parts.tsx";
import { GroupNames } from "./settings-groups.tsx";
import { isHeard, sharedValue } from "./settings-sync.ts";
import { terminalSettings } from "./terminal/settings.ts";
import { fetch } from "./way.ts";
import { language, t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";
import type { SettingsWords } from "./words/settings/en.ts";

export type AgentSettingsPageId = "agents" | "permissions" | "models" | "usage" | "runtime" | "experimental";
const useSignIn = later(() => import("./signin.tsx"));
const useWords = later(async () => (language === "ko" ? await import("./words/settings/agents-ko.ts") : await import("./words/settings/agents-en.ts")).agentsWords);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), rawText = (v: unknown): string => typeof v === "string" ? v : JSON.stringify(v);
const barePc = (id: string): string => id.replace(/^(?:account|shell-pc)-(?=[0-9a-f]{32}$)/, "");
/** What a PC says of the models of an agent; null where it has no list of them. */
type Probe = AgentModelsResponse | "not_installed" | "signed_out" | null;
/** A list holds for a while, and what somebody may just have mended not for long. That a PC did not answer is not kept at all. */
const REQ_MS = 15_000, AGAIN_MS = 5_000, PROBE_MS = 20_000, LIST_MS = 600_000, NONE_MS = 30_000, modelCache = new Map<string, { res: Probe; until: number }>();
const probed = (key: string): Probe | undefined => { const kept = modelCache.get(key); return kept && Date.now() < kept.until ? kept.res : undefined; };

const AgentRow = ({ id, name, label = name, ...row }: Omit<ComponentProps<typeof Row>, "label" | "icon" | "mark"> & { id: string; name: string; label?: string }) => <Row {...row} mark={<Mark agent={{ id, name }} size={16} />} label={label} />;

function Confirm({ title, body, confirmLabel, cancelLabel, onConfirm, onClose }: { title: string; body: string; confirmLabel: string; cancelLabel: string; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-20 bg-scrim" /><Dialog.Viewport className="fixed inset-0 z-20 flex items-center justify-center p-3">
        <Dialog.Popup className="flex max-h-full w-110 max-w-full min-w-0 flex-col overflow-hidden rounded-lg border border-hair-strong bg-panel text-sm text-text shadow-menu outline-none">
          <header className="flex flex-none items-center justify-between border-b border-hair py-2 pr-2 pl-4"><Dialog.Title className="font-semibold text-strong">{title}</Dialog.Title><Dialog.Close className={`${TOOL} text-dim`} disabled={busy} aria-label={cancelLabel}><X size={18} aria-hidden="true" /></Dialog.Close></header>
          <div className="p-4"><p className="text-sm text-text">{body}</p></div>
          <footer className="flex flex-none items-center justify-end gap-2 border-t border-hair p-3">
            <button type="button" className={BTN} disabled={busy} onClick={onClose}>{cancelLabel}</button>
            <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => { setBusy(true); void Promise.resolve(onConfirm()).finally(() => setBusy(false)); }}>{confirmLabel}</button>
          </footer>
        </Dialog.Popup>
      </Dialog.Viewport></Dialog.Portal>
    </Dialog.Root>
  );
}

function CopyCmd({ command, label, w }: { command: string; label: string; w: AgentsSettingsWords }) {
  const [copied, setCopied] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <span className="-ml-6 mb-1 flex min-w-0 flex-wrap items-center gap-2">
    <code className="min-w-0 font-mono text-base wrap-anywhere select-all">{command}</code>
    <button type="button" className={BTN} aria-label={label} onClick={() => void copy(command).then((ok) => { if (!ok) return; setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1600); })}>{copied ? w.copied : w.copy}</button>
  </span>;
}

function useCatalog(pc: PcView, watchOnly: boolean) {
  const [data, setData] = useState<{ addr: string; res: AgentCatalogResponse } | null>(null), [failed, setFailed] = useState(false), [checking, setChecking] = useState(false), [reads, setReads] = useState(0);
  useEffect(() => {
    if (pc.connection !== "live") return setChecking(false);
    const abort = new AbortController(); setFailed(false); setChecking(true);
    void fetch(`${pcApi(pc, "agent-catalog")}${reads > 0 && !watchOnly ? "?recheck=1" : ""}`, { signal: within(REQ_MS, abort.signal) })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); const res = await r.json() as AgentCatalogResponse; if (!abort.signal.aborted) setData({ addr: pc.address, res }); }).catch(() => { if (!abort.signal.aborted) setFailed(true); })
      .finally(() => { if (!abort.signal.aborted) setChecking(false); });
    return () => abort.abort();
  }, [pc.address, pc.connection, reads, watchOnly]);
  return { catalog: data?.addr === pc.address ? data.res : null, failed, checking, recheck: () => setReads((n) => n + 1), take: (res: AgentCatalogResponse) => { setFailed(false); setData({ addr: pc.address, res }); } };
}

const IntegrationRow = ({ integration, label, w }: { integration: AgentIntegration; label: string; w: AgentsSettingsWords }) =>
  integration.state === "current" ? <Row icon={History} label={label} state={w.agents.installed}><Check size={16} className="text-done" aria-hidden="true" /></Row>
    : <Row icon={History} label={label} help={w.agents.integrationDesc} state={<><CopyCmd command={`herdr integration install ${integration.label}`} label={w.agents.copyFor(integration.label)} w={w} />{integration.state === "outdated" ? w.agents.outdatedIntegration : w.agents.notInstalled}</>} />;

function SkillsCard({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const [status, setStatus] = useState<AgentSkillsResponse | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (own.connection !== "live") return;
    const abort = new AbortController();
    void fetch(pcApi(own, "agent-skills"), { signal: within(REQ_MS, abort.signal) }).then(async (r) => { if (r.ok && !abort.signal.aborted) setStatus(await r.json() as AgentSkillsResponse); }).catch(() => {});
    return () => abort.abort();
  }, [own.address, own.connection]);
  const act = async (action: AgentSkillsChange["action"]): Promise<void> => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(pcApi(own, "agent-skills"), { method: "POST", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ action }) });
      if (!r.ok) { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; throw new Error(e?.error?.message ?? `HTTP ${r.status}`); }
      setStatus(await r.json() as AgentSkillsResponse);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (!status && !error) return null;
  const copies = status?.skills.flatMap((s) => s.copies) ?? [], missing = copies.some((c) => c.state === "missing"), ours = copies.some((c) => c.state === "installed");
  return <Card>
    <Row icon={BookOpen} label={w.agents.skills} help={w.agents.skillsDesc} state={status?.removed && <span className="text-notice">{w.agents.skillsRemoved}</span>} wide>
      {!watchOnly && status && <span className="flex flex-wrap gap-2">
        {(missing || status.outdated || status.removed) && <button type="button" className={BTN} disabled={busy} onClick={() => void act("install")}>{status.outdated && !status.removed ? w.agents.skillsUpdate(status.app_version) : w.agents.skillsInstall}</button>}
        {ours && <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => void act("remove")}>{w.agents.skillsRemove}</button>}
      </span>}
    </Row>
    {status?.skills.map((s) => {
      const vers = [...new Set(s.copies.flatMap((c) => c.state === "installed" ? [c.version ?? "?"] : []))], cust = s.copies.filter((c) => c.state === "customized");
      return <Row key={s.name} icon={BookOpen} label={s.name} help={vers.length === 0 ? w.agents.notInstalled : w.agents.skillInstalled(vers.join(", "), status.app_version)} state={cust.length > 0 && cust.map((c) => <span key={c.path} className="block text-notice">{w.agents.skillCustomized(c.path)}</span>)} />;
    })}
    {error && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{error}</p>}
  </Card>;
}

const useSplit = matching("(min-width: 900px)"), SUMMARY = "flex min-h-11 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left", FACT = "border-t border-hair [&>[data-row]]:min-h-11 [&>[data-row]]:px-0 [&>[data-row]]:pt-1 [&>[data-row]]:pb-0";
function AgentsPage({ pcs, own, watchOnly, on, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; w: AgentsSettingsWords }) {
  const [pcAddr, setPcAddr] = useState(own.address), target = pcs.find((p) => p.address === pcAddr) ?? own, isLocal = target.address === own.address;
  const { catalog, failed, checking, recheck, take } = useCatalog(target, watchOnly), checks = useRef<HTMLButtonElement>(null);
  const installs = useInstalls(target, (found, id) => {
    const lost = document.activeElement?.getAttribute("data-agent") === id;
    take(found);
    // its button goes, and the keyboard that was on it would go with it
    if (lost) checks.current?.focus();
  });
  const [ints, setInts] = useState<{ addr: string; list: AgentIntegration[] } | null>(null), [intErr, setIntErr] = useState(false);
  const sought = useContext(Sought), split = useSplit() && sought.length === 0, [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [renew, setRenew] = useState<Limit | null>(null), signInMod = useSignIn(renew !== null);
  useEffect(() => {
    if (target.connection !== "live") return;
    const abort = new AbortController(); setIntErr(false);
    void fetch(pcApi(target, "integrations"), { signal: within(REQ_MS, abort.signal) })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); const d = await r.json() as { integrations: AgentIntegration[] }; if (!abort.signal.aborted) setInts({ addr: target.address, list: d.integrations }); }).catch(() => { if (!abort.signal.aborted) setIntErr(true); });
    return () => abort.abort();
  }, [target.address, target.connection]);
  const integrations = ints?.addr === target.address ? ints.list : [], installed = catalog?.agents.filter((a) => a.state.installed === true) ?? [], installable = catalog?.agents.filter((a) => a.state.installed === false && a.install !== null) ?? [];
  const intFor = (a: AgentCatalogRow): AgentIntegration | null => integrations.find((i) => i.target === a.id || a.detect.binaries.includes(i.command)) ?? null;
  const otherInts = integrations.filter((i) => !installed.some((a) => intFor(a)?.target === i.target) && (i.available || i.state !== "not_installed"));
  const chosen = installed.find((a) => a.id === picked) ?? installed[0], limits = [...target.entities.values()].filter((e): e is Limit => e.kind === "limit"), usageOn = pending.has("showUsage") ? settings.usage : (pcOf(own)?.usage ?? settings.usage);
  const standing = (a: AgentCatalogRow) => {
    const provider = isLocal ? a.sign_in?.provider ?? null : null, accs = provider && usageOn ? limits.filter((l) => l.agent === provider) : [], probs = accs.filter((x) => x.problem !== null && x.problem !== "resting");
    const line = !agentRuns(a) ? w.agents.noStart : a.state.auth_mode === "gemini-api-key" ? w.agents.geminiKey : !provider || !usageOn ? null : accs.length === 0 ? w.agents.notSignedIn : probs.length > 0 ? (accs.length === 1 ? w.agents.needsAttention : w.agents.someNeedAttention(accs.length, probs.length)) : accs.length > 1 ? w.agents.signedInCount(accs.length) : accs[0]?.account ? w.agents.signedInAccount(accs[0].account) : w.agents.signedIn;
    return { provider, line, bad: probs.length > 0 || !agentRuns(a), renewable: !watchOnly && isLocal ? accs.find((x) => x.problem === "signed_out" && x.renew) ?? null : null };
  };
  const face = (a: AgentCatalogRow): ReactNode => { const { line, bad } = standing(a); return <><Mark agent={{ id: a.id, name: a.name }} size={22} /><span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="flex flex-wrap items-baseline gap-2"><span className="text-sm font-medium text-strong sheet:text-base">{a.name}</span>{a.state.version && <span className="text-sm text-dim tabular-nums">{a.state.version}</span>}</span>{line && <span className={`text-xs ${bad ? "text-blocked" : "text-dim"}`}>{line}</span>}</span></>; };
  const again = (a: AgentCatalogRow): ReactNode => { const { renewable } = standing(a); return !agentRuns(a) && !watchOnly && a.install !== null ? <InstallButton pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /> : renewable && <button type="button" className={BTN} onClick={() => setRenew(renewable)}>{w.agents.signInAgain}</button>; };
  const details = (a: AgentCatalogRow): ReactNode => { const intg = intFor(a); return <div className="flex flex-col gap-3 text-sm text-dim">
    {a.state.meets_min_version === false && a.min_version && <p>{w.agents.minVersion(a.min_version.version)}</p>}
    {a.sign_in?.provider && isLocal && !usageOn && <p>{w.agents.limitsOff}</p>}
    {a.state.auth_mode !== "gemini-api-key" && standing(a).provider === null && a.sign_in && isLocal && <p>{a.sign_in.in_agent ? w.agents.inAgentSignIn(a.name, a.sign_in.in_agent) : w.agents.unreadableSignIn(a.name)}</p>}
    <div className={FACT}><Row icon={SquareTerminal} label={w.agents.executable}><code className="font-mono text-base text-text wrap-anywhere">{a.state.binary ?? "—"}</code></Row></div>
    {intg ? <div className={FACT}><IntegrationRow integration={intg} label={w.agents.sessionResume} w={w} /></div> : ints?.addr === target.address && <p>{w.agents.noResume(a.name)}</p>}
  </div>; };
  const toggle = (id: string) => setOpen((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  return <>
    {pcs.length > 1 && <div role="group" aria-label={w.agents.pcPicker} className="flex flex-wrap gap-2">
      {pcs.filter((p) => !p.twin).map((p) => <button key={p.address} type="button" aria-pressed={p.address === target.address} onClick={() => setPcAddr(p.address)} className={`inline-flex min-h-8.5 items-center gap-1.5 rounded-md border px-3 text-xs touch:min-h-11 ${p.address === target.address ? "border-accent bg-accent-soft font-medium text-strong" : "border-line-strong bg-raised text-dim hover:bg-hover"}`}><Monitor size={14} aria-hidden="true" /><span>{p.name || w.runtime.thisPc}</span>{p.connection !== "live" && <span>· {w.offline}</span>}</button>)}
    </div>}
    {target.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(target.name || w.runtime.thisPc)}</p>}
    <div className="-mb-3 flex flex-wrap items-center justify-end gap-3">
      {!watchOnly && isLocal && <a className={BTN_GHOST} {...settingsLink(on, "agents", "guide")}><Compass size={14} aria-hidden="true" />{w.agents.setupGuide}</a>}
      <button ref={checks} type="button" className={`${BTN_GHOST} min-w-30`} aria-disabled={checking || target.connection !== "live" || undefined} aria-busy={checking || undefined} onClick={() => { if (!checking && target.connection === "live") recheck(); }}><RotateCw size={14} aria-hidden="true" />{checking ? w.agents.checking : w.agents.checkAgain}</button>
    </div>
    {catalog?.path_problem && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.agents.pathProblem}<br /><code className="font-mono wrap-anywhere">{catalog.path_problem}</code></p>}
    {failed ? <Card><div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div></Card>
      : catalog === null ? <Card><p className="px-4 py-3 text-xs text-dim" role="status">{w.loading}</p></Card>
      : installed.length === 0 ? <Card><p className="px-4 py-3 text-xs text-dim">{catalog.agents.length > 0 && catalog.agents.every((a) => a.state.installed === null) ? watchOnly ? w.agents.notLooked : w.agents.installsUnknown : w.agents.noneYet}</p></Card>
      : split ? <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-4">
        <Card>{installed.map((a) => <button key={a.id} type="button" aria-pressed={a === chosen} onClick={() => setPicked(a.id)} className={`${SUMMARY} w-full first:rounded-t-lg last:rounded-b-lg ${a === chosen ? "bg-hover" : ""}`}>{face(a)}</button>)}</Card>
        <Card><div key={chosen!.id} role="group" aria-label={chosen!.name}><div className="flex items-center gap-2 pr-4"><span className={SUMMARY}>{face(chosen!)}</span>{again(chosen!)}</div><div className="border-t border-hair px-4 pt-2 pb-4">{details(chosen!)}</div></div></Card>
      </div>
      : <Card>{installed.map((a) => {
        // what was looked for may stand in the part that is folded away
        const seen = [a.name, a.state.version, standing(a).line], isOpen = open.has(a.id) || !says(sought, seen);
        return <Found key={a.id} text={[...seen, w.agents.executable, a.state.binary, intFor(a) ? w.agents.sessionResume : ints?.addr === target.address && w.agents.noResume(a.name)]}>
          <div className="flex min-w-0 items-center [&>*+*]:mr-4"><button type="button" aria-expanded={isOpen} onClick={() => toggle(a.id)} className={SUMMARY}>{face(a)}<ChevronDown size={16} className={`flex-none text-dim transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden="true" /></button>{again(a)}</div>
          {isOpen && <div className="pr-4 pb-4 pl-12.5 sheet:pl-4"><Sought.Provider value={[]}>{details(a)}</Sought.Provider></div>}
        </Found>;
      })}</Card>}
    {intErr && <p className="px-4 text-xs text-blocked" role="alert">{w.agents.integrationsFailed}</p>}
    {otherInts.length > 0 && <Fold title={w.agents.otherIntegrations(otherInts.length)}><Card>{otherInts.map((i) => <IntegrationRow key={i.target} integration={i} label={i.label} w={w} />)}</Card></Fold>}
    {isLocal ? <SkillsCard own={own} watchOnly={watchOnly} w={w} /> : <p className="px-4 text-xs text-dim">{w.agents.skillsLocalOnly(own.name || w.runtime.thisPc)}</p>}
    {!watchOnly && installable.length > 0 && <Fold title={w.agents.installAnother(installable.length)}>
      <div className="grid grid-cols-2 gap-2">{installable.map((a) => <Found key={a.id} text={[a.name, w.agents.install]}><InstallTile pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /></Found>)}</div>
    </Fold>}
    {!watchOnly && catalog && <NotInstalled pc={target} agents={catalog.agents} of={installs.of} w={w} />}
    {renew?.renew && signInMod && <signInMod.SignIn agent={renew.agent} account={renew.renew} done={() => void fetch(`${own.address}/v1/limits`, { cache: "no-store" })} close={() => setRenew(null)} />}
  </>;
}

function PermissionsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), [confirming, setConfirming] = useState(false);
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const rawClaude = sharedValue("claudeLaunchMode"), claudeVal = typeof rawClaude === "string" && rawClaude !== "" ? rawClaude : "default";
  const rawCodex = sharedValue("codexLaunchMode"), codexVal = typeof rawCodex === "string" && rawCodex !== "" ? rawCodex : "default";
  const rawPi = sharedValue("piApprovals"), piUnknown = rawPi !== undefined && typeof rawPi !== "boolean";
  const rawMap = sharedValue("agentPermissions"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const setMapEntry = (id: string, val: string): void => { const next = { ...savedMap }; if (val === "") delete next[id]; else next[id] = val; set("agentPermissions", next, own); };
  const skipAll = (): void => {
    set("claudeLaunchMode", "bypassPermissions", own); set("codexLaunchMode", "fullAccess", own); set("piApprovals", false, own);
    const next = { ...savedMap };
    for (const [id, perm] of Object.entries(AGENT_PERMISSIONS)) if (SUPPORTED_AGENT_KINDS.has(id)) next[id] = skipPermission(perm);
    set("agentPermissions", next, own);
  };
  const withUnknown = (opts: readonly { value: string; label: string }[], cur: string) => cur !== "" && !opts.some((o) => o.value === cur) ? [{ value: cur, label: cur }, ...opts] : opts;
  const knownIds = [...new Set([...(catalog?.agents.map((a) => a.id) ?? []), ...Object.keys(AGENT_PERMISSIONS)].filter((id) => SUPPORTED_AGENT_KINDS.has(id) && Object.hasOwn(AGENT_PERMISSIONS, id)))];
  const extraIds = Object.keys(savedMap).filter((id) => id !== "claude" && id !== "codex" && id !== "pi" && !knownIds.includes(id));
  // before the PC said what it has, there is only what this device kept, which may be otherwise
  if (own.connection === "live" && !isHeard("claudeLaunchMode")) return <p className="px-4 py-3 text-xs text-dim" role="status">{w.loading}</p>;
  const row = { help: w.scopeNewSessions(pcName) }, undo = (isOther: boolean, back: () => void) => isOther && !disabled && back;
  const pick = (label: string, value: string, options: readonly { value: string; label: string }[], onChange: (value: string) => void) => <span className="inline-flex w-44 max-w-full sheet:w-full"><Choice label={label} value={value} disabled={disabled} stretch options={options} onChange={onChange} /></span>;
  return <>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    {!watchOnly && <div className="flex justify-end"><button type="button" className={BTN_GHOST} disabled={disabled} onClick={() => setConfirming(true)}><ShieldOff size={14} aria-hidden="true" />{w.permissions.skipAll}…</button></div>}
    <Card>
      <AgentRow {...row} id="claude" name="Claude Code" wide undo={undo(claudeVal !== "default", () => set("claudeLaunchMode", "default", own))}>{pick("Claude Code", claudeVal, withUnknown(CLAUDE_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.claude[m] ?? m })), claudeVal), (v) => set("claudeLaunchMode", v, own))}</AgentRow>
      <AgentRow {...row} id="codex" name="Codex" wide undo={undo(codexVal !== "default", () => set("codexLaunchMode", "default", own))}>{pick("Codex", codexVal, withUnknown(CODEX_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.codex[m] ?? m })), codexVal), (v) => set("codexLaunchMode", v, own))}</AgentRow>
      <AgentRow id="pi" name="pi" label={`pi · ${w.permissions.runWithoutAsking}`} help={w.permissions.piDesc(pcName)} wide={piUnknown} undo={undo(rawPi === false, () => set("piApprovals", true, own))}>
        {piUnknown ? pick(`pi · ${w.permissions.runWithoutAsking}`, rawText(rawPi), [{ value: rawText(rawPi), label: rawText(rawPi) }, { value: "true", label: w.permissions.agentDefault }, { value: "false", label: w.permissions.runWithoutAsking }], (v) => set("piApprovals", v === "true", own))
          : <Toggle label={`pi · ${w.permissions.runWithoutAsking}`} checked={rawPi === false} disabled={disabled} onChange={(skip) => set("piApprovals", !skip, own)} />}
      </AgentRow>
      {knownIds.map((id) => {
        const perm = AGENT_PERMISSIONS[id]!, name = catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id), raw = savedMap[id], val = raw === undefined ? "" : rawText(raw);
        const back = undo(val !== "", () => setMapEntry(id, ""));
        if (perm.kind === "switch") {
          const unknownVal = val !== "" && val !== PERMISSION_ON, label = `${name} · ${w.permissions.runWithoutAsking}`;
          return <AgentRow {...row} key={id} id={id} name={name} label={label} wide={unknownVal} undo={back}>
            {unknownVal ? pick(label, val, [{ value: val, label: val }, { value: "", label: w.permissions.agentDefault }, { value: PERMISSION_ON, label: w.permissions.runWithoutAsking }], (v) => setMapEntry(id, v))
              : <Toggle label={label} checked={val === PERMISSION_ON} disabled={disabled} onChange={(on) => setMapEntry(id, on ? PERMISSION_ON : "")} />}
          </AgentRow>;
        }
        return <AgentRow {...row} key={id} id={id} name={name} wide undo={back}>{pick(name, val, withUnknown([{ value: "", label: w.permissions.agentDefault }, ...perm.modes.map((m) => ({ value: m, label: m }))], val), (v) => setMapEntry(id, v))}</AgentRow>;
      })}
      {extraIds.map((id) => {
        const val = rawText(savedMap[id]), name = agentDisplayName(id);
        return <AgentRow {...row} key={id} id={id} name={name} wide undo={undo(true, () => setMapEntry(id, ""))}>{pick(name, val, [{ value: val, label: val }, { value: "", label: w.permissions.agentDefault }], (v) => setMapEntry(id, v))}</AgentRow>;
      })}
      {failed && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>}
    </Card>
    {pcOf(own)?.browses && <Card title={w.permissions.pages}><SwitchRow icon={Hand} label={w.permissions.pressLast} note={w.permissions.pressLastNote} help={w.permissions.pressLastDesc} usual checked={sharedValue("pressLastMyself") !== false} disabled={disabled} onChange={(v) => set("pressLastMyself", v, own)} /></Card>}
    {confirming && <Confirm title={w.permissions.skipAll} body={w.permissions.skipAllBody} confirmLabel={w.apply} cancelLabel={w.cancel} onConfirm={() => { skipAll(); setConfirming(false); }} onClose={() => setConfirming(false)} />}
  </>;
}

/** Model and effort under their headings, one below the other in every row. */
const MODEL_COLUMNS = "grid w-96 max-w-full min-w-0 grid-cols-[minmax(0,1fr)_9rem] items-center gap-2 max-[954px]:w-full max-[954px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] max-[954px]:[&:not(:has(>:nth-child(3)))>*]:col-span-2", MODEL_NAME_OF = "-mb-1 hidden text-xs text-dim max-[954px]:block";
function ModelRow({ agent, name, own, watchOnly, disabled, rawModel, rawEffort, onSave, onReset, w }: { agent: string; name: string; own: PcView; watchOnly: boolean; disabled: boolean; rawModel: string; rawEffort: string; onSave: (patch: { model?: string; effort?: string }) => void; onReset: () => void; w: AgentsSettingsWords }) {
  const cap = modelCapability(agent), cacheKey = `${own.address}|${agent}`;
  const [probe, setProbe] = useState<Probe | undefined>(() => probed(cacheKey));
  /** What stands in the field and is not saved, what stood there at first, and whether somebody has typed since; null while nobody is there. What another device saves meanwhile does not take its place. */
  const [writes, setWrites] = useState<{ text: string; from: string; typed: boolean } | null>(null), draft = writes?.text ?? null;
  useEffect(() => {
    if (watchOnly || own.connection !== "live" || !cap.model) return;
    const known = probed(cacheKey);
    if (known !== undefined) return setProbe(known);
    const abort = new AbortController();
    void fetch(`${pcApi(own, "agents/models")}?agent=${encodeURIComponent(agent)}`, { signal: within(PROBE_MS, abort.signal) }).then(async (r) => {
      if (r.ok) return await r.json() as AgentModelsResponse;
      const code = ((await r.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      return code === "agent_not_installed" ? "not_installed" as const : code === "agent_signed_out" ? "signed_out" as const : code === "no_model_list" ? null : undefined;
    }).catch(() => undefined).then((res) => {
      if (abort.signal.aborted) return;
      if (res !== undefined) modelCache.set(cacheKey, { res, until: Date.now() + (typeof res === "object" && res !== null ? LIST_MS : NONE_MS) });
      setProbe(res ?? null);
    });
    return () => abort.abort();
  }, [agent, cacheKey, cap.model, own.connection, watchOnly]);
  const listed = probe && typeof probe === "object" ? probe.models : [], aliases = (MODEL_ALIASES[agent] ?? []).filter((a) => !listed.some((m) => m.id === a)).map((a) => ({ id: a, label: a }));
  const modelChoices: readonly { id: string; label: string; efforts?: readonly { id: string; label: string }[] }[] = [...listed, ...aliases], selected = modelChoices.find((m) => m.id === rawModel);
  const rawLevels: readonly { id: string; label: string }[] = selected?.efforts?.length ? selected.efforts : probe && typeof probe === "object" && probe.efforts.length ? probe.efforts : cap.efforts.map((id) => ({ id, label: id }));
  const hasEffort = cap.efforts.length > 0 || rawEffort !== "", invalid = draft !== null && draft.trim() !== "" && !MODEL_NAME.test(draft.trim());
  const effortOpts = [{ value: "", label: w.default }, ...(rawEffort !== "" && !rawLevels.some((e) => e.id === rawEffort) ? [{ value: rawEffort, label: rawLevels.length > 0 ? `${rawEffort} · ${w.models.unavailable}` : rawEffort }] : []), ...rawLevels.map((e) => ({ value: e.id, label: e.label || e.id }))];
  const modelOpts = [{ value: "", label: w.default }, ...(rawModel !== "" && !modelChoices.some((m) => m.id === rawModel) ? [{ value: rawModel, label: rawModel }] : []), ...modelChoices.map((m) => ({ value: m.id, label: m.label || m.id })), { value: "__custom__", label: w.custom }];
  /** `meant`: Enter says that it is to be this one, also where it is the first one again. Who only leaves the field has changed nothing then. */
  const commit = (meant: boolean): void => { const clean = draft?.trim(); if (!writes || clean === undefined || (clean !== "" && !MODEL_NAME.test(clean))) return; setWrites(null); if (writes.typed && (meant || clean !== writes.from) && clean !== rawModel) onSave({ model: clean }); };
  const note = invalid ? <span className="text-blocked" role="alert">{w.models.invalidModel}</span> : probe === "not_installed" ? w.models.notInstalled : probe === "signed_out" ? w.models.signedOut(name) : selected && selected.label && selected.label.toLowerCase() !== rawModel.toLowerCase() ? <span className="font-mono">{rawModel}</span> : undefined;
  return <AgentRow id={agent} name={name} help={w.scopeNewSessions(own.name || w.runtime.thisPc)} state={note && <span className="text-dim">{note}</span>} wide undo={(rawModel !== "" || rawEffort !== "") && !disabled && (() => { setWrites(null); onReset(); })}>
    <div className={MODEL_COLUMNS}>
      <span className={MODEL_NAME_OF} aria-hidden="true">{w.models.model}</span>{hasEffort && <span className={MODEL_NAME_OF} aria-hidden="true">{w.models.effort}</span>}
      {modelChoices.length > 0 && draft === null
        ? <Choice label={`${name} · ${w.models.model}`} value={rawModel} disabled={disabled} stretch icon={Box} options={modelOpts} onChange={(v) => {
          if (v === "__custom__") { setWrites({ text: rawModel, from: rawModel, typed: false }); return; }
          const nextM = listed.find((m) => m.id === v), dropEffort = rawEffort !== "" && cap.efforts.includes(rawEffort) && nextM?.efforts && !nextM.efforts.some((e) => e.id === rawEffort);
          onSave(dropEffort ? { model: v, effort: "" } : { model: v });
        }} />
        : <input className={`${INPUT} w-full`} value={draft ?? rawModel} placeholder={w.default} aria-label={`${name} · ${w.models.model}`} aria-invalid={invalid || undefined} disabled={disabled} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setWrites({ text: e.target.value, from: writes?.from ?? rawModel, typed: true })} onBlur={() => commit(false)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(true); } if (e.key === "Escape") setWrites(null); }} />}
      {hasEffort && <Choice label={`${name} · ${w.models.effort}`} value={rawEffort} disabled={disabled} stretch icon={SignalHigh} options={effortOpts} onChange={(v) => onSave({ effort: v })} />}
    </div>
  </AgentRow>;
}

function ModelsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const rawMap = sharedValue("agentModels"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const known = [...new Set(["claude", "codex", ...(catalog?.agents.map((a) => a.id) ?? []).filter((id) => SUPPORTED_AGENT_KINDS.has(id)), ...Object.keys(savedMap)])].filter((id) => id === "claude" || id === "codex" || modelCapability(id).model || Object.hasOwn(savedMap, id));
  const readPair = (id: string) => {
    if (id === "claude" || id === "codex") { const m = sharedValue(`${id}LaunchModel`), e = sharedValue(`${id}LaunchEffort`); return { model: typeof m === "string" ? m : "", effort: typeof e === "string" ? e : "" }; }
    const entry = savedMap[id]; return isRecord(entry) ? { model: typeof entry["model"] === "string" ? entry["model"] : "", effort: typeof entry["effort"] === "string" ? entry["effort"] : "" } : { model: "", effort: "" };
  };
  const savePair = (id: string, patch: { model?: string; effort?: string }): void => {
    if (id === "claude" || id === "codex") { if (patch.model !== undefined) set(`${id}LaunchModel`, patch.model, own); if (patch.effort !== undefined) set(`${id}LaunchEffort`, patch.effort, own); return; }
    // whatever else stands there is a newer Ovis's
    const next = { ...isRecord(savedMap[id]) ? savedMap[id] : {}, ...readPair(id), ...patch }, copyMap = { ...savedMap };
    if (Object.values(next).some((value) => value !== "")) copyMap[id] = next; else delete copyMap[id];
    set("agentModels", copyMap, own);
  };
  return <>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <div className="max-[954px]:[&_[data-row]]:flex-col max-[954px]:[&_[data-row]]:flex-nowrap max-[954px]:[&_[data-row]]:items-stretch"><Card>
      <div className="flex items-center justify-between gap-4 px-4 py-2 text-xs font-semibold text-dim max-[954px]:hidden" aria-hidden="true"><span>{w.models.agent}</span><span className={MODEL_COLUMNS}><span>{w.models.model}</span><span>{w.models.effort}</span></span></div>
      {known.map((id) => { const p = readPair(id); return <ModelRow key={id} agent={id} name={catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id)} own={own} watchOnly={watchOnly} disabled={disabled} rawModel={p.model} rawEffort={p.effort} onSave={(patch) => savePair(id, patch)} onReset={() => savePair(id, { model: "", effort: "" })} w={w} />; })}
      {failed && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>}
    </Card></div>
  </>;
}

function UsagePage({ pcs, own, watchOnly, on, said, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live", scope = w.scopeAllDevices(pcName);
  const usageOn = pending.has("showUsage") ? settings.usage : (sharedValue("showUsage") ?? pcOf(own)?.usage ?? settings.usage) === true;
  const count = sharedValue("usageCount") === "used" ? "used" : "left", glance = sharedValue("usageGlance") === "week" ? "week" : "session";
  const rawSort = sharedValue("usageSort"), sort = rawSort === "remaining" || rawSort === "used" ? rawSort : "manual";
  const rawSource = sharedValue("usageSource"), source = typeof rawSource === "string" ? (rawSource === "local" ? "" : rawSource) : ALL_USAGE_MACHINES;
  const remotes = pcs.filter((p) => p.id !== null && !p.twin), [statusline, setStatusline] = useState<StatuslineState | null>(null), [slBusy, setSlBusy] = useState(false), [slErr, setSlErr] = useState<string | null>(null);
  useEffect(() => {
    if (!usageOn || own.connection !== "live") return;
    const abort = new AbortController();
    void fetch(pcApi(own, "usage/statusline"), { signal: within(REQ_MS, abort.signal) }).then(async (r) => { if (r.ok && !abort.signal.aborted) setStatusline(await r.json() as StatuslineState); }).catch(() => {});
    return () => abort.abort();
  }, [own.address, own.connection, usageOn]);
  const toggleSl = async (enabled: boolean): Promise<void> => {
    setSlBusy(true); setSlErr(null);
    try {
      const r = await fetch(pcApi(own, "usage/statusline"), { method: "POST", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ enabled }) });
      if (!r.ok) { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; throw new Error(e?.error?.message ?? `HTTP ${r.status}`); }
      setStatusline(await r.json() as StatuslineState);
    } catch (e) { setSlErr(e instanceof Error ? e.message : String(e)); } finally { setSlBusy(false); }
  };
  const matched = remotes.find((p) => barePc(p.id!) === barePc(source) || (p.server && barePc(p.server) === barePc(source)));
  const selectedSource = source === ALL_USAGE_MACHINES ? (remotes.length > 0 ? ALL_USAGE_MACHINES : "") : source === "" ? "" : matched?.id ?? source;
  const unknownSource = selectedSource !== "" && selectedSource !== ALL_USAGE_MACHINES && !remotes.some((p) => p.id === selectedSource);
  const sourceOpts = [...(remotes.length > 0 ? [{ value: ALL_USAGE_MACHINES, label: w.usage.allPcs }] : []), { value: "", label: `${w.usage.thisPc} (${pcName})` }, ...remotes.map((p) => ({ value: p.id!, label: p.connection === "live" ? (p.name || p.id!) : `${p.name || p.id!} · ${w.offline}` })), ...(unknownSource ? [{ value: selectedSource, label: `${selectedSource} · ${w.offline}` }] : [])];
  return <>
    <Card>
      <Row icon={Gauge} label={w.usage.planLimits} help={<>{w.usage.planLimitsDesc} {scope} {usageOn && said.reloadUsage}</>} wide><Segmented label={w.usage.planLimits} value={usageOn ? count : "off"} disabled={disabled} onChange={(v) => { if (v === "off") set("showUsage", false, own); else { if (!usageOn) set("showUsage", true, own); set("usageCount", v, own); } }} options={[{ value: "off", label: w.off }, { value: "used", label: w.usage.used }, { value: "left", label: w.usage.remaining }]} /></Row>
      {usageOn && <>
        {(remotes.length > 0 || unknownSource) && <Row icon={Monitor} label={w.usage.readFrom} help={<>{w.usage.readFromDesc} {scope}</>} wide><Choice label={w.usage.readFrom} value={selectedSource} disabled={disabled} options={sourceOpts} onChange={(v) => set("usageSource", v, own)} /></Row>}
        <Row icon={CalendarClock} label={w.usage.limitShown} help={<>{w.usage.limitShownDesc} {scope}</>} wide undo={glance === "week" && !disabled && (() => set("usageGlance", "session", own))}><Segmented label={w.usage.limitShown} value={glance} disabled={disabled} onChange={(v) => set("usageGlance", v, own)} options={[{ value: "week", label: w.usage.weekly }, { value: "session", label: w.usage.session }]} /></Row>
        <Row icon={ArrowUpDown} label={w.usage.sortAccounts} help={<>{w.usage.sortAccountsDesc} {scope}</>} wide undo={sort !== "manual" && !disabled && (() => set("usageSort", "manual", own))}><Segmented label={w.usage.sortAccounts} value={sort} disabled={disabled} onChange={(v) => set("usageSort", v, own)} options={[{ value: "manual", label: w.usage.savedOrder }, { value: "remaining", label: w.usage.mostLeft }, { value: "used", label: w.usage.mostUsed }]} /></Row>
        {statusline?.supported && <SwitchRow icon={SquareTerminal} label={w.usage.statusline} help={w.usage.statuslineDesc} checked={statusline.installed} disabled={disabled || slBusy} onChange={(v) => void toggleSl(v)} />}
        {slErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{slErr}</p>}
      </>}
    </Card>
    {usageOn && <p className="px-4 text-xs text-dim">{w.usage.metersNote}</p>}
    <Card><Row icon={Users} label={w.usage.otherAccounts} help={w.usage.otherAccountsDesc}><a className={BTN_GHOST} {...settingsLink(on, "usage", "other-accounts")}><Plus size={16} aria-hidden="true" />{said.old.addAccount}</a></Row></Card>
  </>;
}

function RuntimePage({ pcs, own, watchOnly, on, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; w: AgentsSettingsWords }) {
  const pc = pcOf(own), pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const [health, setHealth] = useState<RuntimeHealth | null>(null), [confirming, setConfirming] = useState<RuntimeName | null>(null), [restarting, setRestarting] = useState<RuntimeName | null>(null), [switchErr, setSwitchErr] = useState<string | null>(null);
  useEffect(() => {
    if (own.connection !== "live") return;
    const abort = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const r = await fetch(pcApi(own, "health"), { signal: within(REQ_MS, abort.signal) }), said = r.ok ? await r.json() as RuntimeHealth : null;
        if (abort.signal.aborted) return;
        // it is read again only once the PC was away: it is back, on that runtime or on the one it fell back to
        if (said) { setHealth(said); return setRestarting(null); }
      } catch { /* once more, as below */ }
      if (!abort.signal.aborted) again = setTimeout(() => void read(), AGAIN_MS);
    };
    void read();
    return () => { abort.abort(); clearTimeout(again); };
  }, [own.address, own.connection]);
  const facts = health?.herdr_runtime ?? null, core = health?.herdr_core ?? null, served: RuntimeName = facts?.serving ?? (health?.runtime ?? (pc?.runtime === "herdr-core" ? "herdr-core" : "herdr"));
  const onCore = served === "herdr-core", target = !watchOnly ? facts?.switch_to ?? null : null, coreVer = core?.version ?? (onCore ? health?.herdr?.version ?? pc?.version ?? null : null), tuiVer = !onCore ? health?.herdr?.version ?? pc?.version ?? null : null;
  const hint = !onCore && coreVer !== null && !supportedHcVersion(coreVer) ? w.runtime.outdatedCore(MIN_HC_VERSION) : facts?.fallback === "no_herdr_core" ? w.runtime.fallbackNoCore : facts?.fallback === "herdr_core_failed" ? w.runtime.fallbackFailed : facts?.locked === "env" ? w.runtime.lockedEnv : null;
  // herdr-core's row offers to take the open terminals along, before the plain switch
  const [move, setMove] = useState<{ available: boolean; install?: { version: string } } | null>(null), asksMove = !onCore && !watchOnly && health !== null, moves = asksMove && move !== null && (move.available || move.install !== undefined);
  useEffect(() => {
    if (!asksMove || own.connection !== "live") return;
    const abort = new AbortController();
    void fetch(pcApi(own, "runtime/move"), { cache: "no-store", signal: within(REQ_MS, abort.signal) }).then(async (r) => { if (r.ok && !abort.signal.aborted) setMove(await r.json() as typeof move); }).catch(() => {});
    return () => abort.abort();
  }, [own.address, own.connection, asksMove]);
  const doSwitch = async (to: RuntimeName): Promise<void> => {
    setSwitchErr(null);
    try {
      const r = await fetch(pcApi(own, "runtime"), { method: "POST", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, signal: within(REQ_MS), body: JSON.stringify({ runtime: to }) });
      if (r.ok) setRestarting(to); else { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; setSwitchErr(e?.error?.message ?? `HTTP ${r.status}`); }
    } catch { setSwitchErr(t.maybeDone); }
    setConfirming(null);
  };
  const others = pcs.filter((p) => p.address !== own.address && !p.twin);
  return <>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <Card title={pcs.length > 1 ? `${w.runtime.thisPc} · ${pcName}` : w.runtime.thisPc}>
      {restarting ? <p className="px-4 py-3 text-xs text-dim" role="status">{restarting === "herdr-core" ? w.runtime.restartingCore : w.runtime.restartingTui}</p> : <>
        {(["herdr-core", "herdr"] as const).map((rt) => {
          const parts = [rt === facts?.default_runtime ? w.default : null, rt === served ? w.runtime.inUse : null, rt === "herdr-core" ? coreVer : tuiVer].filter(Boolean).join(" · ");
          const tuiOff = rt === "herdr" && !onCore && facts?.tui.running === false;
          return <Row key={rt} icon={rt === "herdr-core" ? Box : SquareTerminal} label={rt === "herdr" ? "herdr TUI" : rt} help={rt === "herdr-core" ? w.runtime.coreDesc : w.runtime.tuiDesc} state={tuiOff ? <span className="text-dim">{w.runtime.tuiNotRunning}</span> : moves && rt === "herdr-core" && move.install && !move.available && <span className="text-dim">{w.runtime.installAndMoveDesc(move.install.version)}</span>}>
            {parts && <span className="text-sm text-strong tabular-nums">{parts}</span>}{moves && rt === "herdr-core" ? <a className={BTN} {...settingsLink(on, "runtime", "runtime")}>{move.available ? w.runtime.move : w.runtime.installAndMove}</a> : rt === target && <button type="button" className={BTN} disabled={disabled} onClick={() => setConfirming(rt)}>{w.runtime.useThis}</button>}
          </Row>;
        })}
        {onCore && health?.herdr?.restore_screen && <SwitchRow icon={History} label={w.runtime.keepLastScreen} help={w.runtime.keepLastScreenDesc} usual={false} checked={sharedValue("restoreLostScreen") === true} disabled={disabled} onChange={(v) => set("restoreLostScreen", v, own)} />}
        {onCore && core?.login_env_missing && <p className="px-4 py-2.5 text-xs text-dim">{w.runtime.loginEnvMissing}</p>}
        {hint && <p className="px-4 py-2.5 text-xs text-dim">{hint}</p>}
        {switchErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{switchErr}</p>}
      </>}
    </Card>
    {others.length > 0 && <Card title={w.runtime.otherPcs}>{others.map((p) => { const info = pcOf(p); return <Row key={p.address} icon={Monitor} label={p.name || p.address}><span className="text-sm text-dim tabular-nums">{p.connection !== "live" ? w.offline : [info?.runtime, info?.version].filter(Boolean).join(" ") || "—"}</span></Row>; })}</Card>}
    {confirming && <Confirm title={confirming === "herdr-core" ? w.runtime.switchToCoreTitle : w.runtime.switchToTuiTitle} body={`${confirming === "herdr-core" ? w.runtime.switchToCoreBody : w.runtime.switchToTuiBody}${confirming === "herdr" && facts?.tui.running === false ? ` ${w.runtime.switchTuiOff}` : ""}`} confirmLabel={w.runtime.switchAndRestart} cancelLabel={w.cancel} onConfirm={() => doSwitch(confirming)} onClose={() => setConfirming(null)} />}
  </>;
}

/** The Collie's face, in its own colours in every theme, as an agent's logo is. */
const Collie = () => <svg className="size-4" viewBox="0 0 64 64">
  <path fill="#FBE8CB" d="M32 62.500c-3.600 0-6.600-1.400-8.400-3.800-4.200 1.300-8.700-.2-11-3.700-4.400-.4-7.900-3.700-8.300-8-.2-2.600.7-5 2.400-6.700-1.700-4.300-.3-9.200 3.500-11.800 1-5 4-8 8-9h27.600c4 1 7 4 8 9 3.800 2.600 5.200 7.500 3.500 11.800 1.700 1.700 2.600 4.100 2.400 6.700-.4 4.300-3.900 7.600-8.300 8-2.300 3.500-6.800 5-11 3.700-1.800 2.400-4.800 3.800-8.400 3.800Z"/>
  <path fill="#A9622F" d="M15 24C12.500 17.500 12.300 10.500 14.600 5.200c.7-1.500 2.400-2 3.700-1C22.300 7.300 26 11.500 28 16.500Z"/>
  <path fill="#A9622F" d="M49 24c2.500-6.500 2.700-13.500.4-18.800-.7-1.500-2.400-2-3.700-1C41.700 7.300 38 11.500 36 16.500Z"/>
  <path fill="#7A4320" d="M14.600 5.200c.7-1.500 2.400-2 3.700-1 2.300 1.800 4.500 4 6.200 6.400-1.500 3.400-4.400 6.600-7.600 7.900-1 .4-2-.2-2.200-1.300-.8-4.200-1.100-8.700-.1-12Z"/>
  <path fill="#7A4320" d="M49.400 5.200c-.7-1.500-2.400-2-3.700-1-2.300 1.800-4.500 4-6.200 6.400 1.500 3.400 4.400 6.600 7.600 7.900 1 .4 2-.2 2.200-1.300.8-4.200 1.100-8.700.1-12Z"/>
  <path fill="#D5843F" d="M32 12c9.500 0 17.300 5.500 17.300 14.500 0 6-3.300 9.800-6.800 13-2 5-2.500 9.500-4.300 13-1.300 2.600-3.500 4-6.200 4s-4.900-1.400-6.200-4c-1.800-3.500-2.300-8-4.300-13-3.500-3.200-6.800-7-6.800-13C14.700 17.500 22.500 12 32 12Z"/>
  <path fill="#FFF9EF" d="M32 12c.9 0 1.800.1 2.600.2-.7 6.300-.5 12.300.7 17.300 1.100 4.400 5 7 5 12.500 0 3.800-1.100 7.700-2.400 10.500-1.200 2.600-3.300 4-5.900 4s-4.700-1.400-5.900-4c-1.300-2.800-2.400-6.700-2.400-10.500 0-5.500 3.900-8.100 5-12.500 1.200-5 1.400-11 .7-17.300.8-.1 1.700-.2 2.600-.2Z"/>
  <ellipse cx="22.800" cy="27.800" rx="2.500" ry="3" fill="#2E3A59"/><ellipse cx="41.200" cy="27.800" rx="2.500" ry="3" fill="#2E3A59"/>
  <circle cx="23.700" cy="26.700" r=".9" fill="#fff"/><circle cx="42.100" cy="26.700" r=".9" fill="#fff"/>
  <path fill="#2E3A59" d="M32 41c2.800 0 4.700 1.100 4.700 2.900 0 2-2.600 4-4.700 4s-4.700-2-4.700-4c0-1.800 1.900-2.900 4.700-2.900Z"/>
  <path fill="none" stroke="#2E3A59" strokeWidth="1.600" strokeLinecap="round" strokeLinejoin="round" d="M32 47.500v2.300m0 0c-1.100 1.700-3.500 1.700-4.600.2m4.600-.2c1.100 1.700 3.500 1.700 4.600.2"/>
</svg>;
function ExperimentalPage({ own, watchOnly, said, w }: { own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live", e = w.experimental;
  const shared = (icon: LucideIcon, label: string, desc: string, key: string) => <SwitchRow icon={icon} label={label} help={<>{desc} {w.scopeAllDevices(pcName)}</>} usual={false} checked={sharedValue(key) === true} disabled={disabled} onChange={(v) => set(key, v, own)} />;
  return <>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <Card>
      {shared(Tags, said.rows.namedGroups.label, said.rows.namedGroups.help, "agentNamedGroups")}
      {sharedValue("agentNamedGroups") === true && <Found text={[said.rows.namedGroups.label, said.rows.namedGroups.help]}><GroupNames own={own} disabled={disabled} w={e} /></Found>}
      {shared(Lock, e.agentLocks, e.agentLocksDesc, "agentLocks")}
      <StillRow of="collie" mark={<Collie />} value={saved("ovis:collie") === true} />
      <SwitchRow icon={MousePointer2} label={said.terminal.codexDrag} help={said.help.codexDrag} usual={false} checked={terminalSettings.codexDrag} onChange={(v) => set("codexDrag", v, own)} />
    </Card>
    <Card title={said.groups.agents}>
      <StillRow of="sideTalks" icon={MessagesSquare} value={saved("ovis:composer-btw") === true} />
      {shared(Bot, e.opencodeParentEnds, e.opencodeParentEndsDesc, "opencodeParentEnds")}
      {shared(MessageSquare, e.ompHeldFiles, e.ompHeldFilesDesc, "ompHeldFiles")}
    </Card>
  </>;
}

export function AgentSettingsPages({ page, pcs, own, watchOnly, on, said }: { page: AgentSettingsPageId; pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; said: SettingsWords }) {
  const w = useWords();
  if (!w) return <p className="px-4 py-3 text-xs text-dim" role="status">…</p>;
  if (page === "agents") return <AgentsPage pcs={pcs} own={own} watchOnly={watchOnly} on={on} w={w} />;
  if (page === "permissions") return <PermissionsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "models") return <ModelsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "usage") return <UsagePage pcs={pcs} own={own} watchOnly={watchOnly} on={on} said={said} w={w} />;
  if (page === "runtime") return <RuntimePage pcs={pcs} own={own} watchOnly={watchOnly} on={on} w={w} />;
  return <ExperimentalPage own={own} watchOnly={watchOnly} said={said} w={w} />;
}

