import { Dialog } from "@base-ui/react/dialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowLeft, ChevronRight, Search, X, type LucideIcon } from "lucide-react";

import "./SettingsDialog.css";
import "./AccountMethods.css";

import type { AppActions } from "../lib/actions.ts";
import { useT } from "../lib/i18n.ts";
import { focusInOtherModal, nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { KeyBarSettings } from "./KeyBarSettings.tsx";
import { onSettingsHistory, recordSettings, settingsEntry, settingsLevels, type SettingsLevel } from "../lib/settingsHistory.ts";
import { foldSettingsText, SettingsQuery, settingsQueryWords } from "./SettingsControls.tsx";
import type { UpdatesModel } from "../lib/updates.ts";
import type { UserError } from "../lib/userError.ts";
import type { HerdrCoreFacts, HerdrRuntimeFacts, Machine, MachineSettings } from "../../../../packages/protocol/machines.ts";
import { machineRequest } from "../lib/api.ts";
import type { PushActionResult } from "../lib/pushHealth.ts";
import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { AgentsSettings } from "./AgentsSettings.tsx";
import { AppearancePage } from "./SettingsAppearancePage.tsx";
import { ChatPage } from "./SettingsChatPage.tsx";
import { TerminalPage } from "./SettingsTerminalPage.tsx";
import { AlertsPage } from "./SettingsAlertsPage.tsx";
import { ExperimentalPage } from "./SettingsExperimentalPage.tsx";
import { GitHubPage } from "./SettingsGitHubPage.tsx";
import { ShortcutsPage } from "./SettingsShortcutsPage.tsx";
import { DEVICES_SECTION, DevicesPage } from "./SettingsDevicesPage.tsx";
import { AboutPage } from "./SettingsAboutPage.tsx";
import { ThisPcRuntime } from "./SettingsEnvironmentsPage.tsx";
import { ModelsPage, PermissionsPage, UsagePage } from "./SettingsAgentTopics.tsx";
import { SETTINGS_PAGES as PAGES, useSettingsPages, type PageGroup, type SettingsPage } from "../lib/settingsPages.ts";
import { useSheetSwipe } from "../lib/sheets.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { CrashProbe, RegionCrash } from "./AppCrash.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { requestedSettingsPage, requestSettingsPage } from "../lib/paletteSettings.ts";
import { currentSettingsPage } from "../lib/deepLink.ts";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialogHeader } from "./ui/Dialog.tsx";
import { UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from "./ui/Tabs.tsx";

export interface SettingsDialogProps {
  open: boolean;
  /** this PC lists account-opens-all/1 now (its step-2 switch is on), from the local socket's features */
  opensAll?: () => boolean;
  /** this PC's last feature list lacked account-opens-all/1 (an explicit withdrawal, S32-1) */
  withdrawn?: () => boolean;
  section?: "updates" | null;
  linkPage?: string | null;
  linkSection?: string | null;
  onPage?: (page: string | null) => void;
  onClose: () => void;
  onUsageLogin: (paneId: string) => void;
  onOpenPane: (machineId: string, paneId: string) => void;
  actions: AppActions;
  updates: UpdatesModel;
  auth: HealthAuth | null;
  herdrVersion: string | null;
  herdrRuntime?: "herdr" | "herdr-core" | null;
  herdrCore?: HerdrCoreFacts | null;
  herdrRuntimeFacts?: HerdrRuntimeFacts | null;
  /** this PC's own core takes hc's restore_screen (packages/protocol/machines.ts HerdrIdentity) */
  herdrRestoreScreen?: boolean;
  picturesByDefault?: boolean;
  bootId?: string | null;
  onServerRestarted?: () => void;
  /** what protects this server, from the last bridge health check: never an earlier answer once one fails */
  security: SecurityFacts;
  onEnableNotifications: () => Promise<PushActionResult>;
  saveError: UserError | null;
  savePaused: boolean;
  saveRetrying: boolean;
  onRetrySave: () => void;
  overPreview?: boolean;
  machines?: readonly Machine[];
}

/**
 * The access facts as the app last heard them: `absent` is a server that answered without them
 * (an older one), `error` one that did not answer. Neither is ever filled in from `auth` or from
 * the missing LAN warning.
 */

export { useSettingsPages };

function openFolds(group: HTMLElement): void {
  for (let fold = group.closest("details"); fold !== null; fold = fold.parentElement?.closest("details") ?? null) fold.open = true;
}

/** the listed pages in their groups, each page keeping its place in the whole list for the arrow keys */
function groupsOf(pages: readonly { id: SettingsPage; icon: LucideIcon; group: PageGroup }[]): { group: PageGroup; members: { id: SettingsPage; icon: LucideIcon; index: number }[] }[] {
  const groups: { group: PageGroup; members: { id: SettingsPage; icon: LucideIcon; index: number }[] }[] = [];
  pages.forEach(({ id, icon, group }, index) => {
    const last = groups.at(-1);
    if (last?.group === group) last.members.push({ id, icon, index });
    else groups.push({ group, members: [{ id, icon, index }] });
  });
  return groups;
}

const NARROW_QUERY = "(max-width: 640px)";

const useNarrow = (): boolean => useMediaQuery(NARROW_QUERY);

function shownBy(entry: SettingsLevel | null): { page: SettingsPage | null; keyBar: boolean } | null {
  if (entry === null) return null;
  const page = PAGES.find(({ id }) => id === (entry.page === null ? null : currentSettingsPage(entry.page)))?.id ?? null;
  return page === null && entry.page !== null ? null : { page, keyBar: entry.keyBar && page === "terminal" };
}

const MOVED_GROUPS: Readonly<Record<string, string>> = { "agent-claude": "agent-models", "agent-codex": "agent-models", phone: "devices", remote: "devices", portal: "devices", "chat-more": "conversation", links: "file-viewer" };

/** the groups that left a page for one of their own: a link or a request for the old page lands on the new one */
const MOVED_TO_PAGE: Readonly<Record<string, SettingsPage>> = { connect: "environments", "plan-limits": "usage", "other-accounts": "usage", "usage-connection": "usage", "agent-claude": "models", "agent-codex": "models", runtime: "runtime", account: "environments", pcs: "environments", remote: "environments", portal: "environments", "connect-others": "environments", "sidebar-pcs": "environments", "remote-more": "environments" };

function pageOf(page: SettingsPage | null, section: string | null | undefined): SettingsPage | null {
  const moved = section ? MOVED_TO_PAGE[section] : undefined;
  return moved !== undefined && (page === "environments" || page === "chat" || page === "about" || page === "agents") ? moved : page;
}

export function SettingsDialog(props: SettingsDialogProps) {
  return props.open ? <RenderBoundary resetKey={null} fallback={() => <SettingsCrash onClose={props.onClose} overPreview={props.overPreview ?? false} />}>
    <CrashProbe region="settings" />
    <OpenSettingsDialog {...props} />
  </RenderBoundary> : null;
}

/**
 * Base UI's non-modal FloatingPortal disables tabbability on its descendants on focusout so
 * external Tab order skips the portal. SettingsDialog owns Tab order via useFocusTrap (which
 * cycles between the dialog and external .relay-pairing-prompt overlays), so keep every tab
 * stop inside the portal reachable when focus moves out to an overlay.
 */
function useKeepPortalTabStops(): (node: HTMLDivElement | null) => void {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!portal) return;
    const restore = (): void => {
      for (const el of portal.querySelectorAll<HTMLElement>("[data-tabindex]")) {
        const prev = el.dataset["tabindex"];
        delete el.dataset["tabindex"];
        if (prev) el.setAttribute("tabindex", prev);
        else el.removeAttribute("tabindex");
      }
    };
    restore();
    portal.addEventListener("focusout", restore);
    return () => { portal.removeEventListener("focusout", restore); };
  }, [portal]);
  return setPortal;
}

