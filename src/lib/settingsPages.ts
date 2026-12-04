import { useMemo } from "react";
import { Bell, Bot, Cpu, FlaskConical, Gauge, Globe, Info, Keyboard, Layers, MessageSquare, Network, NotebookPen, Palette, Server, ShieldCheck, SquareTerminal, type LucideIcon } from "lucide-react";

import { useLocalPcOnWindows } from "./localPlatform.ts";
import type { SettingsPageId } from "./paletteSettings.ts";
import { useSettings } from "./settings.ts";
import { useTouchPhone } from "../components/SettingsControls.tsx";

export type SettingsPage = SettingsPageId;

/** The menu's groups, in order (T3 Code's settings sidebar): the first and the last go without a heading */
export type PageGroup = "general" | "agents" | "connections" | "more";

export const SETTINGS_PAGES: readonly { id: SettingsPage; icon: LucideIcon; group: PageGroup }[] = [
  { id: "appearance", icon: Palette, group: "general" },
  { id: "chat", icon: MessageSquare, group: "general" },
  { id: "terminal", icon: SquareTerminal, group: "general" },
  { id: "alerts", icon: Bell, group: "general" },
  { id: "shortcuts", icon: Keyboard, group: "general" },
  { id: "agents", icon: Bot, group: "agents" },
  { id: "agent-calls", icon: Network, group: "agents" },
  { id: "permissions", icon: ShieldCheck, group: "agents" },
  { id: "models", icon: Cpu, group: "agents" },
  { id: "usage", icon: Gauge, group: "agents" },
  { id: "memory", icon: NotebookPen, group: "agents" },
  { id: "browser", icon: Globe, group: "agents" },
  { id: "runtime", icon: Layers, group: "connections" },
  { id: "environments", icon: Server, group: "connections" },
  { id: "experimental", icon: FlaskConical, group: "more" },
  { id: "about", icon: Info, group: "more" },
];

/** The pages this device lists: Memory once its Experimental switch is on, no Shortcuts on a phone, Agent calls only where they work (this PC on herdr-core). */
export function useSettingsPages(agentCalls = false): readonly { id: SettingsPage; icon: LucideIcon; group: PageGroup }[] {
  const { settings } = useSettings();
  const phone = useTouchPhone();
  const windows = useLocalPcOnWindows();
  const calls = agentCalls && !windows;
  return useMemo(() => SETTINGS_PAGES.filter(({ id }) => (id !== "memory" || settings.memoryNotes) && (id !== "shortcuts" || !phone) && (id !== "agent-calls" || calls)), [settings.memoryNotes, phone, calls]);
}
