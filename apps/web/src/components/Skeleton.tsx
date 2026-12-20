import "./Skeleton.css";

import type { SkeletonWidth } from "../lib/skeleton.ts";
import { cn } from "./ui/cn.ts";

const WIDTH_CLASS: Record<SkeletonWidth, string> = {
  short: "w-[35%]",
  medium: "w-1/2",
  long: "w-[65%]",
};

export function Skeleton({ className, width }: { className?: string; width?: SkeletonWidth }) {
  return (
    <span
      className={cn(
        "skeleton inline-block flex-none bg-[color-mix(in_srgb,var(--text)_10%,transparent)]",
        width !== undefined && WIDTH_CLASS[width],
        className,
      )}
      data-width={width}
      aria-hidden="true"
    />
  );
}
