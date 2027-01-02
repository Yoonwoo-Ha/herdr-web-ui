import { Popover } from "@base-ui/react/popover";
import { ArrowDownWideNarrow, Check, ChevronsUpDown, Gauge, Monitor, Percent, RotateCw, ShieldOff, SquareTerminal, Timer } from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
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
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isOn, pcOf } from "./pcs.ts";
import { OwnChromes, WhichBrowser } from "./own-chrome.tsx";
import { pending, set, type SettingName, settings } from "./settings.ts";
import { BTN, BTN_GHOST, Card, Choice, Fold, Found, INPUT, Part, pcApi, Row, Segmented, Sought, stepRadio, SwitchRow, Unreached } from "./settings-parts.tsx";
import { GroupNames } from "./settings-groups.tsx";
import { isHeard, sharedValue } from "./settings-sync.ts";
import { Sure } from "./sure.tsx";
import { terminalSettings } from "./terminal/settings.ts";
import { shows, type Use, use, used } from "./used.ts";
import { fetch } from "./way.ts";
import { language, t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";
import type { SettingsWords } from "./words/settings/en.ts";

export type AgentSettingsPageId = "agents" | "browser" | "runtime" | "experimental";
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


function CopyCmd({ command, label, w }: { command: string; label: string; w: AgentsSettingsWords }) {
  const [copied, setCopied] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <span className="mb-1 flex min-w-0 flex-wrap items-center gap-2">
    <code className="min-w-0 font-mono text-sm wrap-anywhere select-all">{command}</code>
    <button type="button" {...use("settings_copy_command")} className={BTN} aria-label={label} onClick={() => void copy(command).then((ok) => { if (!ok) return; setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1600); })}>{copied ? w.copied : w.copy}</button>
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
  integration.state === "current" ? <Row label={label} keywords={w.agents.sessionResume} state={w.agents.installed}><Check size={16} className="text-done" aria-hidden="true" /></Row>
    : <Row label={label} keywords={w.agents.sessionResume} help={w.agents.integrationDesc} state={<><CopyCmd command={`herdr integration install ${integration.label}`} label={w.agents.copyFor(integration.label)} w={w} />{integration.state === "outdated" ? w.agents.outdatedIntegration : w.agents.notInstalled}</>} />;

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
  return <Part group="agent-skills" title={w.agents.skills}>
    <Row label={w.agents.skills} help={w.agents.skillsDesc} state={status?.removed && <span className="text-notice">{w.agents.skillsRemoved}</span>} wide>
      {!watchOnly && status && <span className="flex flex-wrap gap-2">
        {(missing || status.outdated || status.removed) && <button type="button" {...use("agent_skills")} className={BTN} disabled={busy} onClick={() => void act("install")}>{status.outdated && !status.removed ? w.agents.skillsUpdate(status.app_version) : w.agents.skillsInstall}</button>}
        {ours && <button type="button" {...use("settings_skills_remove")} className={BTN_GHOST} disabled={busy} onClick={() => void act("remove")}>{w.agents.skillsRemove}</button>}
      </span>}
    </Row>
    {status?.skills.map((s) => {
      const vers = [...new Set(s.copies.flatMap((c) => c.state === "installed" ? [c.version ?? "?"] : []))], cust = s.copies.filter((c) => c.state === "customized");
      return <Row key={s.name} label={s.name} help={vers.length === 0 ? w.agents.notInstalled : w.agents.skillInstalled(vers.join(", "), status.app_version)} state={cust.length > 0 && cust.map((c) => <span key={c.path} className="block text-notice">{w.agents.skillCustomized(c.path)}</span>)} />;
    })}
    {error && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{error}</p>}
  </Part>;
}

