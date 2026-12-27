import { useEffect, useRef, useState } from "react";
import { FileInput } from "lucide-react";
import type { GhosttyConfigRead } from "../../../../packages/protocol/ghostty-config.ts";
import { MAX_CUSTOM_THEMES, withImported } from "../../../../packages/terminal/themes/customThemes.ts";
import { ghosttyImport, type GhosttyApplied, type GhosttyImport, type GhosttySkipped } from "../lib/ghosttyConfig.ts";
import { apiFetch } from "../../../../next/bridge/lib/host.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import { tally, usageCounters } from "../lib/usageCounters.ts";
import { SettingsRow } from "./SettingsControls.tsx";
import { Button } from "./ui/Button.tsx";

const PATH_PLACEHOLDER = "~/.config/ghostty/config.ghostty";

function appliedText(t: Translate, { setting, value }: GhosttyApplied): string {
  switch (setting) {
    case "terminal-font": return t("Terminal font: {value}", { value });
    case "terminal-size": return t("Terminal text size: {value}", { value });
    case "scrollback": return t("Scrollback: {n} MB", { n: value });
    case "colors": return t("Colors of the Ghostty theme: {value}", { value });
  }
}

function skippedText(t: Translate, { reason, detail = "" }: GhosttySkipped): string {
  switch (reason) {
    case "not-number": return t("Not a number: {detail}", { detail });
    case "not-color": return t("Not a color written #rrggbb: {detail}", { detail });
    case "not-font": return t("No font name Ovis can use: {detail}", { detail });
    case "history-herdr": return t("herdr keeps this PC's terminal history itself.");
    case "unreadable": return t("Not a readable file: {detail}", { detail });
    case "repeated": return t("Read once already: {detail}", { detail });
    case "too-many": return t("Too many files, not read: {detail}", { detail });
    case "cursor": return t("Ovis has no cursor setting: the program in the pane sets its cursor.");
    case "copy-on-select": return t("herdr's copy_on_select decides this.");
    case "theme-drawn": return t("Ovis draws this from the theme's colors.");
    case "palette-ansi": return t("Ovis has no place for palette colors {detail}: only 1–6 and 8 become the theme's colors.", { detail });
    case "font-style": return t("Ovis draws bold and italic from the terminal font.");
  }
}

function failureText(t: Translate, status: number, body: unknown): string {
  const error = typeof body === "object" && body !== null ? (body as { error?: { code?: unknown; paths?: unknown } }).error : undefined;
  switch (error?.code) {
    case "ghostty_config_unreadable": return Array.isArray(error.paths) ? t("No readable Ghostty config was found on this PC at {paths}.", { paths: error.paths.join(", ") }) : t("That is not a readable Ghostty config on this PC.");
    case "unsupported": return t("Ovis here reads no Ghostty config: this PC's files are on another machine.");
    case "invalid_path": return t("Write the path from / or ~/.");
    case "read_only": return t("This device can only watch, so it cannot read this PC's files.");
    case "not_found": return status === 404 ? t("Ovis on this PC cannot read a Ghostty config yet. Update Ovis on it.") : t("The Ghostty config could not be read.");
    default: return t("The Ghostty config could not be read.");
  }
}

