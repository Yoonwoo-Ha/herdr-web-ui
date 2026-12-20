import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export type ButtonVariant = "default" | "primary" | "danger" | "ghost" | "icon";
export type ButtonSize = "bar" | "sm" | "md";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** Draws a subtle border on `variant="icon"` buttons (`.icon-button.is-outlined`). */
  outlined?: boolean | undefined;
  /** Disables interaction, preserves button width, and shows a centered stepped HTML spinner (DESIGN.md §6). */
  loading?: boolean | undefined;
}

const BTN_BASE =
  "btn relative inline-flex items-center justify-center gap-2 border bg-clip-padding font-medium whitespace-nowrap no-underline cursor-pointer transition-[background-color,border-color,box-shadow,color,transform] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";

const BTN_COARSE_HIT =
  "pointer-coarse:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:min-w-[var(--touch-target)] pointer-coarse:after:min-h-[var(--touch-target)] pointer-coarse:after:w-full pointer-coarse:after:h-full";

const BTN_SIZE: Record<ButtonSize, string> = {
  md: "h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)] px-3 rounded-md text-sm",
  bar: `h-[var(--bar-control-h)] pointer-coarse:min-h-[var(--bar-control-h)] px-2.5 rounded-sm text-meta ${BTN_COARSE_HIT}`,
  sm: `h-[var(--pointer-target)] pointer-coarse:min-h-[var(--pointer-target)] px-2 rounded-sm text-meta ${BTN_COARSE_HIT}`,
};

const ICON_BASE =
  "icon-button relative inline-flex items-center justify-center flex-none p-0 border bg-transparent bg-clip-padding text-text cursor-pointer transition-[background-color,border-color,box-shadow,color,transform] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none disabled:opacity-70 disabled:cursor-default hover-fine:hover:enabled:bg-tab-hover-bg hover-fine:hover:enabled:text-text-strong hover-fine:active:bg-elevated hover-fine:active:border-accent hover-fine:active:text-text-strong hover-fine:aria-expanded:bg-elevated hover-fine:aria-expanded:border-accent hover-fine:aria-expanded:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";

const ICON_SIZE: Record<ButtonSize, string> = {
  md: "w-[var(--control-h)] h-[var(--control-h)] rounded-md",
  bar: "w-[var(--bar-control-h)] h-[var(--bar-control-h)] rounded-sm [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]",
  sm: "w-[var(--pointer-target)] h-[var(--pointer-target)] rounded-sm [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]",
};

const VARIANT_CLASS: Record<Exclude<ButtonVariant, "icon">, string> = {
  default:
    "bg-control-bg border-control-border shadow-control text-text-strong hover-fine:hover:enabled:bg-hover hover-fine:hover:enabled:border-border-strong hover-fine:active:enabled:scale-[0.985]",
  primary:
    "btn-primary bg-primary border-primary shadow-none text-primary-text hover-fine:hover:enabled:bg-primary-hover hover-fine:hover:enabled:border-primary-hover hover-fine:active:enabled:scale-[0.985]",
  danger:
    "btn-danger bg-danger-tint border-status-blocked shadow-none text-danger-text hover-fine:hover:enabled:bg-danger-tint hover-fine:hover:enabled:border-status-blocked hover-fine:hover:enabled:[box-shadow:inset_0_0_0_var(--hairline)_var(--status-blocked)] hover-fine:active:enabled:scale-[0.985]",
  ghost:
    "btn-ghost bg-transparent border-transparent shadow-none text-text hover-fine:hover:enabled:bg-tab-hover-bg hover-fine:hover:enabled:text-text-strong hover-fine:hover:enabled:border-transparent",
};

const SPINNER_TONE: Record<ButtonVariant, string> = {
  default: "text-text-strong",
  primary: "text-primary-text",
  danger: "text-danger-text",
  ghost: "text-text",
  icon: "text-text",
};

const LOADING_CLASS =
  "data-[loading]:text-transparent data-[loading]:[&>:not([data-button-spinner])]:opacity-0";

export function Button({
  variant = "default",
  size = "md",
  outlined = false,
  loading = false,
  disabled,
  type = "button",
  className,
  children,
  ...props
}: ButtonProps) {
  const styles =
    variant === "icon"
      ? cn(
          ICON_BASE,
          ICON_SIZE[size],
          outlined ? "is-outlined border-border" : "border-transparent",
          loading && LOADING_CLASS,
          className,
        )
      : cn(BTN_BASE, BTN_SIZE[size], VARIANT_CLASS[variant], loading && LOADING_CLASS, className);

  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? "" : undefined}
      className={styles}
      {...props}
    >
      {children}
      {loading && (
        <span
          data-button-spinner=""
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0 m-auto h-[var(--icon-size-sm)] w-[var(--icon-size-sm)] rounded-pill border-2 border-current border-t-transparent opacity-85 [animation:boot-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none",
            SPINNER_TONE[variant],
          )}
        />
      )}
    </button>
  );
}