/** The model and the effort that Ovis starts each agent with, as the PC keeps them for all devices. */
function modelsOf(own: PcView) {
  const rawMap = sharedValue("agentModels"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const readPair = (id: string) => {
    if (id === "claude" || id === "codex") { const m = sharedValue(`${id}LaunchModel`), e = sharedValue(`${id}LaunchEffort`); return { model: typeof m === "string" ? m : "", effort: typeof e === "string" ? e : "" }; }
    const entry = savedMap[id]; return isRecord(entry) ? { model: typeof entry["model"] === "string" ? entry["model"] : "", effort: typeof entry["effort"] === "string" ? entry["effort"] : "" } : { model: "", effort: "" };
  };
  const savePair = (id: string, patch: { model?: string; effort?: string }): void => {
    used("preference_model");
    if (id === "claude" || id === "codex") { if (patch.model !== undefined) set(`${id}LaunchModel`, patch.model, own); if (patch.effort !== undefined) set(`${id}LaunchEffort`, patch.effort, own); return; }
    // whatever else stands there is a newer Ovis's
    const next = { ...isRecord(savedMap[id]) ? savedMap[id] : {}, ...readPair(id), ...patch }, copyMap = { ...savedMap };
    if (Object.values(next).some((value) => value !== "")) copyMap[id] = next; else delete copyMap[id];
    set("agentModels", copyMap, own);
  };
  return { readPair, savePair, has: (id: string): boolean => id === "claude" || id === "codex" || modelCapability(id).model || Object.hasOwn(savedMap, id), saved: Object.keys(savedMap) };
}

/** What another PC has: it is started there with what that one keeps, which is not for this page to say. */
function OtherPcs({ others, watchOnly, w }: { others: readonly PcView[]; watchOnly: boolean; w: AgentsSettingsWords }) {
  const [at, pick] = useState(others[0]!.address), target = others.find((p) => p.address === at) ?? others[0]!, { catalog, failed, recheck, take } = useCatalog(target, watchOnly), installs = useInstalls(target, catalog, take);
  const has = catalog?.agents.filter((a) => a.state.installed === true) ?? [], more = catalog?.agents.filter((a) => a.state.installed === false && a.install !== null) ?? [];
  return <>
    <div role="group" aria-label={w.agents.pcPicker} className={`flex min-w-0 flex-wrap gap-1 ${others.length > 1 ? "px-3 py-2" : ""}`}>
      {others.length > 1 && others.map((p) => <button key={p.address} type="button" {...use("settings_agents_pc")} aria-pressed={p.address === target.address} onClick={() => pick(p.address)} className={`inline-flex min-h-8.5 items-center gap-1.5 rounded-md px-3 text-sm touch:min-h-11 ${p.address === target.address ? "bg-row font-medium text-strong shadow-edge" : "text-dim hover:bg-row-hover hover:text-text"}`}><span>{p.name || w.runtime.thisPc}</span>{isOn(p) || <span className="text-xs">· {p.connection === "connecting" ? t.connection.connecting : w.offline}</span>}</button>)}
    </div>
    {failed ? <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" {...use("trouble_again")} className={BTN} onClick={recheck}>{w.tryAgain}</button></div>
      : has.length === 0 ? <p className="px-4 py-3 text-xs text-dim" role="status">{target.connection !== "live" ? w.pcOffline(target.name || target.address) : catalog ? w.agents.noneYet : w.loading}</p>
      : has.map((a) => <Row key={a.id} mark={<Mark agent={{ id: a.id, name: a.name }} size={16} />} label={a.name} state={!agentRuns(a) && <span className="text-blocked">{w.agents.noStart}</span>}>{!agentRuns(a) && !watchOnly && a.install !== null ? <InstallButton pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /> : <span className="text-sm text-dim tabular-nums">{a.state.version}</span>}</Row>)}
    {!watchOnly && more.length > 0 && <div className="grid grid-cols-2 gap-2 p-3 max-[389px]:grid-cols-1">{more.map((a) => <InstallTile key={a.id} pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} />)}</div>}
    {!watchOnly && catalog && <NotInstalled pc={target} agents={catalog.agents} of={installs.of} w={w} />}
  </>;
}