function SettingsCrash({ onClose, overPreview }: { onClose: () => void; overPreview: boolean }) {
  const t = useT();
  useEffect(() => { recordSettings([{ page: null, keyBar: false }]); }, []);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const surface = useFocusTrap<HTMLDivElement>(true, { initialFocus: closeRef, paused: !mounted });
  const setSurface = useCallback((node: HTMLDivElement | null) => {
    surface.current = node;
    setMounted(node !== null);
  }, [surface]);
  const setPortal = useKeepPortalTabStops();
  useSheetSwipe(surface, onClose);
  return (
    <div ref={setHost} className="contents">
    <Dialog.Root
      open
      modal={false}
      disablePointerDismissal
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (details.reason === "escape-key") {
          const event = details.event as KeyboardEvent;
          if (event.isComposing || event.keyCode === 229 || focusInOtherModal(surface.current) || nativeModalOver(surface.current)) {
            details.cancel();
            details.allowPropagation();
            return;
          }
          event.stopPropagation();
        }
        onClose();
      }}
    >
      <Dialog.Portal container={host} ref={setPortal}>
        <Dialog.Viewport
          className={cn(
            "modal-scrim fixed inset-0 flex items-center justify-center bg-scrim [@media(max-width:640px)]:items-end [@media(max-width:640px)]:p-0",
            overPreview ? "settings-over-preview z-[calc(var(--z-modal)+2)]" : "z-[var(--z-modal)]",
          )}
          onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          <Dialog.Popup
            ref={setSurface}
            role="dialog"
            aria-modal="true"
            aria-label={t("Settings")}
            tabIndex={-1}
            initialFocus={false}
            finalFocus={false}
            className="modal flex flex-col overflow-hidden rounded-xl border border-border-hairline-active bg-panel shadow-dialog [@media(max-width:640px)]:rounded-b-none"
          >
            <RegionCrash message={t("Settings can't be shown.")} retry={onClose} retryLabel={t("Close")} buttonRef={closeRef} />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
    </div>
  );
}

