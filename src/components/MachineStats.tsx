import { machineOnline } from "../lib/relay/pcSession.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Machine } from "../../shared/machines.ts";
import type { SystemDisk, SystemReport } from "../../shared/system.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pcLoadOn, useSettings } from "../lib/settings.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";
import { useSystemStats } from "../lib/system.ts";
import { formatBytes, formatPercentValue, formatUptime, fullestDisk, SYSTEM_HIGH_PERCENT } from "../lib/systemReport.ts";
import "./MachineStats.css";

const POPOVER_MARGIN = 8;
const POPOVER_GAP = 6;

const high = (percent: number | null): string => percent !== null && Math.round(percent) >= SYSTEM_HIGH_PERCENT ? " is-high" : "";

function Meter({ label, percent }: { label: string; percent: number | null }) {
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return <span className={`stats-meter${high(percent)}`}>
    <span className="stats-meter-label">{label}</span>
    <span className="stats-meter-value">{formatPercentValue(percent)}</span>
    <span className="stats-bar" aria-hidden="true">
      <span style={{ width: value > 0 ? `max(3px, ${value}%)` : 0 }} />
    </span>
  </span>;
}

function DiskRow({ disk }: { disk: SystemDisk }) {
  return <li className="stats-disk">
    <span className="stats-disk-path" title={disk.path}>{disk.path}</span>
    <span className="stats-disk-size">{formatBytes(disk.used)} / {formatBytes(disk.total)}</span>
    <span className={`stats-meter${high(disk.percent)}`}>
      <span className="stats-bar" role="meter" aria-label={disk.path} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(disk.percent)}><span style={{ width: `max(3px, ${disk.percent}%)` }} /></span>
    </span>
  </li>;
}

export function MachineStats({ report }: { report: SystemReport }) {
  const t = useT();
  const disk = fullestDisk(report.disks);
  return <div className="machine-stats">
    <div className="machine-stats-meters">
      <Meter label={t("CPU")} percent={report.cpu_percent} />
      {report.memory && <Meter label={t("Memory")} percent={report.memory.percent} />}
      {disk && <Meter label={t("Disk")} percent={disk.percent} />}
    </div>
    <div className="stats-detail">
      <dl className="stats-facts">
        {report.memory && <><dt>{t("Memory")}</dt><dd>{formatBytes(report.memory.used)} / {formatBytes(report.memory.total)}</dd></>}
        {report.load && <><dt title={t("Load average over 1, 5 and 15 minutes")}>{t("Load")}</dt><dd>{report.load.map((n) => n.toFixed(2)).join(" · ")}<span className="stats-cores"> · {t("{count} cores", { count: report.cpu_count })}</span></dd></>}
        <dt>{t("Uptime")}</dt><dd>{formatUptime(report.uptime_s, t)}</dd>
      </dl>
      {report.disks.length > 0 && <ul className="stats-disks" aria-label={t("Disks")}>{report.disks.map((entry) => <DiskRow key={entry.path} disk={entry} />)}</ul>}
    </div>
  </div>;
}

function spoken(t: Translate, report: SystemReport): string {
  const disk = fullestDisk(report.disks);
  return [
    t("CPU {value}", { value: report.cpu_percent === null ? t("Not measured") : formatPercentValue(report.cpu_percent) }),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(disk ? [t("Disk {value}", { value: formatPercentValue(disk.percent) })] : []),
  ].join(", ");
}

export function formatPcLoad(t: Translate, report: SystemReport): string | null {
  const disk = fullestDisk(report.disks);
  const parts = [
    ...(report.cpu_percent !== null ? [t("CPU {value}", { value: formatPercentValue(report.cpu_percent) })] : []),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(disk ? [t("Disk {value}", { value: formatPercentValue(disk.percent) })] : []),
  ];
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Asks only while `active` (lib/system.ts), and draws nothing for a herdr-core PC (whose server runs
 * on this PC and cannot read that machine's load: server/system-stats.ts) or a PC that cannot say.
 */
export function PcLoadStatus({ machine, active = true }: { machine: Machine | null; active?: boolean }) {
  const t = useT();
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const enabled = active && machine !== null && machineOnline(machine) && machine.kind !== "hc";
  const retryKey = machine ? `${machine.state}:${machine.source_boot_id ?? ""}:${machine.herdr?.version ?? ""}` : "";
  const { report, unavailable } = useSystemStats(machine?.id ?? "local", enabled, retryKey);
  const line = enabled && !unavailable && report !== null ? formatPcLoad(t, report) : null;
  const shown = line !== null && machine !== null && report !== null;

  useEffect(() => { if (!shown) setOpen(false); }, [shown]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onEscape, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;
      const box = trigger.getBoundingClientRect();
      const pop = popover.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) {
        popover.style.removeProperty("--pc-load-left");
        popover.style.removeProperty("--pc-load-bottom");
        return;
      }
      const left = Math.max(POPOVER_MARGIN, Math.min(box.left, window.innerWidth - pop.width - POPOVER_MARGIN));
      const bottom = Math.max(POPOVER_MARGIN, window.innerHeight - box.top + POPOVER_GAP);
      popover.style.setProperty("--pc-load-left", `${Math.round(left)}px`);
      popover.style.setProperty("--pc-load-bottom", `${Math.round(bottom)}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  };

  if (!shown) return null;
  const label = t(open ? "Hide system details for {name}" : "Show system details for {name}", { name: machine.name });
  return <div className="pc-load" ref={rootRef} onBlur={onBlur}>
    <button
      ref={triggerRef}
      type="button"
      className="status-bar-item status-bar-load"
      aria-expanded={open}
      aria-controls={open ? popoverId : undefined}
      aria-label={`${label}. ${spoken(t, report)}`}
      title={label}
      onClick={() => setOpen((was) => !was)}
    >
      <span className="status-bar-text">{line}</span>
    </button>
    {/* region, not dialog: a read-only details card holds no focus and must not match PANE_COVER_SELECTOR */}
    {open && <div id={popoverId} ref={popoverRef} className="pc-load-popover" role="region" aria-label={machine.name}>
      <header className="pc-load-popover-head">
        <span className="pc-load-popover-name">{machine.name}</span>
      </header>
      <MachineStats report={report} />
    </div>}
  </div>;
}

export function PcLoadSetting({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const { settings, update } = useSettings();
  return <SettingsRow label={t("PC load in the status bar")} description={t("The selected PC's CPU, memory and fullest disk in the status bar, on this device only.")}>
    <Toggle label={t("PC load in the status bar")} checked={pcLoadOn(settings, machines)} onChange={(pcLoad) => update({ pcLoad })} />
  </SettingsRow>;
}
