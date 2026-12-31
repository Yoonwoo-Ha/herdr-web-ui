import { ArrowUpDown, BookOpen, Bot, Box, CalendarClock, Check, ChevronDown, Gauge, Hand, History, Lock, type LucideIcon, MessageSquare, MessagesSquare, Monitor, MousePointer2, RotateCw, ShieldOff, SignalHigh, SquareTerminal, Tags, TimerReset } from "lucide-react";
import { type ComponentProps, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import type { MovePlanResponse } from "../../../packages/wire/runtime-move.ts";
import { AGENT_PERMISSIONS, agentDisplayName, ALL_USAGE_MACHINES, CLAUDE_LAUNCH_MODES, CODEX_LAUNCH_MODES, MIN_HC_VERSION, MODEL_ALIASES, MODEL_NAME, modelCapability, PERMISSION_ON, skipPermission, SUPPORTED_AGENT_KINDS, supportedHcVersion, type AgentCatalogResponse, type AgentCatalogRow, type AgentIntegration, type AgentModelsResponse, type AgentSkillsChange, type AgentSkillsResponse, type RuntimeHealth, type RuntimeName, type StatuslineState } from "../../../packages/wire/settings-agents.ts";
import type { Limit } from "../../../packages/wire/v1.ts";
import { Awaited } from "./awaited.tsx";
import { chatSettings } from "./chat/settings.ts";
import { copy } from "./copy.ts";
import { agentRuns, InstallButton, InstallTile, NotInstalled, useInstalls } from "./install.tsx";
import { later, useStands } from "./later.ts";
import { within } from "./outbox.ts";
import { Mark, matching } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isOn, pcOf } from "./pcs.ts";
import { OwnChromes, WhichBrowser } from "./own-chrome.tsx";
import { pending, set, settings } from "./settings.ts";
import { BTN, BTN_GHOST, Card, Choice, Fold, Found, INPUT, pcApi, Row, says, Segmented, Sought, SwitchRow, Toggle, Unreached } from "./settings-parts.tsx";
import { GroupNames } from "./settings-groups.tsx";
import { isHeard, sharedValue } from "./settings-sync.ts";
import { Sure } from "./sure.tsx";
import { terminalSettings } from "./terminal/settings.ts";
import { fetch } from "./way.ts";
import { language, t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";
import type { SettingsWords } from "./words/settings/en.ts";

export type AgentSettingsPageId = "agents" | "permissions" | "models" | "usage" | "browser" | "runtime" | "experimental";
const useMove = later(async () => ({ ...await import("./move.tsx"), say: (await import("./move-words.ts")).say }), "first");
const useSignIn = later(() => import("./signin.tsx"), "first"), useAccounts = later(() => import("./settings-accounts.tsx"), "first");
const useWords = later(async () => (language === "ko" ? await import("./words/settings/agents-ko.ts") : language === "ja" ? await import("./words/settings/agents-ja.ts") : language === "zh" ? await import("./words/settings/agents-zh.ts") : await import("./words/settings/agents-en.ts")).agentsWords, "first");
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), rawText = (v: unknown): string => typeof v === "string" ? v : JSON.stringify(v);
const barePc = (id: string): string => id.replace(/^(?:account|shell-pc)-(?=[0-9a-f]{32}$)/, "");
/** What a PC says of the models of an agent; null where it has no list of them. */
type Probe = AgentModelsResponse | "not_installed" | "signed_out" | null;
/** A list holds for a while, and what somebody may just have mended not for long. That a PC did not answer is not kept at all. */
const REQ_MS = 15_000, AGAIN_MS = 5_000, PROBE_MS = 20_000, LIST_MS = 600_000, NONE_MS = 30_000, modelCache = new Map<string, { res: Probe; until: number }>();
const probed = (key: string): Probe | undefined => { const kept = modelCache.get(key); return kept && Date.now() < kept.until ? kept.res : undefined; };

