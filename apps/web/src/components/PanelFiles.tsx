/**
 * The files of a pane's folder as a list of its document panel (components/PanelListView.tsx): a tree that opens in
 * place under a filter over the whole project. What the list does with a file pressed is the panel's; what it reads,
 * and when, is lib/usePanelFiles.ts.
 */
import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { X } from "lucide-react";

import { FileTree } from "./FileTree.tsx";
import { cn } from "./ui/cn.ts";
import { useT } from "../lib/i18n.ts";
import type { usePanelFiles } from "../lib/usePanelFiles.ts";

export interface PanelFilesProps {
  files: ReturnType<typeof usePanelFiles>;
  find: RefObject<HTMLInputElement | null>;
  current: string | null;
  held: ReadonlySet<string>;
  onOpenFile: (path: string, keyed: boolean) => void;
}

const composing = (event: KeyboardEvent): boolean => event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;

export function PanelFiles({ files, find, current, held, onOpenFile }: PanelFilesProps) {
  const t = useT();
  const tree = useRef<HTMLDivElement>(null);
  const name = files.root.slice(files.root.lastIndexOf("/") + 1) || files.root;
  const { naming } = files;
  return (
    <div className="panel-files flex-auto min-h-0 flex flex-col" role="group" aria-label={t("Files")} onKeyDown={(event) => {
      // Enter confirms an IME candidate and Escape dismisses it: neither is the list's, or the app's
      if (composing(event)) return event.stopPropagation();
      if (event.key !== "Escape" || event.defaultPrevented || (naming === null && files.query === "")) return;
      event.preventDefault();
      event.stopPropagation();
      if (naming !== null) { files.stopNaming(); tree.current?.focus({ preventScroll: true }); }
      else files.setQuery("");
    }}>
      <div className="flex-none flex items-center gap-[var(--space-1-5)] p-[var(--space-2)] pb-[var(--space-1)]">
        <input ref={find} type="search" className="input flex-1 min-w-0 h-[var(--bar-control-h)] min-h-0 px-[var(--space-2)] text-sm pointer-coarse:h-[var(--touch-target)]" aria-label={t("Find a file")} placeholder={t("Find a file")} value={files.query}
          autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go" onChange={(event) => files.setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (composing(event)) return;
            if (event.key === "ArrowDown") { event.preventDefault(); tree.current?.focus({ preventScroll: true }); }
            if (event.key !== "Enter") return;
            event.preventDefault();
            const first = files.query.trim() === "" ? undefined : files.rows.find((row) => row.kind === "file");
            if (first) onOpenFile(first.id, true);
          }} />
      </div>
      {files.documentsOnly && <button type="button" className="btn self-start flex-none ms-[var(--space-2)] mb-[var(--space-1)] h-[var(--pointer-target)] min-h-0 px-[var(--space-2)] gap-[var(--space-1)] text-xs whitespace-nowrap [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] pointer-coarse:h-[var(--touch-target)]" aria-pressed="true" onClick={() => { files.toggleDocuments(); find.current?.focus({ preventScroll: true }); }}>{t("Documents only")}<X aria-hidden="true" /></button>}
      {naming?.why && <p className="flex-none m-0 px-[var(--space-3)] py-[var(--space-1)] text-status-blocked text-xs" role="alert">{naming.why}</p>}
      <FileTree rows={files.rows} label={t("Files in {name}", { name })} busy={files.busy} current={current} held={held} active={files.active} treeRef={tree}
        onActive={(row) => files.setActive(row.id)} onTurn={(row) => files.turn(row.id, row.open)} onPress={(row, keyed) => onOpenFile(row.id, keyed)}
        trailing={(row) => {
          const mark = files.marks.get(row.id);
          const word = mark === "new" ? t("New file") : t("Changed since the last commit");
          return mark && <span className={cn("file-tree-dot", mark === "new" && "is-new")} role="img" aria-label={word} title={word} />;
        }}
        naming={naming && <NewFolderName busy={naming.busy} wrong={naming.why !== null} onStop={files.stopNaming} onName={(text) => { void files.makeFolder(text).then((made) => { if (made) tree.current?.focus({ preventScroll: true }); }); }} />} />
    </div>
  );
}

function NewFolderName({ busy, wrong, onName, onStop }: { busy: boolean; wrong: boolean; onName: (name: string) => void; onStop: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  return <input className="input flex-1 min-w-0 h-[calc(var(--file-tree-row-h)-var(--space-half))] min-h-0 px-[var(--space-1-5)] text-sm" aria-label={t("New folder name")} placeholder={t("New folder name")} autoFocus value={text} readOnly={busy}
    autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done" aria-invalid={wrong} onChange={(event) => setText(event.target.value)}
    onBlur={() => { if (text.trim() === "") onStop(); }}
    onKeyDown={(event) => {
      if (composing(event) || event.key !== "Enter") return;
      event.preventDefault();
      onName(text);
    }} />;
}
