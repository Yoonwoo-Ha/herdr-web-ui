import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink as ExternalLinkIcon, RotateCw, X } from "lucide-react";
import { useT } from "../lib/i18n.ts";
import { pageLabel } from "../lib/webPanel.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { useSheetSwipe } from "../lib/sheets.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { cn } from "./ui/cn.ts";

export interface WebPanelProps {
  url: string;
  onClose: () => void;
  /** a dialog stands over the popup */
  covered?: boolean;
  /** what is framed where it is not `url` itself (a page reached at another address), or null while nothing is */
  frame?: string | null;
  /** the PC the page is on, named beside it where it is not this one */
  source?: string | undefined;
  /** drawn in the page's place while nothing is framed */
  notice?: ReactNode;
  /** one more action in the header, after the page's own, in the class those take */
  details?: ((actionClass: string, modal: boolean) => ReactNode) | undefined;
  onReload?: (() => void) | undefined;
  /** the frame has loaded a page */
  onLoad?: (() => void) | undefined;
}

const MODAL_SCRIM_CLASS =
  "modal-scrim file-viewer-scrim fixed inset-0 z-[calc(var(--z-modal)+1)] flex items-center justify-center bg-scrim [@media(max-width:640px)]:items-end [@media(max-width:640px)]:p-0 [@media(pointer:coarse)]:p-0 [@media(pointer:coarse)]:bottom-auto [@media(pointer:coarse)]:h-[var(--app-height,100dvh)] [@media(pointer:coarse)]:items-stretch";
const MODAL_SECTION_CLASS =
  "modal file-viewer web-panel-popup w-[min(96vw,var(--dialog-w-lg))] max-w-full min-w-0 max-h-[min(92dvh,100%)] flex flex-col overflow-hidden rounded-xl border border-border-hairline-active bg-panel bg-clip-padding shadow-dialog [@media(max-width:640px)]:rounded-b-none [@media(pointer:coarse)]:w-full [@media(pointer:coarse)]:max-h-full [@media(pointer:coarse)]:h-full [@media(pointer:coarse)]:rounded-none [@media(pointer:coarse)]:pt-[env(safe-area-inset-top,0px)] [@media(pointer:coarse)]:pr-[env(safe-area-inset-right,0px)] [@media(pointer:coarse)]:pb-[env(safe-area-inset-bottom,0px)] [@media(pointer:coarse)]:pl-[env(safe-area-inset-left,0px)]";
const MODAL_HEADER_CLASS =
  'modal-header file-viewer-header file-viewer-header-stacked flex-none min-w-0 flex items-center gap-[var(--space-4)] border-b border-border-hairline px-[var(--space-5)] py-[var(--space-4)] [@media(max-width:600px)]:grid [@media(max-width:600px)]:grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:600px)]:[grid-template-areas:"title_actions_close"] [@media(max-width:600px)]:items-center [@media(max-width:600px)]:gap-x-[var(--space-1)]';
const TAB_ACTION_CLASS =
  "icon-button file-viewer-action flex-none text-text-dim hover:text-text-strong w-[var(--bar-control-h)] h-[var(--bar-control-h)] rounded-sm [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";
const MODAL_ACTION_CLASS =
  "icon-button file-viewer-action flex-none text-text-dim hover:text-text-strong pointer-coarse:w-[max(44px,var(--touch-target))] pointer-coarse:h-[max(44px,var(--touch-target))]";
const SOURCE_MODAL_CLASS = "web-panel-source min-w-0 truncate text-sm text-text-dim font-[var(--fw-regular)]";
/** The row under a document panel's tabs, as a file's tab has it (components/FileViewer.tsx): what the tab shows, then its controls. */
const TAB_TOOLBAR_CLASS =
  "file-viewer-toolbar flex-none flex items-center gap-[var(--space-3)] min-h-[calc(var(--control-h)-var(--space-1))] pr-[var(--space-2)] pl-[var(--space-3)] py-0 border-b border-border-hairline bg-panel";
const TAB_ADDRESS_CLASS = "file-viewer-meta flex-auto min-w-0 m-0 flex gap-[var(--space-2)] overflow-hidden text-text-dim font-mono text-xs whitespace-nowrap";

/**
 * Set around a page that stands as a tab of a pane's document panel (components/DocPanel.tsx). The panel's tab row
 * names the page, closes it and reloads it (`reloads` counts those), so the page is drawn with no frame, name, Close
 * or Reload of its own: its address and its other controls take the row a file's tab has under the tabs.
 */
export const WebPanelTabContext = createContext<{ reloads: number } | null>(null);

/**
 * A page served by this PC: a tab of a pane's document panel (`WebPanelTabContext`), or a closable popup where it
 * stands beside no pane. The frame is cross-origin (another port), so its scripts and storage are its own; the
 * sandbox still keeps it from navigating this window. A page of another PC is named by its address
 * there (`url`) and framed where the server forwards it (`frame`, components/BrowserPanelSlot.tsx).
 */
