/**
 * What became of every setting (setting_states, apps/telemetry/README.md) as tables of the telemetry report: one line per
 * setting, phones and computers apart. A setting nobody changed says 0 and one no install could have told of says
 * "not known": an install counts only where its app's list of settings (packages/wire/counted.ts LIST) has the setting as it is meant now.
 *
 * The queries add up whole installs, so nothing here holds one install's settings.
 */
import { COUNTED_SETTINGS, type CountedSetting, isSharedSetting, SETTING_NAMES, sinceOf } from "../apps/host/services/telemetry-settings.ts";
import { TELEMETRY_DEVICE_KINDS } from "../packages/protocol/telemetry-settings.ts";
import type { Control, PRESSED } from "../packages/wire/counted.ts";

type Row = Record<string, unknown>;

export const SETTINGS_TABLE = "Does the receiver keep settings yet";
export const SETTING_SIDES = "Installs that told of their settings in the last 28 days, per kind of device and list of settings, by on how many days the app was opened there (under 7: nothing can be kept yet)";
export const SETTING_STATES = "Those installs, and each setting's states among them, per kind of device and list";
export const SETTING_USE = "Installs with button counts from the app version that told of their settings, and the counters they used, per width and list, the last 7 finished days";

export const SETTING_OUTCOMES = "Every setting: of the installs that could have told of it (could), how many left it at its default (never), and how many changed it away from that and tried, gave up, have new or kept the change; already: those of them that had it changed before counting began. The least kept first";
export const SETTING_CHOICES = "Which choice, for the settings that have fixed words: installs per word and state";
export const SETTING_USES = "Settings that offer something to press or type in: installs that used it in the last 7 finished days, of those that could have told, in narrow and wide windows";

export const NOT_KNOWN = "not known";

const SIDES = `s AS (SELECT kind, json_extract(side, '$.list') AS list, side FROM (
  SELECT 'phone' AS kind, phone AS side FROM setting_states WHERE phone IS NOT NULL AND day >= date('now', '-28 days')
  UNION ALL SELECT 'computer', computer FROM setting_states WHERE computer IS NOT NULL AND day >= date('now', '-28 days')))`;
/**
 * each install's button counts of the last 7 finished days, for those that tell of their settings, and only the days of
 * the version that told: an older one may not have had the counter
 */
const COUNTED = `u AS (SELECT c.install_id AS install, c.next_narrow AS narrow, c.next_wide AS wide,
  MAX(COALESCE(json_extract(t.phone, '$.list'), 0), COALESCE(json_extract(t.computer, '$.list'), 0)) AS list
  FROM counts c JOIN setting_states t ON t.install_id = c.install_id AND t.version = c.version
  WHERE c.day >= date('now', '-7 days') AND c.day < date('now')),
  w AS (SELECT install, list, 'narrow' AS width, narrow AS side FROM u WHERE narrow IS NOT NULL UNION ALL SELECT install, list, 'wide', wide FROM u WHERE wide IS NOT NULL)`;
const oneLine = (sql: string): string => sql.replace(/\s+/g, " ").trim();