const AgentRow = ({ id, name, label = name, ...row }: Omit<ComponentProps<typeof Row>, "label" | "icon" | "mark"> & { id: string; name: string; label?: string }) => <Row {...row} mark={<Mark agent={{ id, name }} size={16} />} label={label} />;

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
  return <Card group="agent-skills">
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
function AgentsPage({ pcs, own, watchOnly, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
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
      .then(async (r) => {
        // a PC whose runtime has none of them says so with 404, and nothing has failed there
        const none = r.status === 404;
        if (!r.ok && !none) throw new Error(String(r.status));
        const { integrations } = none ? { integrations: [] } : await r.json() as { integrations: AgentIntegration[] };
        if (!abort.signal.aborted) setInts({ addr: target.address, list: integrations });
      }).catch(() => { if (!abort.signal.aborted) setIntErr(true); });
    return () => abort.abort();
  }, [target.address, target.connection]);
  const integrations = ints?.addr === target.address ? ints.list : [], installed = catalog?.agents.filter((a) => a.state.installed === true) ?? [], installable = catalog?.agents.filter((a) => a.state.installed === false && a.install !== null) ?? [];
  const intFor = (a: AgentCatalogRow): AgentIntegration | null => integrations.find((i) => i.target === a.id || a.detect.binaries.includes(i.command)) ?? null;
  const otherInts = integrations.filter((i) => !installed.some((a) => intFor(a)?.target === i.target) && (i.available || i.state !== "not_installed"));
  // where none is there somebody comes to install one: the list stands open and first, and stays so as they come
  const bare = useRef<{ of: string; is: boolean }>(undefined);
  if (catalog && bare.current?.of !== target.address) bare.current = { of: target.address, is: installed.length === 0 };
  const isBare = catalog !== null && bare.current?.is === true;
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
  const others = !watchOnly && catalog && <>
    {installable.length > 0 && <Fold key={target.address} group="install" title={(isBare ? w.agents.installFirst : w.agents.installAnother)(installable.length)} open={isBare}>
      <div className="grid grid-cols-2 gap-2 max-[389px]:grid-cols-1">{installable.map((a) => <Found key={a.id} text={[a.name, w.agents.install]}><InstallTile pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /></Found>)}</div>
    </Fold>}
    <NotInstalled pc={target} agents={catalog.agents} of={installs.of} w={w} />
  </>;
  return <>
    {pcs.length > 1 && <div role="group" aria-label={w.agents.pcPicker} className="flex flex-wrap gap-2">
      {pcs.filter((p) => !p.twin).map((p) => <button key={p.address} type="button" aria-pressed={p.address === target.address} onClick={() => setPcAddr(p.address)} className={`inline-flex min-h-8.5 items-center gap-1.5 rounded-md border px-3 text-xs touch:min-h-11 ${p.address === target.address ? "border-accent bg-accent-soft font-medium text-strong" : "border-line-strong bg-raised text-dim hover:bg-hover"}`}><Monitor size={14} aria-hidden="true" /><span>{p.name || w.runtime.thisPc}</span>{isOn(p) || <span>· {p.connection === "connecting" ? t.connection.connecting : w.offline}</span>}</button>)}
    </div>}
    <Unreached pc={target} gone={w.pcOffline} itself={w.runtime.itself} />
    <div className="-mb-3 flex flex-wrap items-center justify-end gap-3">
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
    {isBare && others}
    {intErr && <p className="px-4 text-xs text-blocked" role="alert">{w.agents.integrationsFailed}</p>}
    {otherInts.length > 0 && <Fold title={w.agents.otherIntegrations(otherInts.length)}><Card group="integrations">{otherInts.map((i) => <IntegrationRow key={i.target} integration={i} label={i.label} w={w} />)}</Card></Fold>}
    {isLocal ? <SkillsCard own={own} watchOnly={watchOnly} w={w} /> : <p className="px-4 text-xs text-dim">{w.agents.skillsLocalOnly(own.name || w.runtime.itself)}</p>}
    {!isBare && others}
    {renew?.renew && signInMod && <signInMod.SignIn agent={renew.agent} whose={{ account: renew.renew }} done={() => void fetch(`${own.address}/v1/limits`, { cache: "no-store" })} close={() => setRenew(null)} />}
  </>;
}

function PermissionsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), [confirming, setConfirming] = useState(false);
  const pcName = own.name || w.runtime.itself, disabled = watchOnly || own.connection !== "live";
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
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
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
    {confirming && <Sure title={w.permissions.skipAll} text={w.permissions.skipAllBody} yes={w.apply} act={() => { skipAll(); setConfirming(false); }} onClose={() => setConfirming(false)} />}
  </>;
}

/** What belongs to web pages: the browsers of the person's own, and what an agent does on one. */
function BrowserPage({ own, watchOnly, said, w }: { own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const { agentMoves } = said.rows, p = w.browser;
  return <>
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <WhichBrowser pc={own} />
    <OwnChromes pc={own} watchOnly={watchOnly} />
    <Card group="web-pages" title={p.pages}>
      {pcOf(own)?.browses && <SwitchRow icon={Hand} label={p.pressLast} note={p.pressLastNote} help={p.pressLastDesc} usual={false} checked={sharedValue("pressLastMyself") === true} disabled={watchOnly || own.connection !== "live"} onChange={(v) => set("pressLastMyself", v, own)} />}
      <Row icon={MousePointer2} label={agentMoves.label} help={agentMoves.help} wide undo={settings.agentMoves !== "full" && (() => set("agentMoves", "full", own))}><Segmented label={agentMoves.label} value={settings.agentMoves} onChange={(v) => set("agentMoves", v, own)} options={(["full", "quiet", "off"] as const).map((value) => ({ value, label: agentMoves.options[value] }))} /></Row>
    </Card>
  </>;
}

/** Model and effort under their headings, one below the other in every row. */
const MODEL_COLUMNS = "grid w-96 max-w-full min-w-0 grid-cols-[minmax(0,1fr)_9rem] items-center gap-2 max-[954px]:w-full max-[954px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] max-[954px]:[&:not(:has(>:nth-child(3)))>*]:col-span-2 max-[359px]:grid-cols-1", MODEL_NAME_OF = "-mb-1 hidden text-xs text-dim max-[954px]:block";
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
  return <AgentRow id={agent} name={name} help={w.scopeNewSessions(own.name || w.runtime.itself)} state={note && <span className="text-dim">{note}</span>} wide undo={(rawModel !== "" || rawEffort !== "") && !disabled && (() => { setWrites(null); onReset(); })}>
    <div className={MODEL_COLUMNS}>
      <span className={MODEL_NAME_OF} aria-hidden="true">{w.models.model}</span>{hasEffort && <span className={`${MODEL_NAME_OF} max-[359px]:order-1`} aria-hidden="true">{w.models.effort}</span>}
      {modelChoices.length > 0 && draft === null
        ? <Choice label={`${name} · ${w.models.model}`} value={rawModel} disabled={disabled} stretch icon={Box} options={modelOpts} onChange={(v) => {
          if (v === "__custom__") { setWrites({ text: rawModel, from: rawModel, typed: false }); return; }
          const nextM = listed.find((m) => m.id === v), dropEffort = rawEffort !== "" && cap.efforts.includes(rawEffort) && nextM?.efforts && !nextM.efforts.some((e) => e.id === rawEffort);
          onSave(dropEffort ? { model: v, effort: "" } : { model: v });
        }} />
        : <input className={`${INPUT} w-full`} value={draft ?? rawModel} placeholder={w.default} aria-label={`${name} · ${w.models.model}`} aria-invalid={invalid || undefined} disabled={disabled} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setWrites({ text: e.target.value, from: writes?.from ?? rawModel, typed: true })} onBlur={() => commit(false)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(true); } if (e.key === "Escape") setWrites(null); }} />}
      {hasEffort && <div className="grid min-w-0 max-[359px]:order-1"><Choice label={`${name} · ${w.models.effort}`} value={rawEffort} disabled={disabled} stretch icon={SignalHigh} options={effortOpts} onChange={(v) => onSave({ effort: v })} /></div>}
    </div>
  </AgentRow>;
}

function ModelsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), disabled = watchOnly || own.connection !== "live";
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
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <div className="max-[954px]:[&_[data-row]]:flex-col max-[954px]:[&_[data-row]]:flex-nowrap max-[954px]:[&_[data-row]]:items-stretch"><Card>
      <div className="flex items-center justify-between gap-4 px-4 py-2 text-xs font-semibold text-dim max-[954px]:hidden" aria-hidden="true"><span>{w.models.agent}</span><span className={MODEL_COLUMNS}><span>{w.models.model}</span><span>{w.models.effort}</span></span></div>
      {known.map((id) => { const p = readPair(id); return <ModelRow key={id} agent={id} name={catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id)} own={own} watchOnly={watchOnly} disabled={disabled} rawModel={p.model} rawEffort={p.effort} onSave={(patch) => savePair(id, patch)} onReset={() => savePair(id, { model: "", effort: "" })} w={w} />; })}
      {failed && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>}
    </Card></div>
  </>;
}

function UsagePage({ pcs, own, watchOnly, said, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const accounts = useAccounts(), pcName = own.name || w.runtime.itself, disabled = watchOnly || own.connection !== "live", scope = w.scopeAllDevices(pcName);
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
  /** Of these the usage is what they last told, if anything. */
  const away = selectedSource === ALL_USAGE_MACHINES ? pcs.filter((p) => !p.twin && p.connection !== "live" && !p.brief).map((p) => p.name || t.host) : [];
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
    <Card group="limit"><SwitchRow icon={TimerReset} label={w.usage.goOn} note={w.usage.goOnNote} help={<>{w.usage.goOnDesc} {scope}</>} usual={false} checked={sharedValue("goOnAfterLimit") === true} disabled={disabled} onChange={(v) => set("goOnAfterLimit", v, own)} /></Card>
    {usageOn && away.length > 0 && <p className="px-4 text-xs text-dim">{w.usage.notRead(away.join(", "))}</p>}
    {usageOn && <p className="px-4 text-xs text-dim">{w.usage.metersNote}</p>}
    {accounts ? <accounts.Accounts own={own} watchOnly={watchOnly} lists={usageOn} /> : <Awaited part={useAccounts} />}
  </>;
}

function RuntimePage({ pcs, own, watchOnly, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const pc = pcOf(own), pcName = own.name || w.runtime.itself, disabled = watchOnly || own.connection !== "live";
  const [health, setHealth] = useState<RuntimeHealth | null>(null), [confirming, setConfirming] = useState<RuntimeName | null>(null), [restarting, setRestarting] = useState<RuntimeName | null>(null), [switching, setSwitching] = useState(false), [switchErr, setSwitchErr] = useState<string | null>(null);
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
  const [move, setMove] = useState<MovePlanResponse | null>(null), [showsMove, setShowsMove] = useState(false), [installs, setInstalls] = useState(false), [looked, setLooked] = useState(false), asksMove = !onCore && !watchOnly && health !== null, part = useMove(asksMove), moves = asksMove && looked && move !== null && (move.available || move.install !== undefined), isShown = useRef(false);
  isShown.current = showsMove;
  useEffect(() => {
    if (!asksMove || own.connection !== "live") return;
    const abort = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      try {
        const r = await fetch(pcApi(own, "runtime/move"), { cache: "no-store", signal: within(REQ_MS, abort.signal) });
        // one from before there was a move knows nothing of it: that is an answer too
        if (r.ok || r.status === 404) {
          const said = r.ok ? await r.json() as MovePlanResponse : null;
          if (abort.signal.aborted) return;
          // the window asks by itself, and stays as it is
          if (said || !isShown.current) setMove(said);
          return setLooked(true);
        }
      } catch { /* once more, as below */ }
      // that it could not be asked does not say that nothing can be moved
      if (!abort.signal.aborted) again = setTimeout(() => void look(), AGAIN_MS);
    };
    void look();
    // what it said counts no more from when it is away, for all that is offered in this card
    return () => { abort.abort(); clearTimeout(again); setLooked(false); };
  }, [own.address, own.connection, asksMove]);
  const install = async (): Promise<void> => {
    setInstalls(true); setSwitchErr(null);
    try { const next = await part!.install(own); setMove(next); if (next.available) setShowsMove(true); } catch (reason) { setSwitchErr(part!.whyNot(reason)); }
    setInstalls(false);
  };
  const unfinished = move?.status?.state === "rolled_back" || move?.status?.state === "interrupted", earlier = move?.available ? move.previous : undefined;
  const moveButton = !part ? <button type="button" className={BTN} disabled aria-busy="true">{w.runtime.move}</button>
    : move && !move.available ? <button type="button" className={BTN} disabled={disabled || installs} onClick={() => void install()}>{part.say(installs ? "Installing…" : "Install and move…")}</button>
    : earlier && !unfinished ? <button type="button" className={BTN} disabled>{part.say("Move…")}</button>
    : <button type="button" className={BTN} disabled={disabled} onClick={() => setShowsMove(true)}>{part.say(earlier ? "See the last move…" : move?.status?.state === "waiting" ? "Waiting…" : move?.status?.state === "moving" ? "Moving…" : "Move…")}</button>;
  const doSwitch = async (to: RuntimeName): Promise<void> => {
    setSwitchErr(null); setSwitching(true);
    try {
      const r = await fetch(pcApi(own, "runtime"), { method: "POST", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, signal: within(REQ_MS), body: JSON.stringify({ runtime: to }) });
      if (r.ok) setRestarting(to); else { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; setSwitchErr(e?.error?.message ?? `HTTP ${r.status}`); }
    } catch { setSwitchErr(t.maybeDone); }
    setSwitching(false); setConfirming(null);
  };
  const others = pcs.filter((p) => p.address !== own.address && !p.twin);
  return <>
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <Card title={pcs.length > 1 ? `${w.runtime.thisPc} · ${pcName}` : w.runtime.thisPc}>
      {restarting ? <p className="px-4 py-3 text-xs text-dim" role="status">{restarting === "herdr-core" ? w.runtime.restartingCore : w.runtime.restartingTui}</p> : <>
        {(["herdr-core", "herdr"] as const).map((rt) => {
          const parts = [rt === facts?.default_runtime ? w.default : null, rt === served ? w.runtime.inUse : null, rt === "herdr-core" ? coreVer : tuiVer].filter(Boolean).join(" · ");
          const tuiOff = rt === "herdr" && !onCore && facts?.tui.running === false;
          return <Row key={rt} icon={rt === "herdr-core" ? Box : SquareTerminal} label={rt === "herdr" ? "herdr TUI" : rt} help={rt === "herdr-core" ? w.runtime.coreDesc : w.runtime.tuiDesc} state={tuiOff ? <span className="text-dim">{w.runtime.tuiNotRunning}</span> : moves && rt === "herdr-core" && !move.available && move.install && <span className="text-dim">{w.runtime.installAndMoveDesc(move.install.version)}</span>}>
            {parts && <span className="text-sm text-strong tabular-nums">{parts}</span>}{moves && rt === "herdr-core" ? moveButton : rt === target && (rt === "herdr-core" && asksMove && !looked ? <button type="button" className={BTN} disabled aria-busy="true">{w.runtime.move}</button> : <button type="button" className={BTN} disabled={disabled} onClick={() => setConfirming(rt)}>{w.runtime.useThis}</button>)}
          </Row>;
        })}
        {part && looked && earlier && !showsMove && <part.Earlier own={own} previous={earlier} hears={setMove} />}
        {onCore && health?.herdr?.restore_screen && <SwitchRow icon={History} label={w.runtime.keepLastScreen} help={w.runtime.keepLastScreenDesc} usual={false} checked={sharedValue("restoreLostScreen") === true} disabled={disabled} onChange={(v) => set("restoreLostScreen", v, own)} />}
        {onCore && core?.login_env_missing && <p className="px-4 py-2.5 text-xs text-dim">{w.runtime.loginEnvMissing}</p>}
        {hint && <p className="px-4 py-2.5 text-xs text-dim">{hint}</p>}
        {switchErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{switchErr}</p>}
      </>}
    </Card>
    {others.length > 0 && <Card title={w.runtime.otherPcs}>{others.map((p) => { const info = pcOf(p); return <Row key={p.address} icon={Monitor} label={p.name || p.address}><span className="text-sm text-dim tabular-nums">{p.connection !== "live" ? w.offline : [info?.runtime, info?.version].filter(Boolean).join(" ") || "—"}</span></Row>; })}</Card>}
    {part && move && showsMove && <part.Move own={own} answer={move} hears={setMove} moved={() => { if (!onCore) setRestarting("herdr-core"); }} onSwitch={() => { setShowsMove(false); setConfirming("herdr-core"); }} onClose={() => setShowsMove(false)} />}
    {confirming && <Sure title={confirming === "herdr-core" ? w.runtime.switchToCoreTitle : w.runtime.switchToTuiTitle} text={`${confirming === "herdr-core" ? w.runtime.switchToCoreBody : w.runtime.switchToTuiBody}${confirming === "herdr" && facts?.tui.running === false ? ` ${w.runtime.switchTuiOff}` : ""}`} yes={w.runtime.switchAndRestart} busy={switching} act={() => void doSwitch(confirming)} onClose={() => setConfirming(null)} />}
  </>;
}

function ExperimentalPage({ own, watchOnly, said, w }: { own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.itself, disabled = watchOnly || own.connection !== "live", e = w.experimental;
  const shared = (icon: LucideIcon, label: string, desc: string, key: string) => <SwitchRow icon={icon} label={label} help={<>{desc} {w.scopeAllDevices(pcName)}</>} usual={false} checked={sharedValue(key) === true} disabled={disabled} onChange={(v) => set(key, v, own)} />;
  return <>
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <Card>
      {shared(Tags, said.rows.namedGroups.label, said.rows.namedGroups.help, "agentNamedGroups")}
      {sharedValue("agentNamedGroups") === true && <Found text={[said.rows.namedGroups.label, said.rows.namedGroups.help]}><GroupNames own={own} disabled={disabled} w={e} /></Found>}
      {shared(Lock, e.agentLocks, e.agentLocksDesc, "agentLocks")}
      <SwitchRow icon={MousePointer2} label={said.terminal.codexDrag} help={said.help.codexDrag} usual={false} checked={terminalSettings.codexDrag} onChange={(v) => set("codexDrag", v, own)} />
    </Card>
    <Card group="experimental-agents" title={said.groups.agents}>
      <SwitchRow icon={MessagesSquare} label={e.ompSides} help={e.ompSidesDesc} usual={false} checked={chatSettings.sides} onChange={(v) => set("composerBtw", v, own)} />
      {shared(Bot, e.opencodeParentEnds, e.opencodeParentEndsDesc, "opencodeParentEnds")}
      {shared(MessageSquare, e.ompHeldFiles, e.ompHeldFilesDesc, "ompHeldFiles")}
    </Card>
  </>;
}

export function AgentSettingsPages({ page, pcs, own, watchOnly, said }: { page: AgentSettingsPageId; pcs: readonly PcView[]; own: PcView; watchOnly: boolean; said: SettingsWords }) {
  const w = useWords();
  useStands(w !== null);
  if (!w) return <p className="px-4 py-3 text-xs text-dim" role="status">…</p>;
  if (page === "agents") return <AgentsPage pcs={pcs} own={own} watchOnly={watchOnly} w={w} />;
  if (page === "permissions") return <PermissionsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "models") return <ModelsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "usage") return <UsagePage pcs={pcs} own={own} watchOnly={watchOnly} said={said} w={w} />;
  if (page === "browser") return <BrowserPage own={own} watchOnly={watchOnly} said={said} w={w} />;
  if (page === "runtime") return <RuntimePage pcs={pcs} own={own} watchOnly={watchOnly} w={w} />;
  return <ExperimentalPage own={own} watchOnly={watchOnly} said={said} w={w} />;
}

