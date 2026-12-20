import { Switch } from "@base-ui/react/switch";
import type { Ref } from "react";
import { cn } from "./cn.ts";

export interface UiSwitchProps extends Omit<Switch.Root.Props, "className" | "children"> {
  className?: string | undefined;
  thumbClassName?: string | undefined;
  ref?: Ref<HTMLElement> | undefined;
}

const ROOT_CLASS =
  "group relative inline-flex shrink-0 items-center w-[36px] h-[20px] p-[2px] rounded-pill border [border-width:var(--hairline)] border-border-input bg-switch-track bg-clip-padding shadow-inset cursor-pointer transition-[background-color,border-color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:enabled:border-border-strong hover-fine:hover:enabled:bg-hover data-[checked]:bg-switch-thumb-on data-[checked]:border-switch-thumb-on data-[checked]:shadow-none hover-fine:hover:enabled:data-[checked]:bg-switch-thumb-on hover-fine:hover:enabled:data-[checked]:border-switch-thumb-on disabled:opacity-55 disabled:cursor-default contrast-more:border-border-contrast focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:border-0 before:min-w-[var(--pointer-target)] before:min-h-[var(--pointer-target)] before:w-full before:h-full pointer-coarse:before:min-w-[var(--touch-target)] pointer-coarse:before:min-h-[var(--touch-target)]";

const THUMB_CLASS =
  "block w-[14px] h-[14px] rounded-pill bg-text-dim contrast-more:bg-text shadow-thumb transition-[transform,width,background-color] duration-[var(--dur-base)] ease-[var(--ease-spring)] motion-reduce:transition-none group-active:group-enabled:w-[17px] data-[checked]:translate-x-[16px] data-[checked]:group-active:group-enabled:translate-x-[13px] data-[checked]:bg-status-ink";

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
