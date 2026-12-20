import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { launchCapabilities, launchChoiceFault, launchDefaults, modelDraftAfterSync, withLaunchDefaults, type LaunchSelection } from "../lib/agentLaunchMode.ts";
import { useT } from "../lib/i18n.ts";
import { useLaunchCatalog } from "../lib/useLaunchAgent.ts";
import { modelOptionText } from "../lib/modelName.ts";
import { useSettings } from "../lib/settings.ts";
import { AgentMark } from "./AgentMark.tsx";
import { ModelFieldButton, type ModelPickerData } from "./ModelPicker.tsx";
import { SettingsQuery, SettingsRow } from "./SettingsControls.tsx";
import { cn } from "./ui/cn.ts";

export function LaunchDefaultsHeader() {
  const t = useT();
  return (
    <div className="models-heading items-center justify-between px-4 py-2 text-xs font-medium text-text-dim" aria-hidden="true">
      <span>{t("Agent")}</span>
      <span className="models-columns"><span>{t("Model")}</span><span>{t("Effort")}</span></span>
    </div>
  );
}

interface FieldsProps {
  agent: string;
  name: string;
  prefix: string;
  selection: LaunchSelection;
  onChange: (patch: Partial<LaunchSelection>) => void;
  disabled?: boolean;
  catalog: ReturnType<typeof useLaunchCatalog>;
  onReset?: () => void;
}