export function WebPanel({ url, onClose, covered = false, frame: framed = url, source, notice, details, onReload, onLoad }: WebPanelProps) {
  const t = useT();
  const tab = useContext(WebPanelTabContext);
  const tabbed = tab !== null;
  const [loads, setLoads] = useState(0);
  // the panel's own Reload: the page is loaded again, and where it is framed asked again, as this header's Reload does
  const reloads = tab?.reloads ?? 0;
  const reloaded = useRef(reloads);
  useEffect(() => {
    if (reloaded.current === reloads) return;
    reloaded.current = reloads;
    onReload?.();
  }, [reloads, onReload]);
  const body = useRef<HTMLDivElement>(null);
  const surface = useFocusTrap<HTMLElement>(!tabbed, { initialFocus: body, paused: covered });
  useSheetSwipe(surface, tabbed || covered ? null : onClose);
  useEffect(() => {
    if (tabbed || covered) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || nativeModalOver(surface.current)) return;
      // a page an agent drives keeps its own keys (components/BrowserControlView.tsx)
      if (event.target instanceof Element && event.target.closest("[data-remote-keys]") !== null) return;
      if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((dialog) => dialog !== surface.current && dialog.contains(document.activeElement))) return;
      // a card open over the header (the page's details) closes first: the key is its own
      if (surface.current?.querySelector('[aria-expanded="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [tabbed, covered, onClose, surface]);
  const label = pageLabel(url);
  const actionClass = tabbed ? TAB_ACTION_CLASS : MODAL_ACTION_CLASS;
  const frame = framed === null ? notice : <iframe key={`${framed}#${loads + reloads}`} className="file-viewer-page web-panel-page flex-auto w-full min-h-0 h-auto border-0 rounded-none bg-[var(--pdf-page)]" src={framed} title={label} onLoad={onLoad}
    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" />;
  const actions = <div className={tabbed ? "file-viewer-actions flex items-center flex-none gap-[var(--space-1)]"
    : "file-viewer-actions flex items-center flex-none gap-[var(--space-4)] [@media(max-width:600px)]:[grid-area:actions] [@media(max-width:600px)]:gap-0"}>
    {framed !== null && !tabbed && <button type="button" className={actionClass} aria-label={t("Reload page")} title={t("Reload page")} onClick={() => { setLoads((count) => count + 1); onReload?.(); }}><RotateCw aria-hidden="true" /></button>}
    {framed !== null && <ExternalLink kind="link" className={actionClass} href={framed} aria-label={t("Open in a new tab")} title={t("Open in a new tab")}><ExternalLinkIcon aria-hidden="true" /></ExternalLink>}
    {details?.(actionClass, !tabbed)}
  </div>;
  const close = <button type="button" className={`${actionClass} file-viewer-close [@media(max-width:600px)]:[grid-area:close]`} aria-label={t("Close page")} title={t("Close page")} onClick={onClose}><X aria-hidden="true" /></button>;
  const page = <div ref={body} className="file-viewer-body web-panel-body flex-auto min-w-0 min-h-0 flex flex-col items-center overflow-auto overscroll-contain [scrollbar-color:var(--scrollbar-thumb)_var(--scrollbar-track)] p-0 bg-surface-canvas focus:not-focus-visible:outline-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]" tabIndex={-1}>{frame}</div>;
  if (tabbed) return (
    <section ref={surface} className="web-panel web-panel-tab file-viewer flex-auto w-full max-w-none min-w-0 min-h-0 max-h-none flex flex-col" aria-label={label} tabIndex={-1}>
      <div className={TAB_TOOLBAR_CLASS}>
        <p className={TAB_ADDRESS_CLASS} title={url}>
          <span className="web-panel-address min-w-0 overflow-hidden text-ellipsis">{url}</span>
          {source !== undefined && <span className="web-panel-source flex-none max-w-[50%] truncate">{`· ${source}`}</span>}
        </p>
        {actions}
      </div>
      {page}
    </section>
  );
  return (
    <div className={MODAL_SCRIM_CLASS} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={surface} className={MODAL_SECTION_CLASS} role="dialog" aria-modal aria-labelledby="web-panel-title" tabIndex={-1}>
        <header className={MODAL_HEADER_CLASS}>
          <div className="file-viewer-title flex-auto min-w-0 [@media(max-width:600px)]:[grid-area:title]">
            <h2 className={cn("modal-title m-0 flex-1 flex min-w-0 whitespace-nowrap text-lg font-semibold leading-[var(--lh-tight)] tracking-[var(--tracking-tight)] text-text-strong", source !== undefined && "flex-col")} id="web-panel-title" title={url}>
              <span className="file-viewer-stem min-w-0 overflow-hidden text-ellipsis">{label}</span>
              {/* the PC keeps its name whole where the address is cut: under it */}
              {source !== undefined && <span className={SOURCE_MODAL_CLASS}>{source}</span>}
            </h2>
          </div>
          {actions}
          {close}
        </header>
        {page}
      </section>
    </div>
  );
}
