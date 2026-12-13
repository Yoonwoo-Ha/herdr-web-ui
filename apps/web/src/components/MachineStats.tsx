import { machineOnline } from "../lib/relay/pcSession.ts";
import { Fragment, useEffect, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SystemDisk, SystemGpu, SystemReport } from "../../../../packages/protocol/system.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pcLoadOn, useSettings } from "../lib/settings.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";
import { useSystemStats } from "../lib/system.ts";
import { formatBytes, formatPercentValue, formatUptime, fullestDisk, SYSTEM_HIGH_PERCENT } from "../lib/systemReport.ts";
import { cn } from "./ui/cn.ts";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { UiMeterBar, type MeterTone } from "./ui/Meter.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

/** local patch 3: the busiest GPU, the one figure the meters and the status bar give for them all */
const busiestGpu = (gpus: readonly SystemGpu[] | undefined): SystemGpu | undefined =>
  gpus?.reduce<SystemGpu | undefined>((most, gpu) => most === undefined || gpu.percent > most.percent ? gpu : most, undefined);

const POPOVER_MARGIN = 8;
const POPOVER_GAP = 6;
const SYSTEM_WARN_PERCENT = 70;

const isHigh = (percent: number | null): boolean => percent !== null && Math.round(percent) >= SYSTEM_HIGH_PERCENT;
const isWarn = (percent: number | null): boolean => percent !== null && !isHigh(percent) && Math.round(percent) >= SYSTEM_WARN_PERCENT;
const meterTone = (percent: number | null): MeterTone =>
  percent === null ? "stale" : isHigh(percent) ? "danger" : isWarn(percent) ? "warn" : "ok";

function Meter({ label, percent, caption }: { label: string; percent: number | null; caption?: string | undefined }) {
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const high = isHigh(percent);
  const warn = isWarn(percent);
  const text = formatPercentValue(percent);
  return <span className={cn("stats-meter flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-1", high && "is-high", warn && "is-warn")}>
    <span className="stats-meter-label min-w-0 max-w-full truncate font-medium text-text">{label}</span>
    <span className="ml-auto inline-flex shrink-0 items-baseline gap-2 tabular-nums">
      {caption && <span className="text-text-dim">{caption}</span>}
      <span className={cn("stats-meter-value text-right font-semibold", high ? "text-status-blocked" : warn ? "text-notice" : "text-text-strong")}>{text}</span>
    </span>
    <UiMeterBar
      value={value}
      size="xs"
      tone={meterTone(percent)}
      label={label}
      valueText={caption ? `${text} (${caption})` : text}
      className="stats-bar flex-[1_0_100%]"
    />
  </span>;
}

function DiskRow({ disk }: { disk: SystemDisk }) {
  const high = isHigh(disk.percent);
  const warn = isWarn(disk.percent);
  const bytes = `${formatBytes(disk.used)} / ${formatBytes(disk.total)}`;
  return <li className="stats-disk grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
    <span className="stats-disk-path truncate text-text-dim" title={disk.path}>{disk.path}</span>
    <span className={cn("stats-disk-size text-right tabular-nums", high ? "text-status-blocked" : warn ? "text-notice" : "text-text")}>{bytes}</span>
    <span className={cn("stats-meter col-span-full flex min-w-0 flex-1", high && "is-high", warn && "is-warn")}>
      <UiMeterBar
        value={disk.percent}
        size="xs"
        tone={meterTone(disk.percent)}
        label={disk.path}
        valueText={`${Math.round(disk.percent)}% (${bytes})`}
        className="stats-bar flex-1"
      />
    </span>
  </li>;
}

export function MachineStats({ report }: { report: SystemReport }) {
  const t = useT();
  const disk = fullestDisk(report.disks);
  const gpu = busiestGpu(report.gpus);
  const showDiskSummary = disk !== null && report.disks.length > 1;
  return <UiFrame className="machine-stats">
    <UiFramePanel padded className="machine-stats-meters flex flex-col gap-2.5">
      <Meter label={t("CPU")} percent={report.cpu_percent} />
      {report.memory && (
        <Meter
          label={t("Memory")}
          percent={report.memory.percent}
          caption={`${formatBytes(report.memory.used)} / ${formatBytes(report.memory.total)}`}
        />
      )}
      {gpu && <Meter label={t("GPU")} percent={gpu.percent} />}
      {showDiskSummary && <Meter label={t("Disk")} percent={disk.percent} />}
    </UiFramePanel>
    <UiFramePanel padded className="stats-detail flex flex-col gap-2.5">
      <dl className="stats-facts m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [&_dd]:m-0 [&_dd]:wrap-anywhere [&_dd]:tabular-nums [&_dd]:text-text [&_dt]:text-text-dim">
        {report.gpus?.map((gpu, index) => <Fragment key={index}><dt title={gpu.name}>{t("GPU")}{report.gpus!.length > 1 ? ` ${index}` : ""}</dt><dd>{formatPercentValue(gpu.percent)} · {formatBytes(gpu.memory_used)} / {formatBytes(gpu.memory_total)}</dd></Fragment>)}
        {report.load && <><dt title={t("Load average over 1, 5 and 15 minutes")}>{t("Load")}</dt><dd>{report.load.map((n) => n.toFixed(2)).join(" · ")}<span className="stats-cores text-text-dim"> · {t("{count} cores", { count: report.cpu_count })}</span></dd></>}
        <dt>{t("Uptime")}</dt><dd>{formatUptime(report.uptime_s, t)}</dd>
      </dl>
      {report.disks.length > 0 && <ul className="stats-disks m-0 flex list-none flex-col gap-2 border-t border-border-hairline pt-2 p-0" aria-label={t("Disks")}>{report.disks.map((entry) => <DiskRow key={entry.path} disk={entry} />)}</ul>}
    </UiFramePanel>
  </UiFrame>;
}

function spoken(t: Translate, report: SystemReport): string {
  const disk = fullestDisk(report.disks);
  const gpu = busiestGpu(report.gpus);
  return [
    t("CPU {value}", { value: report.cpu_percent === null ? t("Not measured") : formatPercentValue(report.cpu_percent) }),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(gpu ? [t("GPU {value}", { value: formatPercentValue(gpu.percent) })] : []),
    ...(disk ? [t("Disk {value}", { value: formatPercentValue(disk.percent) })] : []),
  ].join(", ");
}

export function formatPcLoad(t: Translate, report: SystemReport): string | null {
  const disk = fullestDisk(report.disks);
  const gpu = busiestGpu(report.gpus);
  const parts = [
    ...(report.cpu_percent !== null ? [t("CPU {value}", { value: formatPercentValue(report.cpu_percent) })] : []),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(gpu ? [t("GPU {value}", { value: formatPercentValue(gpu.percent) })] : []),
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
        className="pc-load-popover flex w-[min(320px,calc(100vw-var(--space-4)))] max-h-[min(var(--available-height),calc(var(--app-height,100dvh)-160px))] flex-col gap-2 overflow-y-auto overscroll-contain p-3 text-xs leading-[var(--lh-tight)] whitespace-normal"
      >
        <header className="pc-load-popover-head flex items-center justify-between gap-2 px-0.5 text-sm font-semibold tracking-[var(--tracking-tight)] text-text-strong">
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
