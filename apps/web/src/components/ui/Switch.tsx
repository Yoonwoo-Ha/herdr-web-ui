import { Switch } from "@base-ui/react/switch";
import type { Ref } from "react";
import { cn } from "./cn.ts";

export interface UiSwitchProps extends Omit<Switch.Root.Props, "className" | "children"> {
  className?: string | undefined;
  thumbClassName?: string | undefined;
  ref?: Ref<HTMLElement> | undefined;
}

const ROOT_CLASS =
  "relative inline-flex items-center h-[var(--touch-target)] w-[calc(var(--touch-target)+var(--space-2))] p-0 bg-transparent border-0 cursor-pointer disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] before:content-[''] before:absolute before:inset-y-3 before:inset-x-1 before:rounded-pill before:border before:border-border-strong before:bg-input before:shadow-inset before:transition-[background-color,border-color,box-shadow] before:duration-[var(--dur-fast)] before:ease-out data-[checked]:before:bg-accent-tint data-[checked]:before:border-[var(--switch-thumb-on)]";

const THUMB_CLASS =
  "absolute top-[calc(var(--space-3)+var(--space-half))] left-[calc(var(--space-1)+var(--space-half))] w-4 h-4 rounded-pill bg-text-dim shadow-[var(--shadow-thumb)] transition-[transform,background-color] duration-[var(--dur-base)] ease-[var(--ease-spring)] motion-reduce:transition-none data-[checked]:translate-x-6 data-[checked]:bg-[var(--switch-thumb-on)]";

export function UiSwitch({ className, thumbClassName, nativeButton = true, render, ...props }: UiSwitchProps) {
  return (
    <Switch.Root
      nativeButton={nativeButton}
      render={render ?? (nativeButton ? <button type="button" /> : undefined)}
      className={cn(ROOT_CLASS, className)}
      {...props}
    >
      <Switch.Thumb className={cn(THUMB_CLASS, thumbClassName)} />
    </Switch.Root>
  );
}