function SaveFailure({ error, paused, retrying, onRetry }: { error: UserError; paused: boolean; retrying: boolean; onRetry: () => void }) {
  const t = useT();
  return <div className="settings-save-error flex flex-col gap-2" role="alert" data-paused={paused || undefined}>
    {error.detail === null ? <p className="m-0 text-status-blocked text-xs">{error.message}</p> : <details className="settings-details group">
      <summary className="m-0 text-status-blocked text-xs">{error.message}<span className="settings-details-toggle">{t("Details")}</span></summary>
      <code className="hidden group-open:block text-text-dim font-ui [overflow-wrap:anywhere]">{error.detail}</code>
    </details>}
    <div className="settings-save-local flex flex-wrap items-center gap-y-2 gap-x-3">
      <p className="flex-[1_1_12rem] m-0 [overflow-wrap:break-word] text-text-dim text-md [@media(hover:none)_and_(pointer:coarse)]:text-chat">{retrying ? t("Sending the change to the server…") : t("Not saved on the server yet; reloading or closing this page can undo the change.")}</p>
      <Button className="text-md pointer-coarse:[&.btn]:min-h-[var(--touch-target)] [@media(hover:none)_and_(pointer:coarse)]:text-chat disabled:opacity-100 disabled:text-text-dim pointer-fine:active:enabled:bg-elevated pointer-fine:active:enabled:border-accent [@media(hover:none)_and_(pointer:coarse)]:active:enabled:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:active:enabled:bg-hover" disabled={retrying} aria-busy={retrying} onClick={onRetry}>{t("Retry")}</Button>
    </div>
  </div>;
}

export function matchedGroups(result: Element | null, words: readonly string[]): string[] {
  if (!result) return [];
  const foldedWords = words.map(foldSettingsText);
  const directMatches = (group: HTMLElement): HTMLElement[] => [
    ...group.querySelectorAll<HTMLElement>(":scope > .settings-card > [data-setting], :scope > .settings-card > [data-found]"),
  ];
  const groups = [...result.querySelectorAll<HTMLElement>(":scope > .settings-section[data-section], :scope > [data-section][data-found]")].filter(
    (group) => group.hasAttribute("data-found") || directMatches(group).length > 0,
  );
  const holdsAll = (group: HTMLElement) => {
    const text = foldSettingsText(group.hasAttribute("data-found") ? group.textContent ?? "" : directMatches(group).map((item) => item.textContent ?? "").join(" "));
    return foldedWords.every((word) => text.includes(word));
  };
  return [...new Set([...groups.filter(holdsAll), ...groups.filter((group) => !holdsAll(group))]
    .map((group) => group.dataset["section"])
    .filter((name): name is string => name !== undefined))];
}

