import { Tabs } from "@base-ui/react/tabs";
import { cn } from "./cn.ts";

export interface UiTabsProps extends Omit<Tabs.Root.Props, "className"> {
  className?: string | undefined;
}

export function UiTabs({ orientation = "horizontal", className, ...props }: UiTabsProps) {
  return (
    <Tabs.Root
      orientation={orientation}
      className={cn("flex flex-col data-[orientation=vertical]:flex-row", className)}
      {...props}
    />
  );
}

export interface UiTabsListProps extends Omit<Tabs.List.Props, "className"> {
  className?: string | undefined;
}

export function UiTabsList({ className, ...props }: UiTabsListProps) {
  return (
    <Tabs.List
      className={cn(
        "relative flex items-center gap-1 data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
        className,
      )}
      {...props}
    />
  );
}

export interface UiTabsTabProps extends Omit<Tabs.Tab.Props, "className"> {
  className?: string | undefined;
}

export function UiTabsTab({ className, ...props }: UiTabsTabProps) {
  return (
    <Tabs.Tab
      className={cn(
        "inline-flex items-center justify-center gap-1.5 h-[var(--control-h)] px-3 rounded-md border-0 bg-transparent text-sm font-medium text-text-dim whitespace-nowrap cursor-pointer transition-colors hover:text-text hover:bg-hover aria-selected:bg-hover aria-selected:text-text-strong aria-selected:font-semibold disabled:opacity-55 disabled:cursor-default focus-visible:outline-[var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
        className,
      )}
      {...props}
    />
  );
}

export interface UiTabsIndicatorProps extends Omit<Tabs.Indicator.Props, "className"> {
  className?: string | undefined;
}

export function UiTabsIndicator({ className, ...props }: UiTabsIndicatorProps) {
  return <Tabs.Indicator className={cn("bg-accent rounded-pill transition-all", className)} {...props} />;
}

export interface UiTabsPanelProps extends Omit<Tabs.Panel.Props, "className"> {
  keepMounted?: boolean | undefined;
  className?: string | undefined;
}

export function UiTabsPanel({ keepMounted = false, className, ...props }: UiTabsPanelProps) {
  return <Tabs.Panel keepMounted={keepMounted} className={cn("outline-none", className)} {...props} />;
}
