import { Trash2 } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { later } from "./later.ts";
import type { OwnTheme, Refusal } from "./own-themes.ts";
import type { PcView } from "./pc.ts";
import { BTN, Found, Row } from "./settings-parts.tsx";
import { settingsVersion, subscribeSettings } from "./settings.ts";
import { editThemes, themesNow } from "./settings-sync.ts";
import { use, used } from "./used.ts";
import type { SettingsWords } from "./words/settings/en.ts";

const useRules = later(() => import("./own-themes.ts"), "first");

/** The themes somebody brought along, as soon as their rules are here. */
export function useBrought(): readonly OwnTheme[] {
  const version = useSyncExternalStore(subscribeSettings, settingsVersion), { themes } = themesNow(), some = Array.isArray(themes) && themes.length > 0;
  const rules = useRules(some);
  return useMemo(() => some && rules ? rules.ownThemes(themesNow()) : [], [some, rules, version]);
}

/** Brings a theme along from a file, and has those that were. */
export function ThemeFile({ w, own, watchOnly, mark, onBrought }: { mark: ReactNode; w: SettingsWords; own: PcView; watchOnly: boolean; onBrought: (sides: readonly ("dark" | "light")[]) => void }) {
  const f = w.themeFile, { label, help } = w.rows.themeFile, brought = useBrought(), picker = useRef<HTMLInputElement>(null), [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  // the PC may say so only as it is to save the theme: then it was not imported, whatever stands here
  if (watchOnly && said) setSaid(null);
  const refuse = ({ error, what }: Refusal): void => setSaid({ text: f.refused[error](String(what)), failed: true });
  const add = async (file: File): Promise<void> => {
    try {
      const { bring, FULL, read, sidesOf } = await useRules.get(), result = await read(file, themesNow());
      if ("error" in result) return refuse(result);
      if (!editThemes({ ...bring(result.theme), refused: () => refuse(FULL) }, own)) return;
      used("theme_file");
      onBrought(sidesOf(result.theme));
      setSaid({ text: f.imported(result.theme.name), failed: false });
    } catch (error) {
      console.warn(error);
      setSaid({ text: f.unread, failed: true });
    }
  };
  return <>
    <Row measure="theme_file" mark={mark} label={label} help={help} keywords={`${w.old.import} Base16`} state={said && <span role={said.failed ? "alert" : "status"} className={said.failed ? "" : "text-dim"}>{said.text}</span>}>
      <span className="flex items-center gap-3">
        <a {...use("settings_theme_docs")} className="inline-flex min-h-6 items-center text-xs text-accent underline touch:min-h-11" href="https://github.com/ovis-sh/ovis/blob/main/docs/themes.md" target="_blank" rel="noreferrer">{w.old.fileFormat}</a>
        <button type="button" className={BTN} disabled={watchOnly} aria-label={`${w.old.import}: ${label}`} onClick={() => picker.current?.click()}>{w.old.import}</button>
      </span>
      {/* no `accept`: a phone greys out a .yaml it has no type for, and what is no theme is refused with a reason anyway */}
      <input ref={picker} type="file" hidden onChange={({ target }) => {
        const file = target.files?.[0];
        // the same file can be chosen again once it is mended
        target.value = "";
        if (file) void add(file);
      }} />
    </Row>
    {brought.length > 0 && <Found text={[label, help, f.list, ...brought.map(({ name }) => name)]}><ul aria-label={f.list} className="flex flex-col gap-1 px-4 py-3 text-sm sheet:text-base">
      {brought.map(({ id, name, label: named, sides, away }) => { const remove = f.remove(named(w.appearance)); return <li key={id} className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-text">{name}</span>
        <span className="flex-auto text-sm whitespace-nowrap text-dim">{sides.map((side) => w.appearance[side]).join(" · ")}</span>
        <button type="button" disabled={watchOnly} aria-label={remove} title={remove} onClick={() => { editThemes(away, own); setSaid(null); }} className="grid size-8.5 flex-none place-items-center rounded-md hover:bg-hover disabled:opacity-50 touch:size-11"><Trash2 size={16} aria-hidden="true" /></button>
      </li>; })}
    </ul></Found>}
  </>;
}
