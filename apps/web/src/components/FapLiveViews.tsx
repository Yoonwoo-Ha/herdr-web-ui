import { AppWindow, ArrowLeft, MonitorPlay, ScreenShare, Square, Terminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { FAP_WHOLE_THREAD } from "../../../../packages/protocol/fap-terminal.ts";
import { VIEW_LIMIT, type BrowserSnapshot, type ViewIdentity, type ViewSnapshot } from "../../../../packages/protocol/fap-views.ts";
import { createWebOvisTransport } from "../lib/api-request-id.ts";
import { displayPeer, viewClient, type Display, type ViewCall } from "../lib/fap/live-views.ts";
import type { UseFapThreadOptions } from "../lib/fap/useFapThread.ts";
import { useT } from "../lib/i18n.ts";
import type { FapTab } from "../lib/useFapSurface.ts";
import { usePageVisible } from "../lib/visibility.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";
import type { ShowFapTerminal } from "./FapTerminalJump.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

const button = "btn min-h-[var(--bar-control-h)] h-auto pointer-coarse:min-h-[var(--touch-target)] px-[var(--space-2)] py-0 text-xs";
const info = "px-[var(--space-3)] py-[var(--space-2)] text-meta text-text-dim";
type Props = Pick<UseFapThreadOptions, "transport" | "client"> & {
  bootId: string;
  tabs: readonly FapTab[];
  selected?: string | undefined;
  onShowTerminal?: ShowFapTerminal | undefined;
  onBack: () => void;
  onThread: (tab: FapTab) => void;
};

export function useViewsAvailable(bootId: string | undefined, options: Pick<Props, "transport" | "client">) {
  const { client, transport } = options;
  const [enabled, setEnabled] = useState<string>();
  useEffect(() => {
    setEnabled(undefined);
    if (!bootId) return;
    const abort = new AbortController();
    const call = viewClient(client?.transport ?? createWebOvisTransport(transport));
    void call<{ enabled: boolean }>({ bootId, action: "available" }, abort.signal).then(value => {
      if (!abort.signal.aborted && value.enabled) setEnabled(bootId);
    }, () => undefined);
    return () => abort.abort();
  }, [bootId, client, transport]);
  return !!bootId && enabled === bootId;
}

interface Source { call: ViewCall; identity: ViewIdentity }

function Page({ call, identity, snapshot }: Source & { snapshot: ViewSnapshot }) {
  const t = useT();
  const visible = usePageVisible();
  const [frame, setFrame] = useState<BrowserSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ref = snapshot.browser_ref!;
  const lifetime = snapshot.terminal!.lifetime;
  const target = useMemo(() => ({ ...identity, panelId: ref.panel_id, instanceId: ref.instance_id,
    controlId: ref.control_id, lifetime }), [identity, ref.panel_id, ref.instance_id, ref.control_id, lifetime]);
  const show = useCallback((next: BrowserSnapshot) => {
    setFrame(last => !last || last.state.seq <= next.state.seq ? next : last);
  }, []);
  const queue = useRef(Promise.resolve());
  const live = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!visible) return;
    const abort = new AbortController();
    live.current = abort;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      try {
        const value = await call<BrowserSnapshot>({ ...target, action: "frame" }, abort.signal);
        if (abort.signal.aborted) return;
        show(value);
        setFailed(false);
        timer = setTimeout(() => void next(), 650);
      } catch { if (!abort.signal.aborted) { setFailed(true); abort.abort(); } }
    };
    void next();
    return () => { clearTimeout(timer); abort.abort(); live.current = null; setFrame(null); };
  }, [call, target, visible, show, attempt]);
  const send = (input?: PersonInput) => {
    const abort = live.current;
    if (!abort || abort.signal.aborted) return;
    queue.current = queue.current.then(async () => {
      if (abort.signal.aborted) return;
      const value = await call<BrowserSnapshot>({ ...target, action: input ? "input" : "handBack", input }, abort.signal);
      if (!abort.signal.aborted) show(value);
    }).catch(() => { if (!abort.signal.aborted) { setFailed(true); abort.abort(); } });
  };
  if (failed) return <div className={info} role="alert">{t("Worker view unavailable")}{" "}
    <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>{t("Check again")}</button>
  </div>;
  if (!frame || !visible) return <p className={info}>{t("Starting the agent's browser…")}</p>;
  return <BrowserControlView state={frame.state} onInput={send} onHandBack={() => send()} />;
}

