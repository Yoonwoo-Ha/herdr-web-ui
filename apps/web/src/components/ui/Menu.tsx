import { Menu } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import type { ComponentPropsWithoutRef, ComponentPropsWithRef, ReactNode } from "react";

import { usePhoneSheetBack } from "../../lib/sheetHistory.ts";
import { cn } from "./cn.ts";
import {
  MENU_HEADING_CLS,
  MENU_SEPARATOR_CLS,
  menuItemClasses,
  menuSurfaceClasses,
  type MenuItemTone,
} from "./menuClasses.ts";
import { safeCollisionPadding, useViewportBoundary } from "./useViewportBoundary.ts";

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
  const viewport = useViewportBoundary();

  usePhoneSheetBack(() => {
    onBack?.();
  }, onBack !== undefined);

  return (
    <Menu.Positioner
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
      <Menu.Popup
        className={menuSurfaceClasses(cn("max-h-[var(--available-height)]", className), {
          overflow: "y-auto",
        })}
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
  tone?: MenuItemTone | undefined;
  className?: string | undefined;
}

export function UiMenuItem({
  render = renderMenuButton,
  nativeButton = true,
  tone = "default",
  className,
  ...props
}: UiMenuItemProps) {
  return (
    <Menu.Item
      render={render}
      nativeButton={nativeButton}
      className={menuItemClasses(className, { tone })}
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
      className={menuItemClasses(className)}
      {...props}
    />
  );
}

export interface UiMenuCheckboxItemProps extends Omit<Menu.CheckboxItem.Props, "className"> {
  /** Renders a trailing check mark when checked (default `true`). */
  showIndicator?: boolean | undefined;
  className?: string | undefined;
}

export function UiMenuCheckboxItem({
  render = renderMenuButton,
  nativeButton = true,
  showIndicator = true,
  className,
  children,
  ...props
}: UiMenuCheckboxItemProps) {
  return (
    <Menu.CheckboxItem
      render={render}
      nativeButton={nativeButton}
      className={menuItemClasses(className)}
      {...props}
    >
      {children}
      {showIndicator && (
        <Menu.CheckboxItemIndicator className="ml-auto inline-flex items-center text-text-strong">
          <Check className="w-[var(--icon-size-sm)] h-[var(--icon-size-sm)]" aria-hidden="true" />
        </Menu.CheckboxItemIndicator>
      )}
    </Menu.CheckboxItem>
  );
}

export interface UiMenuSeparatorProps extends Omit<Menu.Separator.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuSeparator({ className, ...props }: UiMenuSeparatorProps) {
  return <Menu.Separator className={cn(MENU_SEPARATOR_CLS, className)} {...props} />;
}

export interface UiMenuGroupProps extends Omit<Menu.Group.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuGroup({ className, ...props }: UiMenuGroupProps) {
  return <Menu.Group className={cn("flex flex-col", className)} {...props} />;
}

export interface UiMenuGroupLabelProps extends Omit<Menu.GroupLabel.Props, "className"> {
  className?: string | undefined;
}

export function UiMenuGroupLabel({ className, ...props }: UiMenuGroupLabelProps) {
  return <Menu.GroupLabel className={cn(MENU_HEADING_CLS, className)} {...props} />;
}

export type UiMenuShortcutProps = ComponentPropsWithRef<"span">;

export function UiMenuShortcut({ className, ...props }: UiMenuShortcutProps) {
  return (
    <span
      className={cn(
        "ml-auto pl-[var(--space-3)] font-mono text-meta text-text-dim [font-variant-numeric:var(--font-numeric)]",
        className,
      )}
      {...props}
    />
  );
}
