import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export type FrameRadius = "lg" | "xl";

export interface FrameClassOptions {
  radius?: FrameRadius | undefined;
}

export interface FramePanelClassOptions {
  radius?: FrameRadius | undefined;
  padded?: boolean | undefined;
}

const FRAME_RADIUS: Record<FrameRadius, string> = {
  lg: "rounded-lg [--frame-panel-radius:var(--radius-md)]",
  xl: "rounded-2xl [--frame-panel-radius:var(--radius-xl)]",
};

const PANEL_RADIUS: Record<FrameRadius, string> = {
  lg: "rounded-md",
  xl: "rounded-xl",
};

/** Recessed outer well container (cosscom/ui two-tier frame mapped onto Ovis surface tokens). */
export function frameClasses(extra?: string, { radius = "lg" }: FrameClassOptions = {}): string {
  return cn(
    "relative flex flex-col gap-[var(--space-1)] p-[var(--space-1)] bg-surface-well contrast-more:border contrast-more:border-border-contrast",
    FRAME_RADIUS[radius],
    extra,
  );
}

/** Elevated inner panel inside a Frame well: hairline edge + top specular highlight, no resting drop shadow (DESIGN.md §7). */
export function framePanelClasses(
  extra?: string,
  { radius, padded = false }: FramePanelClassOptions = {},
): string {
  return cn(
    "relative bg-surface-frame-panel bg-clip-padding border [border-width:var(--hairline)] border-border-hairline shadow-highlight contrast-more:border-border-contrast",
    radius ? PANEL_RADIUS[radius] : "rounded-[var(--frame-panel-radius,var(--radius-md))]",
    padded && "p-[var(--space-3)]",
    extra,
  );
}

export interface UiFrameProps extends ComponentPropsWithRef<"div"> {
  radius?: FrameRadius | undefined;
}

export function UiFrame({ radius = "lg", className, ...props }: UiFrameProps) {
  return <div className={frameClasses(className, { radius })} {...props} />;
}

export type UiFrameHeaderProps = ComponentPropsWithRef<"header">;

export function UiFrameHeader({ className, ...props }: UiFrameHeaderProps) {
  return (
    <header
      className={cn("flex flex-col gap-[var(--space-half)] px-[var(--space-3)] py-[var(--space-2)]", className)}
      {...props}
    />
  );
}

export type UiFrameTitleProps = ComponentPropsWithRef<"div">;

export function UiFrameTitle({ className, ...props }: UiFrameTitleProps) {
  return (
    <div
      className={cn("text-sm font-semibold leading-[var(--lh-tight)] text-text-strong", className)}
      {...props}
    />
  );
}

export type UiFrameDescriptionProps = ComponentPropsWithRef<"p">;

export function UiFrameDescription({ className, ...props }: UiFrameDescriptionProps) {
  return <p className={cn("m-0 text-meta text-text-dim", className)} {...props} />;
}

export interface UiFramePanelProps extends ComponentPropsWithRef<"div"> {
  radius?: FrameRadius | undefined;
  padded?: boolean | undefined;
}

export function UiFramePanel({ radius, padded = false, className, ...props }: UiFramePanelProps) {
  return <div className={framePanelClasses(className, { radius, padded })} {...props} />;
}

export type UiFrameFooterProps = ComponentPropsWithRef<"footer">;

export function UiFrameFooter({ className, ...props }: UiFrameFooterProps) {
  return (
    <footer
      className={cn("flex flex-col gap-[var(--space-1)] px-[var(--space-3)] py-[var(--space-2)]", className)}
      {...props}
    />
  );
}
