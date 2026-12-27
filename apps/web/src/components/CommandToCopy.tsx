import { useEffect, useState } from "react";

import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";

/** A command to run, with Copy. `oneLine`: cut to one line with an ellipsis (the whole command is what is copied). */
export function CommandToCopy({ command, oneLine = false }: { command: string; oneLine?: boolean }) {
  const t = useT();
  // the command copied: Copied speaks of it only while it is the one shown
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(() => setCopied(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <span className={cn("command-to-copy flex items-center gap-[var(--space-2)] min-w-0", oneLine && "command-to-copy-line")}>
      <code
        className={cn(
          "flex-1 min-w-0 font-mono",
          oneLine
            ? "py-px px-[var(--space-2)] rounded-xs bg-input overflow-hidden whitespace-nowrap text-ellipsis [overflow-wrap:normal]"
            : "[overflow-wrap:anywhere]",
        )}
        title={oneLine ? command : undefined}
      >
        {command}
      </code>
      <button type="button" className="btn btn-ghost" onClick={() => void copyText(command).then((ok) => { if (ok) setCopied(command); })}>{t(copied === command ? "Copied" : "Copy")}</button>
    </span>
  );
}
