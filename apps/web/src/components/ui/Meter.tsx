import { Meter } from "@base-ui/react/meter";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "./cn.ts";

export type MeterSize = "xs" | "sm" | "md";
export type MeterTone = "ok" | "working" | "warn" | "danger" | "stale";

const TRACK_SIZE: Record<MeterSize, string> = {
  xs: "h-[4px]",
  sm: "h-[6px]",
  md: "h-[8px]",
};

const INDICATOR_TONE: Record<MeterTone, string> = {
  ok: "bg-primary",
  working: "bg-status-working",
  warn: "bg-notice",
  danger: "bg-status-blocked",
  stale: "bg-text-dim",
};

const TRACK_BASE = "relative w-full overflow-hidden rounded-pill bg-switch-track shadow-inset";
const INDICATOR_BASE =
  "h-full rounded-pill transition-[width] duration-[var(--dur-base)] ease-out motion-reduce:transition-none";

/**
 * Normalizes a meter reading to `[0, 100]` with CodexBar edge rounding:
 * values below `0.5%` render empty (`0`), and `>= 99.5%` snap full (`100`).
 */
export function clampMeterPercent(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value) || max <= min) return 0;
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  if (pct < 0.5) return 0;
  if (pct >= 99.5) return 100;
  return pct;
}

export interface UiMeterBarProps extends ComponentPropsWithRef<"div"> {
  value: number;
  min?: number | undefined;
  max?: number | undefined;
  size?: MeterSize | undefined;
  tone?: MeterTone | undefined;
  /** Accessible label for standalone bars. Omit when decorative beside a labelled row. */
  label?: string | undefined;
  valueText?: string | undefined;
  indicatorClassName?: string | undefined;
}

/** Pure grooved meter bar for compact inline rows without Base UI Root overhead. */
export function UiMeterBar({
  value,
  min = 0,
  max = 100,
  size = "sm",
  tone = "ok",
  label,
  valueText,
  className,
  indicatorClassName,
  ...props
}: UiMeterBarProps) {
  const pct = clampMeterPercent(value, min, max);
  const a11y =
    label !== undefined
      ? {
          role: "meter" as const,
          "aria-label": label,
          "aria-valuemin": min,
          "aria-valuemax": max,
          "aria-valuenow": value,
          ...(valueText === undefined ? {} : { "aria-valuetext": valueText }),
        }
      : { "aria-hidden": true as const };

  return (
    <div className={cn(TRACK_BASE, TRACK_SIZE[size], className)} {...a11y} {...props}>
      <span
        className={cn("block", INDICATOR_BASE, INDICATOR_TONE[tone], indicatorClassName)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export interface UiMeterProps extends Omit<Meter.Root.Props, "className" | "children"> {
  size?: MeterSize | undefined;
  tone?: MeterTone | undefined;
  label?: ReactNode | undefined;
  valueLabel?: ReactNode | undefined;
  showValue?: boolean | undefined;
  className?: string | undefined;
  trackClassName?: string | undefined;
  indicatorClassName?: string | undefined;
  children?: ReactNode | undefined;
}

/** Full accessible meter backed by `@base-ui/react/meter` with grooved track and CodexBar edge rounding. */
export function UiMeter({
  value,
  min = 0,
  max = 100,
  size = "sm",
  tone = "ok",
  label,
  valueLabel,
  showValue = false,
  className,
  trackClassName,
  indicatorClassName,
  children,
  ...props
}: UiMeterProps) {
  const pct = clampMeterPercent(value, min, max);
  const hasHeader = label !== undefined || valueLabel !== undefined || showValue;

  return (
    <Meter.Root
      value={value}
      min={min}
      max={max}
      className={cn("flex flex-col gap-[var(--space-1)]", className)}
      {...props}
    >
      {hasHeader && (
        <div className="flex items-baseline justify-between gap-[var(--space-2)]">
          {label !== undefined && (
            <Meter.Label className="min-w-0 truncate text-meta font-medium text-text">
              {label}
            </Meter.Label>
          )}
          {valueLabel !== undefined ? (
            <span className="shrink-0 text-meta text-text-dim tabular-nums">{valueLabel}</span>
          ) : (
            showValue && <Meter.Value className="shrink-0 text-meta text-text-dim tabular-nums" />
          )}
        </div>
      )}
      <Meter.Track className={cn(TRACK_BASE, TRACK_SIZE[size], trackClassName)}>
        <Meter.Indicator
          className={cn(INDICATOR_BASE, INDICATOR_TONE[tone], indicatorClassName)}
          style={{ width: `${pct}%` }}
        />
      </Meter.Track>
      {children}
    </Meter.Root>
  );
}
