import { MessageCircle, SquareTerminal } from "lucide-react";
import type { PaneView } from "../lib/actions.ts";
import { useT } from "../lib/i18n.ts";
import { loadChatView } from "./chatViewLoader.ts";

export function LensToggle({ view, peek, terminalAttach, title, onToggle }: {
  view: PaneView;
  peek: boolean;
  terminalAttach: boolean;
  title: (label: string) => string;
  onToggle: () => void;
}) {
  const t = useT();
  const shown: PaneView = peek ? "terminal" : view;
  const toTerminal = shown === "chat";
  const label = t(toTerminal ? "Switch to terminal" : "Switch to chat");
  // a Windows PC's live terminal is not there yet: the button says so, as the wide switch's pill does
  const soon = toTerminal && !terminalAttach;
  return (
    <button type="button" className="icon-button lens-toggle relative rounded-sm border-transparent hover-fine:active:bg-hover hover-fine:active:border-transparent before:content-[''] before:absolute before:inset-[calc(-1*var(--hairline))]" data-view={shown}
      aria-label={soon ? `${label} · ${t("soon")}` : label}
      title={soon ? t("Live terminal: coming to Windows PCs once herdr can attach there") : title(label)}
      onPointerEnter={toTerminal ? undefined : loadChatView}
      onFocus={toTerminal ? undefined : loadChatView}
      onClick={onToggle}>
      {toTerminal ? <SquareTerminal aria-hidden="true" /> : <MessageCircle aria-hidden="true" />}
    </button>
  );
}
