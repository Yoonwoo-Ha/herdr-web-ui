import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from "lucide-react";
import { createContext, type CSSProperties, memo, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useContext, useState } from "react";
import type { Workspace } from "../../../packages/wire/v1.ts";
import type { Drafts } from "./drafts.ts";
import { isPlain } from "./go.ts";
import { later } from "./later.ts";
import { type Choice, useEarly, usePressed } from "./more.tsx";
import { matching } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { shows, usedAt, Whose } from "./used.ts";
import { t } from "./words.ts";

export type Pulls = NonNullable<Workspace["pulls"]>;
type State = Pulls[number]["state"];

export const ICONS: Record<State, LucideIcon> = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest, other: GitPullRequest };
export const TINTS: Record<State, string> = { merged: "[--soft:var(--merged-soft)] text-merged", closed: "[--soft:var(--raised)] text-dim", other: "[--soft:var(--raised)] text-dim", draft: "[--soft:var(--raised)] text-dim", failing: "[--soft:var(--blocked-soft)] text-blocked", changes: "[--soft:var(--blocked-soft)] text-blocked", pending: "[--soft:var(--notice-soft)] text-notice", open: "[--soft:var(--done-soft)] text-done" };

/** Those of which workspace, as `address|id`, and the one of them by its url; without a workspace all that are open on that PC. */
export interface Asked { of: string; url?: string | undefined }
const Opens = createContext<(asked: Asked) => void>(() => {}), useWindow = later(() => import("./pull-window.tsx"));
/** What opens the window of pull requests from anywhere in it, over what stands there. */
export const useOpens = (): (asked: Asked) => void => useContext(Opens);
export function PullsHere({ pcs, drafts, children }: { pcs: readonly PcView[]; drafts: Drafts; children: ReactNode }) {
  const [asked, ask] = useState<Asked | null>(null), part = useWindow(asked !== null);
  return <Opens.Provider value={ask}>{children}{asked && part && <Whose address={asked.of.split("|")[0]!}><part.PullWindow key={`${asked.of} ${asked.url}`} {...{ pcs, drafts, asked }} onClose={() => ask(null)} /></Whose>}</Opens.Provider>;
}
/** What a press on a mark or a link to GitHub does instead of what it would. Nothing where this device may only watch, which is told none of it (`of` is not given), nor where somebody wants another tab. */
export function usePress(of: string | undefined, then?: () => void): (url?: string) => (event: MouseEvent) => void {
  const opens = useOpens();
  return (url) => (event) => {
    if (of === undefined || !isPlain(event)) return;
    event.preventDefault();
    then?.();
    usedAt(of.split("|")[0]!, "pull_requests_open");
    opens({ of, url });
  };
}

/** What tells more of them, and whether anything here can rest on their mark without a press. */
const useCard = later(() => import("./pull-card.tsx")), useRests = matching("(any-hover: hover)");
/** A mark, or a link with it, that has the card of its pull requests; and until that is here, or for a finger alone, `told` in the browser's own way. */
function Carded({ pulls, of, side, told, mark }: { pulls: Pulls; of: string | undefined; side: "right" | "top"; told: string; mark: (given: { title: string; onPointerDown?: (event: PointerEvent) => void; onFocus?: () => void; onBlur?: () => void }) => ReactElement }) {
  const card = useCard(useRests()), [pressed, press] = usePressed(), [focused, setFocused] = useState(false);
  // it is another link with the card, which would have neither the press nor the keyboard; and an empty title keeps that of the row it is in away
  return card && !pressed && !focused ? <card.PullCard {...{ pulls, of, side }} mark={mark({ title: "" })} /> : mark({ title: told, onPointerDown: press, onFocus: () => setFocused(true), onBlur: () => setFocused(false) });
}

