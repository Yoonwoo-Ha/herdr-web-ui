import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export type BadgeTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger"
  | "accent"
  | "meta"
  | "outline";

export type BadgeSize = "default" | "compact";
export type BadgeRadius = "pill" | "sm";

export interface BadgeClassOptions {
  tone?: BadgeTone | undefined;
  size?: BadgeSize | undefined;
  radius?: BadgeRadius | undefined;
  /** Expands coarse touch target to `--touch-target` (44px) via an invisible `::after` hit box. Also applied automatically on `<button>` / `<a>`. */
  interactive?: boolean | undefined;
}

const BADGE_BASE =
  "inline-flex items-center justify-center gap-[var(--space-1)] shrink-0 whitespace-nowrap border [border-width:var(--hairline)] border-transparent font-ui font-medium leading-none [font-variant-numeric:var(--font-numeric)] contrast-more:border-border-contrast [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)]";

const BADGE_SIZE: Record<BadgeSize, string> = {
  default: "min-h-[var(--chip-h)] px-[calc(var(--space-2)-var(--hairline))] text-meta",
  compact: "min-h-[calc(var(--chip-h)-var(--space-half))] px-[calc(var(--space-1-5)-var(--hairline))] text-2xs",
};

const BADGE_RADIUS: Record<BadgeRadius, string> = {
  pill: "rounded-pill",
  sm: "rounded-sm",
};

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: "bg-elevated text-text-dim",
  info: "bg-status-working-tint text-status-working",
  success: "bg-status-done-tint text-status-done",
  warning: "bg-notice-tint text-notice",
  danger: "bg-status-blocked-tint text-status-blocked",
  accent: "bg-accent-tint text-accent",
  meta: "bg-[color-mix(in_srgb,var(--syntax-meta)_14%,transparent)] text-[var(--syntax-meta)]",
  outline: "border-border-hairline bg-transparent text-text-dim",
};

const INTERACTIVE_BASE =
  "relative cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] pointer-coarse:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:min-w-[var(--touch-target)] pointer-coarse:after:min-h-[var(--touch-target)] pointer-coarse:after:w-full pointer-coarse:after:h-full";

const INTERACTIVE_ELEMENT =
  "[:is(button,a)&]:relative [:is(button,a)&]:cursor-pointer [:is(button,a)&]:focus-visible:[outline:var(--ring)] [:is(button,a)&]:focus-visible:outline-offset-[var(--ring-offset)] pointer-coarse:[:is(button,a)&]:after:content-[''] pointer-coarse:[:is(button,a)&]:after:absolute pointer-coarse:[:is(button,a)&]:after:top-1/2 pointer-coarse:[:is(button,a)&]:after:left-1/2 pointer-coarse:[:is(button,a)&]:after:-translate-x-1/2 pointer-coarse:[:is(button,a)&]:after:-translate-y-1/2 pointer-coarse:[:is(button,a)&]:after:min-w-[var(--touch-target)] pointer-coarse:[:is(button,a)&]:after:min-h-[var(--touch-target)] pointer-coarse:[:is(button,a)&]:after:w-full pointer-coarse:[:is(button,a)&]:after:h-full";

export function badgeClasses(
  extra?: string,
  { tone = "neutral", size = "default", radius = "pill", interactive = false }: BadgeClassOptions = {},
): string {
  return cn(
    BADGE_BASE,
    BADGE_SIZE[size],
    BADGE_RADIUS[radius],
    BADGE_TONE[tone],
    interactive ? INTERACTIVE_BASE : INTERACTIVE_ELEMENT,
    extra,
  );
}

export interface UiBadgeProps extends ComponentPropsWithRef<"span"> {
  tone?: BadgeTone | undefined;
  size?: BadgeSize | undefined;
  radius?: BadgeRadius | undefined;
  interactive?: boolean | undefined;
}

export function UiBadge({
  tone = "neutral",
  size = "default",
  radius = "pill",
  interactive = false,
  className,
  ...props
}: UiBadgeProps) {
  return <span className={badgeClasses(className, { tone, size, radius, interactive })} {...props} />;
}
