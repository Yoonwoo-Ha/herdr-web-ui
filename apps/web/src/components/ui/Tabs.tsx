import { Tabs } from "@base-ui/react/tabs";
import { createContext, useContext } from "react";
import { cn } from "./cn.ts";

export type TabsVariant = "default" | "chrome" | "segmented";

const TabsVariantContext = createContext<TabsVariant>("default");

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

const LIST_VARIANT: Record<TabsVariant, string> = {
  default:
    "relative flex items-center gap-1 data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
  chrome:
    "relative flex items-center gap-[var(--space-half)] min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none]",
  segmented:
    "relative inline-flex items-center gap-[var(--space-half)] p-[var(--space-half)] rounded-md border [border-width:var(--hairline)] border-border-hairline bg-segmented-track shadow-inset data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
};

const TAB_VARIANT: Record<TabsVariant, string> = {
  default:
    "inline-flex items-center justify-center gap-1.5 h-[var(--control-h)] px-3 rounded-md border-0 bg-transparent text-sm font-medium text-text-dim whitespace-nowrap cursor-pointer transition-[background-color,color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:text-text hover-fine:hover:bg-hover aria-selected:bg-hover aria-selected:text-text-strong aria-selected:font-[var(--fw-selected)] aria-selected:shadow-highlight disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
  chrome:
    "inline-flex flex-auto items-center justify-start gap-[var(--space-1)] min-w-0 h-full px-[var(--space-1)] rounded-sm border-0 bg-transparent text-[length:inherit] text-inherit font-[var(--fw-regular)] whitespace-nowrap cursor-pointer transition-colors duration-[var(--dur-fast)] ease-out motion-reduce:transition-none aria-selected:font-[var(--fw-selected)] disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]",
  segmented:
    "inline-flex items-center justify-center gap-[var(--space-1)] h-[calc(var(--control-h)-var(--segmented-inset))] px-[var(--space-3)] py-0 rounded-sm border-0 bg-transparent text-sm font-medium text-text-dim whitespace-nowrap cursor-pointer transition-[background-color,color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:hover:text-text aria-selected:bg-segmented-chosen aria-selected:text-text-strong aria-selected:font-[var(--fw-selected)] aria-selected:shadow-thumb contrast-more:aria-selected:[box-shadow:inset_0_0_0_var(--hairline)_var(--text)] disabled:opacity-55 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] pointer-coarse:min-h-[var(--touch-target)]",
};

export interface UiTabsListProps extends Omit<Tabs.List.Props, "className"> {
  variant?: TabsVariant | undefined;
  className?: string | undefined;
}

export function UiTabsList({ variant = "default", className, ...props }: UiTabsListProps) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <Tabs.List className={cn(LIST_VARIANT[variant], className)} {...props} />
    </TabsVariantContext.Provider>
  );
}

export interface UiTabsTabProps extends Omit<Tabs.Tab.Props, "className"> {
  variant?: TabsVariant | undefined;
  className?: string | undefined;
}

export function UiTabsTab({ variant, className, ...props }: UiTabsTabProps) {
  const inherited = useContext(TabsVariantContext);
  const resolved = variant ?? inherited;
  return <Tabs.Tab className={cn(TAB_VARIANT[resolved], className)} {...props} />;
}

export interface UiTabsPanelProps extends Omit<Tabs.Panel.Props, "className"> {
  keepMounted?: boolean | undefined;
  className?: string | undefined;
}

export function UiTabsPanel({ keepMounted = false, className, ...props }: UiTabsPanelProps) {
  return <Tabs.Panel keepMounted={keepMounted} className={cn("outline-none", className)} {...props} />;
}