function AgentsPage({ pcs, own, watchOnly, said, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const target = own;
  const may = permissionsOf(own, watchOnly, w), models = modelsOf(own), [confirming, setConfirming] = useState(false);
  const { catalog, failed, checking, recheck, take } = useCatalog(target, watchOnly), checks = useRef<HTMLButtonElement>(null);
  const installs = useInstalls(target, catalog, (found, id) => {
    const lost = document.activeElement?.getAttribute("data-agent") === id;
    take(found);
    // its button goes, and the keyboard that was on it would go with it
    if (lost) checks.current?.focus();
  });
  const [ints, setInts] = useState<{ addr: string; list: AgentIntegration[] } | null>(null), [intErr, setIntErr] = useState(false);
  const sought = useContext(Sought);
  const [renew, setRenew] = useState<Limit | null>(null), signInMod = useSignIn(renew !== null);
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
  const shownInts = integrations.filter((i) => i.available || i.state !== "not_installed");
  // where none is there somebody comes to install one: the list stands open and first, and stays so as they come
  const bare = useRef<{ of: string; is: boolean }>(undefined);
  if (catalog && bare.current?.of !== target.address) bare.current = { of: target.address, is: installed.length === 0 };
  const isBare = catalog !== null && bare.current?.is === true;
  const limits = [...target.entities.values()].filter((e): e is Limit => e.kind === "limit"), usageOn = pending.has("showUsage") ? settings.usage : (pcOf(own)?.usage ?? settings.usage);
  const standing = (a: AgentCatalogRow) => {
    const provider = a.sign_in?.provider ?? null, accs = provider && usageOn ? limits.filter((l) => l.agent === provider) : [], probs = accs.filter((x) => x.problem !== null && x.problem !== "resting");
    const line = !agentRuns(a) ? w.agents.noStart : a.state.auth_mode === "gemini-api-key" ? w.agents.geminiKey : !provider || !usageOn ? null : accs.length === 0 ? w.agents.notSignedIn : probs.length > 0 ? (accs.length === 1 ? w.agents.needsAttention : w.agents.someNeedAttention(accs.length, probs.length)) : accs.length > 1 ? w.agents.signedInCount(accs.length) : accs[0]?.account ? w.agents.signedInAccount(accs[0].account) : w.agents.signedIn;
    return { provider, line, bad: probs.length > 0 || !agentRuns(a), renewable: !watchOnly ? accs.find((x) => x.problem === "signed_out" && x.renew) ?? null : null };
  };
  const face = (a: AgentCatalogRow): ReactNode => { const { line, bad } = standing(a); return <><Mark agent={{ id: a.id, name: a.name }} size={22} /><span className="flex min-w-0 flex-1 flex-col gap-0.5" title={a.state.binary ?? undefined}><span className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-medium text-strong sheet:text-base">{a.name}</span>{a.state.version && <span className="text-sm text-dim tabular-nums">{a.state.version}</span>}</span>{a.state.meets_min_version === false && a.min_version && <span className="text-xs text-blocked">{w.agents.minVersion(a.min_version.version)}</span>}{line && <span className={`text-xs ${bad ? "text-blocked" : "text-dim"}`}>{line}</span>}</span></>; };
  const again = (a: AgentCatalogRow): ReactNode => { const { renewable } = standing(a); return !agentRuns(a) && !watchOnly && a.install !== null ? <InstallButton pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /> : renewable && <button type="button" {...use("settings_agent_sign_in")} className={BTN} onClick={() => setRenew(renewable)}>{w.agents.signInAgain}</button>; };
  /** An agent with what it is started with. One that is not here is asked for no models. */
  const line = (id: string, name: string, its: ReactNode, here: boolean): ReactNode => { const pair = models.readPair(id), cells = here ? models.has(id) : pair.model !== "" || pair.effort !== ""; return <div className={LINE}>
    <span className="flex min-w-0 items-center gap-3 max-[954px]:col-span-full">{its}</span>
    {cells ? <ModelCell agent={id} name={name} own={own} watchOnly={watchOnly} disabled={may.disabled} rawModel={pair.model} rawEffort={pair.effort} onSave={(patch) => models.savePair(id, patch)} w={w} /> : <span className="max-[954px]:hidden" />}
    {may.pick(id, name) ?? <span className="max-[954px]:hidden" />}
  </div>; };
  const heads = <div className={`${LINE} text-xs text-dim max-[954px]:hidden`} title={w.scopeNewSessions} aria-hidden="true"><span>{w.models.agent}</span><span>{w.models.model}</span><span>{w.permissions.label}</span></div>;
  /** Those that are not here, as far as Ovis knows how each may be started. */
  const absent = [...new Set([...may.ids, ...models.saved])].filter((id) => !installed.some((a) => a.id === id)).map((id) => ({ id, name: catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id) }));
  const elsewhere = pcs.filter((p) => !p.twin && p.address !== own.address);
  const check = <button ref={checks} type="button" {...use("settings_agents_check")} className={`${BTN_GHOST} self-start`} aria-disabled={checking || target.connection !== "live" || undefined} aria-busy={checking || undefined} onClick={() => { if (!checking && target.connection === "live") recheck(); }}><RotateCw size={14} className="text-dim" aria-hidden="true" />{checking ? w.agents.checking : w.agents.checkAgain}</button>;
  const others = !watchOnly && catalog && <>
    {installable.length > 0 && <Fold key={target.address} group="install" title={(isBare ? w.agents.installFirst : w.agents.installAnother)(installable.length)} open={isBare}>
      <div className="grid grid-cols-2 gap-2 max-[389px]:grid-cols-1">{installable.map((a) => <Found key={a.id} text={[a.name, w.agents.install]}><InstallTile pc={target} agent={a} is={installs.of(a.id)} onInstall={() => installs.begin(a.id)} w={w} /></Found>)}</div>
      {check}
    </Fold>}
    <NotInstalled pc={target} agents={catalog.agents} of={installs.of} w={w} />
  </>;
  return <>
    <Unreached pc={target} gone={w.pcOffline} itself={w.runtime.itself} />
    {catalog?.path_problem && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.agents.pathProblem}<br /><code className="font-mono wrap-anywhere">{catalog.path_problem}</code></p>}
    {failed ? <Card><div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" {...use("trouble_again")} className={BTN} onClick={recheck}>{w.tryAgain}</button></div></Card>
      : catalog === null ? <Card><p className="px-4 py-3 text-xs text-dim" role="status">{w.loading}</p></Card>
      : installed.length === 0 ? <Card><p className="px-4 py-3 text-xs text-dim">{catalog.agents.length > 0 && catalog.agents.every((a) => a.state.installed === null) ? watchOnly ? w.agents.notLooked : w.agents.installsUnknown : w.agents.noneYet}</p></Card>
      : <Card group="permissions">{sought.length === 0 && heads}{installed.map((a) => <Found key={a.id} text={[a.name, a.state.version, standing(a).line, [said.groups.permissions, said.groups.models, w.permissions.label, w.models.model, w.models.effort, ...may.of(a.id)?.options.map(({ label }) => label) ?? []].join(" ")]}>
        {line(a.id, a.name, <>{face(a)}{again(a)}</>, true)}
      </Found>)}<SwitchRow measure="preference_skip_all" mark={<ShieldOff size={16} className="text-dim" />} label={w.permissions.skipAll} checked={may.skips} disabled={may.disabled} onChange={(on) => { if (on) setConfirming(true); else may.skipAll(false); }} /></Card>}
    {isBare && others}
    {intErr && <p className="px-4 text-xs text-blocked" role="alert">{w.agents.integrationsFailed}</p>}
    {!isBare && others}
    <Usage {...{ pcs, own, watchOnly, said, w }}>
      {absent.length > 0 && <Part group="permissions-more" title={w.agents.notInstalled}>{absent.map(({ id, name }) => <Found key={id} text={[name, said.groups.permissions, w.permissions.label]}>{line(id, name, <><Mark agent={{ id, name }} size={22} /><span className="min-w-0 truncate text-sm font-medium text-strong sheet:text-base">{name}</span></>, false)}</Found>)}</Part>}
      {elsewhere.length > 0 && <Part group="other-pcs" title={elsewhere.length === 1 ? elsewhere[0]!.name || w.runtime.otherPcs : w.runtime.otherPcs}><OtherPcs others={elsewhere} watchOnly={watchOnly} w={w} /></Part>}
      {(watchOnly || installable.length === 0) && check}
      {shownInts.length > 0 && <Part group="integrations" title={w.agents.sessionResume}>{shownInts.map((i) => <IntegrationRow key={i.target} integration={i} label={i.label} w={w} />)}</Part>}
      <SkillsCard own={own} watchOnly={watchOnly} w={w} />
    </Usage>
    {confirming && <Sure title={w.permissions.skipAll} text={`${w.permissions.skipAllBody}${pcOf(own)?.runtime === "herdr-core" ? ` ${w.permissions.skipTyped}` : ""}`} yes={w.apply} act={() => { may.skipAll(true); setConfirming(false); }} onClose={() => setConfirming(false)} />}
    {renew?.renew && signInMod && <signInMod.SignIn agent={renew.agent} whose={{ account: renew.renew }} done={() => void fetch(`${own.address}/v1/limits`, { cache: "no-store" })} close={() => setRenew(null)} />}
  </>;
}

