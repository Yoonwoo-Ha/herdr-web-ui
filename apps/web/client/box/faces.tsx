import { linkTo } from "../pcs.ts";
import { use } from "../used.ts";
import { linkToFile } from "./files.ts";
import { type BoxProps, PART_OF_SWITCH, Switch } from "./frame.tsx";
import { t } from "./words.ts";

export type Face = "files" | "changes" | "documents";
/** Which list of files is to be shown by the box that comes next, or that is there already and hears of it: its address is the same for both. */
export const next: { face: Face | null; tell: Set<(pane: string, folder: string) => void> } = { face: null, tell: new Set() };

/** The faces of what a pane has in its folder, as the tabs of today's screens. `turn`: from one to the other within this box. */
export const Faces = ({ pc, pane, on, turn }: Pick<BoxProps, "pc" | "pane"> & { on: Face; turn?: (face: Face) => void }) => <Switch label={t.show}>{([["files", t.files], ["changes", t.changesTab], ["documents", t.documents]] as const).map(([face, label]) =>
  face === on || (turn && face !== "changes") ? <button key={face} type="button" {...use(`files_${face}`)} className={PART_OF_SWITCH} aria-pressed={face === on} onClick={() => turn?.(face)}>{label}</button>
    : <a key={face} {...use(`files_${face}`)} data-replace className={PART_OF_SWITCH} href={face === "changes" ? linkTo(pc, pane.id, "changes") : linkToFile(pc, pane.id, pane.folder)} onClick={({ metaKey, ctrlKey, shiftKey, altKey }) => { if (metaKey || ctrlKey || shiftKey || altKey) return; next.face = face; for (const tell of next.tell) tell(pane.id, pane.folder); }}>{label}</a>)}</Switch>;
