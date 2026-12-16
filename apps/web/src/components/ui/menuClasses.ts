import { cn } from "./cn.ts";

export interface MenuSurfaceOptions {
  padding?: "1" | "none";
  shadow?: "menu" | "none";
  overflow?: "hidden" | "y-auto";
  rounded?: "lg" | "custom";
}

export function menuSurfaceClasses(
  extra?: string,
  { padding = "1", shadow = "menu", overflow = "hidden", rounded = "lg" }: MenuSurfaceOptions = {},
): string {
  return cn(
    "menu flex flex-col bg-surface-overlay bg-clip-padding border [border-width:var(--hairline)] border-border-hairline-active",
    padding === "1" && "p-[var(--space-1)]",
    shadow === "menu" && "shadow-menu",
    overflow === "hidden" ? "overflow-hidden" : "overflow-x-hidden overflow-y-auto",
    rounded === "lg" && "rounded-lg",
    extra,
  );
}

export interface MenuItemOptions {
  align?: "center" | "start";
  minHeight?: "control" | "custom";
  padding?: "default" | "custom";
  text?: "sm" | "custom";
  bg?: "transparent" | "custom";
  color?: "text" | "custom";
  hover?: boolean;
  selected?: boolean;
}

export function menuItemClasses(
  extra?: string,
  {
    align = "center",
    minHeight = "control",
    padding = "default",
    text = "sm",
    bg = "transparent",
    color = "text",
    hover = true,
    selected = true,
  }: MenuItemOptions = {},
): string {
  return cn(
    "menu-item flex gap-[var(--space-2)] flex-none border-0 rounded-md text-left cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:flex-none [&_svg]:text-text-dim [&_.ovis-mark]:w-[var(--icon-size-md)] [&_.ovis-mark]:h-[var(--icon-size-md)] [&_.ovis-mark]:flex-none [:where(&>.menu-item-main)]:flex-auto [:where(&>.menu-item-main)]:min-w-0 [:where(&>.menu-item-main)]:overflow-hidden [:where(&>.menu-item-main)]:text-ellipsis [:where(&>.menu-item-main)]:whitespace-nowrap [:where(&>.menu-item-hint)]:flex-none [:where(&>.menu-item-hint)]:text-xs [:where(&>.menu-item-hint)]:[font-variant-numeric:var(--font-numeric)] [:where(&>.menu-item-hint)]:text-text-dim active:bg-hover active:text-text-strong [@media(hover:none)_and_(pointer:coarse)]:active:opacity-100",
    align === "center" ? "items-center" : "items-start",
    minHeight === "control" && "min-h-[var(--control-h)]",
    padding === "default" && "py-[var(--space-1)] px-[var(--space-2)]",
    text === "sm" && "text-sm",
    bg === "transparent" && "bg-transparent",
    color === "text" && "text-text",
    selected && "aria-selected:bg-hover aria-selected:text-text-strong aria-selected:font-[var(--fw-selected)] aria-selected:[box-shadow:var(--surface-highlight)]",
    hover && "hover-fine:hover:bg-hover hover-fine:hover:text-text-strong",
    extra,
  );
}

export const MENU_ITEM_MAIN_CLS = "menu-item-main flex-auto min-w-0 truncate";

export const MENU_ITEM_HINT_CLS =
  "menu-item-hint flex-none text-xs [font-variant-numeric:var(--font-numeric)] text-text-dim";

export const MENU_HEADING_CLS =
  "menu-heading px-[var(--space-2)] pt-[var(--space-2)] pb-[var(--space-1)] text-meta font-semibold leading-[1.35] tracking-[var(--tracking-caps)] uppercase text-text-dim";
