import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export type ButtonVariant = "default" | "primary" | "danger" | "ghost" | "icon";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant | undefined;
  /** Draws a subtle border on `variant="icon"` buttons (`.icon-button.is-outlined`). */
  outlined?: boolean | undefined;
}

const BTN_BASE =
  "btn inline-flex items-center justify-center gap-2 h-[var(--control-h)] px-3 rounded-md border bg-clip-padding text-sm font-medium whitespace-nowrap no-underline cursor-pointer transition-[background-color,border-color,box-shadow,color,transform] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";

const ICON_BASE =
  "icon-button inline-flex items-center justify-center flex-none w-[var(--control-h)] h-[var(--control-h)] p-0 rounded-md border bg-transparent bg-clip-padding text-text cursor-pointer transition-[background-color,border-color,box-shadow,color,transform] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none disabled:opacity-70 disabled:cursor-default hover:enabled:bg-[var(--tab-hover-bg)] hover:enabled:text-text-strong active:bg-elevated active:border-accent active:text-text-strong aria-expanded:bg-elevated aria-expanded:border-accent aria-expanded:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]";

const VARIANT_CLASS: Record<Exclude<ButtonVariant, "icon">, string> = {
  default:
    "bg-[var(--control-bg)] border-[var(--control-border)] shadow-[var(--control-shadow)] text-text-strong hover:enabled:bg-hover hover:enabled:border-border-strong",
  primary:
    "btn-primary bg-primary border-primary text-primary-text shadow-[var(--control-shadow)] hover:enabled:bg-primary-hover hover:enabled:border-primary-hover",
  danger:
    "btn-danger bg-danger-tint border-status-blocked text-danger-text hover:enabled:bg-danger-tint hover:enabled:border-status-blocked",
  ghost:
    "btn-ghost bg-transparent border-transparent text-text hover:enabled:bg-[var(--tab-hover-bg)] hover:enabled:text-text-strong hover:enabled:border-transparent",
};

export function Button({
  variant = "default",
  outlined = false,
  type = "button",
  className,
  ...props
}: ButtonProps) {
  const styles =
    variant === "icon"
      ? cn(ICON_BASE, outlined ? "is-outlined border-border" : "border-transparent", className)
      : cn(BTN_BASE, VARIANT_CLASS[variant], className);
  return <button type={type} className={styles} {...props} />;
}
