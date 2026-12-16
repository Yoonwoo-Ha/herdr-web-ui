import { Menu } from "@base-ui/react/menu";
import { useEffect, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { safeAreaInsets } from "../../lib/safeArea.ts";
import { usePhoneSheetBack } from "../../lib/sheetHistory.ts";
import { cn } from "./cn.ts";

const EDGE = 8;

/**
 * Renders a native `<button type="button">` for Base UI menu items, omitting `aria-disabled="false"`
 * so assistive tech and CSS selectors only see `aria-disabled="true"` when actually disabled.
 */
export function renderMenuButton({
  "aria-disabled": ariaDisabled,
  ...props
}: ComponentPropsWithoutRef<"button">) {
  return (
    <button
      type="button"
      {...props}
      aria-disabled={ariaDisabled === true || ariaDisabled === "true" ? "true" : undefined}
    />
  );
}

const ITEM_CLASS =
  "menu-item flex items-center gap-2 flex-none min-h-[var(--control-h)] px-2 py-1 bg-transparent border-0 rounded-md text-text text-sm text-left cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:flex-none [&_svg]:text-text-dim [&_.ovis-mark]:w-[var(--icon-size-md)] [&_.ovis-mark]:h-[var(--icon-size-md)] [&_.ovis-mark]:flex-none hover:bg-hover hover:text-text-strong active:bg-hover active:text-text-strong [@media(hover:none)_and_(pointer:coarse)]:active:opacity-100 data-[highlighted]:bg-hover data-[highlighted]:text-text-strong aria-selected:bg-hover aria-selected:text-text-strong aria-selected:font-semibold aria-disabled:opacity-55 aria-disabled:cursor-default";

export type UiMenuProps = Menu.Root.Props;

export function UiMenu({ modal = false, ...props }: UiMenuProps) {
  return <Menu.Root modal={modal} {...props} />;
}

export interface UiMenuTriggerProps extends Omit<Menu.Trigger.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuTrigger({ className, ...props }: UiMenuTriggerProps) {
  return <Menu.Trigger className={className} {...props} />;
}

export interface UiMenuContentProps extends Omit<Menu.Popup.Props, "className" | "children"> {
  anchor?: Menu.Positioner.Props["anchor"];
  side?: Menu.Positioner.Props["side"];
  align?: Menu.Positioner.Props["align"];
  sideOffset?: number | undefined;
  alignOffset?: number | undefined;
  positionMethod?: Menu.Positioner.Props["positionMethod"];
  collisionBoundary?: Menu.Positioner.Props["collisionBoundary"];
  collisionPadding?: Menu.Positioner.Props["collisionPadding"];
  collisionAvoidance?: Menu.Positioner.Props["collisionAvoidance"];
  overModal?: boolean | undefined;
  /** Optional phone Back handler while this menu popup is mounted. */
  onBack?: (() => void) | undefined;
  positionerClassName?: string | undefined;
  className?: string | undefined;
  children?: ReactNode;
}

function UiMenuSurface({
  anchor,
  side = "bottom",
  align = "end",
  sideOffset = 4,
  alignOffset,
  positionMethod = "fixed",
  collisionBoundary,
  collisionPadding,
  collisionAvoidance,
  overModal = false,
  onBack,
  positionerClassName,
  className,
  children,
  ...popupProps
}: UiMenuContentProps) {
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

  usePhoneSheetBack(() => {
    onBack?.();
  }, onBack !== undefined);

  const safe = safeAreaInsets();
  const padding = collisionPadding ?? {
    top: safe.top + EDGE,
    right: safe.right + EDGE,
    bottom: safe.bottom + EDGE,
    left: safe.left + EDGE,
  };

  return (
    <Menu.Positioner
      anchor={anchor}
      side={side}
      align={align}
      sideOffset={sideOffset}
      alignOffset={alignOffset}
      positionMethod={positionMethod}
      collisionBoundary={collisionBoundary ?? viewport}
      collisionPadding={padding}
      collisionAvoidance={collisionAvoidance}
      className={cn(
        overModal ? "z-[calc(var(--z-modal)+2)]" : "z-[calc(var(--z-drawer)+1)]",
        positionerClassName,
      )}
    >
      <Menu.Popup
        className={cn(
          "menu flex max-h-[var(--available-height)] flex-col overflow-x-hidden overflow-y-auto rounded-lg border border-border-hairline-active bg-surface-overlay bg-clip-padding p-1 shadow-menu",
          className,
        )}
        {...popupProps}
      >
        {children}
      </Menu.Popup>
    </Menu.Positioner>
  );
}

export function UiMenuContent(props: UiMenuContentProps) {
  return (
    <Menu.Portal>
      <UiMenuSurface {...props} />
    </Menu.Portal>
  );
}

export interface UiMenuItemProps extends Omit<Menu.Item.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuItem({
  render = renderMenuButton,
  nativeButton = true,
  className,
  ...props
}: UiMenuItemProps) {
  return (
    <Menu.Item
      render={render}
      nativeButton={nativeButton}
      className={cn(ITEM_CLASS, className)}
      {...props}
    />
  );
}

export interface UiMenuCheckboxItemProps extends Omit<Menu.CheckboxItem.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuCheckboxItem({
  render = renderMenuButton,
  nativeButton = true,
  className,
  ...props
}: UiMenuCheckboxItemProps) {
  return (
    <Menu.CheckboxItem
      render={render}
      nativeButton={nativeButton}
      className={cn(ITEM_CLASS, className)}
      {...props}
    />
  );
}

export const UiMenuRadioGroup = Menu.RadioGroup;

export interface UiMenuRadioItemProps extends Omit<Menu.RadioItem.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuRadioItem({
  render = renderMenuButton,
  nativeButton = true,
  className,
  ...props
}: UiMenuRadioItemProps) {
  return (
    <Menu.RadioItem
      render={render}
      nativeButton={nativeButton}
      className={cn(ITEM_CLASS, className)}
      {...props}
    />
  );
}

export interface UiMenuSeparatorProps extends Omit<Menu.Separator.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuSeparator({ className, ...props }: UiMenuSeparatorProps) {
  return <Menu.Separator className={cn("my-1 h-px bg-border", className)} {...props} />;
}

export const UiMenuGroup = Menu.Group;

export interface UiMenuGroupLabelProps extends Omit<Menu.GroupLabel.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuGroupLabel({ className, ...props }: UiMenuGroupLabelProps) {
  return (
    <Menu.GroupLabel
      className={cn(
        "menu-heading px-2 pt-2 pb-1 text-meta font-semibold leading-[1.35] uppercase tracking-[var(--tracking-caps)] text-text-dim",
        className,
      )}
      {...props}
    />
  );
}