export function GhosttyConfigImport({ keepsHistory }: { keepsHistory: boolean }) {
  const { update } = useSettings();
  const t = useT();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const [report, setReport] = useState<(GhosttyImport & { full: boolean }) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = async (): Promise<void> => {
    setBusy(true);
    setStatus(null);
    setReport(null);
    const asked = path.trim();
    try {
      const response = await apiFetch(`/api/ghostty-config${asked === "" ? "" : `?path=${encodeURIComponent(asked)}`}`, { cache: "no-store" });
      const body: unknown = await response.json().catch(() => null);
      if (!mounted.current) return;
      if (!response.ok || body === null) return setStatus({ text: failureText(t, response.status, body), failed: true });
      const read = body as GhosttyConfigRead;
      const result = ghosttyImport(read, keepsHistory);
      let full = false;
      update((current) => {
        const customThemes = result.theme === null ? null : withImported(current.customThemes, result.theme);
        full = result.theme !== null && customThemes === null;
        return { ...result.patch, ...customThemes === null ? {} : { customThemes } };
      });
      tally(() => usageCounters.count("ghostty_import"));
      // colors of a theme that found no place were not applied
      setReport({ ...result, applied: full ? result.applied.filter(({ setting }) => setting !== "colors") : result.applied, full });
      setStatus({ text: t("Read {files}.", { files: read.files.join(", ") }), failed: false });
    } catch {
      if (mounted.current) setStatus({ text: t("The Ghostty config could not be read."), failed: true });
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const item = (key: string, text: string, at: number) => (
    <li key={`${key}-${at}`} className="flex gap-2 min-w-0 text-sm">
      <code className="flex-none">{key}</code>
      <span className="min-w-0 text-text-dim break-words">{text}</span>
    </li>
  );
  return (
    <>
      <SettingsRow
        icon={FileInput}
        label={t("Ghostty config")}
        description={t("Takes what Ovis also has a setting for from the Ghostty config on this PC, with its config-file includes and its theme: the terminal font, scrollback, and the colors as an imported theme named Ghostty. Leave the path empty to read it where Ghostty looks. Every other key is listed as skipped.")}
        keywords={`Ghostty ${t("Import")} config-file theme palette`}
        wide
        condition={status !== null && <span className={status.failed ? "settings-condition" : "settings-hint"} role={status.failed ? "alert" : "status"}>{status.text}</span>}
      >
        <span className="settings-actions flex flex-[0_1_24rem] min-w-0 max-w-full items-center justify-end gap-2 [@media(max-width:640px)]:[.settings-row.is-wide>&]:flex-none">
          <input
            className="input flex-[1_1_0] min-w-0"
            value={path}
            placeholder={PATH_PLACEHOLDER}
            aria-label={t("Ghostty config path on this PC")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!busy) void run();
            }}
          />
          <Button className="flex-none pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" disabled={busy} onClick={() => void run()}>{t("Import")}</Button>
        </span>
      </SettingsRow>
      {report !== null && (
        <div className="settings-item ghostty-import-report flex flex-col gap-2 min-w-0">
          {report.full && <p className="settings-condition m-0" role="alert">{t("{count} themes are imported already. Remove one first.", { count: MAX_CUSTOM_THEMES })}</p>}
          {report.applied.length > 0 && <>
            <h4 className="m-0 text-sm font-semibold">{t("Applied")}</h4>
            <ul className="flex flex-col gap-1 m-0 p-0 list-none" aria-label={t("Applied")}>{report.applied.map((entry, at) => item(entry.key, appliedText(t, entry), at))}</ul>
          </>}
          {report.skipped.length > 0 && <>
            <h4 className="m-0 text-sm font-semibold">{t("Skipped|ghostty keys")}</h4>
            <ul className="flex flex-col gap-1 m-0 p-0 list-none" aria-label={t("Skipped|ghostty keys")}>{report.skipped.map((entry, at) => item(entry.key, skippedText(t, entry), at))}</ul>
          </>}
          {report.unused.length > 0 && <p className="m-0 text-sm text-text-dim break-words">{t("Ovis has no setting for: {keys}", { keys: report.unused.join(", ") })}{report.moreUnused > 0 && ` ${t("And {count} more.", { count: report.moreUnused })}`}</p>}
          {report.unparsed > 0 && <p className="m-0 text-sm text-text-dim">{t("{count} lines are no Ghostty setting and were not read.", { count: report.unparsed })}</p>}
          {report.applied.length === 0 && report.skipped.length === 0 && report.unused.length === 0 && report.unparsed === 0 && <p className="m-0 text-sm text-text-dim">{t("The config sets nothing.")}</p>}
        </div>
      )}
    </>
  );
}
