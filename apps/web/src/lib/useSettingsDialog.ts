import { useCallback, useEffect, useRef, useState } from "react";
import type { AppLink } from "../../../../next/bridge/lib/deepLink.ts";
import { keyboardTypingField } from "../../../../packages/terminal/keyboard.ts";
import { takeMoveProgress } from "./moveProgressRequest.ts";
import { endVisit, leadTo, stayHere, toGuide, visiting } from "./newScreens.ts";
import { requestSettingsPage } from "./paletteSettings.ts";
import { loadedOnSettingsEntry, onSettingsHistory, onSettingsStepOver, recordSettings, settingsEntry, settingsStepPending } from "./settingsHistory.ts";

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** A field whose typed text goes when Settings closes: a search only narrows what is listed. */
const holdsDraft = (target: EventTarget | null): target is TextField =>
  (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.type !== "search" && keyboardTypingField(target);

export function useSettingsDialog(initialLink: AppLink | null) {
  const [settingsOpen, setSettingsOpen] = useState(() => initialLink?.settings != null);
  const [settingsLinkPage, setSettingsLinkPage] = useState<string | null>(() => initialLink?.settings ?? null);
  const [settingsLinkSection, setSettingsLinkSection] = useState<string | null>(() => initialLink?.section ?? null);
  const [settingsPage, setSettingsPage] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<"updates" | null>(null);
  const visits = useRef(initialLink?.settings != null);
  const closeSettings = useCallback(() => {
    if (visits.current) stayHere();
    visits.current = false;
    requestSettingsPage(null);
    // asked for with this Settings, whose page may not have been loaded yet
    takeMoveProgress();
    setSettingsOpen(false);
    setSettingsSection(null);
    setSettingsLinkPage(null);
    setSettingsLinkSection(null);
    setSettingsPage(null);
  }, []);
  // whoever came from the new screens for Settings goes back there as they close it, and not where it opens a pane
  // so does a reload in it, which closes it
  const [left, setLeft] = useState(() => visiting() && loadedOnSettingsEntry());
  const leaveSettings = useCallback(() => { if (visits.current) { visits.current = false; setLeft(true); } closeSettings(); }, [closeSettings]);
  /** A sign-in that was begun in the settings goes on in this pane. Whoever came from the new screens for the settings has it there; false for all others. */
  const leaveFor = useCallback((machine: string, pane: string): boolean => {
    if (!visits.current || !leadTo(machine, pane)) return false;
    leaveSettings();
    return true;
  }, [leaveSettings]);
  const openGuide = useCallback(() => { if (visits.current) { visits.current = false; toGuide(); } closeSettings(); }, [closeSettings]);
  const settingsLinkPageRef = useRef(settingsLinkPage); settingsLinkPageRef.current = settingsLinkPage;
  const onSettingsPage = useCallback((page: string | null) => {
    setSettingsPage(page);
    if (page !== settingsLinkPageRef.current) setSettingsLinkSection(null);
  }, []);
  useEffect(() => onSettingsHistory((entry, own) => {
    if (own) return;
    if (entry === null) leaveSettings();
    else setSettingsOpen(true);
  }), [leaveSettings]);
  useEffect(() => {
    if (!settingsOpen) {
      requestSettingsPage(null);
      recordSettings([]);
      return;
    }
    // Claim Settings's history entry synchronously on the opening commit (taking over any closing
    // sheet such as CommandPalette before its leaveSheet timer runs) even while SettingsDialog's
    // lazy chunk is still downloading.
    if (settingsEntry(window.history.state) === null) {
      recordSettings([{ page: null, keyBar: false }]);
    }
  }, [settingsOpen]);
  // after its own entries have left the history, which takes the browser a moment
  useEffect(() => {
    if (!left) return;
    if (settingsStepPending()) return onSettingsStepOver(() => { endVisit(); });
    endVisit();
  }, [left]);
  // The fields typed into while Settings is open are its own, or those of a dialog over it: nothing under a
  // modal takes typing. The fields are asked, not React: a secret's text is in its field alone.
  const typedFields = useRef(new Set<TextField>());
  useEffect(() => {
    if (!settingsOpen) return;
    const fields = typedFields.current;
    const typed = ({ target }: Event): void => { if (holdsDraft(target)) fields.add(target); };
    document.addEventListener("input", typed, true);
    return () => { document.removeEventListener("input", typed, true); fields.clear(); };
  }, [settingsOpen]);
  const holdsTypedText = (): boolean => [...typedFields.current].some((field) => field.isConnected && field.value !== "");
  /**
   * A link or a tapped alert shows its pane (lib/useSelection.ts), so Settings over it closes as Escape closes it.
   * Not while a field still holds text typed into it: unlike the choices, which are saved as they are made, that would be lost.
   */
  const closeSettingsForLanding = (): void => {
    if (settingsOpen && !holdsTypedText()) closeSettings();
  };

  return {
    settingsOpen,
    setSettingsOpen,
    settingsLinkPage,
    setSettingsLinkPage,
    settingsLinkSection,
    setSettingsLinkSection,
    settingsPage,
    setSettingsPage,
    settingsSection,
    setSettingsSection,
    closeSettings,
    leaveSettings,
    openGuide, leaveFor,
    closeSettingsForLanding,
    onSettingsPage,
  };
}
