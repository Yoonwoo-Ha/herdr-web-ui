import type { DrawnTheme, Mode, ThemeId } from "../lib/themes.ts";
import { useT } from "../lib/i18n.ts";
import "./SettingsControls.css";

export const THEME_NAMES: Record<ThemeId, string> = {
  amber: "Amber",
  charcoal: "Charcoal",
  codex: "Codex",
  catppuccin: "Catppuccin",
  "catppuccin-latte": "Catppuccin Latte",
  "tokyo-night": "Tokyo Night",
  "black": "Black",
  "tokyo-night-day": "Tokyo Night Day",
  gruvbox: "Gruvbox",
  "gruvbox-light": "Gruvbox Light",
  "one-dark": "One Dark",
  "one-light": "One Light",
  solarized: "Solarized",
  "solarized-light": "Solarized Light",
  kanagawa: "Kanagawa",
  "kanagawa-lotus": "Kanagawa Lotus",
  "rose-pine": "Rosé Pine",
  "rose-pine-dawn": "Rosé Pine Dawn",
  dracula: "Dracula",
  nord: "Nord",
  vesper: "Vesper",
};

export function ThemeCard({ card, name, row, side, checked, focusable = checked, onPick }: { card: string; name: string; row: DrawnTheme; side: Mode; checked: boolean; focusable?: boolean; onPick: () => void }) {
  const t = useT();
  const c = row.preview;
  const kind = row.mode === side ? undefined : `${name} · ${t(row.mode === "dark" ? "Dark" : "Light")}`;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={kind}
      title={kind ?? name}
      tabIndex={focusable ? 0 : -1}
      className="theme-card box-border flex flex-[0_0_96px] [@media(max-width:640px)]:basis-[84px] [.theme-strip_&]:min-w-[124px] flex-col gap-[var(--space-1-5)] min-w-0 p-1.5 border border-transparent rounded-lg bg-transparent text-text-dim text-xs [.setup-theme-cards_&]:text-sm text-left cursor-pointer snap-start transition-[background-color,border-color,color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover:bg-hover hover:text-text aria-checked:bg-hover aria-checked:border-border-strong aria-checked:shadow-[var(--control-shadow)] aria-checked:text-text-strong aria-checked:font-[var(--fw-selected)]"
      data-theme-card={card}
      onClick={onPick}
    >
      <span className="theme-card-art relative flex gap-1 aspect-[16/10] p-1 overflow-hidden border rounded-sm" aria-hidden="true" style={{ background: row.bg, borderColor: c.border }}>
        <span className="theme-card-side flex flex-[0_0_30%] flex-col gap-[var(--space-px-3)] p-1 border rounded-sm" style={{ background: row.bgPanel, borderColor: c.border }}>
          <i className="block h-[var(--space-px-3)] rounded-pill" style={{ background: c.accent }} />
          <i className="block h-[var(--space-px-3)] rounded-pill w-[70%] opacity-70" style={{ background: c.textDim }} />
          <i className="block h-[var(--space-px-3)] rounded-pill w-[55%] opacity-70" style={{ background: c.textDim }} />
        </span>
        <span className="theme-card-pane flex flex-[1_1_auto] flex-col gap-[var(--space-px-3)] p-1 border rounded-sm" style={{ background: c.elevated, borderColor: c.border }}>
          <i className="block h-[var(--space-px-3)] rounded-pill" style={{ background: c.text }} />
          <i className="block h-[var(--space-px-3)] rounded-pill w-[70%] opacity-70" style={{ background: c.textDim }} />
          <b className="w-2 h-2 mt-auto ml-auto rounded-pill" style={{ background: c.primary }} />
        </span>
      </span>
      <span className="theme-card-name overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>
    </button>
  );
}
