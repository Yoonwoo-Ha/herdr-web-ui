import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { paneTitle } from "../../../../packages/protocol/notify-policy.ts";
import type { HerdrTab, PaneInfo } from "../../../../packages/protocol/protocol.ts";
import { customTabLabel } from "../../../../packages/protocol/tab-name.ts";
import { folderName, shortPathTitle, stripPaneChrome } from "./paneName.ts";
import { pasteFolder } from "./pasteFolders.ts";
import { attachmentTabLabel, shortTabLabel, tabLabelKey } from "./tabLabels.ts";

export { customTabLabel };

/** herdr names a tab by its place until it is renamed: the strip says so in words. */
export function tabLabel(tab: Pick<HerdrTab, "label" | "number">, t: (key: string, vars?: Record<string, string | number>) => string, place: number = tab.number): string {
  return customTabLabel(tab, place) ?? t("Tab {n}", { n: place });
}

type TabPane = Pick<PaneInfo, "pane_id" | "terminal_id" | "agent" | "display_agent" | "label" | "title" | "cwd" | "foreground_cwd" | "terminal_title" | "terminal_title_stripped">;

const words = (text: string | null | undefined): string[] => text?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function commandLine(text: string, kind: string): boolean {
  const segment = text.split(/(?:&&|\|\||;)/).at(-1)?.trim() ?? text;
  const first = segment.split(/\s/, 1)[0] ?? "";
  return first === kind || first.endsWith(`/${kind}`) || first.endsWith(`\\${kind}`);
}

function isGenericAgentTitle(
  text: string,
  kind: string,
  pane: Partial<Pick<TabPane, "display_agent" | "cwd" | "foreground_cwd">>,
): boolean {
  const bare = stripPaneChrome(text, kind).trim();
  if (bare === "" || shortPathTitle(bare) !== bare) return true;
  const clean = bare.replace(/^[^\p{L}\p{N}@]+/u, "");
  const named = words(clean);
  if (named.length === 0 || commandLine(clean, kind) || /^[a-z0-9._-]+$/.test(clean)) return true;
  const agent = words(kind);
  const folder = [pane.cwd, pane.foreground_cwd].flatMap((path) => path ? words(folderName(path)) : []);
  const said = new Set([...agent, ...words(pane.display_agent), ...folder]);
  if (named.every((word) => said.has(word) || (word === "code" && named.some((other) => agent.includes(other))))) return true;
  const product = words(agentDisplayName(kind));
  if (product.length > 0 && product.every((word) => named.includes(word))) {
    const productSet = new Set([...product, ...folder]);
    if (named.every((word) => productSet.has(word))) return true;
  }
  return false;
}

/**
 * The agents whose terminal title names the conversation: Codex's "<thread> | <folder>", Claude
 * Code's "\u2733 <topic>". Another agent's says what it is doing ("\u25c7 Ready (app)"), which names no tab.
 */
const CONVERSATION_TITLES: ReadonlySet<string> = new Set(["codex", "claude"]);

export function agentPaneName(pane: Partial<TabPane>, uploadFolder?: string): string | null {
  if (!pane.agent) return null;
  const label = pane.label?.trim();
  if (label) return label;
  // herdr-core reports the terminal title as the pane's title too: that one is a terminal title
  const reported = pane.title === pane.terminal_title || pane.title === pane.terminal_title_stripped ? null : pane.title;
  for (const title of [reported, CONVERSATION_TITLES.has(pane.agent) ? paneTitle({ ...pane, pane_id: "" }) : null]) {
    if (!title || isGenericAgentTitle(title, pane.agent, pane)) continue;
    const text = stripPaneChrome(title, pane.agent).trim().replace(/^[^\p{L}\p{N}@]+/u, "");
    const short = shortTabLabel(text, uploadFolder);
    if (short !== null) return short;
  }
  return null;
}

/**
 * Whether an agent pane's own title names its conversation (using the same criteria as TabStrip's
 * `agentPaneName`), rather than only naming the agent, its launch command, its folder, its pane id,
 * or a status-only terminal title.
 */
export function hasAgentConversationTitle(
  pane: Partial<TabPane> & Pick<PaneInfo, "pane_id" | "terminal_id">,
  ownTitle: string,
  machineId: string,
  canonicalAgent?: string | null,
): boolean {
  const kind = pane.agent?.trim() || canonicalAgent?.trim();
  if (!kind) return false;
  if (pane.label?.trim()) return true;
  const trimmed = ownTitle.trim();
  const effectiveTitle = trimmed === "" || trimmed === pane.pane_id ? null : trimmed;
  const candidate: Partial<TabPane> = { ...pane, agent: kind, title: effectiveTitle ?? pane.title ?? null };
  return agentPaneName(candidate, pasteFolder(machineId)) !== null;
}

/**
 * Learned first-message fallback for a sidebar agent row, aligned with TabStrip's `autoTabLabel`:
 * used whenever the pane has no manual label and `agentPaneName` finds no conversation title of its
 * own. Manual pane labels and recognized conversation titles are never covered.
 */
export function learnedAgentTitle(
  pane: Partial<TabPane> & Pick<PaneInfo, "pane_id" | "terminal_id">,
  ownTitle: string,
  machineId: string,
  labels: Readonly<Record<string, string>>,
  canonicalAgent?: string | null,
): string | null {
  const kind = pane.agent?.trim() || canonicalAgent?.trim();
  if (!kind || pane.label?.trim()) return null;
  const learned = labels[tabLabelKey(machineId, pane)]?.trim();
  if (!learned || attachmentTabLabel(learned)) return null;
  return hasAgentConversationTitle(pane, ownTitle, machineId, kind) ? null : learned;
}

/**
 * The label a tab takes from its agent's own name for its conversation (`agentPaneName`), else from
 * its first message (lib/tabLabels.ts): only while herdr names it by its number, never over a name
 * someone gave it (Rename tab, the New tab dialog's Name, a script, an agent's name typed as one).
 * `panes` are the tab's, in the order whose label wins; null when none has one. The tab's hover
 * stays its pane's title.
 */
export function autoTabLabel(tab: Pick<HerdrTab, "label" | "number">, panes: readonly TabPane[], machineId: string, labels: Readonly<Record<string, string>>, place: number = tab.number): string | null {
  if (customTabLabel(tab, place) !== null) return null;
  for (const pane of panes) {
    const learned = labels[tabLabelKey(machineId, pane)];
    const label = agentPaneName(pane, pasteFolder(machineId)) ?? (learned && !attachmentTabLabel(learned) ? learned : null);
    if (label) return label;
  }
  return null;
}