function SettingsFocusEffect({
  page,
  keyBarOpen,
  narrow,
  section,
  searching,
  linked,
  linkSection,
  asked,
  tabsRef,
  settingsBodyRef,
  backRef,
  keyBarButtonRef,
  settingsScrollRef,
  landing,
}: {
  page: SettingsPage | null;
  keyBarOpen: boolean;
  narrow: boolean;
  section: "updates" | null;
  searching: boolean;
  linked: SettingsPage | null;
  linkSection: string | null;
  asked: { page: SettingsPage; section?: string | undefined } | null;
  tabsRef: RefObject<HTMLDivElement | null>;
  settingsBodyRef: RefObject<HTMLDivElement | null>;
  backRef: RefObject<HTMLButtonElement | null>;
  keyBarButtonRef: RefObject<HTMLButtonElement | null>;
  settingsScrollRef: RefObject<number>;
  landing: RefObject<{ page: SettingsPage; sections: string[] } | null>;
}) {
  const shown = useRef<{ page: SettingsPage | null; keyBar: boolean } | null>(null);
  const following = useRef<{ group: HTMLElement; page: SettingsPage | null } | null>(null);
  const awaited = useRef<{ named: string; page: SettingsPage | null } | null>(null);
  const tab = (id: SettingsPage | null): HTMLElement | null => tabsRef.current?.querySelector<HTMLElement>(id === null ? '[role="tab"]' : `[data-settings-page="${id}"]`) ?? null;
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { page, keyBar: keyBarOpen };
    const landed = landing.current;
    if (keyBarOpen) backRef.current?.focus();
    else if (!searching && landed !== null && landed.page === page) {
      landing.current = null;
      const groups = landed.sections.map((name) => settingsBodyRef.current?.querySelector<HTMLElement>(`[data-section="${CSS.escape(name)}"]`) ?? null).filter((group): group is HTMLElement => group !== null);
      for (const group of groups) openFolds(group);
      const first = groups[0];
      if (first) {
        first.focus({ preventScroll: true });
        first.scrollIntoView({ block: "start" });
        following.current = { group: first, page };
      } else {
        if (narrow) backRef.current?.focus();
        else tab(page)?.focus();
        const named = landed.sections[0];
        if (named !== undefined) awaited.current = { named, page };
      }
    } else if (before?.keyBar && before.page === page) {
      if (settingsBodyRef.current) settingsBodyRef.current.scrollTop = settingsScrollRef.current;
      keyBarButtonRef.current?.focus({ preventScroll: true });
    } else if (before === null) {
      const asName = section === "updates" ? "updates" : asked?.section ?? (linked && linkSection ? linkSection : null);
      const named = asName === null ? null : MOVED_GROUPS[asName] ?? asName;
      const pointed = named ? settingsBodyRef.current?.querySelector<HTMLElement>(`[data-section="${CSS.escape(named)}"]`) : null;
      if (pointed) {
        openFolds(pointed);
        pointed.focus({ preventScroll: true });
        pointed.scrollIntoView();
        following.current = { group: pointed, page };
      } else {
        tab(page)?.focus();
        if (named) awaited.current = { named, page };
      }
    } else if (before.page !== page && narrow) {
      if (page !== null) backRef.current?.focus();
      else tab(before.page)?.focus();
    }
    // The subscription is made again whenever this runs, so development's replay of the effect
    // keeps following
    const body = settingsBodyRef.current;
    const wait = awaited.current;
    // a new search or any focus move ends the wait: the late group would take that focus back
    if (wait !== null && (wait.page !== page || keyBarOpen || searching)) awaited.current = null;
    else if (wait !== null && body) {
      const moves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
      const anchor = document.activeElement;
      const moved = (event: FocusEvent): void => { if (event.target !== anchor) stop(); };
      const unsubscribe = (): void => {
        observer.disconnect();
        for (const move of moves) body.removeEventListener(move, stop);
        document.removeEventListener("focusin", moved);
      };
      const stop = (): void => { awaited.current = null; unsubscribe(); };
      const observer = new MutationObserver(() => {
        const group = body.querySelector<HTMLElement>(`[data-section="${CSS.escape(wait.named)}"]`);
        if (!group) return;
        stop();
        openFolds(group);
        group.focus({ preventScroll: true });
        group.scrollIntoView();
      });
      observer.observe(body, { childList: true, subtree: true });
      for (const move of moves) body.addEventListener(move, stop, { passive: true });
      document.addEventListener("focusin", moved);
      return unsubscribe;
    }
    const follow = following.current;
    if (follow === null || follow.page !== page || keyBarOpen) { following.current = null; return; }
    const observer = new ResizeObserver(() => follow.group.scrollIntoView());
    const moves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const unsubscribe = (): void => {
      observer.disconnect();
      for (const move of moves) body?.removeEventListener(move, stop);
    };
    const stop = (): void => { following.current = null; unsubscribe(); };
    observer.observe(follow.group);
    for (const move of moves) body?.addEventListener(move, stop, { passive: true });
    return unsubscribe;
  }, [asked?.section, backRef, keyBarButtonRef, keyBarOpen, landing, linkSection, linked, narrow, page, searching, section, settingsBodyRef, settingsScrollRef, tabsRef]);
  return null;
}

