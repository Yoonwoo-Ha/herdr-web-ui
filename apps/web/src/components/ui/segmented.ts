import { cn } from "./cn.ts";

export interface SegmentedClassOptions {
  display?: "inline-flex" | "flex";
  surface?: "elevated" | "input" | "transparent";
  padding?: "default" | "px";
  shadow?: "border" | "thumb";
}

const TRACK_SHARED =
  "segmented items-center gap-[var(--space-half)] border [border-width:var(--hairline)] border-border-hairline rounded-md shadow-inset";

const BUTTON_RULES =
  "[&>button]:inline-flex [&>button]:items-center [&>button]:justify-center [&>button]:gap-[var(--space-1)] [&>button]:whitespace-nowrap [&>button]:h-[calc(var(--control-h)-var(--segmented-inset))] [&>button]:px-[var(--space-3)] [&>button]:py-0 [&>button]:bg-transparent [&>button]:border-0 [&>button]:rounded-sm [&>button]:text-text-dim [&>button]:text-sm [&>button]:font-medium [&>button]:cursor-pointer [&>button]:[transition:background-color_var(--dur-fast)_var(--ease-out),color_var(--dur-fast)_var(--ease-out)] [&>button_svg]:w-[var(--relay-control-icon-size)] [&>button_svg]:h-[var(--relay-control-icon-size)] [&>button[aria-pressed=true]]:bg-[var(--segmented-pill-bg)] [&>button[aria-pressed=true]]:text-text-strong [&>button[aria-pressed=true]]:font-[var(--fw-selected)] [&>button[aria-pressed=true]]:[box-shadow:var(--segmented-chosen-shadow)] [&>button[aria-pressed=true]_svg]:text-accent [@media(pointer:coarse)]:[&>button]:relative [@media(pointer:coarse)]:[&>button]:z-0 [@media(pointer:coarse)]:[&>button]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:[&>button]:h-[var(--touch-target)] [@media(pointer:coarse)]:[&>button]:my-[calc((var(--control-h)-var(--segmented-inset)-var(--touch-target))/2)] [@media(pointer:coarse)]:[&>button[aria-pressed=true]]:bg-transparent [@media(pointer:coarse)]:[&>button[aria-pressed=true]]:shadow-none [@media(pointer:coarse)]:[&>button]:before:content-[''] [@media(pointer:coarse)]:[&>button]:before:absolute [@media(pointer:coarse)]:[&>button]:before:inset-x-0 [@media(pointer:coarse)]:[&>button]:before:inset-y-[calc((var(--touch-target)-(var(--control-h)-var(--segmented-inset)))/2)] [@media(pointer:coarse)]:[&>button]:before:-z-[1] [@media(pointer:coarse)]:[&>button]:before:rounded-sm [@media(pointer:coarse)]:[&>button]:before:pointer-events-none [@media(pointer:coarse)]:[&>button]:before:[transition:background-color_var(--dur-fast)_var(--ease-out)] [@media(pointer:coarse)]:[&>button[aria-pressed=true]]:before:bg-[var(--segmented-pill-bg)] [@media(pointer:coarse)]:[&>button[aria-pressed=true]]:before:[box-shadow:var(--segmented-chosen-shadow)]";

/** An option of a segmented control that sits in a viewer's toolbar row: lower than a form's, with a hit area that still reaches the pointer target. */
export const TOOLBAR_SEGMENT_CLASS =
  "h-[calc(var(--control-h)-var(--space-4))] px-[var(--space-2)] py-0 text-xs hover:text-text-strong pointer-coarse:h-[var(--bar-control-h)] pointer-fine:relative pointer-fine:before:content-[''] pointer-fine:before:absolute pointer-fine:before:inset-y-[calc((var(--control-h)-var(--space-4)-var(--pointer-target))/2)] pointer-fine:before:inset-x-0";

export function segmentedClasses(
  extra?: string,
  { display = "inline-flex", surface = "elevated", padding = "default", shadow = "border" }: SegmentedClassOptions = {},
): string {
  return cn(
    TRACK_SHARED,
    display === "flex" ? "flex" : "inline-flex",
    padding === "px" ? "p-px" : "p-[var(--space-half)]",
    surface === "transparent"
      ? "bg-transparent [--segmented-pill-bg:var(--bg-hover)]"
      : surface === "input"
        ? "bg-[var(--segmented-track-input-bg)] [--segmented-pill-bg:var(--segmented-chosen-bg)]"
        : "bg-[var(--segmented-track-bg)] [--segmented-pill-bg:var(--segmented-chosen-bg)]",
    shadow === "thumb"
      ? "[--segmented-chosen-shadow:var(--shadow-thumb)] contrast-more:[--segmented-chosen-shadow:inset_0_0_0_var(--hairline)_var(--text)]"
      : "[--segmented-chosen-shadow:inset_0_0_0_var(--hairline)_var(--border-strong)]",
    BUTTON_RULES,
    extra,
  );
}
