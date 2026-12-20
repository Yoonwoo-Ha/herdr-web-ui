import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactNode } from "react";
import { cn } from "./cn.ts";
import { UiKbd } from "./Kbd.tsx";
import { safeCollisionPadding } from "./useViewportBoundary.ts";

export interface UiTooltipProviderProps extends Tooltip.Provider.Props {}

export function UiTooltipProvider({ delay = 450, closeDelay = 0, timeout = 300, ...props }: UiTooltipProviderProps) {
  return <Tooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout} {...props} />;
}

export type UiTooltipProps = Tooltip.Root.Props;

export function UiTooltip(props: UiTooltipProps) {
  return <Tooltip.Root {...props} />;
}

export interface UiTooltipTriggerProps extends Omit<Tooltip.Trigger.Props, "className"> {
  className?: string | undefined;
}

export function UiTooltipTrigger({ className, ...props }: UiTooltipTriggerProps) {
  return <Tooltip.Trigger className={className} {...props} />;
}

export interface UiTooltipContentProps extends Omit<Tooltip.Popup.Props, "className" | "children"> {
  side?: Tooltip.Positioner.Props["side"];
  align?: Tooltip.Positioner.Props["align"];
  sideOffset?: number | undefined;
  collisionPadding?: Tooltip.Positioner.Props["collisionPadding"];
  positionerClassName?: string | undefined;
  /** Optional shortcut hint shown beside the tooltip label (rendered in `UiKbd` when a string). */
  shortcut?: ReactNode | undefined;
  className?: string | undefined;
  children?: ReactNode;
}

export function UiTooltipContent({
  side = "top",
  align = "center",
  sideOffset = 6,
  collisionPadding,
  positionerClassName,
  shortcut,
  className,
  children,
  ...popupProps
}: UiTooltipContentProps) {
  return (
    <Tooltip.Portal>
      <Tooltip.Positioner
        positionMethod="fixed"
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding ?? safeCollisionPadding()}
        className={cn("z-[calc(var(--z-modal)+6)] pointer-events-none", positionerClassName)}
      >
        <Tooltip.Popup
          className={cn(
            "max-w-[260px] rounded-md border border-border-hairline-active bg-surface-overlay bg-clip-padding px-2 py-1 text-meta font-medium text-text-strong shadow-menu",
            shortcut !== undefined && "inline-flex items-center gap-[var(--space-2)]",
            className,
          )}
          {...popupProps}
        >
          {children}
          {shortcut !== undefined && (typeof shortcut === "string" ? <UiKbd>{shortcut}</UiKbd> : shortcut)}
        </Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  );
}