function OpenSettingsDialog({ section = null, linkPage = null, linkSection = null, onPage, onClose, onUsageLogin, onOpenPane, actions, updates, auth, herdrVersion, herdrRuntime = null, herdrCore = null, herdrRuntimeFacts = null, herdrRestoreScreen = false, picturesByDefault = false, bootId = null, onServerRestarted, security, onEnableNotifications, saveError, savePaused, saveRetrying, onRetrySave, overPreview = false, machines = [], opensAll, withdrawn }: SettingsDialogProps) {
  const t = useT();
  const narrow = useNarrow();
  const [restored] = useState(() => shownBy(settingsEntry(window.history.state)));
  const linked = PAGES.find((candidate) => candidate.id === currentSettingsPage(linkPage))?.id ?? null;
  // the request is read, not taken, so a remount in development finds it again
  const [asked] = useState(requestedSettingsPage);
  useEffect(() => requestSettingsPage(null), []);
  const [chosen, setChosen] = useState<SettingsPage | null>(
    section === "updates" ? "about"
      : asked ? pageOf(asked.page, asked.section)
      : restored !== null && restored.page !== null ? restored.page
      : pageOf(linked, linkSection) ?? (restored ? restored.page : null),
  );
  const pages = useSettingsPages();
  const page = chosen !== null && pages.some(({ id }) => id === chosen) ? chosen : narrow ? null : pages[0]!.id;
  const [keyBarOpen, setKeyBarOpen] = useState(section === "updates" ? false : restored?.keyBar ?? false);
  useEffect(() => { recordSettings(settingsLevels(narrow, page, keyBarOpen)); }, [narrow, page, keyBarOpen]);
  useEffect(() => { onPage?.(page); }, [onPage, page]);
  useEffect(() => onSettingsHistory((entry, own) => {
    const view = own ? null : shownBy(entry);
    if (view === null) return;
    setChosen(view.page);
    setKeyBarOpen(view.keyBar);
  }), []);
  const keyBarButtonRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const settingsBodyRef = useRef<HTMLDivElement>(null);
  const settingsScrollRef = useRef(0);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const surface = useFocusTrap<HTMLElement>(true, { initialFocus: backRef, paused: !mounted });
  const setSurface = useCallback((node: HTMLElement | null) => {
    surface.current = node;
    setMounted(node !== null);
  }, [surface]);
  const setPortal = useKeepPortalTabStops();
  useSheetSwipe(surface, onClose);
  const label = (id: SettingsPage): string => t(id === "appearance" ? "Appearance" : id === "chat" ? "Chat" : id === "terminal" ? "Terminal" : id === "alerts" ? "Alerts" : id === "agents" ? "Agents" : id === "shortcuts" ? "Shortcuts" : id === "runtime" ? "Runtime" : id === "environments" ? "PCs & devices" : id === "github" ? "GitHub" : id === "permissions" ? "Permissions" : id === "models" ? "Models" : id === "usage" ? "Usage" : id === "experimental" ? "Experimental" : "About");
  const openPage = (id: SettingsPage): void => { setKeyBarOpen(false); setChosen(id); };
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const words = useMemo(() => settingsQueryWords(query), [query]);
  const searching = words.length > 0 && !keyBarOpen && (!narrow || page === null);
  const landing = useRef<{ page: SettingsPage; sections: string[] } | null>(null);
  const openFromSearch = (id: SettingsPage, groups: string[] = []): void => {
    if (id === page && !searching && !keyBarOpen) return;
    landing.current = { page: id, sections: groups }; setQuery(""); openPage(id);
  };
  const openKeyBar = (): void => {
    settingsScrollRef.current = settingsBodyRef.current?.scrollTop ?? 0;
    if (query !== "") {
      setQuery("");
      setChosen("terminal");
      settingsScrollRef.current = 0;
    }
    setKeyBarOpen(true);
  };
  const goBack = (): void => {
    if (keyBarOpen) setKeyBarOpen(false);
    else setChosen(null);
  };
  const tab = (id: SettingsPage | null): HTMLElement | null => tabsRef.current?.querySelector<HTMLElement>(id === null ? '[role="tab"]' : `[data-settings-page="${id}"]`) ?? null;
  const [pcSettings, setPcSettings] = useState<MachineSettings | null>(null);
  const [pcSettingsError, setPcSettingsError] = useState<string | null>(null);
  useEffect(() => {
    if (page !== "environments" && page !== "about" && !searching) return;
    let live = true;
    machineRequest<MachineSettings>("/settings").then((settings) => { if (live) setPcSettings(settings); }, () => { if (live) setPcSettings(null); });
    return () => { live = false; };
  }, [page, searching]);
  const updatePcSettings = async (patch: Partial<MachineSettings>) => {
    try { setPcSettings(await machineRequest<MachineSettings>("/settings", "PATCH", patch)); setPcSettingsError(null); }
    catch (e) { setPcSettingsError(e instanceof Error ? e.message : String(e)); }
  };


  const onTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const to = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? pages.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = pages[(to + pages.length) % pages.length]!.id;
    tab(next)?.focus();
    if (!narrow) openFromSearch(next);
  };

  const body = (page: SettingsPage): ReactNode => {
    switch (page) {
      case "appearance": return <AppearancePage />;
      case "chat": return <ChatPage />;
      case "terminal": return <TerminalPage keyBarButtonRef={keyBarButtonRef} onEditKeyBar={openKeyBar} picturesByDefault={picturesByDefault}
        picturesArrive={picturesByDefault || herdrRuntime === "herdr-core" || machines.some((machine) => machine.runtime === "herdr-core")} herdrTui={herdrRuntime !== "herdr-core"} />;
      case "alerts": return <AlertsPage onEnableNotifications={onEnableNotifications} machines={machines} />;
      case "agents": return <AgentsSettings watching={auth?.role === "watch"} onLocalLogin={onUsageLogin} onOpenPane={onOpenPane} onOpenGuide={onClose} />;
      case "shortcuts": return <ShortcutsPage />;
      // after every device went, its own pairing included, a browser asks the server where it stands: the roster answers, or the gate does
      case "runtime": return <ThisPcRuntime version={herdrVersion} runtime={herdrRuntime} core={herdrCore} facts={herdrRuntimeFacts} bootId={bootId} onServerRestarted={onServerRestarted} onOpenPane={onOpenPane} restoreScreen={herdrRestoreScreen} />;
      case "environments": return <DevicesPage opensAll={opensAll} withdrawn={withdrawn} auth={auth} security={security} onSignOut={actions.lock} onRevokedAll={actions.refresh} openAddPc={actions.openAddPc} connectPc={actions.connectPc} onHome={onClose}
        onShowDevicesFromSearch={() => openFromSearch("environments", [DEVICES_SECTION])}
        machines={machines} pcSettings={pcSettings} pcSettingsError={pcSettingsError} onPcSettings={(patch) => void updatePcSettings(patch)} />;
      case "permissions": return <PermissionsPage watching={auth?.role === "watch"} />;
      case "models": return <ModelsPage watching={auth?.role === "watch"} />;
      case "usage": return <>
        <UsagePage watching={auth?.role === "watch"} machines={machines} />
        <AgentsSettings view="accounts" watching={auth?.role === "watch"} onLocalLogin={onUsageLogin} onOpenPane={onOpenPane} onOpenGuide={onClose} />
      </>;
      case "github": return <GitHubPage machines={machines} watching={auth?.role === "watch"} onOpenPane={onOpenPane} />;
      case "experimental": return <ExperimentalPage />;
      case "about": return <AboutPage updates={updates} herdrVersion={herdrVersion} herdrRuntime={herdrRuntime} herdrRuntimeFacts={herdrRuntimeFacts} bridgesFollow={pcSettings?.auto_update_bridges === true} />;
      default: return null;
    }
  };
  const listShown = !narrow || (page === null && !keyBarOpen);
  const focusable = page ?? pages[0]!.id;

  return (
    <div ref={setHost} className="contents">
    <Dialog.Root
      open
      modal={false}
      disablePointerDismissal
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (nativeModalOver(surface.current)) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        if (details.reason === "escape-key") {
          const event = details.event as KeyboardEvent;
          if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || (!overPreview && focusInOtherModal(surface.current))) {
            details.cancel();
            details.allowPropagation();
            return;
          }
          event.stopPropagation();
          if (keyBarOpen) {
            details.cancel();
            setKeyBarOpen(false);
            return;
          }
          if (query !== "") {
            details.cancel();
            setQuery("");
            searchRef.current?.focus();
            return;
          }
        }
        onClose();
      }}
    >
      <Dialog.Portal container={host} ref={setPortal}>
        <Dialog.Viewport
          className={cn(
            "modal-scrim fixed inset-0 flex items-center justify-center bg-scrim [@media(max-width:640px)]:items-end [@media(max-width:640px)]:p-0",
            overPreview ? "settings-over-preview z-[calc(var(--z-modal)+2)]" : "z-[var(--z-modal)]",
          )}
          onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          <Dialog.Popup
            ref={setSurface}
            render={<section />}
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            initialFocus={false}
            finalFocus={false}
            aria-label={keyBarOpen ? t("Key bar") : t("Settings")}
            className={cn(
              "modal settings-dialog [&.modal]:grid grid-cols-[15rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-xl border border-border-hairline-active bg-panel shadow-dialog [@media(max-width:640px)]:rounded-b-none w-[min(100%,calc(var(--content-w)*1.25))] h-[min(100%,50rem)] [@media(max-width:640px)]:grid-cols-[minmax(0,1fr)] [@media(max-width:640px)]:h-[92%] [&_.icon-button_svg]:w-[var(--icon-size)] [&_.icon-button_svg]:h-[var(--icon-size)] pointer-coarse:[&_.input]:min-h-[var(--touch-target)]",
              searching && "is-searching [@media(max-width:640px)]:grid-rows-[auto_auto_minmax(0,1fr)]",
            )}
          >
      <UiTabs
        orientation="vertical"
        value={searching ? null : page}
        onValueChange={(next) => {
          if (typeof next === "string") openFromSearch(next as SettingsPage);
        }}
        className="settings-tabs-root [&[data-orientation]]:contents"
      >
        <UiDialogHeader bordered className="settings-header col-start-2 row-start-1 [@media(max-width:640px)]:col-start-1">
          {(keyBarOpen || (narrow && page !== null)) && <Button variant="icon" className="pointer-coarse:[&.icon-button]:w-[var(--touch-target)] pointer-coarse:[&.icon-button]:h-[var(--touch-target)]" ref={backRef} aria-label={t("Back to settings")} title={t("Back to settings")} onClick={goBack}><ArrowLeft aria-hidden="true" /></Button>}
          <h2 className="modal-title m-0 flex-1 text-section-title font-semibold text-text-strong">{keyBarOpen ? t("Key bar") : searching && !narrow ? t("Search results") : page === null ? t("Settings") : label(page)}</h2>
          <Button variant="icon" className="pointer-coarse:[&.icon-button]:w-[var(--touch-target)] pointer-coarse:[&.icon-button]:h-[var(--touch-target)]" aria-label={t("Close settings")} title={t("Close settings")} onClick={onClose}><X aria-hidden="true" /></Button>
        </UiDialogHeader>
        {listShown && (
          <nav className={cn("settings-nav flex col-start-1 row-start-1 row-end-3 flex-col gap-3 min-h-0 px-3 py-4 overflow-y-auto bg-nav border-r border-border-hairline [@media(max-width:640px)]:col-start-1 [@media(max-width:640px)]:row-start-2 [@media(max-width:640px)]:row-end-auto [@media(max-width:640px)]:p-4 [@media(max-width:640px)]:bg-surface-well [@media(max-width:640px)]:border-r-0", searching && "[@media(max-width:640px)]:pb-0 [@media(max-width:640px)]:overflow-visible")} aria-label={t("Settings")}>
            <p className="settings-nav-title m-0 px-3 pt-1 text-text-strong text-section-title font-semibold [@media(max-width:640px)]:hidden" aria-hidden="true">{t("Settings")}</p>
            <div className="settings-search relative flex items-center">
              <Search className="absolute left-3 w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-text-dim pointer-events-none" aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                className="input settings-search-input box-border w-full min-w-0 pl-[calc(var(--space-3)+var(--icon-size-md)+var(--space-2))]"
                value={query}
                placeholder={t("Search settings")}
                aria-label={t("Search settings")}
                aria-controls={searching ? "settings-search-results" : undefined}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <UiTabsList ref={tabsRef} className="settings-tabs [&[data-orientation]]:gap-4 [&[hidden]]:hidden" hidden={searching && narrow}>
              {groupsOf(pages).map(({ group, members }) => (
                <div key={group} className="settings-tab-group flex flex-col gap-[var(--space-half)]" role="presentation">
                  {(group === "agents" || group === "connections") && <p className="settings-tab-heading m-0 px-3 text-text-dim text-meta font-semibold" aria-hidden="true">{group === "agents" ? t("Agents") : t("Connections")}</p>}
                  <div className="settings-tab-list flex flex-col gap-[var(--space-half)] [@media(max-width:640px)]:gap-0 [@media(max-width:640px)]:bg-surface-frame-panel [@media(max-width:640px)]:border [@media(max-width:640px)]:border-border-hairline [@media(max-width:640px)]:rounded-lg" role="presentation">
                    {members.map(({ id, icon: Icon, index }) => (
                      <UiTabsTab
                        key={id}
                        value={id}
                        className="settings-tab [&.settings-tab]:flex [&.settings-tab]:justify-start [&.settings-tab]:gap-3 [&.settings-tab]:h-auto [&.settings-tab]:min-h-[var(--control-h)] [&.settings-tab]:px-3 [&.settings-tab]:rounded-md [&.settings-tab]:text-text [&.settings-tab]:text-sm [&.settings-tab]:font-medium [&.settings-tab]:text-left [&.settings-tab]:hover:bg-[var(--side-hover)] [&.settings-tab]:aria-selected:bg-[var(--side-selected)] [&.settings-tab]:aria-selected:text-text-strong [&.settings-tab]:aria-selected:font-[var(--fw-selected)] [&.settings-tab]:aria-selected:contrast-more:shadow-[inset_0_0_0_var(--hairline)_var(--text)] [&.settings-tab]:[@media(max-width:640px)]:min-h-[var(--keybar-h)] [&.settings-tab]:[@media(max-width:640px)]:ps-4 [&.settings-tab]:[@media(max-width:640px)]:pe-3 [&.settings-tab]:[@media(max-width:640px)]:rounded-none [&.settings-tab]:[@media(max-width:640px)]:text-md [@media(max-width:640px)]:[&+.settings-tab]:border-t [@media(max-width:640px)]:[&+.settings-tab]:border-border-hairline motion-reduce:transition-none [@media(hover:none)_and_(pointer:coarse)]:active:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:active:bg-[var(--side-hover)] [&_svg]:flex-none [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:text-text-dim [@media(max-width:640px)]:[&_svg]:w-[var(--icon-size)] [@media(max-width:640px)]:[&_svg]:h-[var(--icon-size)] aria-selected:[&_svg]:text-accent"
                        data-settings-page={id}
                        aria-selected={!searching && page === id}
                        aria-controls={!searching && page === id ? "settings-panel" : undefined}
                        tabIndex={focusable === id ? 0 : -1}
                        onClick={() => openFromSearch(id)}
                        onKeyDown={(event) => onTabKey(event, index)}
                      >
                        <Icon aria-hidden="true" />
                        <span className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{label(id)}</span>
                        <ChevronRight className="settings-tab-chevron hidden [@media(max-width:640px)]:block" aria-hidden="true" />
                      </UiTabsTab>
                    ))}
                  </div>
                </div>
              ))}
            </UiTabsList>
          </nav>
        )}
        {searching ? (
          <div id="settings-search-results" className="modal-body settings-body settings-search-results col-start-2 row-start-2 [@media(max-width:640px)]:col-start-1 [@media(max-width:640px)]:row-start-3 flex min-h-0 flex-1 overflow-y-auto flex-col gap-5 px-5 pt-4 pb-6 bg-surface-well [&>*]:flex-none" role="region" aria-label={t("Search results")}>
            {saveError !== null && <SaveFailure error={saveError} paused={savePaused} retrying={saveRetrying} onRetry={onRetrySave} />}
            <p className="settings-search-empty m-0 text-text-dim text-sm" role="status">{t("No settings match.")}</p>
            <SettingsQuery.Provider value={words}>
              {pages.map(({ id }) => (
                <section key={id} className="settings-search-page" aria-label={label(id)}>
                  <button type="button" className="settings-search-page-title inline-flex self-start items-center gap-1 min-w-[var(--pointer-target)] min-h-[var(--pointer-target)] pointer-coarse:min-w-[var(--touch-target)] pointer-coarse:min-h-[var(--touch-target)] p-0 bg-transparent border-0 rounded-sm text-text-strong text-md font-semibold cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:text-text-dim" aria-label={t("Open {page}", { page: label(id) })} title={t("Open {page}", { page: label(id) })}
                  onClick={(event) => openFromSearch(id, matchedGroups(event.currentTarget.closest(".settings-search-page"), words))}>
                    <span>{label(id)}</span>
                    <ChevronRight aria-hidden="true" />
                  </button>
                  {body(id)}
                </section>
              ))}
            </SettingsQuery.Provider>
          </div>
        ) : page !== null && (
          <UiTabsPanel
            key={page}
            value={page}
            keepMounted
            ref={settingsBodyRef}
            id="settings-panel"
            tabIndex={-1}
            className="modal-body settings-body col-start-2 row-start-2 [@media(max-width:640px)]:col-start-1 flex min-h-0 flex-1 overflow-y-auto flex-col gap-5 px-5 pt-4 pb-6 bg-surface-well [&>*]:flex-none [&[hidden]]:hidden"
            aria-label={label(page)}
            hidden={keyBarOpen}
          >
            {saveError !== null && <SaveFailure error={saveError} paused={savePaused} retrying={saveRetrying} onRetry={onRetrySave} />}
            {body(page)}
          </UiTabsPanel>
        )}
        {keyBarOpen && <div className="modal-body settings-key-bar-body col-start-2 row-start-2 [@media(max-width:640px)]:col-start-1 flex min-h-0 flex-1 flex-col p-0 overflow-hidden"><KeyBarSettings /></div>}
      </UiTabs>
      <SettingsFocusEffect
        page={page}
        keyBarOpen={keyBarOpen}
        narrow={narrow}
        section={section}
        searching={searching}
        linked={linked}
        linkSection={linkSection}
        asked={asked}
        tabsRef={tabsRef}
        settingsBodyRef={settingsBodyRef}
        backRef={backRef}
        keyBarButtonRef={keyBarButtonRef}
        settingsScrollRef={settingsScrollRef}
        landing={landing}
      />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
    </div>
  );
}
