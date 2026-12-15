import { machineOnline } from "../lib/relay/pcSession.ts";
import { useEffect, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SystemDisk, SystemReport } from "../../../../packages/protocol/system.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pcLoadOn, useSettings } from "../lib/settings.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";
import { useSystemStats } from "../lib/system.ts";
import { formatBytes, formatPercentValue, formatUptime, fullestDisk, SYSTEM_HIGH_PERCENT } from "../lib/systemReport.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

const POPOVER_MARGIN = 8;
const POPOVER_GAP = 6;

const isHigh = (percent: number | null): boolean => percent !== null && Math.round(percent) >= SYSTEM_HIGH_PERCENT;

function Meter({ label, percent }: { label: string; percent: number | null }) {
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const high = isHigh(percent);
  return <span className={`stats-meter${high ? " is-high" : ""} flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-1 gap-y-[3px]`}>
    <span className="stats-meter-label min-w-0 max-w-full truncate text-text-dim">{label}</span>
    <span className={`stats-meter-value text-right tabular-nums ${high ? "text-status-blocked" : "text-text"}`}>{formatPercentValue(percent)}</span>
    <span className="stats-bar h-[3px] flex-[1_0_100%] overflow-hidden rounded-pill bg-border-strong" aria-hidden="true">
      <span className={`block h-full rounded-[inherit] ${high ? "bg-status-blocked" : "bg-text-dim"}`} style={{ width: value > 0 ? `max(3px, ${value}%)` : 0 }} />
    </span>
  </span>;
}

function DiskRow({ disk }: { disk: SystemDisk }) {
  const high = isHigh(disk.percent);
  return <li className="stats-disk grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-[3px]">
    <span className="stats-disk-path truncate text-text-dim" title={disk.path}>{disk.path}</span>
    <span className="stats-disk-size text-right tabular-nums text-text">{formatBytes(disk.used)} / {formatBytes(disk.total)}</span>
    <span className={`stats-meter${high ? " is-high" : ""} col-span-full flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-1 gap-y-[3px]`}>
      <span className="stats-bar h-[3px] flex-[1_0_100%] overflow-hidden rounded-pill bg-border-strong" role="meter" aria-label={disk.path} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(disk.percent)}>
        <span className={`block h-full rounded-[inherit] ${high ? "bg-status-blocked" : "bg-text-dim"}`} style={{ width: `max(3px, ${disk.percent}%)` }} />
      </span>
    </span>
  </li>;
}

export function MachineStats({ report }: { report: SystemReport }) {
  const t = useT();
  const disk = fullestDisk(report.disks);
  return <div className="machine-stats flex flex-col gap-2 border-t border-border pt-2">
    <div className="machine-stats-meters flex flex-wrap items-end gap-2">
      <Meter label={t("CPU")} percent={report.cpu_percent} />
      {report.memory && <Meter label={t("Memory")} percent={report.memory.percent} />}
      {disk && <Meter label={t("Disk")} percent={disk.percent} />}
    </div>
    <div className="stats-detail flex flex-col gap-3 pt-1">
      <dl className="stats-facts m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [&_dd]:m-0 [&_dd]:wrap-anywhere [&_dd]:tabular-nums [&_dd]:text-text [&_dt]:text-text-dim">
        {report.memory && <><dt>{t("Memory")}</dt><dd>{formatBytes(report.memory.used)} / {formatBytes(report.memory.total)}</dd></>}
        {report.load && <><dt title={t("Load average over 1, 5 and 15 minutes")}>{t("Load")}</dt><dd>{report.load.map((n) => n.toFixed(2)).join(" · ")}<span className="stats-cores text-text-dim"> · {t("{count} cores", { count: report.cpu_count })}</span></dd></>}
        <dt>{t("Uptime")}</dt><dd>{formatUptime(report.uptime_s, t)}</dd>
      </dl>
      {report.disks.length > 0 && <ul className="stats-disks m-0 flex list-none flex-col gap-2 p-0" aria-label={t("Disks")}>{report.disks.map((entry) => <DiskRow key={entry.path} disk={entry} />)}</ul>}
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
 * on this PC and cannot read that machine's load: apps/host/services/system-stats.ts) or a PC that cannot say.
 */
export function PcLoadStatus({ machine, active = true }: { machine: Machine | null; active?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const enabled = active && machine !== null && machineOnline(machine) && machine.kind !== "hc";
  const retryKey = machine ? `${machine.state}:${machine.source_boot_id ?? ""}:${machine.herdr?.version ?? ""}` : "";
  const { report, unavailable } = useSystemStats(machine?.id ?? "local", enabled, retryKey);
  const line = enabled && !unavailable && report !== null ? formatPcLoad(t, report) : null;
  const shown = line !== null && machine !== null && report !== null;

  useEffect(() => { if (!shown) setOpen(false); }, [shown]);

  if (!shown) return null;
  const label = t(open ? "Hide system details for {name}" : "Show system details for {name}", { name: machine.name });
  return <div className="pc-load inline-flex min-w-0 flex-[0_1_auto] items-center">
    <UiPopover
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && details.reason === "escape-key") {
          const key = details.event as KeyboardEvent;
          if (key.isComposing || key.keyCode === 229) {
            details.cancel();
            return;
          }
          details.event.stopPropagation();
          triggerRef.current?.focus();
        }
        setOpen(nextOpen);
      }}
    >
      <UiPopoverTrigger
        ref={triggerRef}
        type="button"
        className="status-bar-item status-bar-load"
        aria-label={`${label}. ${spoken(t, report)}`}
        title={label}
      >
        <span className="status-bar-text">{line}</span>
      </UiPopoverTrigger>
      {/* region, not dialog: a read-only details card holds no focus and must not match PANE_COVER_SELECTOR */}
      <UiPopoverContent
        side="top"
        align="start"
        sideOffset={POPOVER_GAP}
        collisionPadding={POPOVER_MARGIN}
        role="region"
        aria-label={machine.name}
        initialFocus={false}
        finalFocus={false}
        positionerClassName="z-[var(--z-popover)]"
        className="pc-load-popover flex w-[min(320px,calc(100vw-var(--space-4)))] max-h-[min(var(--available-height),calc(var(--app-height,100dvh)-160px))] flex-col gap-2 overflow-y-auto overscroll-contain rounded-lg border border-border bg-panel px-3 pt-2 pb-3 text-xs leading-[var(--lh-tight)] whitespace-normal text-text shadow-pop"
      >
        <header className="pc-load-popover-head flex items-center justify-between gap-2 text-sm font-semibold text-text-strong">
          <span className="pc-load-popover-name truncate">{machine.name}</span>
        </header>
        <MachineStats report={report} />
      </UiPopoverContent>
    </UiPopover>
  </div>;
}

export function PcLoadSetting({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const { settings, update } = useSettings();
  return <SettingsRow label={t("PC load in the status bar")} description={t("The selected PC's CPU, memory and fullest disk in the status bar, on this device only.")}>
    <Toggle label={t("PC load in the status bar")} checked={pcLoadOn(settings, machines)} onChange={(pcLoad) => update({ pcLoad })} />
  </SettingsRow>;
}
