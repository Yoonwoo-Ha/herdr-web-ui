import { useState } from "react";
import { MonitorDown, X } from "lucide-react";

import "./DevicePairedNotice.css";

import { ExternalLink } from "../lib/externalLink.ts";
import { useT } from "../lib/i18n.ts";
import { inMacApp } from "../lib/nativeApp.ts";
import { compareVersions, parseVersion } from "../lib/relay/skew.ts";

declare const __APP_VERSION__: string;

const KEY = "ovis:desktop-app-hint-dismissed";
/** The home page offers the Apple silicon and the Intel build: the Mac app's web view cannot tell which this Mac needs. */
const DOWNLOAD = "https://ovis.sh/";

/**
 * The first stable release whose desktop app signs in to an account. This page ships with its server's release,
 * so a stable version at or past it says that desktop app is out; before it, or on a pre-release, nothing shows.
 */
const FIRST_RELEASE = [0, 5, 14] as const;

function desktopAppReleased(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== null && !version.includes("-") && compareVersions(parsed, FIRST_RELEASE) >= 0;
}

function readDismissed(): boolean {
  try { return window.localStorage.getItem(KEY) === "1"; } catch { return false; }
}

/**
 * One line in the older Mac app (app/mac, which has no updater of its own, so only the page it shows can say
 * anything): the desktop app is out, and its account sign-in reaches the other PCs. Nobody is moved; the second
 * line says why one might stay, since the desktop app runs its own herdr-core and this Mac's herdr terminals do
 * not show there, and how to keep both: both apps are named Ovis.app, so Finder offers to replace this one.
 * Like InstallHint it never comes back once closed.
 */
export function DesktopAppHint() {
  const t = useT();
  const [dismissed, setDismissed] = useState(readDismissed);
  if (dismissed || !inMacApp() || !desktopAppReleased(__APP_VERSION__)) return null;
  const dismiss = () => {
    try { window.localStorage.setItem(KEY, "1"); } catch { }
    setDismissed(true);
  };
  return (
    <div className="update-notice is-paired" role="status" data-testid="desktop-app-hint">
      <MonitorDown aria-hidden="true" />
      <span className="device-notice-text">
        <span>{t("A new desktop app is out. Sign in and it connects to your other PCs right away.")}</span>
        <span className="settings-hint">{t("It runs its own herdr-core, so this Mac's herdr terminals do not show in it. To keep this app too, choose Keep Both when Finder asks.")}</span>
      </span>
      <div className="device-paired-actions">
        <ExternalLink kind="link" className="btn" href={DOWNLOAD}>{t("Download")}</ExternalLink>
        <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={dismiss}><X /></button>
      </div>
    </div>
  );
}
