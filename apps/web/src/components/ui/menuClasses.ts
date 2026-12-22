import { cn } from "./cn.ts";

export interface MenuSurfaceOptions {
  padding?: "1" | "none" | undefined;
  shadow?: "menu" | "none" | undefined;
  overflow?: "hidden" | "y-auto" | undefined;
  rounded?: "lg" | "custom" | undefined;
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

/** The search row at the head of a menu shows its field's focus as the line under it. Forced colours paint that line alike focused and at rest, so
 *  there it is twice as thick, in Highlight; the margin takes the second pixel back, and nothing below moves. The row's height must leave out its border. */
export const MENU_SEARCH_FOCUS_CLS =
  "forced-colors:[&:has(.input:focus-visible)]:border-b-2 forced-colors:[&:has(.input:focus-visible)]:-mb-px forced-colors:[&:has(.input:focus-visible)]:border-b-[Highlight]";

export type MenuItemTone = "default" | "danger";

export interface MenuItemOptions {
  align?: "center" | "start" | undefined;
  minHeight?: "control" | "custom" | undefined;
  padding?: "default" | "custom" | undefined;
  text?: "sm" | "custom" | undefined;
  bg?: "transparent" | "custom" | undefined;
  color?: "text" | "custom" | undefined;
  tone?: MenuItemTone | undefined;
  hover?: boolean | undefined;
  selected?: boolean | undefined;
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
    tone = "default",
    hover = true,
    selected = true,
  }: MenuItemOptions = {},
): string {
  return cn(
    "menu-item flex gap-[var(--space-2)] flex-none border-0 rounded-md text-left cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:flex-none [&_svg]:text-text-dim [&_.ovis-mark]:w-[var(--icon-size-md)] [&_.ovis-mark]:h-[var(--icon-size-md)] [&_.ovis-mark]:flex-none [:where(&>.menu-item-main)]:flex-auto [:where(&>.menu-item-main)]:min-w-0 [:where(&>.menu-item-main)]:overflow-hidden [:where(&>.menu-item-main)]:text-ellipsis [:where(&>.menu-item-main)]:whitespace-nowrap [:where(&>.menu-item-hint)]:flex-none [:where(&>.menu-item-hint)]:text-xs [:where(&>.menu-item-hint)]:[font-variant-numeric:var(--font-numeric)] [:where(&>.menu-item-hint)]:text-text-dim active:bg-hover active:text-text-strong [@media(hover:none)_and_(pointer:coarse)]:active:opacity-100 data-[highlighted]:bg-hover data-[highlighted]:text-text-strong aria-disabled:opacity-55 aria-disabled:cursor-default",
    align === "center" ? "items-center" : "items-start",
    minHeight === "control" && "min-h-[var(--control-h)]",
    padding === "default" && "py-[var(--space-1)] px-[var(--space-2)]",
    text === "sm" && "text-sm",
    bg === "transparent" && "bg-transparent",
    color === "text" && (tone === "danger" ? "text-status-blocked [&_svg]:text-current" : "text-text"),
    tone === "danger" &&
      "hover-fine:hover:text-status-blocked active:text-status-blocked data-[highlighted]:text-status-blocked",
    selected &&
      "aria-selected:bg-hover aria-selected:text-text-strong aria-selected:font-[var(--fw-selected)] aria-selected:shadow-highlight",
    hover &&
      (tone === "danger"
        ? "hover-fine:hover:bg-hover"
        : "hover-fine:hover:bg-hover hover-fine:hover:text-text-strong"),
    extra,
  );
}

export const MENU_ITEM_MAIN_CLS = "menu-item-main flex-auto min-w-0 truncate";

export const MENU_ITEM_HINT_CLS =
  "menu-item-hint flex-none text-xs [font-variant-numeric:var(--font-numeric)] text-text-dim";

export const MENU_HEADING_CLS =
  "menu-heading px-[var(--space-2)] pt-[var(--space-2)] pb-[var(--space-1)] text-meta font-semibold leading-[1.35] tracking-[var(--tracking-caps)] uppercase text-text-dim";

export const MENU_SEPARATOR_CLS =
  "mx-[var(--space-2)] my-[var(--space-1)] h-[var(--hairline)] bg-border-hairline";