/** What each agent may do without asking, as the PC keeps it for all devices. */
function permissionsOf(own: PcView, watchOnly: boolean, w: AgentsSettingsWords) {
  const disabled = watchOnly || own.connection !== "live";
  const rawClaude = sharedValue("claudeLaunchMode"), claudeVal = typeof rawClaude === "string" && rawClaude !== "" ? rawClaude : "default";
  const rawCodex = sharedValue("codexLaunchMode"), codexVal = typeof rawCodex === "string" && rawCodex !== "" ? rawCodex : "default";
  const rawPi = sharedValue("piApprovals"), piUnknown = rawPi !== undefined && typeof rawPi !== "boolean";
  const rawMap = sharedValue("agentPermissions"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const setMapEntry = (id: string, val: string): void => { const next = { ...savedMap }; if (val === "") delete next[id]; else next[id] = val; set("agentPermissions", next, own); };
  /** Whether all of them go on unasked, also where somebody types one in a terminal of Ovis. To ask one of them again ends that for all. */
  const skips = sharedValue("skipPermissionsInTerminals") === true;
  const skipAll = (on: boolean): void => {
    used("preference_skip_all");
    set("claudeLaunchMode", on ? "bypassPermissions" : "default", own); set("codexLaunchMode", on ? "fullAccess" : "default", own); set("piApprovals", !on, own);
    const next = { ...savedMap };
    for (const [id, perm] of Object.entries(AGENT_PERMISSIONS)) if (SUPPORTED_AGENT_KINDS.has(id)) { if (on) next[id] = skipPermission(perm); else delete next[id]; }
    set("agentPermissions", next, own); set("skipPermissionsInTerminals", on, own);
  };
  const withUnknown = (opts: readonly { value: string; label: string }[], cur: string) => cur !== "" && !opts.some((o) => o.value === cur) ? [{ value: cur, label: cur }, ...opts] : opts;
  // before the PC said what it has, there is only what this device kept, which may be otherwise
  const waits = own.connection === "live" && !isHeard("claudeLaunchMode"), plain = { value: "", label: w.permissions.agentDefault }, unasked = (value: string) => ({ value, label: w.permissions.runWithoutAsking });
  /** What there is to choose from for an agent, and what is chosen; null for one that Ovis starts in one way alone. */
  const of = (id: string): { value: string; usual: string; options: readonly { value: string; label: string }[]; choose: (value: string) => void } | null => {
    if (id === "claude") return { value: claudeVal, usual: "default", options: withUnknown(CLAUDE_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.claude[m] ?? m })), claudeVal), choose: (v) => set("claudeLaunchMode", v, own) };
    if (id === "codex") return { value: codexVal, usual: "default", options: withUnknown(CODEX_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.codex[m] ?? m })), codexVal), choose: (v) => set("codexLaunchMode", v, own) };
    if (id === "pi") { const value = piUnknown ? rawText(rawPi) : rawPi === false ? "false" : "true"; return { value, usual: "true", options: withUnknown([{ ...plain, value: "true" }, unasked("false")], value), choose: (v) => set("piApprovals", v === "true", own) }; }
    const perm = Object.hasOwn(AGENT_PERMISSIONS, id) ? AGENT_PERMISSIONS[id]! : null, raw = savedMap[id], value = raw === undefined ? "" : rawText(raw);
    if (!perm && value === "") return null;
    return { value, usual: "", options: withUnknown([plain, ...!perm ? [] : perm.kind === "switch" ? [unasked(PERMISSION_ON)] : perm.modes.map((m) => ({ value: m, label: m }))], value), choose: (v) => setMapEntry(id, v) };
  };
  /** The list of one agent. */
  const pick = (id: string, name: string): ReactNode => { const its = of(id); return its && <span {...shows("preference_permission")} className="grid min-w-0"><span className={OF_LINE} aria-hidden="true">{w.permissions.label}</span><Choice label={`${name} · ${w.permissions.label}`} value={its.value} disabled={disabled || waits} stretch options={its.options} onChange={(v) => { used("preference_permission"); its.choose(v); /* also where this window has not heard yet that another turned it on */ set("skipPermissionsInTerminals", false, own); }} /></span>; };
  return { of, pick, skips, skipAll, disabled: disabled || waits, ids: [...new Set(["claude", "codex", "pi", ...Object.keys(AGENT_PERMISSIONS).filter((id) => SUPPORTED_AGENT_KINDS.has(id)), ...Object.keys(savedMap)])] };
}

