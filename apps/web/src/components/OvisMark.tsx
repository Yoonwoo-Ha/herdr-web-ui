import type { ComponentProps } from "react";
import { cn } from "./ui/cn.ts";

export function OvisMark({ className, ...rest }: ComponentProps<"img">) {
  return <img src="/icons/icon-192.png?v=sheep2" alt="" {...rest} className={cn("ovis-mark rounded-sm", className)} />;
}
