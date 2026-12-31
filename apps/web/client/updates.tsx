import { Popover } from "@base-ui/react/popover";
import { ArrowUpCircle, Check, ChevronDown, ChevronRight, Copy, Loader2, Monitor } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AgentUpdate, AgentUpdates } from "../../../packages/wire/v1.ts";
import { handy, useBack } from "./back.ts";
import { copy } from "./copy.ts";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isOn, shownOf } from "./pcs.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { pill: (n: number) => n === 1 ? "1 update" : `${n} updates`, title: "Agent updates", update: "Update", updateAll: "Update all", waiting: "Waiting…", updating: "Updating…", again: "Again", showLog: "Output", hideLog: "Hide output", managed: "Update with what installed it.", foot: "Open agents keep using the old version until you restart them.", copy: "Copy", copied: "Copied", failed: "The update failed." },
  ja: { pill: (n: number) => `更新 ${n} 件`, title: "エージェントの更新", update: "更新", updateAll: "すべて更新", waiting: "待機中…", updating: "更新中…", again: "再試行", showLog: "出力を表示", hideLog: "出力を隠す", managed: "インストールしたツールで更新してください。", foot: "開いているエージェントは、再起動するまで古いバージョンのまま動きます。", copy: "コピー", copied: "コピーしました", failed: "更新できませんでした。" },
  zh: { pill: (n: number) => `${n} 个更新`, title: "Agent 更新", update: "更新", updateAll: "全部更新", waiting: "等待中…", updating: "正在更新…", again: "重试", showLog: "显示输出", hideLog: "隐藏输出", managed: "请用当初安装它的工具更新。", foot: "已打开的 Agent 在重启之前会继续使用旧版本。", copy: "复制", copied: "已复制", failed: "更新失败。" },
  ko: { pill: (n: number) => `업데이트 ${n}`, title: "에이전트 업데이트", update: "업데이트", updateAll: "모두 업데이트", waiting: "대기 중…", updating: "업데이트 중…", again: "다시", showLog: "마지막 출력", hideLog: "출력 숨기기", managed: "설치한 도구로 직접 업데이트하세요.", foot: "열려 있는 에이전트는 다시 시작할 때까지 이전 버전으로 계속 돌아가요.", copy: "복사", copied: "복사함", failed: "업데이트하지 못했어요." },
}[language];
/** What the PC says of an update that failed, and `code` of one that ended with that. */
const ERRORS = {
  ko: { "The update timed out.": "업데이트 시간이 초과됐어요.", "Stopped because the updater asked a question.": "업데이터가 입력을 기다려 멈췄어요.", "Finished, but the installed version did not change.": "끝났지만 설치된 버전이 바뀌지 않았어요.", "Could not start the update command.": "업데이트 명령을 실행하지 못했어요.", code: (code: string) => `업데이트가 오류 코드 ${code}(으)로 끝났어요.` },
  ja: { "The update timed out.": "更新がタイムアウトしました。", "Stopped because the updater asked a question.": "更新プログラムが入力を求めたため、停止しました。", "Finished, but the installed version did not change.": "完了しましたが、インストール済みのバージョンは変わっていません。", "Could not start the update command.": "更新コマンドを実行できませんでした。", code: (code: string) => `更新がエラーコード ${code} で終了しました。` },
  zh: { "The update timed out.": "更新超时。", "Stopped because the updater asked a question.": "更新程序要求输入，因此已停止。", "Finished, but the installed version did not change.": "已完成，但安装的版本没有变化。", "Could not start the update command.": "无法运行更新命令。", code: (code: string) => `更新以错误代码 ${code} 结束。` },
} as const;
function localizeError(message: string | undefined): string {
  if (!message) return WORDS.failed;
  if (language === "en") return message;
  const code = /^Update exited with code (.+)\.$/.exec(message)?.[1], { code: ended, ...known } = ERRORS[language];
  return code ? ended(code) : (known as Readonly<Record<string, string>>)[message] ?? message;
}

