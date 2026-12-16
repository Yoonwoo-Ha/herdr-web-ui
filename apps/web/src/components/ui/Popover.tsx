import { Popover } from "@base-ui/react/popover";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { safeAreaInsets } from "../../lib/safeArea.ts";
import { usePhoneSheetBack } from "../../lib/sheetHistory.ts";
import { cn } from "./cn.ts";

const EDGE = 8;

export function safeCollisionPadding(edge = EDGE) {
  const safe = safeAreaInsets();
  return {
    top: safe.top + edge,
    right: safe.right + edge,
    bottom: safe.bottom + edge,
    left: safe.left + edge,
  };
}

function useViewportBoundary() {
  const [viewport, setViewport] = useState(() => ({
    x: 0,
    y: 0,
    width: typeof window === "undefined" ? 0 : window.innerWidth,
    height: typeof window === "undefined" ? 0 : window.innerHeight,
  }));
  useEffect(() => {
    const sync = (): void =>
      setViewport({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return viewport;
}

export interface UiPopoverProps extends Omit<Popover.Root.Props, "modal"> {
  modal?: Popover.Root.Props["modal"];
  /** Registers a phone Back entry while open (default `false`). */
  manageBack?: boolean | undefined;
  /** Convenience callback fired whenever the popover transitions to closed. */
  onClose?: (() => void) | undefined;
}

export function UiPopover({
  open,
  defaultOpen = false,
  modal = false,
  manageBack = false,
  onClose,
  onOpenChange,
  actionsRef,
  ...props
}: UiPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const internalActions = useRef<Popover.Root.Actions | null>(null);
  const activeActions = actionsRef ?? internalActions;
  const backClose = useRef<{ canceled: boolean } | null>(null);
  const isOpen = open ?? uncontrolledOpen;

  usePhoneSheetBack(() => {
    if (activeActions.current) {
      const attempt = { canceled: false };
      backClose.current = attempt;
      try {
        activeActions.current.close();
      } finally {
        backClose.current = null;
      }
      return attempt.canceled ? false : undefined;
    }
    onClose?.();
    return undefined;
  }, isOpen && manageBack);

  return (
    <Popover.Root
      open={open}
      defaultOpen={defaultOpen}
      modal={modal}
      actionsRef={activeActions}
      onOpenChange={(nextOpen, details) => {
        onOpenChange?.(nextOpen, details);
        if (details.isCanceled) {
          if (!nextOpen && backClose.current) backClose.current.canceled = true;
          return;
        }
        if (open === undefined) setUncontrolledOpen(nextOpen);
        if (!nextOpen && onClose) {
          if (details.reason === "escape-key") details.event.stopPropagation();
          onClose();
        }
      }}
      {...props}
    />
  );
}

export interface UiPopoverTriggerProps extends Omit<Popover.Trigger.Props, "className"> {
  className?: string | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function UiPopoverTrigger({ className, ...props }: UiPopoverTriggerProps) {
  return <Popover.Trigger className={className} {...props} />;
}

export interface UiPopoverContentProps
  extends Omit<Popover.Popup.Props, "className" | "role" | "children"> {
  anchor?: Popover.Positioner.Props["anchor"];
  side?: Popover.Positioner.Props["side"];
  align?: Popover.Positioner.Props["align"];
  sideOffset?: number | undefined;
  alignOffset?: number | undefined;
  positionMethod?: Popover.Positioner.Props["positionMethod"];
  collisionBoundary?: Popover.Positioner.Props["collisionBoundary"];
  collisionPadding?: Popover.Positioner.Props["collisionPadding"];
  collisionAvoidance?: Popover.Positioner.Props["collisionAvoidance"];
  /** Use `role="region"` for read-only cards (e.g. `MachineStats`) so they do not match `PANE_COVER_SELECTOR`. */
  role?: "dialog" | "region" | undefined;
  /** Applies `max-h-[var(--available-height)] overflow-y-auto` so tall popovers stay within the viewport. */
  constrainHeight?: boolean | undefined;
  /** Lifts z-index above open modals (`--z-modal`). */
  overModal?: boolean | undefined;
  positionerClassName?: string | undefined;
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;
  children?: ReactNode;
}

export function UiPopoverContent({
  anchor,
  side = "bottom",
  align = "center",
  sideOffset = 6,
  alignOffset,
  positionMethod = "fixed",
  collisionBoundary,
  collisionPadding,
  collisionAvoidance,
  role,
  constrainHeight = false,
  overModal = false,
  positionerClassName,
  className,
  children,
  ...popupProps
}: UiPopoverContentProps) {
  const viewport = useViewportBoundary();
  return (
    <Popover.Portal>
      <Popover.Positioner
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        positionMethod={positionMethod}
        collisionBoundary={collisionBoundary ?? viewport}
        collisionPadding={collisionPadding ?? safeCollisionPadding()}
        collisionAvoidance={collisionAvoidance}
        className={cn(
          overModal ? "z-[calc(var(--z-modal)+2)]" : "z-[calc(var(--z-drawer)+1)]",
          positionerClassName,
        )}
      >
        <Popover.Popup
          role={role}
          className={cn(
            "rounded-xl border border-border-hairline-active bg-surface-overlay bg-clip-padding text-text shadow-menu outline-none",
            constrainHeight && "max-h-[var(--available-height)] overflow-y-auto",
            className,
          )}
          {...popupProps}
        >
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

export interface UiPopoverCloseProps extends Omit<Popover.Close.Props, "className"> {
  className?: string | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function UiPopoverClose({ type = "button", className, ...props }: UiPopoverCloseProps) {
  return <Popover.Close type={type} className={className} {...props} />;
}

export interface UiPopoverTitleProps extends Omit<Popover.Title.Props, "className"> {
  className?: string | undefined;
  ref?: Ref<HTMLHeadingElement> | undefined;
}

export function UiPopoverTitle({ className, ...props }: UiPopoverTitleProps) {
  return <Popover.Title className={cn("m-0 text-sm font-semibold text-text-strong", className)} {...props} />;
}

export interface UiPopoverDescriptionProps extends Omit<Popover.Description.Props, "className"> {
  className?: string | undefined;
  ref?: Ref<HTMLParagraphElement> | undefined;
}

export function UiPopoverDescription({ className, ...props }: UiPopoverDescriptionProps) {
  return <Popover.Description className={cn("m-0 text-xs text-text-dim", className)} {...props} />;
}
