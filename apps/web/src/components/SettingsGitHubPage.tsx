import { GitPullRequest } from "lucide-react";

import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsBare, SettingsGroup, SettingsRow, Toggle } from "./SettingsControls.tsx";

export function GitHubPage() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsBare.Provider value={true}>
      <SettingsGroup section="github">
        <SettingsRow label={t("Show pull requests")} icon={GitPullRequest} reset={["showPullRequests"]} keywords={t("pull requests PR badge gh")}
          description={t("On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.")}>
          <Toggle label={t("Show pull requests")} checked={settings.showPullRequests} onChange={(showPullRequests) => update({ showPullRequests })} />
        </SettingsRow>
      </SettingsGroup>
    </SettingsBare.Provider>
  );
}