const POLL_MS = 1_000, STALE_MS = 3_000, RECHECK_MS = 10 * 60_000;
const byPc = new Map<string, readonly AgentUpdate[]>(), askedAt = new Map<string, number>(), inFlight = new Map<string, boolean>(), wantFresh = new Set<string>(), staleTimers = new Map<string, ReturnType<typeof setTimeout>>(), staleTries = new Map<string, number>(), listeners = new Set<() => void>();
const isBusy = (state: AgentUpdate["state"]): boolean => state === "running" || state === "waiting";
let version = 0;
const tell = (): void => { version += 1; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Calls `ask` while the page is visible on a slow timer, resting while hidden. `beat` is true on each timer tick. */
function watchVisible(ask: (beat: boolean) => void, everyMs = RECHECK_MS, onHide?: () => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = (): void => { clearInterval(timer); timer = undefined; };
  const sync = (): void => {
    if (document.hidden) { stop(); onHide?.(); return; }
    ask(false);
    timer ??= setInterval(() => { if (!document.hidden) ask(true); }, everyMs);
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => { stop(); document.removeEventListener("visibilitychange", sync); };
}

async function loadPc(address: string, fresh: boolean, force = false): Promise<void> {
  if (!fresh && !force && askedAt.has(address) && Date.now() - askedAt.get(address)! < RECHECK_MS) return;
  if (inFlight.has(address)) { if (fresh && !inFlight.get(address)) wantFresh.add(address); return; }
  inFlight.set(address, fresh);
  try {
    const res = await fetch(`${address}/v1/updates${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json() as AgentUpdates;
    if (!Array.isArray(data?.updates)) return;
    byPc.set(address, data.updates);
    clearTimeout(staleTimers.get(address));
    staleTimers.delete(address);
    if (data.stale && !wantFresh.has(address)) {
      const tries = (staleTries.get(address) ?? 0) + 1;
      if (tries <= 2 && !document.hidden) {
        staleTries.set(address, tries);
        staleTimers.set(address, setTimeout(() => { staleTimers.delete(address); if (!document.hidden) void loadPc(address, false, true); }, STALE_MS));
      } else { staleTries.delete(address); askedAt.set(address, Date.now()); }
    } else { staleTries.delete(address); askedAt.set(address, Date.now()); }
    tell();
  } catch { /* a failed look leaves askedAt unset so a later look retries */ } finally {
    inFlight.delete(address);
    if (wantFresh.delete(address)) void loadPc(address, true);
  }
}

async function runUpdate(address: string, agent: string): Promise<void> {
  const set = (patch: Partial<AgentUpdate>): void => { byPc.set(address, (byPc.get(address) ?? []).map((row) => row.id === agent ? { ...row, ...patch } : row)); tell(); };
  const queued = (byPc.get(address) ?? []).some((row) => row.id !== agent && isBusy(row.state));
  set({ state: queued ? "waiting" : "running", error: undefined, tail: undefined });
  try {
    const res = await fetch(`${address}/v1/updates`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent }) });
    if (!res.ok) return set({ state: "failed", error: WORDS.failed });
    const data = await res.json() as AgentUpdates;
    if (Array.isArray(data?.updates)) {
      const prev = new Map((byPc.get(address) ?? []).map((row) => [row.id, row]));
      byPc.set(address, data.updates.map((row) => row.id !== agent && row.state === undefined && isBusy(prev.get(row.id)?.state) ? { ...row, state: prev.get(row.id)!.state } : row));
      tell();
    }
  } catch { set({ state: "failed", error: WORDS.failed }); }
}

/** Posts all runnable updates at once; each PC chains its own queue on the server. */
function runAll(items: readonly { address: string; id: string }[]): void {
  for (const { address, id } of items) void runUpdate(address, id);
}

interface Group { pc: PcView; rows: readonly AgentUpdate[] }

function useAgentUpdates(pcs: readonly PcView[], current: PcView | undefined, open: boolean) {
  useSyncExternalStore(subscribe, () => version);
  const visible = shownOf(pcs), scope = current && !visible.some((pc) => pc.address === current.address) ? [current, ...visible] : visible;
  const eligible = scope.filter((pc) => pc.connection === "live" && !pc.watch && !pc.twin), key = JSON.stringify(eligible.map(({ address }) => address));
  const eligibleRef = useRef(eligible);
  eligibleRef.current = eligible;

  useEffect(() => watchVisible(
    (beat) => { for (const pc of eligibleRef.current) void loadPc(pc.address, false, beat); },
    RECHECK_MS,
    () => { for (const [address, timer] of staleTimers) { clearTimeout(timer); staleTimers.delete(address); } },
  ), [key]);

  useEffect(() => {
    if (open) { for (const pc of eligibleRef.current) void loadPc(pc.address, true); return; }
    let changed = false;
    for (const pc of eligibleRef.current) {
      const rows = byPc.get(pc.address);
      if (rows?.some((row) => row.state === "done")) { byPc.set(pc.address, rows.filter((row) => row.state !== "done")); changed = true; }
    }
    if (changed) tell();
  }, [open, key]);

  const ordered = current ? [current, ...scope.filter((pc) => pc.address !== current.address)] : scope;
  const groups: Group[] = ordered.flatMap((pc) => { const rows = isOn(pc) && !pc.watch && !pc.twin ? byPc.get(pc.address) : undefined; return rows?.length ? [{ pc, rows }] : []; });
  const all = groups.flatMap(({ rows }) => rows);
  const runningPcs = groups.filter(({ pc, rows }) => pc.connection === "live" && !pc.watch && !pc.twin && rows.some((row) => isBusy(row.state))).map(({ pc }) => pc.address), runningKey = JSON.stringify(runningPcs);

  useEffect(() => {
    if (runningPcs.length === 0) return;
    const addresses = JSON.parse(runningKey) as string[];
    const timer = setInterval(() => { if (!document.hidden) for (const address of addresses) void loadPc(address, false, true); }, POLL_MS);
    return () => clearInterval(timer);
  }, [runningKey]);

  return {
    groups, pending: all.filter((row) => row.state !== "done").length, total: all.length, running: all.some((row) => isBusy(row.state)),
    runnable: groups.flatMap(({ pc, rows }) => rows.filter((row) => !row.command && !row.why && !isBusy(row.state) && row.state !== "done").map((row) => ({ address: pc.address, id: row.id }))),
    showHost: groups.length > 1 || (groups.length === 1 && current !== undefined && groups[0]!.pc.address !== current.address),
  };
}

const BTN = "inline-flex h-6 flex-none items-center justify-center gap-1 rounded-sm border border-hair-strong bg-box px-2 text-xs font-medium text-strong hover:bg-hover touch:h-9 touch:px-3";

function UpdateRow({ address, row }: { address: string; row: AgentUpdate }) {
  const [tailOpen, setTailOpen] = useState(false), [copied, setCopied] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onCopy = (): void => {
    if (row.command) void copy(row.command).then((ok) => { if (!ok) return; setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 2_000); });
  };
  return (
    <li className="px-2.5 py-2">
      <div className="flex items-center gap-2.5">
        <Mark agent={{ id: row.id, name: row.name }} size={18} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-strong">{row.name}</p>
          <p className="font-mono text-2xs leading-tight tabular-nums text-dim" dir="ltr">{row.state === "done" ? <span className="text-done">{row.installed}</span> : `${row.installed} → ${row.latest}`}</p>
        </div>
        {row.state === "running" ? <span className="flex flex-none items-center gap-1.5 text-2xs text-dim"><Loader2 size={13} className="animate-spin" />{WORDS.updating}</span>
          : row.state === "waiting" ? <span className="flex flex-none items-center text-2xs text-dim">{WORDS.waiting}</span>
          : row.state === "done" ? <span className="flex flex-none items-center text-done" aria-label={row.installed}><Check size={15} strokeWidth={2.5} /></span>
          : row.state === "failed" ? <button type="button" {...use("updates_run")} className={BTN} onClick={() => void runUpdate(address, row.id)}>{WORDS.again}</button>
          : row.command || row.why ? null : <button type="button" {...use("updates_run")} className={BTN} onClick={() => void runUpdate(address, row.id)}>{WORDS.update}</button>}
      </div>
      {(row.command || row.why) && !isBusy(row.state) && row.state !== "done" && (
        <div className="mt-1.5 pl-7">
          {row.command ? (
            <div className="flex items-center gap-1.5 rounded-sm bg-key px-2 py-1">
              <code className="min-w-0 flex-1 truncate font-mono text-2xs text-text select-all" title={row.command}>{row.command}</code>
              <button type="button" {...use("updates_copy")} className="inline-flex h-5 flex-none items-center gap-1 rounded-xs px-1.5 text-2xs font-medium text-dim hover:bg-hover hover:text-strong touch:h-7" onClick={onCopy}>
                {copied ? <Check size={11} className="text-done" /> : <Copy size={11} />}{copied ? WORDS.copied : WORDS.copy}
              </button>
            </div>
          ) : <p className="text-2xs text-dim">{WORDS.managed}</p>}
        </div>
      )}
      {row.state === "failed" && (
        <div className="mt-1.5 pl-7">
          <p className="text-2xs text-blocked">{localizeError(row.error)}</p>
          {row.tail && <>
            <button type="button" {...use("updates_log")} aria-expanded={tailOpen} className="mt-1 inline-flex items-center gap-0.5 text-2xs font-medium text-dim hover:text-strong" onClick={() => setTailOpen((was) => !was)}>
              {tailOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{tailOpen ? WORDS.hideLog : WORDS.showLog}
            </button>
            {tailOpen && <pre className="mt-1 max-h-28 overflow-auto rounded-sm bg-key p-2 font-mono text-2xs whitespace-pre-wrap wrap-anywhere text-dim">{row.tail}</pre>}
          </>}
        </div>
      )}
    </li>
  );
}

function UpdatesBody({ groups, runnable, showHost }: { groups: readonly Group[]; runnable: readonly { address: string; id: string }[]; showHost: boolean }) {
  return <>
    <header className="flex flex-none items-center gap-2 border-b border-hair px-3 py-2.5">
      <Popover.Title className="min-w-0 flex-1 truncate text-sm/tight font-semibold tracking-tight text-strong">{WORDS.title}</Popover.Title>
      {runnable.length >= 2 && <button type="button" {...use("updates_all")} className="inline-flex h-6 flex-none items-center rounded-sm bg-key px-2 text-xs font-medium text-strong hover:bg-hover touch:h-9 touch:px-3" onClick={() => runAll(runnable)}>{WORDS.updateAll}</button>}
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain bg-well p-2.5">
      {groups.map(({ pc, rows }) => (
        <section key={pc.address} className="flex flex-col gap-1">
          {showHost && <h3 className="flex items-center gap-1.5 px-1 text-2xs font-medium text-dim"><Monitor size={11} className="flex-none" /><span className="truncate">{pc.name}</span></h3>}
          <ul className="divide-y divide-hair rounded-md bg-panel">{rows.map((row) => <UpdateRow key={`${pc.address}:${row.id}`} address={pc.address} row={row} />)}</ul>
        </section>
      ))}
    </div>
    <p className="flex-none border-t border-hair px-3 py-2 text-2xs leading-tight text-dim">{WORDS.foot}</p>
  </>;
}

/** Quiet pill in the PC bottom line, left of connection status; opens a Base UI popover card. */
export function UpdatesPill({ pcs, current }: { pcs: readonly PcView[]; current: PcView }) {
  const [open, setOpen] = useState(false);
  const { groups, pending, total, running, runnable, showHost } = useAgentUpdates(pcs, current, open);
  if (open && total === 0) setOpen(false);
  useBack(() => setOpen(false), open && handy());
  if (total === 0 || (!open && pending === 0)) return null;
  return (
    <Popover.Root modal open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="flex h-5.5 flex-none items-center gap-1 rounded-full bg-key px-2 text-xs font-medium text-text tabular-nums hover:bg-hover aria-expanded:bg-hover">
        {running ? <Loader2 size={12} className="animate-spin text-dim" /> : pending === 0 ? <Check size={12} className="text-done" /> : <ArrowUpCircle size={12} className="text-dim" />}
        <span>{WORDS.pill(pending || total)}</span>
      </Popover.Trigger>
      <Popover.Portal><Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={12} className="z-10">
        <Popover.Popup className="flex max-h-[min(var(--available-height),26rem)] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-lg border border-hair-strong bg-panel shadow-menu outline-none">
          <UpdatesBody {...{ groups, runnable, showHost }} />
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
  );
}
