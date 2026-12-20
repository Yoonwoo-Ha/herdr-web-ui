import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";
import { segmentedClasses, type SegmentedClassOptions } from "./segmented.ts";

export interface UiSegmentedControlProps
  extends Omit<ComponentPropsWithRef<"div">, "role">,
    SegmentedClassOptions {
  as?: "div" | "nav" | undefined;
  role?: "group" | "radiogroup" | undefined;
}

export function UiSegmentedControl({
  as = "div",
  role = "group",
  display,
  surface,
  padding,
  shadow,
  size,
  className,
  ...props
}: UiSegmentedControlProps) {
  const classes = segmentedClasses(className, { display, surface, padding, shadow, size });
  if (as === "nav") {
    return <nav className={classes} {...props} />;
  }
  return <div role={role} className={classes} {...props} />;
}

export type SegmentedSelectionMode = "pressed" | "checked" | "selected";

export interface UiSegmentedItemProps extends ComponentPropsWithRef<"button"> {
  active?: boolean | undefined;
  selectionMode?: SegmentedSelectionMode | undefined;
}

export function UiSegmentedItem({
  active,
  selectionMode = "pressed",
  type = "button",
  role,
  className,
  ...props
}: UiSegmentedItemProps) {
  const selectionAttrs =
    active === undefined
      ? {}
      : selectionMode === "checked"
        ? { role: role ?? "radio", "aria-checked": active }
        : selectionMode === "selected"
          ? { role: role ?? "tab", "aria-selected": active }
          : { role, "aria-pressed": active };

  return <button type={type} {...selectionAttrs} className={cn(className)} {...props} />;
}
