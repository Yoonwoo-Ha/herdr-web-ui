import { useEffect, useRef, useState } from "react";
import { GitPullRequest, Monitor } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { githubCliPcs, shownAccounts, startGitHubSignIn, useGitHubCliStatus } from "../lib/githubCli.ts";
import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

const GH_INSTALL_URL = "https://cli.github.com";

export interface GitHubPageProps {
  machines?: readonly Pick<Machine, "id" | "name" | "state">[];
  /** a device that can only watch is shown no accounts and starts no sign-in */
  watching?: boolean;
  /** shows the sign-in tab once the PC opened it */
  onOpenPane?: (machineId: string, paneId: string) => void;
}

export function GitHubPage({ machines = [], watching = false, onOpenPane }: GitHubPageProps) {
  const { settings, update } = useSettings();
  const t = useT();
  const connected = githubCliPcs(machines);
  return (
    <SettingsBare.Provider value={true}>
      <SettingsGroup section="github">
        <SettingsRow label={t("Show pull requests")} icon={GitPullRequest} reset={["showPullRequests"]} keywords={t("pull requests PR badge gh")}
          description={t("On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.")}>
          <Toggle label={t("Show pull requests")} checked={settings.showPullRequests} onChange={(showPullRequests) => update({ showPullRequests })} />
        </SettingsRow>
      </SettingsGroup>
      {/* which accounts a PC signs in with is shown to a device that may drive it (apps/host/services/access/permission-manager.ts) */}
      {!watching && connected.length > 0 && (
        <SettingsGroup title={t("GitHub CLI sign-in")} section="github-accounts" heading>
          {connected.map((machine) => <GitHubPcRow key={machine.id} machine={machine} watching={watching} onOpenPane={onOpenPane} />)}
        </SettingsGroup>
      )}
    </SettingsBare.Provider>
  );
}

function GitHubPcRow({ machine, watching, onOpenPane }: { machine: { id: string; name: string }; watching: boolean; onOpenPane: ((machineId: string, paneId: string) => void) | undefined }) {
  const t = useT();
  const read = useGitHubCliStatus(machine.id);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  // a sign-in answered after its row went (Settings closed, or opened again) leaves the tab on the PC and moves nothing here
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  const signIn = (): void => {
    setStarting(true);
    setStartFailed(false);
    startGitHubSignIn(machine.id).then(
      (paneId) => { if (shown.current) onOpenPane?.(machine.id, paneId); },
      () => { if (shown.current) setStartFailed(true); },
    ).finally(() => { if (shown.current) setStarting(false); });
  };

  const status = read.kind === "read" ? read.status : null;
  const accounts = status?.gh === "found" ? shownAccounts(status.accounts) : [];
  const state = read.kind === "loading" ? t("Checking…")
    : read.kind === "failed" ? t("Couldn't read gh on this PC.")
    : status?.gh === "missing" ? t("GitHub CLI (gh) is not installed.")
    : accounts.length === 0 ? t("Not signed in to GitHub.")
    : accounts.map((account) => account.host === "github.com" ? `@${account.login}` : `@${account.login} (${account.host})`).join(", ");
  const canSignIn = !watching && onOpenPane !== undefined && status?.gh === "found";
  return (
    <SettingsRow label={machine.name} icon={Monitor} keywords={t("gh auth login sign in account")}
      description={t("Sign in opens a terminal tab on this PC that runs gh auth login. Follow its steps there: it shows a code to enter at github.com/login/device.")}
      condition={<span className="settings-condition" role="status">{startFailed ? t("Couldn't open the sign-in tab.") : state}</span>}>
      {status?.gh === "missing"
        ? <ExternalLink kind="link" className="btn" href={GH_INSTALL_URL}>{t("Install gh")}</ExternalLink>
        : canSignIn && <button type="button" className="btn" disabled={starting} aria-busy={starting} onClick={signIn}>{accounts.length === 0 ? t("Sign in") : t("Sign in again")}</button>}
    </SettingsRow>
  );
}