/** The pull requests of a workspace, in the colour of the one that most needs somebody: by its number, or how many there are. The list is drawn anew with every word of an agent, and one that is as it was is not. */
export const PullMark = memo(function PullMark({ pulls, of, small = false }: { pulls: Pulls; /** Its workspace, where a press opens them. */ of?: string | undefined; /** In a row with little room. Under a mouse its number goes when it does not fit, and the sign stays: the card has it. Under a finger it is always whole, and the name before it gets shorter. */ small?: boolean }) {
  const [first, ...others] = pulls, press = usePress(of);
  if (!first) return null;
  const { number, state } = first, Icon = ICONS[state], says = others.length > 0 ? t.pulls(others.length + 1, t.pullState[state]) : t.pullState[state], text = others.length > 0 ? `+${others.length + 1}` : `#${number}`;
  // the tint lies on a ground of its own, or on some rows of a light theme the number could hardly be read
  const ground = `items-center gap-1 rounded-sm bg-box bg-[linear-gradient(var(--soft),var(--soft))] tabular-nums ${TINTS[state]}`, inside = <><Icon size={small ? 11 : 12} aria-hidden className="flex-none" /><span>{text}</span><span className="sr-only">{says}</span></>;
  if (!small) return <small {...shows("pr_badge")} className={`flex h-5 flex-none px-1.5 font-mono text-xs font-semibold ${ground}`}>{inside}</small>;
  // under a mouse as wide as the sign and every letter; where the row leaves it any less, by more than what a browser rounds, the ground ends behind the sign
  const width = `calc(23px + ${text.length}ch)`;
  return <Carded {...{ pulls, of }} side="right" told={says} mark={(given) => <small {...shows("pr_badge")} {...given} onClick={press(others.length > 0 ? undefined : first.url)} className="relative flex w-(--whole) min-w-4.75 flex-[0_9999_auto] justify-end font-mono touch:w-auto touch:flex-none touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3 text-[.846em]/4 font-semibold" style={{ "--whole": width } as CSSProperties}><span className={`flex h-4.5 max-w-[max(19px,(100%-var(--whole)+.04px)*99999)] overflow-hidden px-1 whitespace-nowrap touch:max-w-none ${ground}`}>{inside}</span></small>} />;
});

const AT_FOOT = "relative flex-none rounded-sm hover:opacity-85 touch:before:absolute touch:before:-inset-x-2 touch:before:-top-3 touch:before:bottom-0";
/** Their mark at the foot of a pane: one opens, and several are listed. */
export function PullFoot({ pulls, of }: { pulls: Pulls; of: string | undefined }) {
  const press = usePress(of);
  return pulls.length > 1 ? <Several {...{ pulls, of }} /> : pulls.map(({ url, title, state }) => <Carded key={url} {...{ pulls, of }} side="top" told={`${title} · ${t.pullState[state]}`} mark={(given) => <a href={url} target="_blank" rel="noreferrer" className={AT_FOOT} {...given} onClick={press(url)}><PullMark pulls={pulls} /></a>} />);
}
function Several({ pulls, of }: { pulls: Pulls; of: string | undefined }) {
  const card = useCard(), trigger = <PullMark pulls={pulls} />, label = t.pulls(pulls.length, t.pullState[pulls[0]!.state]), { tapped, held, early } = useEarly({ label, trigger, look: AT_FOOT, choices: [] });
  return card && !held ? <card.PullList {...{ pulls, of, label, tapped }} look={AT_FOOT}>{trigger}</card.PullList> : early;
}

/** Of which repository one is, where they are of several. */
export function reposOf(pulls: Pulls): (url: string) => string {
  const repo = (url: string): string => url.split("/").slice(3, 5).join("/"), several = new Set(pulls.map(({ url }) => repo(url))).size > 1;
  return (url) => several ? repo(url) : "";
}

/** Each of them in a menu, which opens it here or, without `opens`, on GitHub. */
export function pullChoices(pulls: Pulls, opens?: (url: string) => void): Choice[] {
  const repo = reposOf(pulls);
  return pulls.map(({ number, title, state, url }) => ({ id: url, icon: ICONS[state], label: `${repo(url)}#${number} ${title}`, hint: t.pullState[state], uses: opens ? null : "pull_on_github", act: () => { if (opens) opens(url); else window.open(url, "_blank", "noopener"); } }));
}
