import type { CSSProperties } from "react";
import { useT } from "../lib/i18n.ts";
import type { DropZone, SplitRect } from "../lib/split.ts";
import { cn } from "./ui/cn.ts";

const place = (rect: SplitRect): CSSProperties => ({
  left: `calc(${rect.x * 100}% + var(--space-1))`, top: `calc(${rect.y * 100}% + var(--space-1))`,
  width: `calc(${rect.w * 100}% - 2 * var(--space-1))`, height: `calc(${rect.h * 100}% - 2 * var(--space-1))`,
});

export interface GridPreview {
  zone: DropZone | null;
  slots: SplitRect[];
  target: SplitRect | null;
}

export function SplitDropPreview({ visible, grid }: { visible: boolean; grid: GridPreview }) {
  const t = useT();
  const zone = grid.zone;
  const label = !zone ? null : zone.edge === "left" ? t("Drop on the left") : zone.edge === "right" ? t("Drop on the right")
    : zone.edge === "top" ? t("Drop above") : zone.edge === "bottom" ? t("Drop below") : t("Open here");
  return (
    <div
      className={cn(
        "split-drop absolute inset-0 z-[var(--z-popover)] pointer-events-none motion-reduce:transition-none",
        visible
          ? "is-visible opacity-100 visible [transition:opacity_var(--dur-fast)_var(--ease-out),visibility_0s_0s]"
          : "opacity-0 invisible [transition:opacity_var(--dur-fast)_var(--ease-out),visibility_0s_var(--dur-fast)]",
      )}
      data-edge={zone ? zone.edge ?? "middle" : undefined}
      aria-hidden="true"
    >
      {grid.slots.map((rect) => (
        <div
          key={`${rect.x}:${rect.y}`}
          className="split-drop-slot absolute border-[length:var(--hairline)] border-dashed border-border-strong rounded-md"
          style={place(rect)}
        />
      ))}
      <div
        className={cn(
          "split-drop-zone absolute flex justify-center items-start p-[var(--space-3)] border-2 border-solid border-accent rounded-md bg-accent-tint [transition:left_var(--dur-fast)_var(--ease-out),top_var(--dur-fast)_var(--ease-out),width_var(--dur-fast)_var(--ease-out),height_var(--dur-fast)_var(--ease-out),opacity_var(--dur-fast)_var(--ease-out)] motion-reduce:transition-none",
          zone ? "opacity-100" : "opacity-0",
        )}
        style={grid.target ? place(grid.target) : undefined}
      >
        {label && (
          <span className="split-drop-label py-[var(--space-1)] px-[var(--space-2)] border-[length:var(--hairline)] border-solid border-border rounded-sm bg-panel text-text text-xs whitespace-nowrap">
            {label}
          </span>
        )}
      </div>
    </div>
  );
}
