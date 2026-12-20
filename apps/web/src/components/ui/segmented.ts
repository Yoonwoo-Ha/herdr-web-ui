import { cn } from "./cn.ts";

export type SegmentedSize = "toolbar" | "sm" | "md";

export interface SegmentedClassOptions {
  display?: "inline-flex" | "flex" | undefined;
  surface?: "elevated" | "input" | "transparent" | undefined;
  padding?: "default" | "px" | undefined;
  shadow?: "border" | "thumb" | undefined;
  size?: SegmentedSize | undefined;
}

const TRACK_SHARED =
  "segmented items-center gap-[var(--space-half)] border [border-width:var(--hairline)] border-border-hairline rounded-md shadow-inset";

const BUTTON_COMMON =
  "[&>button]:inline-flex [&>button]:items-center [&>button]:justify-center [&>button]:gap-[var(--space-1)] [&>button]:whitespace-nowrap [&>button]:py-0 [&>button]:bg-transparent [&>button]:border-0 [&>button]:rounded-sm [&>button]:text-text-dim [&>button]:font-medium [&>button]:cursor-pointer [&>button]:transition-[background-color,color,box-shadow] [&>button]:duration-[var(--dur-fast)] [&>button]:ease-out motion-reduce:[&>button]:transition-none [&>button_svg]:w-[var(--relay-control-icon-size)] [&>button_svg]:h-[var(--relay-control-icon-size)] hover-fine:[&>button:not(:disabled)]:hover:text-text [&>button:disabled]:opacity-55 [&>button:disabled]:cursor-default [&>button]:focus-visible:[outline:var(--ring)] [&>button]:focus-visible:outline-offset-[var(--ring-inset-offset)]";

const BUTTON_ACTIVE =
  "[&>button[aria-pressed='true']]:bg-[var(--segmented-pill-bg)] [&>button[aria-pressed='true']]:text-text-strong [&>button[aria-pressed='true']]:font-[var(--fw-selected)] [&>button[aria-pressed='true']]:[box-shadow:var(--segmented-chosen-shadow)] [&>button[aria-pressed='true']_svg]:text-accent hover-fine:[&>button[aria-pressed='true']]:hover:text-text-strong [&>button[aria-checked='true']]:bg-[var(--segmented-pill-bg)] [&>button[aria-checked='true']]:text-text-strong [&>button[aria-checked='true']]:font-[var(--fw-selected)] [&>button[aria-checked='true']]:[box-shadow:var(--segmented-chosen-shadow)] [&>button[aria-checked='true']_svg]:text-accent hover-fine:[&>button[aria-checked='true']]:hover:text-text-strong [&>button[aria-selected='true']]:bg-[var(--segmented-pill-bg)] [&>button[aria-selected='true']]:text-text-strong [&>button[aria-selected='true']]:font-[var(--fw-selected)] [&>button[aria-selected='true']]:[box-shadow:var(--segmented-chosen-shadow)] [&>button[aria-selected='true']_svg]:text-accent hover-fine:[&>button[aria-selected='true']]:hover:text-text-strong";

