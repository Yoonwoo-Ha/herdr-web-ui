import { useCallback, useEffect, useRef, useState } from "react";
import type { AppLink } from "./deepLink.ts";
import { keyboardTypingField } from "./keyboard.ts";
import { requestSettingsPage } from "./paletteSettings.ts";
import { onSettingsHistory, recordSettings, settingsEntry } from "./settingsHistory.ts";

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
  const closeSettings = useCallback(() => {
    requestSettingsPage(null);
    setSettingsOpen(false);
    setSettingsSection(null);
    setSettingsLinkPage(null);
    setSettingsLinkSection(null);
    setSettingsPage(null);
  }, []);
  const settingsLinkPageRef = useRef(settingsLinkPage); settingsLinkPageRef.current = settingsLinkPage;
  const onSettingsPage = useCallback((page: string | null) => {
    setSettingsPage(page);
    if (page !== settingsLinkPageRef.current) setSettingsLinkSection(null);
  }, []);
  useEffect(() => onSettingsHistory((entry, own) => {
    if (own) return;
    if (entry === null) closeSettings();
    else setSettingsOpen(true);
  }), [closeSettings]);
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
    closeSettingsForLanding,
    onSettingsPage,
  };
}