/** What belongs to web pages: the browsers of the person's own, and what an agent does on one. */
function BrowserPage({ own, watchOnly, said, w }: { own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const { agentMoves } = said.rows, p = w.browser;
  return <>
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <WhichBrowser pc={own} />
    <OwnChromes pc={own} watchOnly={watchOnly} />
    <Card group="web-pages" title={p.pages}>
      {pcOf(own)?.browses && <SwitchRow label={p.pressLast} note={p.pressLastNote} help={p.pressLastDesc} usual={false} checked={sharedValue("pressLastMyself") === true} disabled={watchOnly || own.connection !== "live"} onChange={(v) => set("pressLastMyself", v, own)} />}
      <Row label={agentMoves.label} help={agentMoves.help} wide undo={settings.agentMoves !== "full" && (() => set("agentMoves", "full", own))}><Segmented label={agentMoves.label} value={settings.agentMoves} onChange={(v) => set("agentMoves", v, own)} options={(["full", "quiet", "off"] as const).map((value) => ({ value, label: agentMoves.options[value] }))} /></Row>
    </Card>
  </>;
}

/** An agent, what it is started with and what it may do, under their headings. In a narrow window they stand side by side below its name, each with its own. */
const LINE = "grid grid-cols-[minmax(0,1fr)_15rem_11rem] items-center gap-x-2 gap-y-2 px-4 py-1.5 max-[954px]:grid-cols-2 max-[954px]:items-end max-[954px]:py-3 max-[480px]:grid-cols-1", OF_LINE = "mb-1 hidden text-xs text-dim max-[954px]:block";
function ModelCell({ agent, name, own, watchOnly, disabled, rawModel, rawEffort, onSave, w }: { agent: string; name: string; own: PcView; watchOnly: boolean; disabled: boolean; rawModel: string; rawEffort: string; onSave: (patch: { model?: string; effort?: string }) => void; w: AgentsSettingsWords }) {
  const cap = modelCapability(agent), cacheKey = `${own.address}|${agent}`;
  const [probe, setProbe] = useState<Probe | undefined>(() => probed(cacheKey));
  /** What stands in the field and is not saved, what stood there at first, and whether somebody has typed since; null while nobody is there. What another device saves meanwhile does not take its place. */
  const [writes, setWrites] = useState<{ text: string; from: string; typed: boolean } | null>(null), held = useRef(writes), draft = writes?.text ?? null;
  /** The press that gives it up takes the keyboard from the field as well, before that is drawn anew: what is left then counts, and not what was drawn. */
  const write = (next: typeof writes): void => { held.current = next; setWrites(next); };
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
  const efforts = [{ value: "", label: w.default }, ...(rawEffort !== "" && !rawLevels.some((e) => e.id === rawEffort) ? [{ value: rawEffort, label: rawEffort }] : []), ...rawLevels.map((e) => ({ value: e.id, label: e.label || e.id }))];
  const models = [{ value: "", label: w.default }, ...(rawModel !== "" && !modelChoices.some((m) => m.id === rawModel) ? [{ value: rawModel, label: rawModel }] : []), ...modelChoices.map((m) => ({ value: m.id, label: m.label || m.id }))];
  const pickModel = (v: string): void => { const next = listed.find((m) => m.id === v), drops = rawEffort !== "" && cap.efforts.includes(rawEffort) && next?.efforts && !next.efforts.some((e) => e.id === rawEffort); onSave(drops ? { model: v, effort: "" } : { model: v }); };
  /** `meant`: Enter says that it is to be this one, also where it is the first one again. Who only leaves the field has changed nothing then. */
  const commit = (meant: boolean): void => { const { current } = held, clean = current?.text.trim(); if (!current || clean === undefined || (clean !== "" && !MODEL_NAME.test(clean))) return; write(null); if (current.typed && (meant || clean !== current.from) && clean !== rawModel) onSave({ model: clean }); };
  const note = invalid ? <span className="text-blocked" role="alert">{w.models.invalidModel}</span> : probe === "not_installed" ? w.models.notInstalled : probe === "signed_out" ? w.models.signedOut(name) : undefined;
  const named = models.find(({ value }) => value === rawModel)?.label ?? rawModel, heading = (text: string) => <p className="px-2 pt-1 pb-1.5 text-xs font-semibold text-dim" aria-hidden="true">{text}</p>;
  return <span {...shows("preference_model")} className="grid min-w-0"><span className={OF_LINE} aria-hidden="true">{w.models.model}</span>
    <Popover.Root>
      <Popover.Trigger aria-label={`${name} · ${hasEffort ? w.models.both : w.models.model}: ${[named, hasEffort && efforts.find(({ value }) => value === rawEffort)?.label].filter(Boolean).join(", ")}`} className={`${BTN} w-full justify-between! font-normal sheet:text-base`}>
        <span className="flex min-w-0 items-baseline gap-2"><span className="truncate">{named}</span>{rawEffort !== "" && <span className="flex-none text-xs text-dim">{efforts.find(({ value }) => value === rawEffort)?.label}</span>}</span><ChevronsUpDown size={14} className="flex-none text-dim" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal><Popover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={12} className="z-50"><Popover.Popup aria-label={`${name} · ${hasEffort ? w.models.both : w.models.model}`} className="flex max-h-(--available-height) w-72 flex-col gap-2 overflow-y-auto rounded-lg border border-hair-strong bg-pop p-2 shadow-menu outline-none">
        <div>{heading(w.models.model)}
          {modelChoices.length > 0 && <div role="radiogroup" aria-label={`${name} · ${w.models.model}`} onKeyDown={stepRadio} className="scrolls flex max-h-72 flex-col overflow-y-auto">{models.map(({ value, label }, i) => <button key={value} type="button" role="radio" aria-checked={value === rawModel} tabIndex={value === rawModel || i === 0 && !models.some((m) => m.value === rawModel) ? 0 : -1} disabled={disabled} onClick={() => { write(null); if (value !== rawModel) pickModel(value); }} className={`flex min-h-8.5 items-center justify-between gap-2 rounded-md px-2 text-left text-sm hover:bg-hover touch:min-h-11 ${value === rawModel ? "font-medium text-strong" : "text-text"}`}><span className="min-w-0 truncate">{label}</span>{value === rawModel && <Check size={14} className="flex-none text-accent" aria-hidden="true" />}</button>)}</div>}
          {/* only where the agent tells of none is there something to write */}
          {modelChoices.length === 0 && <input className={`${INPUT} w-full`} value={draft ?? rawModel} placeholder={w.default} aria-label={`${name} · ${w.models.model}`} aria-invalid={invalid || undefined} disabled={disabled} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => write({ text: e.target.value, from: writes?.from ?? rawModel, typed: true })} onBlur={() => commit(false)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(true); } if (e.key === "Escape" && draft !== null) { e.stopPropagation(); write(null); } }} />}
          {note && <p className="px-2 pt-1.5 text-xs text-dim wrap-anywhere">{note}</p>}</div>
        {hasEffort && <div className="border-t border-hair pt-2">{heading(w.models.effort)}<div role="radiogroup" aria-label={`${name} · ${w.models.effort}`} onKeyDown={stepRadio} className="flex flex-wrap gap-1 px-1">{efforts.map(({ value, label }) => <button key={value} type="button" role="radio" aria-checked={value === rawEffort} tabIndex={value === rawEffort ? 0 : -1} disabled={disabled} onClick={() => { if (value !== rawEffort) onSave({ effort: value }); }} className={`min-h-8 rounded-md px-2.5 text-sm touch:min-h-11 ${value === rawEffort ? "bg-hover font-medium text-strong" : "text-dim hover:bg-hover hover:text-text"}`}>{label}</button>)}</div></div>}
      </Popover.Popup></Popover.Positioner></Popover.Portal>
    </Popover.Root>
  </span>;
}