function Desktop({ identity, call, snapshot }: Source & { snapshot: ViewSnapshot }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const peer = useRef<Display | null>(null);
  const active = useRef(0);
  const [mode, setMode] = useState<"off" | "selecting" | "publishing" | "watching" | "failed">("off");
  const share = snapshot.desktop_ref?.share_id;
  const [viaHost, setViaHost] = useState(false);
  const [picture, setPicture] = useState<string | null>(null);
  const preview = share ? snapshot.preview : viaHost;
  const watching = useRef<string | undefined>(undefined);
  const end = useCallback(() => {
    active.current++;
    peer.current?.close();
    peer.current = null;
    setPicture(null);
    setMode("off");
  }, []);
  useEffect(() => () => { active.current++; peer.current?.close(); }, []);
  useEffect(() => { if (mode === "watching" && watching.current !== share) end(); }, [mode, share, end]);
  const start = async () => {
    const generation = ++active.current;
    setMode("selecting");
    try {
      const media = share ?? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!video.current || active.current !== generation) {
        if (typeof media !== "string") media.getTracks().forEach(track => track.stop());
        return;
      }
      setMode(share ? "watching" : "publishing");
      watching.current = share;
      peer.current = displayPeer(call, identity, video.current, media, failed => {
        if (active.current === generation) { setPicture(null); setMode(failed ? "failed" : "off"); }
      }, preview ? setPicture : undefined);
    } catch { if (active.current === generation) setMode("failed"); }
  };
  const running = mode === "publishing" || mode === "watching";
  if (!running && !share && !snapshot.local) return null;
  return <div className="border-t border-border-hairline">
    <div className="flex flex-wrap items-center gap-[var(--space-2)] p-[var(--space-2)]">
      {running ? <button type="button" className={button} onClick={end}><Square size={13} />
        {mode === "publishing" ? t("Stop sharing") : t("Stop watching")}</button>
        : <button className={button} type="button" onClick={() => void start()} disabled={mode === "selecting" ||
          (!share && !navigator.mediaDevices?.getDisplayMedia) || (!preview && typeof RTCPeerConnection === "undefined")}>
          <ScreenShare size={15} />{share ? t("Watch shared screen") : t("Share a window or screen")}</button>}
      <span className="text-meta text-text-dim">{t("View only · Direct owner connections")}</span>
      {!running && !share && <label className="flex items-center gap-2 text-meta text-text-dim">
        <input type="checkbox" checked={viaHost} disabled={mode === "selecting"} onChange={event => setViaHost(event.target.checked)} />
        {t("Send preview frames through this Ovis host instead of direct video")}</label>}
      {preview && (running || share) && <span className="text-meta text-text-dim">{t("Preview via host")}</span>}
    </div>
    {mode === "failed" && <p className={info} role="alert">{t("Could not share or connect to this screen")}</p>}
    <video className="w-full bg-[var(--droplet-bg)]" hidden={!running || (mode === "watching" && !!preview)} ref={video} muted autoPlay playsInline />
    {mode === "watching" && picture && <img data-testid="view-preview" className="w-full" alt={t("Preview via host")} src={picture} />}
  </div>;
}