/** Same model, effort and manual-entry behavior in Settings and each launch dialog. */
export function LaunchModelFields({ agent, name, prefix, selection, onChange, disabled = false, catalog, onReset }: FieldsProps) {
  const t = useT();
  const can = launchCapabilities(agent);
  const { options, effortsFor, missing } = catalog;
  const { model, effort } = selection;
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  // A late catalogue cannot replace the field under the user's fingers.
  useLayoutEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  const levels = effortsFor(model);
  const selectedLevel = levels.find(({ id }) => id === effort);
  const unsupported = !!effort && !selectedLevel;
  if (!can.model && !can.efforts.length) return null;

  const defaultLevel = levels.find((level) => level.default);
  const invalid = launchChoiceFault(agent, { model }) === "model";
  const note = invalid ? t("One model name, without spaces.")
    : missing === "not_installed" ? t("Not installed")
    : missing === "signed_out" ? t("Sign in to {agent} to see its models", { agent: name }) : null;
  const selected = options.find(({ id }) => id === model);
  // A valid, hand-entered ID still gets a checked row when the list is reopened.
  const models = options.length && model && !invalid && !selected ? [{ id: model, label: model }, ...options] : options;
  const modelHint = selected && selected.name.toLowerCase() !== model.toLowerCase() ? model
    : options.length ? t("This launch only") : t("Empty: the agent's own model.");
  const modelId = `${prefix}-model`;
  const effortId = `${prefix}-effort`;
  const chooseModel = (next: string) => {
    const resetEffort = effort && !effortsFor(next).some((level) => level.id === effort);
    onChange(resetEffort ? { model: next, effort: "" } : { model: next });
  };
  const picker: ModelPickerData = {
    agent, launch: true, models, efforts: levels, current: selection,
    onCustom: () => setEditing(true),
    onPick: (change) => "model" in change ? chooseModel(change.model) : onChange(change),
  };
  const label = onReset ? `${name} · ${t("Model")}` : t("Model");
  const hint = !onReset || note || selected?.detail ? `${modelId}-hint` : undefined;
  const modelField = can.model && (options.length && !editing && !invalid
    ? <ModelFieldButton part="model" picker={picker} id={modelId} label={label} describedBy={hint}
        disabled={disabled} text={selected ? modelOptionText(selected) : model || t("Default")} />
    : <input ref={input} id={modelId} className="input models-input w-full min-w-0" placeholder={t("Default")}
        aria-label={label} aria-invalid={invalid || undefined} aria-describedby={hint} disabled={disabled} value={model}
        spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
        onFocus={() => setEditing(true)}
        onBlur={() => {
          if (model.trim() !== model) chooseModel(model.trim());
          setEditing(false);
        }}
        onChange={(event) => chooseModel(event.target.value)} />
  );
  const effortField = can.efforts.length > 0 && (
    <ModelFieldButton part="effort" picker={picker} id={effortId} disabled={disabled || (!effort && !levels.length)}
      label={onReset ? `${name} · ${t("Effort")}` : t("Effort")} describedBy={onReset ? undefined : `${effortId}-hint`}
      text={unsupported ? `${effort} · ${t("Unavailable")}` : selectedLevel?.label || effort || t("Default")} />
  );
  if (onReset) {
    return (
      <SettingsRow mark={<AgentMark agent={agent} size={16} />} label={name} keywords={effortField ? `${t("Model")} ${t("Effort")}` : t("Model")}
        htmlFor={modelId} wide resetAlso={{ changed: Boolean(model || effort), restore: onReset }}
        condition={note ? <span id={`${modelId}-hint`} className={cn("settings-condition", !invalid && "models-missing text-text-dim")} role={invalid ? "alert" : undefined}>{note}</span>
          : selected?.detail && <span id={`${modelId}-hint`} className="settings-condition font-mono text-text-dim [overflow-wrap:anywhere]">{selected.id}</span>}>
        <span className="models-columns models-controls">
          <span className="grid min-w-0 gap-1">
            <label htmlFor={modelId} className="models-label text-xs text-text-dim">{t("Model")}</label>
            {modelField}
          </span>
          {effortField && <span className="grid min-w-0 gap-1">
            <label htmlFor={effortId} className="models-label text-xs text-text-dim">{t("Effort")}</label>
            {effortField}
          </span>}
        </span>
      </SettingsRow>
    );
  }
  return (
    <div className={cn("new-session-launch grid gap-x-3", modelField && effortField && "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]")}>
      {modelField && <div className="field min-w-0">
        <label className="field-label" htmlFor={modelId}>{t("Model")}</label>
        {modelField}
        <span id={`${modelId}-hint`} className={cn("field-hint [overflow-wrap:anywhere]", invalid && "new-session-error text-status-blocked")} role={invalid ? "alert" : undefined}>
          {note ?? modelHint}
        </span>
      </div>}
      {effortField && <div className="field min-w-0">
        <label className="field-label" htmlFor={effortId}>{t("Effort")}</label>
        {effortField}
        <span id={`${effortId}-hint`} className="field-hint">
          {agent === "dsh-tui" ? t("Saved as dsh-tui's default for every later session, outside Ovis too. A default set in dsh-tui's /settings wins over it.")
            : catalog.pending && effort ? t("Checking reasoning levels…")
            : defaultLevel ? <>{t("Default")} · <span translate="no">{defaultLevel.label || defaultLevel.id}</span></> : t("Levels depend on the model.")}
        </span>
      </div>}
    </div>
  );
}

export function LaunchDefaultRow({ agent, name, watching }: { agent: string; name: string; watching: boolean }) {
  const { settings, update } = useSettings();
  const searching = useContext(SettingsQuery).length > 0;
  const catalog = useLaunchCatalog(agent, !searching && !watching);
  const { model, effort } = launchDefaults(agent, settings);
  const [draft, setDraft] = useState(model);
  useEffect(() => { setDraft((value) => modelDraftAfterSync(agent, value, model)); }, [agent, model]);
  const save = (patch: Partial<LaunchSelection>) => update((latest) => withLaunchDefaults(latest, agent, patch));
  return (
    <LaunchModelFields agent={agent} name={name} prefix={`settings-${agent}-launch`} selection={{ model: draft, effort }}
      catalog={catalog}
      onReset={() => { setDraft(""); save({ model: "", effort: "" }); }}
      onChange={(patch) => {
        if (patch.model !== undefined) {
          setDraft(patch.model);
          if (launchChoiceFault(agent, patch) || (patch.model.trim() === model && patch.effort === undefined)) return;
        }
        save(patch);
      }} />
  );
}