/** Asked first: a receiver that has no such table yet knows nothing of any setting, and the rest of the report is as before. */
export const SETTINGS_TABLE_QUERY = { title: SETTINGS_TABLE, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'setting_states';" };

/**
 * One statement each for the installs that could have told (`setting`, `counter` NULL) and what they told: read apart, a
 * reading that arrives in between would make more of them than there are.
 */
export const SETTINGS_QUERIES: ReadonlyArray<{ title: string; sql: string; hidden?: boolean }> = [
  { title: SETTING_STATES, hidden: true, sql: oneLine(`WITH ${SIDES}
    SELECT kind, list, json_extract(side, '$.opened') AS opened, NULL AS setting, NULL AS state, NULL AS word, COUNT(*) AS installs, 0 AS already
    FROM s GROUP BY kind, list, opened
    UNION ALL SELECT s.kind, s.list, NULL, item.key, item.value, json_extract(s.side, '$.values.' || item.key) AS chosen, COUNT(*),
    SUM(EXISTS (SELECT 1 FROM json_each(s.side, '$.before') AS b WHERE b.value = item.key))
    FROM s CROSS JOIN json_each(s.side, '$.states') AS item GROUP BY s.kind, s.list, item.key, item.value, chosen;`) },
  { title: SETTING_USE, hidden: true, sql: oneLine(`WITH ${COUNTED}
    SELECT width, list, NULL AS counter, COUNT(DISTINCT install) AS installs FROM w GROUP BY width, list
    UNION ALL SELECT w.width, w.list, item.key, COUNT(DISTINCT w.install) FROM w CROSS JOIN json_each(w.side, '$.counts') AS item GROUP BY w.width, w.list, item.key;`) },
];

const STATES = ["tried", "gave_up", "new", "kept"] as const;
const sum = (rows: readonly Row[], column = "installs"): number => rows.reduce((total, row) => total + Number(row[column]), 0);
/** the rows of installs whose app tells of a setting that is counted since `since` */
const telling = (rows: readonly Row[], since: number): Row[] => rows.filter((row) => Number(row["list"]) >= since);

/** what a setting is when nobody changes it: a change of one that is on is turning it off */
const DEFAULTS: Readonly<Record<CountedSetting, string>> = {
  markdownStyle: "editorial", agentMarks: "color", sidebarRows: "one", autoSendQueued: "on", autoTabNames: "on",
  workingStyle: "wool", foldHelpers: "off", sidebarBackgroundWorkspaces: "off", foldWork: "updates", webLinks: "panel", chatKeyRow: "off",
  agentGroupNames: "(a list)", agentLocks: "off", agentModels: "(a list)", agentMoves: "full", agentNamedGroups: "off", agentPermissions: "(a list)",
  alertDone: "long", alertError: "on", alertInput: "on", alertPcs: "(a list)", alertPermission: "on", alertSound: "off", alertsOn: "on", alertWorkers: "off",
  autoWorktreeNames: "on", chatFontFamily: "(none)", chatFontSize: "(the app's)", chatWidth: "default", claudeLaunchEffort: "(none)", claudeLaunchMode: "default", claudeLaunchModel: "(none)",
  codexDrag: "off", codexLaunchEffort: "(none)", codexLaunchMode: "default", codexLaunchModel: "(none)", composerArtifacts: "off", composerAttachLongPaste: "on", composerBtw: "off", customThemes: "(a list)",
  darkTheme: "codex", defaultView: "auto", density: "comfortable", diffStyle: "unified", enterSends: "(by device)", expandThinking: "off", fileFontSize: "(the chat's)", fileOpen: "beside", followHerdrFocus: "off",
  goOnAfterLimit: "off", herdrPrefixKeys: "off", hiddenPcs: "(a list)", keepAwake: "on", keepAwakeOnBattery: "off", keepScreenOn: "off", keyBarCustomStyle: "full", keyBarHaptics: "off", keyBarItems: "default", keyBarOwnKeys: "(a list)",
  language: "system", lightTheme: "codex", listOrder: "state", listOrderReverse: "off", listOrderWithin: "recent", newTabButton: "terminal", ompHeldFiles: "off", opencodeParentEnds: "off",
  paneClipboard: "on", pcLoad: "on", pcOrder: "(a list)", piApprovals: "on", pressLastMyself: "off", quickReplies: "(a list)", releasePaneAway: "off", restoreLostScreen: "off",
  shortcutOverrides: "(a list)", skipPermissionsInTerminals: "off", showDelegatedTasks: "off", showPullRequests: "on", showQuickReplies: "off", showThinking: "off", showUsage: "off", sidebarAgentTree: "off", sidebarContext: "off", sidebarHideAgentsList: "off", sidebarPeek: "off",
  statusIndicators: "herdr", suggestionChip: "off", terminalAttachButton: "off", terminalDisplayMode: "(by device)", terminalDoubleTapPaste: "off", terminalFoldKeyBar: "off", terminalFontFamily: "(none)", terminalFontSize: "13",
  terminalImages: "on", terminalInputMode: "direct", terminalKeyboardOnRequest: "off", terminalLineHeight: "(by device)", terminalSecretField: "(by device)", terminalWheelSpeed: "1", theme: "system",
  uiFontFamily: "(none)", uiFontSize: "(by density)", usageCount: "left", usageGlance: "session", usageHidden: "(a list)", usageOrder: "(a list)", usageSort: "manual", usageSource: "*", wrapCode: "off",
};

/** The rows of the appearance, the terminal, the alerts and the agents that are told as they are seen and changed since list 3: before that only what became of each setting. */
const ROWS_SINCE_3: Partial<Record<CountedSetting, Control>> = {
  theme: "preference_theme",
  language: "preference_language",
  uiFontSize: "preference_ui_size",
  terminalFontSize: "preference_terminal_size",
  showThinking: "preference_thinking",
  density: "preference_density",
  uiFontFamily: "preference_ui_font",
  terminalFontFamily: "preference_terminal_font",
  chatFontFamily: "preference_chat_font",
  chatFontSize: "preference_chat_font",
  terminalLineHeight: "preference_line_height",
  autoWorktreeNames: "preference_worktree_names",
  sidebarPeek: "preference_sidebar_peek",
  sidebarContext: "preference_context_left",
  sidebarAgentTree: "preference_agent_tree",
  sidebarHideAgentsList: "preference_agents_hidden",
  statusIndicators: "preference_status_signs",
  defaultView: "preference_default_view",
  chatWidth: "preference_chat_width",
  showDelegatedTasks: "preference_delegated",
  newTabButton: "preference_new_tab",
  enterSends: "preference_enter_sends",
  composerAttachLongPaste: "preference_long_paste",
  composerArtifacts: "preference_artifacts",
  suggestionChip: "preference_suggestions",
  showQuickReplies: "preference_quick_replies",
  fileFontSize: "preference_file_size",
  fileOpen: "preference_file_open",
  wrapCode: "preference_wrap_lines",
  terminalInputMode: "preference_input_mode",
  terminalDisplayMode: "preference_display_mode",
  releasePaneAway: "preference_herdr_window",
  terminalWheelSpeed: "preference_wheel_speed",
  terminalSecretField: "preference_password_field",
  paneClipboard: "preference_clipboard",
  terminalImages: "preference_images",
  keyBarItems: "preference_bar_layout",
  alertsOn: "preference_alerts",
  alertSound: "preference_alert_sound",
  alertInput: "preference_alert_input",
  alertPermission: "preference_alert_permission",
  alertError: "preference_alert_error",
  alertDone: "preference_alert_done",
  alertWorkers: "preference_alert_workers",
  alertPcs: "preference_alert_pcs",
  claudeLaunchMode: "preference_permission",
  codexLaunchMode: "preference_permission",
  piApprovals: "preference_permission",
  agentPermissions: "preference_permission",
  claudeLaunchModel: "preference_model",
  claudeLaunchEffort: "preference_model",
  codexLaunchModel: "preference_model",
  codexLaunchEffort: "preference_model",
  agentModels: "preference_model",
  showUsage: "preference_usage",
  usageGlance: "preference_usage_limit",
  usageCount: "preference_usage_count",
  usageSource: "preference_usage_source",
  usageSort: "preference_usage_sort",
  goOnAfterLimit: "preference_go_on",
  skipPermissionsInTerminals: "preference_skip_all",
};
/** the controls that say a setting is used, where being on is not yet use */
const USES: Partial<Record<CountedSetting, readonly (Control | typeof PRESSED[number])[]>> = {
  darkTheme: ["preference_dark_theme"], lightTheme: ["preference_light_theme"],
  markdownStyle: ["preference_markdown"], sidebarRows: ["preference_sidebar_rows"], agentMarks: ["preference_agent_marks"], autoTabNames: ["preference_tab_names"],
  workingStyle: ["preference_working_style"], sidebarBackgroundWorkspaces: ["preference_background_workspaces", "list_background"], foldHelpers: ["preference_fold_helpers", "list_helpers"],
  autoSendQueued: ["preference_queue", "composer_held_followup"], foldWork: ["preference_collapse", "chat_unfold_work"], chatKeyRow: ["preference_chat_keys", "composer_chat_key"],
  webLinks: ["preference_web_links", "link_local_tab", "link_local_panel"],
  agentGroupNames: ["agent_group"], agentLocks: ["agent_lock"], agentNamedGroups: ["agent_group"], composerArtifacts: ["chat_open_artifact"], composerAttachLongPaste: ["composer_long_paste"], composerBtw: ["chat_side_earlier"], customThemes: ["theme_file"],
  herdrPrefixKeys: ["herdr_prefix"], keyBarOwnKeys: ["key_bar_own_key"], newTabButton: ["tab_new"], quickReplies: ["composer_quick_reply", "bar_reply"], shortcutOverrides: ["own_shortcut"], showDelegatedTasks: ["chat_open_handed"], showPullRequests: ["pull_requests_open"],
  showQuickReplies: ["composer_quick_reply"], showThinking: ["chat_unfold_thought"], showUsage: ["usage_open"], suggestionChip: ["composer_suggestion"], terminalAttachButton: ["terminal_attach"], terminalDoubleTapPaste: ["terminal_double_tap_paste"], terminalFoldKeyBar: ["terminal_fold_bar"],
  terminalInputMode: ["terminal_send_line"], terminalKeyboardOnRequest: ["bar_keyboard"], terminalSecretField: ["terminal_password_field"],
};

const isTotal = (row: Row): boolean => (row["setting"] ?? row["counter"] ?? null) === null;

/** Who told: one line per kind of device and list of settings. */
export function settingSides(states: readonly Row[]): Row[] {
  const lines = new Map<string, Row>();
  for (const row of states.filter(isTotal)) {
    const key = `${String(row["kind"])} ${String(row["list"])}`;
    const line = lines.get(key) ?? { kind: row["kind"], list: row["list"], installs: 0, days_under_3: 0, days_3_to_6: 0, days_7_or_more: 0 };
    for (const column of ["installs", `days_${String(row["opened"])}`]) line[column] = Number(line[column]) + Number(row["installs"]);
    lines.set(key, line);
  }
  return [...lines.values()];
}

/** One line per counted setting, whether anybody changed it or not. */
export function settingOutcomes(states: readonly Row[]): Row[] {
  const sides = states.filter(isTotal);
  const lines = SETTING_NAMES.map((setting) => {
    const since = sinceOf(setting);
    const line: Row = { setting, default: DEFAULTS[setting], shared: isSharedSetting(setting) ? "yes" : "" };
    let kept = 0;
    let could = 0;
    for (const kind of TELEMETRY_DEVICE_KINDS) {
      const of = sum(telling(sides, since).filter((row) => row["kind"] === kind));
      const rows = telling(states, since).filter((row) => row["kind"] === kind && row["setting"] === setting);
      const cell = (value: number): number | string => of === 0 ? NOT_KNOWN : value;
      line[`${kind}_could`] = of;
      line[`${kind}_never`] = cell(of - sum(rows));
      for (const state of STATES) line[`${kind}_${state}`] = cell(sum(rows.filter((row) => row["state"] === state)));
      line[`${kind}_already`] = cell(sum(rows, "already"));
      could += of;
      kept += sum(rows.filter((row) => row["state"] === "kept"));
    }
    return { line, share: could === 0 ? Number.POSITIVE_INFINITY : kept / could };
  });
  return lines.sort((a, b) => a.share === b.share ? 0 : a.share - b.share).map(({ line }) => line);
}

/** The fixed words of the settings that were changed, per kind of device: the default has none, it is `never` above. */
export function settingChoices(states: readonly Row[]): Row[] {
  const lines = new Map<string, Row>();
  for (const setting of SETTING_NAMES) {
    const words = COUNTED_SETTINGS[setting], since = sinceOf(setting);
    if (words.length === 0) continue;
    for (const kind of TELEMETRY_DEVICE_KINDS) for (const word of [...words, null]) {
      const rows = telling(states, since).filter((row) => row["kind"] === kind && row["setting"] === setting && (row["word"] ?? null) === word);
      if (rows.length === 0) continue;
      const line: Row = { setting, kind, word: word ?? "(another)" };
      for (const state of STATES) line[state] = sum(rows.filter((row) => row["state"] === state));
      lines.set(`${setting} ${kind} ${word}`, line);
    }
  }
  return [...lines.values()];
}

/** For each setting that names the counters of its use, how many installs used them. */
export function settingUses(used: readonly Row[]): Row[] {
  const of = used.filter(isTotal);
  return SETTING_NAMES.flatMap((setting) => {
    const row = ROWS_SINCE_3[setting];
    return [...USES[setting] ?? [], ...row ? [row] : []].map((counter) => {
      // Theme state was in the first list. Its separate light/dark controls arrived in list 2.
      const since = counter === row ? 3 : counter.startsWith("preference_") ? Math.max(2, sinceOf(setting)) : sinceOf(setting);
      const line: Row = { setting, counter };
      for (const width of ["narrow", "wide"]) {
        const could = sum(telling(of, since).filter((row) => row["width"] === width));
        line[`${width}_could`] = could;
        line[`${width}_used`] = could === 0 ? NOT_KNOWN : sum(telling(used, since).filter((row) => row["width"] === width && row["counter"] === counter));
      }
      return line;
    });
  });
}