const SIZE_RULES: Record<SegmentedSize, string> = {
  md: "[&>button]:h-[calc(var(--control-h)-var(--segmented-inset))] [&>button]:px-[var(--space-3)] [&>button]:text-sm [@media(pointer:coarse)]:[&>button]:relative [@media(pointer:coarse)]:[&>button]:z-0 [@media(pointer:coarse)]:[&>button]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:[&>button]:h-[var(--touch-target)] [@media(pointer:coarse)]:[&>button]:my-[calc((var(--control-h)-var(--segmented-inset)-var(--touch-target))/2)] [@media(pointer:coarse)]:[&>button[aria-pressed='true']]:bg-transparent [@media(pointer:coarse)]:[&>button[aria-pressed='true']]:shadow-none [@media(pointer:coarse)]:[&>button[aria-checked='true']]:bg-transparent [@media(pointer:coarse)]:[&>button[aria-checked='true']]:shadow-none [@media(pointer:coarse)]:[&>button[aria-selected='true']]:bg-transparent [@media(pointer:coarse)]:[&>button[aria-selected='true']]:shadow-none [@media(pointer:coarse)]:[&>button]:before:content-[''] [@media(pointer:coarse)]:[&>button]:before:absolute [@media(pointer:coarse)]:[&>button]:before:inset-x-0 [@media(pointer:coarse)]:[&>button]:before:inset-y-[calc((var(--touch-target)-(var(--control-h)-var(--segmented-inset)))/2)] [@media(pointer:coarse)]:[&>button]:before:-z-[1] [@media(pointer:coarse)]:[&>button]:before:rounded-sm [@media(pointer:coarse)]:[&>button]:before:pointer-events-none [@media(pointer:coarse)]:[&>button]:before:transition-[background-color,box-shadow] [@media(pointer:coarse)]:[&>button]:before:duration-[var(--dur-fast)] [@media(pointer:coarse)]:[&>button]:before:ease-out [@media(pointer:coarse)]:[&>button[aria-pressed='true']]:before:bg-[var(--segmented-pill-bg)] [@media(pointer:coarse)]:[&>button[aria-pressed='true']]:before:[box-shadow:var(--segmented-chosen-shadow)] [@media(pointer:coarse)]:[&>button[aria-checked='true']]:before:bg-[var(--segmented-pill-bg)] [@media(pointer:coarse)]:[&>button[aria-checked='true']]:before:[box-shadow:var(--segmented-chosen-shadow)] [@media(pointer:coarse)]:[&>button[aria-selected='true']]:before:bg-[var(--segmented-pill-bg)] [@media(pointer:coarse)]:[&>button[aria-selected='true']]:before:[box-shadow:var(--segmented-chosen-shadow)]",
  sm: "[&>button]:min-h-[var(--pointer-target)] [&>button]:h-[var(--pointer-target)] [&>button]:px-[var(--space-2)] [&>button]:text-meta pointer-coarse:[&>button]:relative pointer-coarse:[&>button]:after:content-[''] pointer-coarse:[&>button]:after:absolute pointer-coarse:[&>button]:after:top-1/2 pointer-coarse:[&>button]:after:left-1/2 pointer-coarse:[&>button]:after:-translate-x-1/2 pointer-coarse:[&>button]:after:-translate-y-1/2 pointer-coarse:[&>button]:after:min-w-[var(--touch-target)] pointer-coarse:[&>button]:after:min-h-[var(--touch-target)] pointer-coarse:[&>button]:after:w-full pointer-coarse:[&>button]:after:h-full",
  toolbar:
    "[&>button]:min-h-[var(--pointer-target)] [&>button]:h-[var(--pointer-target)] [&>button]:px-[var(--space-2)] [&>button]:text-xs pointer-coarse:[&>button]:relative pointer-coarse:[&>button]:h-[var(--bar-control-h)] pointer-coarse:[&>button]:after:content-[''] pointer-coarse:[&>button]:after:absolute pointer-coarse:[&>button]:after:top-1/2 pointer-coarse:[&>button]:after:left-1/2 pointer-coarse:[&>button]:after:-translate-x-1/2 pointer-coarse:[&>button]:after:-translate-y-1/2 pointer-coarse:[&>button]:after:min-w-[var(--touch-target)] pointer-coarse:[&>button]:after:min-h-[var(--touch-target)] pointer-coarse:[&>button]:after:w-full pointer-coarse:[&>button]:after:h-full",
};

/** An option of a segmented control that sits in a viewer's toolbar row: keeps the 24px pointer floor and expands to 44px on coarse pointers. */
export const TOOLBAR_SEGMENT_CLASS =
  "min-h-[var(--pointer-target)] h-[var(--pointer-target)] px-[var(--space-2)] py-0 text-xs hover-fine:hover:text-text-strong pointer-coarse:relative pointer-coarse:h-[var(--bar-control-h)] pointer-coarse:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:min-w-[var(--touch-target)] pointer-coarse:after:min-h-[var(--touch-target)] pointer-coarse:after:w-full pointer-coarse:after:h-full";

export function segmentedClasses(
  extra?: string,
  {
    display = "inline-flex",
    surface = "elevated",
    padding = "default",
    shadow = "thumb",
    size = "md",
  }: SegmentedClassOptions = {},
): string {
  return cn(
    TRACK_SHARED,
    display === "flex" ? "flex" : "inline-flex",
    padding === "px" ? "p-px" : "p-[var(--space-half)]",
    surface === "transparent"
      ? "bg-transparent [--segmented-pill-bg:var(--segmented-chosen-bg)]"
      : surface === "input"
        ? "bg-segmented-track-input [--segmented-pill-bg:var(--segmented-chosen-bg)]"
        : "bg-segmented-track [--segmented-pill-bg:var(--segmented-chosen-bg)]",
    shadow === "thumb"
      ? "[--segmented-chosen-shadow:var(--shadow-thumb)] contrast-more:[--segmented-chosen-shadow:inset_0_0_0_var(--hairline)_var(--text)]"
      : "[--segmented-chosen-shadow:inset_0_0_0_var(--hairline)_var(--border-strong)]",
    BUTTON_COMMON,
    BUTTON_ACTIVE,
    SIZE_RULES[size],
    extra,
  );
}