/** The limits of the plans, and under them the fold of the page, in which `children` stand last. */
function Usage({ pcs, own, watchOnly, said, w, children }: { children: ReactNode; pcs: readonly PcView[]; own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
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
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const keep = (use: Use, name: SettingName, value: unknown): void => { used(use); set(name, value, own); };
  const rest = <>
    {usageOn && (remotes.length > 0 || unknownSource) && <Row measure="preference_usage_source" mark={<Monitor size={16} className="text-dim" />} label={w.usage.readFrom} help={<>{w.usage.readFromDesc} {scope}</>} wide state={away.length > 0 && w.usage.notRead(away.join(", "))}><Choice label={w.usage.readFrom} value={selectedSource} disabled={disabled} options={sourceOpts} onChange={(v) => keep("preference_usage_source", "usageSource", v)} /></Row>}
    {usageOn && <Row measure="preference_usage_sort" mark={<ArrowDownWideNarrow size={16} className="text-dim" />} label={w.usage.sortAccounts} help={<>{w.usage.sortAccountsDesc} {scope}</>} wide undo={sort !== "manual" && !disabled && (() => keep("preference_usage_sort", "usageSort", "manual"))}><Segmented label={w.usage.sortAccounts} value={sort} disabled={disabled} onChange={(v) => keep("preference_usage_sort", "usageSort", v)} options={[{ value: "manual", label: w.usage.savedOrder }, { value: "remaining", label: w.usage.mostLeft }, { value: "used", label: w.usage.mostUsed }]} /></Row>}
    {statusline?.supported && <SwitchRow mark={<SquareTerminal size={16} className="text-dim" />} label={w.usage.statusline} help={w.usage.statuslineDesc} checked={statusline.installed} disabled={disabled || slBusy} onChange={(v) => void toggleSl(v)} />}
    {slErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{slErr}</p>}
    <SwitchRow measure="preference_go_on" mark={<RotateCw size={16} className="text-dim" />} label={w.usage.goOn} help={<>{w.usage.goOnNote} {w.usage.goOnDesc} {scope}</>} usual={false} checked={sharedValue("goOnAfterLimit") === true} disabled={disabled} onChange={(v) => keep("preference_go_on", "goOnAfterLimit", v)} />
  </>;
  return <>
    <Card group="usage">
    <SwitchRow measure="preference_usage" mark={<Gauge size={16} className="text-dim" />} label={w.usage.planLimits} help={<>{w.usage.planLimitsDesc} {scope} {usageOn && said.reloadUsage}</>} checked={usageOn} disabled={disabled} onChange={(v) => keep("preference_usage", "showUsage", v)} />
    {usageOn && <>
      {/* the agents whose limits are shown, once what knows them is here */}
        <div ref={setSlot} className="empty:hidden" />
      <Row measure="preference_usage_limit" mark={<Timer size={16} className="text-dim" />} label={w.usage.limitShown} help={<>{w.usage.limitShownDesc} {scope}</>} wide undo={glance === "week" && !disabled && (() => keep("preference_usage_limit", "usageGlance", "session"))}><Segmented label={w.usage.limitShown} value={glance} disabled={disabled} onChange={(v) => keep("preference_usage_limit", "usageGlance", v)} options={[{ value: "week", label: w.usage.weekly }, { value: "session", label: w.usage.session }]} /></Row>
      <Row measure="preference_usage_count" mark={<Percent size={16} className="text-dim" />} label={w.usage.counts} wide undo={count !== "left" && !disabled && (() => keep("preference_usage_count", "usageCount", "left"))}><Segmented label={w.usage.counts} value={count} disabled={disabled} onChange={(v) => keep("preference_usage_count", "usageCount", v)} options={[{ value: "left", label: w.usage.remaining }, { value: "used", label: w.usage.used }]} /></Row>
    </>}
  </Card>
    {accounts ? <accounts.Accounts own={own} watchOnly={watchOnly} lists={usageOn} more={said.more} title={said.groups.usage} rest={rest} into={slot}>{children}</accounts.Accounts> : <Awaited part={useAccounts} />}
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
    : move && !move.available ? <button type="button" {...use("move_install")} className={BTN} disabled={disabled || installs} onClick={() => void install()}>{part.say(installs ? "Installing…" : "Install and move…")}</button>
    : earlier && !unfinished ? <button type="button" className={BTN} disabled>{part.say("Move…")}</button>
    : <button type="button" {...use("move_open")} className={BTN} disabled={disabled} onClick={() => setShowsMove(true)}>{part.say(earlier ? "See the last move…" : move?.status?.state === "waiting" ? "Waiting…" : move?.status?.state === "moving" ? "Moving…" : "Move…")}</button>;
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
          return <Row key={rt} label={rt === "herdr" ? "herdr TUI" : rt} help={rt === "herdr-core" ? w.runtime.coreDesc : w.runtime.tuiDesc} state={tuiOff ? <span className="text-dim">{w.runtime.tuiNotRunning}</span> : moves && rt === "herdr-core" && !move.available && move.install && <span className="text-dim">{w.runtime.installAndMoveDesc(move.install.version)}</span>}>
            {parts && <span className="text-sm text-strong tabular-nums">{parts}</span>}{moves && rt === "herdr-core" ? moveButton : rt === target && (rt === "herdr-core" && asksMove && !looked ? <button type="button" className={BTN} disabled aria-busy="true">{w.runtime.move}</button> : <button type="button" {...use("settings_runtime")} className={BTN} disabled={disabled} onClick={() => setConfirming(rt)}>{w.runtime.useThis}</button>)}
          </Row>;
        })}
        {part && looked && earlier && !showsMove && <part.Earlier own={own} previous={earlier} hears={setMove} />}
        {onCore && health?.herdr?.restore_screen && <SwitchRow label={w.runtime.keepLastScreen} help={w.runtime.keepLastScreenDesc} usual={false} checked={sharedValue("restoreLostScreen") === true} disabled={disabled} onChange={(v) => set("restoreLostScreen", v, own)} />}
        {onCore && core?.login_env_missing && <p className="px-4 py-2.5 text-xs text-dim">{w.runtime.loginEnvMissing}</p>}
        {hint && <p className="px-4 py-2.5 text-xs text-dim">{hint}</p>}
        {switchErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{switchErr}</p>}
      </>}
    </Card>
    {others.length > 0 && <Card title={w.runtime.otherPcs}>{others.map((p) => { const info = pcOf(p); return <Row key={p.address} label={p.name || p.address}><span className="text-sm text-dim tabular-nums">{p.connection !== "live" ? w.offline : [info?.runtime, info?.version].filter(Boolean).join(" ") || "—"}</span></Row>; })}</Card>}
    {part && move && showsMove && <part.Move own={own} answer={move} hears={setMove} moved={() => { if (!onCore) setRestarting("herdr-core"); }} onSwitch={() => { setShowsMove(false); setConfirming("herdr-core"); }} onClose={() => setShowsMove(false)} />}
    {confirming && <Sure title={confirming === "herdr-core" ? w.runtime.switchToCoreTitle : w.runtime.switchToTuiTitle} text={`${confirming === "herdr-core" ? w.runtime.switchToCoreBody : w.runtime.switchToTuiBody}${confirming === "herdr" && facts?.tui.running === false ? ` ${w.runtime.switchTuiOff}` : ""}`} yes={w.runtime.switchAndRestart} busy={switching} act={() => void doSwitch(confirming)} onClose={() => setConfirming(null)} />}
  </>;
}

