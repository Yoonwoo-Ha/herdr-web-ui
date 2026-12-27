import { AppWindow, Brain, ClipboardPaste, CornerDownLeft, ExternalLink as ExternalLinkIcon, FileClock, FilePen, Forward, Globe, Layers, ListCollapse, MessageSquareReply, MoveHorizontal, PanelRight, Plus, Send, Sparkles, TextCursorInput, WrapText, X, type LucideIcon } from "lucide-react";

import { FILE_OPEN_TARGETS } from "../lib/filePresentation.ts";
import { WEB_LINK_TARGETS } from "../lib/webPanel.ts";
import { canReuseExternalLinkTab } from "../../../../next/bridge/lib/externalLink.ts";
import { enterSendsOn, useSettings, forgetPaneViews } from "../lib/settings.ts";
import { CHAT_WIDTHS, DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { QUICK_REPLIES_MAX, QUICK_REPLY_MAX_CHARS } from "../lib/settings-sanitize.ts";
import { useT } from "../lib/i18n.ts";
import { LinkBrowserRow } from "./LinkBrowserRow.tsx";
import { SETTINGS_CHIP_CLASS, SettingsBare, Segmented, SettingsFold, SettingsGroup, SettingsRow, Toggle, useTouchPhone } from "./SettingsControls.tsx";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { DOC_PANEL_QUERY } from "../lib/panelWidth.ts";

function WrapPreview({ wrap }: { wrap: boolean }) {
  return (
    <span
      className={
        wrap
          ? "settings-wrap-preview is-wrapped relative block w-[88px] h-[30px] py-[var(--space-half)] px-1 overflow-hidden border border-border-hairline rounded-sm bg-surface-well text-2xs leading-[var(--lh-tight)] whitespace-pre-wrap [overflow-wrap:anywhere]"
          : "settings-wrap-preview relative block w-[88px] h-[30px] py-[var(--space-half)] px-1 overflow-hidden border border-border-hairline rounded-sm bg-surface-well text-2xs leading-[var(--lh-tight)] whitespace-pre after:content-[''] after:absolute after:inset-y-0 after:right-0 after:w-[18px] after:bg-[linear-gradient(to_right,transparent,var(--surface-well))]"
      }
    >
      <code>{WRAP_PREVIEW_CODE}</code>
    </span>
  );
}
const WRAP_PREVIEW_CODE = "const total = items.reduce(sum, 0);";

export function ChatPage() {
  const { settings, update } = useSettings();
  const t = useT();
  const touch = useMediaQuery("(pointer: coarse)");
  const filePanelAvailable = useMediaQuery(DOC_PANEL_QUERY);
  const phone = useTouchPhone();
  const chip = (Icon: LucideIcon, label: string, on: boolean, change: (on: boolean) => void) => <button type="button" className={SETTINGS_CHIP_CLASS} aria-pressed={on} onClick={() => change(!on)}><Icon aria-hidden="true" />{label}</button>;
  return (
    <SettingsBare.Provider value="rows">
      <SettingsGroup title={t("Conversation")} section="conversation">
        <SettingsRow icon={AppWindow} label={t("Panes open in")} description={t("Whether a pane first shows its chat or its terminal, on this device. Auto opens an agent pane in Chat on a touch screen and in Terminal otherwise; a shell pane always opens in Terminal. A pane you switch yourself stays as you left it; changing this choice puts every pane back on it.")} wide reset={["defaultView"]} resetAlso={{ changed: false, restore: forgetPaneViews }}>
          <Segmented label={t("Panes open in")} value={settings.defaultView} options={[{ value: "auto", label: t("Auto") }, { value: "chat", label: t("Chat") }, { value: "terminal", label: t("Terminal") }]} onChange={(defaultView) => {
            if (settings.defaultView === defaultView) return;
            forgetPaneViews();
            update({ defaultView });
          }} />
        </SettingsRow>
        {/* showThinking is every browser's, whether reasoning starts open (expandThinking) this device's */}
        <SettingsRow icon={Brain} label={t("Show thinking")} description={t("The agent's reasoning in the chat: left out, folded to one line, or open. Hidden or shown applies on every device; folded or open is this device's own.")} wide reset={["showThinking", "expandThinking"]}>
          <Segmented label={t("Show thinking")} value={!settings.showThinking ? "hidden" : settings.expandThinking ? "expanded" : "folded"} onChange={(shown) => update(shown === "hidden" ? { showThinking: false } : { showThinking: true, expandThinking: shown === "expanded" })} options={[{ value: "hidden", label: t("Hidden") }, { value: "folded", label: t("Folded") }, { value: "expanded", label: t("Expanded") }] as const} />
        </SettingsRow>
        {!phone && <SettingsRow icon={MoveHorizontal} label={t("Chat width")} description={t("How wide the conversation and the message box may run on a large screen. A pane narrower than that is not affected.")} wide reset={["chatWidth"]}>
          <Segmented label={t("Chat width")} value={settings.chatWidth} onChange={(chatWidth) => update({ chatWidth })} options={CHAT_WIDTHS.map((chatWidth) => ({ value: chatWidth, label: t(chatWidth === "narrow" ? "Narrow" : chatWidth === "wide" ? "Wide" : chatWidth === "full" ? "Full" : "Default") }))} />
        </SettingsRow>}
        <SettingsRow icon={ListCollapse} label={t("Collapse work")} description={t("Group commands, file reads and edits on this device. You can include progress updates. Replies stay visible.")} wide reset={["foldWork", "foldUpdates"]}>
          <Segmented label={t("Collapse work")} value={!settings.foldWork ? "off" : settings.foldUpdates ? "updates" : "commands"}
            onChange={(mode) => update(() => ({ foldWork: mode !== "off", foldUpdates: mode === "updates" }))}
            options={[
              { value: "off", label: t("Off") },
              { value: "commands", label: phone ? t("Commands") : t("Commands only"), name: t("Commands only") },
              { value: "updates", label: phone ? t("+ Updates") : t("Commands & updates"), name: t("Commands & updates") },
            ] as const} />
        </SettingsRow>
        <SettingsRow icon={Forward} label={t("Show delegated tasks")} description={t("Tasks this agent hands to other panes, or gets from them, above the message box.")} reset={["showDelegatedTasks"]}>
          <Toggle label={t("Show delegated tasks")} checked={settings.showDelegatedTasks} onChange={(showDelegatedTasks) => update({ showDelegatedTasks })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("Composer")} section="composer">
        <SettingsRow icon={CornerDownLeft} label={touch ? t("Return inserts a new line") : t("Enter sends")} description={touch ? t("On, Return starts a new line on this device and the Send button sends. Off, Return sends the message.") : t("On, Enter sends the message on this device and Shift+Enter starts a new line. Off, Enter starts a new line and Ctrl+Enter (⌘+Enter on a Mac) sends.")} reset={["enterSends"]}>
          <Toggle label={touch ? t("Return inserts a new line") : t("Enter sends")} checked={touch ? !enterSendsOn(settings, touch) : enterSendsOn(settings, touch)} onChange={(checked) => update({ enterSends: touch ? !checked : checked })} />
        </SettingsRow>
        {/* the message box's optional buttons and chips, each off by default; the suggestion chip is drawn on a touch screen only (Composer.tsx) */}
        <SettingsRow icon={TextCursorInput} label={t("Composer buttons")} description={touch
          ? t("Optional buttons for the message box, each off until you turn it on. Paste and send sends the text copied on this device as a message; Artifacts lists the pages a Claude Code session published; Suggestion offers the prompt the agent suggests next.")
          : t("Optional buttons for the message box, each off until you turn it on. Paste and send sends the text copied on this device as a message; Artifacts lists the pages a Claude Code session published.")} wide reset={touch ? ["composerPasteSend", "composerArtifacts", "suggestionChip"] : ["composerPasteSend", "composerArtifacts"]}
          keywords={[t("Paste and send button"), t("A button in the empty message box sends the text copied on this device as a message."), t("Artifacts chip"), t("A chip in a Claude Code pane's message box lists the pages its session published with the Artifact tool."), ...(touch ? [t("Suggestion chip"), t("A chip above the message box puts the prompt the agent suggests next (Claude Code or omp) into the box. With a keyboard, Tab does it.")] : [])].join(" ")}>
          <span className="settings-chips">
            {chip(ClipboardPaste, t("Paste and send"), settings.composerPasteSend, (composerPasteSend) => update({ composerPasteSend }))}
            {chip(Layers, t("Artifacts (Claude Code)"), settings.composerArtifacts, (composerArtifacts) => update({ composerArtifacts }))}
            {touch && chip(Sparkles, t("Suggestion"), settings.suggestionChip, (suggestionChip) => update({ suggestionChip }))}
          </span>
        </SettingsRow>
        <SettingsRow icon={ClipboardPaste} label={t("Attach long pastes")} description={t("On this device, paste 1,500 or more characters or 25 or more lines as a text file. Paste as text puts it back in the message box.")} reset={["composerAttachLongPaste"]}>
          <Toggle label={t("Attach long pastes")} checked={settings.composerAttachLongPaste} onChange={(composerAttachLongPaste) => update({ composerAttachLongPaste })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("Quick replies")} section="quick-replies">
        {/* the row names what it shows (G-097); the palette still finds it by the old words, which the dictionary keeps for it */}
        <SettingsRow icon={MessageSquareReply} label={t("Show above the message box|quick replies switch")} keywords={t("Show above the message box")} description={t("Shows the replies listed here as one-tap buttons above the message box, on every device. A tap sends the reply as if you typed it: it waits its turn while the agent works, and answers a question the agent is asking.")} reset={["showQuickReplies"]}>
          <Toggle label={t("Show above the message box|quick replies switch")} checked={settings.showQuickReplies} onChange={(showQuickReplies) => update({ showQuickReplies })} />
        </SettingsRow>
        {settings.showQuickReplies && <div className="settings-item">
          <ol className="quick-replies-list">
            {settings.quickReplies.map((reply, index) => (
              <li key={index}>
                <input
                  className="input"
                  value={reply}
                  maxLength={QUICK_REPLY_MAX_CHARS}
                  aria-label={t("Quick reply {number}", { number: index + 1 })}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(event) => update({ quickReplies: settings.quickReplies.map((current, at) => at === index ? event.target.value : current) })}
                />
                <button type="button" className="icon-button" aria-label={t("Remove quick reply {number}", { number: index + 1 })} title={t("Remove quick reply {number}", { number: index + 1 })} onClick={() => update({ quickReplies: settings.quickReplies.filter((_, at) => at !== index) })}>
                  <X aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
          <div className="settings-actions">
            <button type="button" className="btn" disabled={settings.quickReplies.length >= QUICK_REPLIES_MAX} onClick={() => update({ quickReplies: [...settings.quickReplies, ""] })}><Plus aria-hidden="true" />{t("Add reply")}</button>
            <button type="button" className="btn btn-ghost" onClick={() => update({ quickReplies: [...DEFAULT_SETTINGS.quickReplies] })}>{t("Restore defaults")}</button>
          </div>
        </div>}
      </SettingsGroup>

      <SettingsGroup title={t("Files")} section="file-viewer">
        {filePanelAvailable && <SettingsRow icon={PanelRight} label={t("Open files")} description={t("Where a file opens when you press its name in the chat, the terminal or Files. Beside the pane keeps each file you open, pictures, PDFs and videos too, as a tab next to its pane until you close it. Changes opened from Files go there too, and the Files button at the top right opens the lists of files, changes and the pull request there. A folder opens in a popup.")} wide reset={["fileOpen"]}>
          <Segmented label={t("Open files")} value={settings.fileOpen} onChange={(fileOpen) => update({ fileOpen })} options={FILE_OPEN_TARGETS.map((fileOpen) => ({ value: fileOpen, label: fileOpen === "split" ? t("Beside the pane") : t("In a popup") }))} />
        </SettingsRow>}
        <SettingsRow icon={Globe} label={t("Web links")} description={t(filePanelAvailable ? "Where a web address opens when you click it; Shift-click opens it the other way. Only a page the pane's PC serves on its own localhost, such as a dev server, opens beside the pane: any other site opens in a new tab. The page is kept for its pane's tab until you close it." : "Where a web address opens when you press it; Shift-click opens it the other way. Only a page the pane's PC serves on its own localhost, such as a dev server, opens in the app: any other site opens in a new tab. The page is kept for its pane's tab until you close it.")} wide reset={["webLinks"]}>
          <Segmented label={t("Web links")} value={settings.webLinks} onChange={(webLinks) => update({ webLinks })} options={WEB_LINK_TARGETS.map((webLinks) => ({ value: webLinks, label: webLinks === "panel" ? t(filePanelAvailable ? "Beside the pane" : "In the app") : t("In a new tab") }))} />
        </SettingsRow>
        <LinkBrowserRow />
      </SettingsGroup>

      <SettingsFold kind="more" keys={["autoSendQueued", "wrapCode", "editTextFiles", "reopenFileOnReturn", "reuseExternalLinkTab"]}>
        <SettingsGroup title={t("Composer")} section="composer-more">
          <SettingsRow icon={Send} label={t("Send queued messages automatically")} description={t("On every device, follow-ups go to the agent's own queue when available. Otherwise, Ovis waits for the turn to end and can still send after you disconnect. Turn this off to wait for Send now.")} reset={["autoSendQueued"]}>
            <Toggle label={t("Send queued messages automatically")} checked={settings.autoSendQueued} onChange={(autoSendQueued) => update({ autoSendQueued })} />
          </SettingsRow>
        </SettingsGroup>
        <SettingsGroup title={t("Files")} section="file-viewer-more">
          <SettingsRow icon={WrapText} label={t("Wrap long lines")} description={t("On this device, a long line in the file viewer and in diffs continues on the next line. When off, it runs past the edge and scrolls sideways.")} reset={["wrapCode"]} preview={<WrapPreview wrap={settings.wrapCode} />}>
            <Toggle label={t("Wrap long lines")} checked={settings.wrapCode} onChange={(wrapCode) => update({ wrapCode })} />
          </SettingsRow>
          <SettingsRow icon={FilePen} label={t("Edit text files")} description={t("Adds Edit to the file viewer for a text file in the pane's folder. Saving asks first, and refuses if the file changed after you opened it.")} reset={["editTextFiles"]}>
            <Toggle label={t("Edit text files")} checked={settings.editTextFiles} onChange={(editTextFiles) => update({ editTextFiles })} />
          </SettingsRow>
          <SettingsRow icon={FileClock} label={t("Reopen files on return")} description={t("A file left open in a popup when you switch to another tab shows again when you come back to that tab. When off, the tab comes back without it. A file beside its pane always stays with its tab.")} reset={["reopenFileOnReturn"]}>
            <Toggle label={t("Reopen files on return")} checked={settings.reopenFileOnReturn} onChange={(reopenFileOnReturn) => update({ reopenFileOnReturn })} />
          </SettingsRow>
          {canReuseExternalLinkTab() && <SettingsRow icon={ExternalLinkIcon} label={t("Reuse tab for external links")} description={t("Links that open outside Ovis reuse one browser tab and do not open a new one each time.")} reset={["reuseExternalLinkTab"]}
            condition={<span className="settings-condition">{t("The site in that tab can see and navigate this Ovis tab.")}</span>}>
            <Toggle label={t("Reuse tab for external links")} checked={settings.reuseExternalLinkTab} onChange={(reuseExternalLinkTab) => update({ reuseExternalLinkTab })} />
          </SettingsRow>}
        </SettingsGroup>
      </SettingsFold>
    </SettingsBare.Provider>
  );
}
