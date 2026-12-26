import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from "lucide-react";
import { memo, type PointerEvent, type ReactElement, useState } from "react";
import type { Workspace } from "../protocol/v1.ts";
import { later } from "./later.ts";
import { type Choice, useEarly, usePressed } from "./more.tsx";
import { matching } from "./parts.tsx";
import { shows } from "./used.ts";
import { t } from "./words.ts";

export type Pulls = NonNullable<Workspace["pulls"]>;
type State = Pulls[number]["state"];

export const ICONS: Record<State, LucideIcon> = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest, other: GitPullRequest };
export const TINTS: Record<State, string> = { merged: "[--soft:var(--merged-soft)] text-merged", closed: "[--soft:var(--raised)] text-dim", other: "[--soft:var(--raised)] text-dim", draft: "[--soft:var(--raised)] text-dim", failing: "[--soft:var(--blocked-soft)] text-blocked", changes: "[--soft:var(--blocked-soft)] text-blocked", pending: "[--soft:var(--notice-soft)] text-notice", open: "[--soft:var(--done-soft)] text-done" };

/** What tells more of them, and whether anything here can rest on their mark without a press. */
const useCard = later(() => import("./pull-card.tsx")), useRests = matching("(any-hover: hover)");
/** A mark, or a link with it, that has the card of its pull requests; and until that is here, or for a finger alone, `told` in the browser's own way. */
function Carded({ pulls, side, told, mark }: { pulls: Pulls; side: "right" | "top"; told: string; mark: (given: { title: string; onPointerDown?: (event: PointerEvent) => void; onFocus?: () => void; onBlur?: () => void }) => ReactElement }) {
  const card = useCard(useRests()), [pressed, press] = usePressed(), [focused, setFocused] = useState(false);
  // it is another link with the card, which would have neither the press nor the keyboard; and an empty title keeps that of the row it is in away
  return card && !pressed && !focused ? <card.PullCard {...{ pulls, side }} mark={mark({ title: "" })} /> : mark({ title: told, onPointerDown: press, onFocus: () => setFocused(true), onBlur: () => setFocused(false) });
}

/** The pull requests of a workspace, in the colour of the one that most needs somebody: by its number, or how many there are. The list is drawn anew with every word of an agent, and one that is as it was is not. */
export const PullMark = memo(function PullMark({ pulls, small = false }: { pulls: Pulls; /** In a row with little room: its number goes when it does not fit, and the sign stays. */ small?: boolean }) {
  const [first, ...others] = pulls;
  if (!first) return null;
  const { number, state } = first, Icon = ICONS[state], says = others.length > 0 ? t.pulls(others.length + 1, t.pullState[state]) : t.pullState[state], text = others.length > 0 ? `+${others.length + 1}` : `#${number}`;
  // the tint lies on a ground of its own, or on some rows of a light theme the number could hardly be read
  const ground = `items-center gap-1 rounded-sm bg-box bg-[linear-gradient(var(--soft),var(--soft))] tabular-nums ${TINTS[state]}`, inside = <><Icon size={small ? 11 : 12} aria-hidden className="flex-none" /><span>{text}</span><span className="sr-only">{says}</span></>;
  if (!small) return <small {...shows("pr_badge")} className={`flex h-5 flex-none px-1.5 font-mono text-xs font-semibold ${ground}`}>{inside}</small>;
  // as wide as the sign and every letter; where the row leaves it any less, the ground ends behind the sign
  const width = `calc(23px + ${text.length}ch)`;
  return <Carded pulls={pulls} side="right" told={says} mark={(given) => <small {...shows("pr_badge")} {...given} className="flex min-w-4.75 flex-[0_9999_auto] justify-end font-mono text-[.846em]/4 font-semibold" style={{ width }}><span className={`flex h-4.5 overflow-hidden px-1 ${ground}`} style={{ maxWidth: `max(19px, (100% - ${width} + 1px) * 999)` }}>{inside}</span></small>} />;
});

const AT_FOOT = "relative flex-none rounded-sm hover:opacity-85 touch:before:absolute touch:before:-inset-x-2 touch:before:-top-3 touch:before:bottom-0";
/** Their mark at the foot of a pane: one opens on GitHub, and several are listed. */
export const PullFoot = ({ pulls }: { pulls: Pulls }) => pulls.length > 1 ? <Several pulls={pulls} /> : pulls.map(({ url, title, state }) =>
  <Carded key={url} pulls={pulls} side="top" told={`${title} · ${t.pullState[state]}`} mark={(given) => <a href={url} target="_blank" rel="noreferrer" className={AT_FOOT} {...given}><PullMark pulls={pulls} /></a>} />);
function Several({ pulls }: { pulls: Pulls }) {
  const card = useCard(), trigger = <PullMark pulls={pulls} />, label = t.pulls(pulls.length, t.pullState[pulls[0]!.state]), { tapped, held, early } = useEarly({ label, trigger, look: AT_FOOT, choices: [] });
  return card && !held ? <card.PullList {...{ pulls, label, tapped }} look={AT_FOOT}>{trigger}</card.PullList> : early;
}

/** Of which repository one is, where they are of several. */
export function reposOf(pulls: Pulls): (url: string) => string {
  const repo = (url: string): string => url.split("/").slice(3, 5).join("/"), several = new Set(pulls.map(({ url }) => repo(url))).size > 1;
  return (url) => several ? repo(url) : "";
}

/** Each of them in a menu, which opens it on GitHub. */
export function pullChoices(pulls: Pulls): Choice[] {
  const repo = reposOf(pulls);
  return pulls.map(({ number, title, state, url }) => ({ id: url, icon: ICONS[state], label: `${repo(url)}#${number} ${title}`, hint: t.pullState[state], act: () => { window.open(url, "_blank", "noopener"); } }));
}