function Worker({ tab, call, identity, onShowTerminal, onThread }: Source & Pick<Props, "onThread" | "onShowTerminal"> & { tab: FapTab }) {
  const t = useT();
  const [state, setState] = useState<ViewSnapshot | null>();
  const visible = usePageVisible();
  useEffect(() => {
    if (!visible) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const value = await call<ViewSnapshot>({ ...identity, action: "read" }, abort.signal).catch(() => null);
      if (abort.signal.aborted) return;
      setState(value);
      timer = setTimeout(() => void read(), value ? 2600 : 5000);
    };
    void read();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [identity, call, visible]);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const open = async () => {
    const old = state?.terminal;
    const now = await call<ViewSnapshot>({ ...identity, action: "read" }).catch(() => null);
    if (!mounted.current) return;
    const terminal = now?.terminal;
    if (old && terminal && old.instanceId === terminal.instanceId && old.terminalId === terminal.terminalId &&
      old.paneId === terminal.paneId && old.lifetime === terminal.lifetime) onShowTerminal?.(old.paneId, old.terminalId, old.lifetime);
    else setState(null);
  };
  return <UiFramePanel className="self-start overflow-hidden" radius="lg">
    <article className="flex min-w-0 flex-col" data-live-thread={tab.id}>
      <div className="flex items-center gap-[var(--space-2)] p-[var(--space-2)]">
        <AppWindow size={16} className="shrink-0 text-text-dim" />
        <button className="min-w-0 flex-auto cursor-pointer truncate border-0 bg-transparent text-start text-sm font-medium text-text-strong hover-fine:hover:underline" type="button"
          onClick={() => onThread(tab)}>{tab.title || state?.name || tab.harness || t("Agents")}
          {!tab.title?.endsWith(tab.id.slice(-6)) && <span className="text-text-dim font-mono"> · {tab.id.slice(-6)}</span>}</button>
        {state?.terminal && onShowTerminal && <button type="button" className={button} onClick={() => void open()}>
          <Terminal size={14} />{t("Terminal")}</button>}
      </div>
      {state === null && <p role="status" className={info}>{t("Worker view unavailable")}</p>}
      {state?.browser_ref && state.terminal
        ? <Page key={state.browser_ref.control_id} snapshot={state} identity={identity} call={call} />
        : state && !state.desktop_ref && !state.report && <p className={info}>{t("Waiting for a browser controlled by this worker")}</p>}
      {state && <Desktop identity={identity} snapshot={state} call={call} />}
      {state?.report && <details className="border-t border-border-hairline p-[var(--space-3)] text-sm">
        <summary className="cursor-pointer">{t("Worker report")}</summary>
        <p className="whitespace-pre-wrap break-words">{state.report.summary}</p>
        {state.report.artifacts.map((name, index) => <code key={index} className="block break-all">{name}</code>)}
      </details>}
    </article>
  </UiFramePanel>;
}

export function FapLiveViews({ bootId, tabs, selected, client, transport, onBack, ...actions }: Props) {
  const t = useT();
  const call = useMemo(() => viewClient(client?.transport ?? createWebOvisTransport(transport)), [client, transport]);
  const [host, setHost] = useState<string | null>();
  useEffect(() => {
    const abort = new AbortController();
    void call<{ hostId: string }>({ action: "connect", bootId }, abort.signal)
      .then(result => { if (!abort.signal.aborted) setHost(result.hostId); }, () => { if (!abort.signal.aborted) setHost(null); });
    return () => abort.abort();
  }, [bootId, call]);
  const cards = useMemo(() => {
    const items = tabs.filter(tab => FAP_WHOLE_THREAD.test(tab.id)).slice().reverse();
    items.sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
    return items.slice(0, VIEW_LIMIT).map(tab => ({ tab, identity: { thread: tab.id, hostId: host ?? "", bootId } }));
  }, [tabs, selected, bootId, host]);
  return <UiFrame className="min-h-0 flex-auto gap-[var(--space-3)] overflow-auto rounded-none p-[var(--space-3)]" data-testid="fap-live-views">
    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
      <button className={button} type="button" onClick={onBack}><ArrowLeft size={15}/>{t("Back")}</button>
      <MonitorPlay className="text-accent" size={18}/><h2 className="m-0 text-sm font-semibold text-text-strong">{t("Live views")}</h2>
      <span className="text-meta text-text-dim">{t("Up to four agents")}</span>
    </div>
    {host === null && <p className={info}>{t("Worker view unavailable")}</p>}
    <div className="grid gap-[var(--space-3)]" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 26rem), 1fr))" }}>
      {host && cards.map(({ tab, identity }) => <Worker key={JSON.stringify([host, tab.id])} tab={tab} identity={identity} call={call} {...actions} />)}
    </div>
  </UiFrame>;
}
