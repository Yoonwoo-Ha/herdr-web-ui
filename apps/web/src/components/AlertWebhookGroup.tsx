import { useEffect, useRef, useState, type FormEvent } from "react";
import { Send } from "lucide-react";
import { ALERT_WEBHOOK_PRESETS, type AlertWebhookPreset, type AlertWebhookSave, type AlertWebhookView } from "../../../../packages/protocol/alert-webhook.ts";
import type { AlertPrefs, DoneAlerts } from "../../../../packages/protocol/notify-policy.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchAlertWebhook, removeAlertWebhook, saveAlertWebhook, testAlertWebhook } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { useResolvedLanguage } from "../lib/settingsSelectors.ts";
import { Segmented, SettingsGroup, SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";

const PRESET_NAMES: Readonly<Record<AlertWebhookPreset, string>> = { ntfy: "ntfy", slack: "Slack", discord: "Discord", telegram: "Telegram", json: "JSON" };
const URL_PLACEHOLDER: Readonly<Record<Exclude<AlertWebhookPreset, "telegram">, string>> = {
  ntfy: "https://ntfy.sh/your-topic",
  slack: "https://hooks.slack.com/services/…",
  discord: "https://discord.com/api/webhooks/…",
  json: "https://…",
};

/**
 * Settings → Alerts → Also send to (apps/host/services/notify/alert-webhook.ts): one destination this PC also posts its
 * alerts to, with its own choice of alerts. The URL or token is typed into an uncontrolled field and
 * sent once; the server only ever answers it masked.
 */
export function AlertWebhookGroup() {
  const t = useT();
  // the destination's messages come in the language of the page that last saved its alerts
  const language = useResolvedLanguage();
  const [view, setView] = useState<AlertWebhookView | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [preset, setPreset] = useState<AlertWebhookPreset | "off">("off");
  const [alerts, setAlerts] = useState<AlertPrefs>({ input: true, done: "long" });
  const [link, setLink] = useState(true);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<{ text: string; error: boolean } | null>(null);
  const secret = useRef<HTMLInputElement>(null);
  const chatId = useRef<HTMLInputElement>(null);

  const show = (next: AlertWebhookView) => {
    setView(next);
    setUnreadable(null);
    setPreset(next.preset ?? "off");
    setAlerts(next.alerts);
    setLink(next.link !== false);
  };
  useEffect(() => {
    fetchAlertWebhook().then(show, (error: unknown) => {
      setView(null);
      setUnreadable(error instanceof ApiError && error.status === 404 ? null : error instanceof ApiError ? error.detail : String(error));
    });
  }, []);

  const failed = (error: unknown) => setLine({ text: error instanceof ApiError ? error.detail : String(error), error: true });
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    try { await action(); return true; } catch (error) { failed(error); return false; } finally { setBusy(false); }
  };

  const saved = view?.configured === true && view.preset === preset;
  // a phone app's own client also meets PCs from before the link switch: they answer no `link` and would ignore it
  const linkKnown = typeof view?.link === "boolean";
  // a switch saves only what it changed: the server keeps the rest, so a draft address in the field or another
  // device's newer choice is not sent along
  const save = (change: Pick<AlertWebhookSave, "alerts" | "link">, form = false) => run(async () => {
    if (preset === "off") return;
    const typed = form ? secret.current?.value.trim() ?? "" : "";
    const request: AlertWebhookSave = { preset, ...change, ...(typed ? preset === "telegram" ? { token: typed } : { url: typed } : {}),
      ...(form && preset === "telegram" ? { chat_id: chatId.current?.value.trim() ?? "" } : {}) };
    show(await saveAlertWebhook(request));
    if (form && secret.current) secret.current.value = "";
    setLine({ text: t("Saved"), error: false });
  });
  const choose = (patch: Partial<AlertPrefs>) => {
    // one save at a time: a quicker second one could land first and the older choice win
    if (busy) return;
    const next = { ...alerts, ...patch, language };
    setAlerts(next);
    if (!saved) return;
    const held = view.alerts;
    void save({ alerts: next }).then((landed) => { if (!landed) setAlerts(held); });
  };
  const chooseLink = (value: boolean) => {
    if (busy) return;
    setLink(value);
    if (!saved) return;
    const held = view.link;
    void save({ link: value }).then((landed) => { if (!landed) setLink(held); });
  };
  const pick = (value: AlertWebhookPreset | "off") => {
    setLine(null);
    if (value === "off" && view?.configured) {
      void run(async () => { await removeAlertWebhook(); show(await fetchAlertWebhook()); setLine({ text: t("Removed"), error: false }); });
      return;
    }
    setPreset(value);
    // the saved destination's own choice, or on for one not saved yet (the server's default)
    setLink(value !== view?.preset || view?.link !== false);
  };
  const test = () => run(async () => {
    setLine(null);
    try { await testAlertWebhook(); setLine({ text: t("Test sent. Check the destination."), error: false }); }
    finally { show(await fetchAlertWebhook()); }
  });
  const submit = (event: FormEvent) => { event.preventDefault(); void save({ alerts: { ...alerts, language }, ...(linkKnown ? { link } : {}) }, true); };

  if (view === null) {
    if (unreadable === null) return null;
    return (
      <SettingsGroup title={t("Also send to")} section="alert-webhook">
        <SettingsRow label={t("Also send to")} description={t("Posts each alert to one more place: ntfy, Slack, Discord, Telegram, or any address that takes JSON. The address is saved on this PC, never shown in full again, and used whichever device set it.")} icon={Send} wide condition={<span className="settings-condition" role="status">{t("Could not read this PC's alert destination ({error}). Close Settings and open it again.", { error: unreadable })}</span>}>
          {null}
        </SettingsRow>
      </SettingsGroup>
    );
  }
  const lastError = saved && view.last_error !== null && line === null ? t("Last post failed: {error}", { error: view.last_error }) : null;
  const fieldNames = preset === "off" ? undefined : <span className="settings-condition">{preset === "telegram" ? `${t("Bot token")} · ${t("Chat id")}` : t("Webhook URL")}</span>;
  return (
    <SettingsGroup title={t("Also send to")} section="alert-webhook">
      <SettingsRow label={t("Also send to")} description={t("Posts each alert to one more place: ntfy, Slack, Discord, Telegram, or any address that takes JSON. The address is saved on this PC, never shown in full again, and used whichever device set it.")} icon={Send} htmlFor="settings-alert-webhook" wide condition={fieldNames} keywords={[t("Webhook URL"), t("Bot token"), t("Chat id"), "webhook", "ntfy", "slack", "discord", "telegram", "json"].join(" ")}>
        <SettingsSelect id="settings-alert-webhook" value={preset} disabled={busy} onChange={(event) => pick(event.target.value as AlertWebhookPreset | "off")}>
          <option value="off">{t("Off")}</option>
          {ALERT_WEBHOOK_PRESETS.map((value) => <option key={value} value={value}>{value === "json" ? t("JSON to any URL") : PRESET_NAMES[value]}</option>)}
        </SettingsSelect>
      </SettingsRow>
      {preset !== "off" && <>
        <div className="settings-item">
          <form className="alert-webhook-form flex flex-wrap gap-2 items-center" onSubmit={submit}>
            <input
              key={preset}
              ref={secret}
              className="input alert-webhook-input flex-[1_1_14rem] [@media(max-width:640px)]:basis-full min-w-0"
              type="password"
              placeholder={saved ? view.target ?? "" : preset === "telegram" ? "123456:ABC…" : URL_PLACEHOLDER[preset]}
              aria-label={preset === "telegram" ? t("Bot token") : t("Webhook URL")}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            {preset === "telegram" && <input
              key={`${preset}-chat`}
              ref={chatId}
              className="input alert-webhook-chat flex-[0_1_9rem] min-w-0"
              defaultValue={saved ? view.chat_id ?? "" : ""}
              placeholder={t("Chat id")}
              aria-label={t("Chat id")}
              autoComplete="off"
              spellCheck={false}
            />}
            <button type="submit" className="btn" disabled={busy}>{t("Save")}</button>
            <button type="button" className="btn" disabled={busy || !saved} onClick={() => void test()}>{t("Send a test")}</button>
          </form>
          {saved && !line?.error && <p className="settings-hint">{t("Saved on this PC. Leave the field empty to keep it.")}</p>}
          {saved && link && !view.reachable_link && <p className="settings-hint">{t("Messages have no link a phone can open yet. Save once from this PC's network address, not localhost or the relay.")}</p>}
          <p className={line?.error || lastError ? "settings-hint alert-webhook-error text-danger-text empty:hidden" : "settings-hint empty:hidden"} role={line?.error ? "alert" : "status"}>{line?.text ?? lastError ?? ""}</p>
        </div>
        <SettingsRow label={t("Needs input")} description={t("Also sends there when an agent asks you something. Chosen apart from this device's own alerts.")}>
          <Toggle disabled={busy} label={t("Needs input")} checked={alerts.input} onChange={(input) => choose({ input })} />
        </SettingsRow>
        <SettingsRow label={t("Needs permission")} description={t("Also sends there when an agent asks before it runs a command or changes a file.")}>
          <Toggle disabled={busy} label={t("Needs permission")} checked={alerts.permission ?? alerts.input} onChange={(permission) => choose({ permission })} />
        </SettingsRow>
        <SettingsRow label={t("Finished")} description={t("Whether a finished turn is sent there: never, only work that took a minute or more, or every turn.")} wide>
          <Segmented disabled={busy} label={t("Finished")} value={alerts.done} onChange={(done: DoneAlerts) => choose({ done })} options={[{ value: "off", label: t("Off") }, { value: "long", label: t("Long turns") }, { value: "always", label: t("Every turn") }]} />
        </SettingsRow>
        <SettingsRow label={t("Stopped on an error")} description={t("Also sends there when a turn ends on an error, for the agents that report one (OmO and GJC).")}>
          <Toggle disabled={busy} label={t("Stopped on an error")} checked={alerts.error === true} onChange={(error) => choose({ error })} />
        </SettingsRow>
        {linkKnown && <SettingsRow label={t("Link to the pane")} description={t("Adds a link that opens the pane to each message. Off sends only the text.")}>
          <Toggle disabled={busy} label={t("Link to the pane")} checked={link} onChange={chooseLink} />
        </SettingsRow>}
      </>}
      {preset === "off" && line !== null && <p className={line.error ? "settings-item settings-hint alert-webhook-error text-danger-text" : "settings-item settings-hint"} role="status">{line.text}</p>}
    </SettingsGroup>
  );
}
