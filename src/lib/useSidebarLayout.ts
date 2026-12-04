import { useCallback, useEffect, useRef, useState } from "react";
import type { AppLink } from "./deepLink.ts";
import { watchDrawerSwipe } from "./edgeSwipe.ts";
import { FILE_PANEL_DOCK_QUERY, storedFilePanelWidth } from "./filePanelWidth.ts";
import { storedSidebarWidth } from "./sidebarWidth.ts";
import { useMediaQuery } from "./useMediaQuery.ts";

export const SECOND_TAP_MS = 400;

export function secondTapOf(openedAt: number | null, at: number): boolean {
  return openedAt !== null && at - openedAt < SECOND_TAP_MS;
}

export interface SidebarLayoutParams {
  initialLink: AppLink | null;
}

export function useSidebarLayout({ initialLink }: SidebarLayoutParams) {
  const [drawerOpen, setDrawerOpen] = useState(() => initialLink?.sidebar === "shown" && window.matchMedia?.("(min-width: 769px)").matches !== true);
  const drawerOpenRef = useRef(drawerOpen); drawerOpenRef.current = drawerOpen;
  const wideScreen = useMediaQuery("(min-width: 769px)");
  useEffect(() => { if (wideScreen) setDrawerOpen(false); }, [wideScreen]);
  // on a phone the drawer follows a swipe in from the left edge, and a swipe back (lib/edgeSwipe.ts)
  useEffect(() => watchDrawerSwipe(() => drawerOpenRef.current, setDrawerOpen,
    () => document.getElementById("workspace-drawer") !== null), []);
  const drawerOpenedAt = useRef<number | null>(null);
  const toggleDrawerByButton = useCallback((at: number) => {
    if (!drawerOpenRef.current) drawerOpenedAt.current = at;
    setDrawerOpen((open) => !open);
  }, [setDrawerOpen]);
  const secondTapOfOpening = useCallback((at: number): boolean => secondTapOf(drawerOpenedAt.current, at), []);
  useEffect(() => { if (!drawerOpen) drawerOpenedAt.current = null; }, [drawerOpen]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => initialLink?.sidebar === "hidden");
  const [sidebarWidth, setSidebarWidth] = useState(storedSidebarWidth);
  const filePanelAvailable = useMediaQuery(FILE_PANEL_DOCK_QUERY);
  const [filePanelWidth, setFilePanelWidth] = useState(storedFilePanelWidth);
  const [sidebarFilterRequest, setSidebarFilterRequest] = useState(0);
  const openSidebarFilter = useCallback(() => {
    if (window.matchMedia("(max-width: 768px)").matches) setDrawerOpen(true);
    else setSidebarCollapsed(false);
    setSidebarFilterRequest((count) => count + 1);
  }, []);
  return { drawerOpen, setDrawerOpen, drawerOpenRef, toggleDrawerByButton, secondTapOfOpening, wideScreen, sidebarCollapsed, setSidebarCollapsed, sidebarWidth, setSidebarWidth, filePanelAvailable, filePanelWidth, setFilePanelWidth, sidebarFilterRequest, openSidebarFilter };
}
