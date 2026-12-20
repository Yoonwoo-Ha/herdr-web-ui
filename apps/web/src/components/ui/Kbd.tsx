import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export function kbdClasses(extra?: string): string {
  return cn(
    "inline-flex items-center justify-center min-h-[var(--kbd-h)] px-[var(--space-1)] rounded-xs bg-switch-track font-mono text-meta font-medium text-text-dim leading-none select-none",
    extra,
  );
}

export type UiKbdProps = ComponentPropsWithRef<"kbd">;

export function UiKbd({ className, ...props }: UiKbdProps) {
  return <kbd className={kbdClasses(className)} {...props} />;
}
