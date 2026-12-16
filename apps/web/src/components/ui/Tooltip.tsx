import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactNode } from "react";
import { safeAreaInsets } from "../../lib/safeArea.ts";
import { cn } from "./cn.ts";

const EDGE = 8;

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
  className?: string | undefined;
  children?: ReactNode;
}

export function UiTooltipContent({
  side = "top",
  align = "center",
  sideOffset = 6,
  collisionPadding,
  positionerClassName,
  className,
  children,
  ...popupProps
}: UiTooltipContentProps) {
  const safe = safeAreaInsets();
  const padding = collisionPadding ?? {
    top: safe.top + EDGE,
    right: safe.right + EDGE,
    bottom: safe.bottom + EDGE,
    left: safe.left + EDGE,
  };
  return (
    <Tooltip.Portal>
      <Tooltip.Positioner
        positionMethod="fixed"
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={padding}
        className={cn("z-[calc(var(--z-modal)+6)] pointer-events-none", positionerClassName)}
      >
        <Tooltip.Popup
          className={cn(
            "hidden hover-fine:block rounded-md border border-border-hairline-active bg-surface-overlay bg-clip-padding px-2 py-1 text-xs font-medium text-text-strong shadow-menu",
            className,
          )}
          {...popupProps}
        >
          {children}
        </Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  );
}