function ExperimentalPage({ own, watchOnly, said, w }: { own: PcView; watchOnly: boolean; said: SettingsWords; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.itself, disabled = watchOnly || own.connection !== "live", e = w.experimental;
  const shared = (label: string, desc: string, key: SettingName) => <SwitchRow label={label} help={<>{desc} {w.scopeAllDevices(pcName)}</>} usual={false} checked={sharedValue(key) === true} disabled={disabled} onChange={(v) => set(key, v, own)} />;
  return <>
    <Unreached pc={own} gone={w.pcOffline} itself={w.runtime.itself} />
    <Card>
      {shared(said.rows.namedGroups.label, said.rows.namedGroups.help, "agentNamedGroups")}
      {sharedValue("agentNamedGroups") === true && <Found text={[said.rows.namedGroups.label, said.rows.namedGroups.help]}><GroupNames own={own} disabled={disabled} w={e} /></Found>}
      {shared(e.agentLocks, e.agentLocksDesc, "agentLocks")}
      <SwitchRow label={said.terminal.codexDrag} help={said.help.codexDrag} usual={false} checked={terminalSettings.codexDrag} onChange={(v) => set("codexDrag", v, own)} />
    </Card>
    <Card group="experimental-agents" title={said.groups.agents}>
      <SwitchRow label={e.ompSides} help={e.ompSidesDesc} usual={false} checked={chatSettings.sides} onChange={(v) => set("composerBtw", v, own)} />
      {shared(e.opencodeParentEnds, e.opencodeParentEndsDesc, "opencodeParentEnds")}
      {shared(e.ompHeldFiles, e.ompHeldFilesDesc, "ompHeldFiles")}
    </Card>
  </>;
}

export function AgentSettingsPages({ page, pcs, own, watchOnly, said }: { page: AgentSettingsPageId; pcs: readonly PcView[]; own: PcView; watchOnly: boolean; said: SettingsWords }) {
  const w = useWords();
  useStands(w !== null);
  if (!w) return <p className="px-4 py-3 text-xs text-dim" role="status">…</p>;
  if (page === "agents") return <AgentsPage pcs={pcs} own={own} watchOnly={watchOnly} said={said} w={w} />;
  if (page === "browser") return <BrowserPage own={own} watchOnly={watchOnly} said={said} w={w} />;
  if (page === "runtime") return <RuntimePage pcs={pcs} own={own} watchOnly={watchOnly} w={w} />;
  return <ExperimentalPage own={own} watchOnly={watchOnly} said={said} w={w} />;
}

