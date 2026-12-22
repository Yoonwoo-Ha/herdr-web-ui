import { useEffect, useRef, useState } from "react";

import type { EditableText } from "../../../../packages/protocol/files.ts";
import { ApiError } from "@ovis/sdk/host";
import { draftKey, draftOf, keepDraft } from "../lib/fileDrafts.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { languageForPath } from "../lib/highlight.ts";
import { EditorColours, useEditorColours } from "./EditorColours.tsx";

// the text box and the colours drawn over it: whatever sets the size or the place of a character is here, for both
const TYPE_CLS = "file-editor-type p-[var(--space-3)] font-mono text-[length:calc(var(--fs-xs)*var(--file-source-scale,1))] pointer-coarse:text-[length:max(var(--fs-input),calc(var(--fs-xs)*var(--file-source-scale,1)))] leading-[var(--lh-base)] whitespace-pre";

type EditorState =
  | { kind: "opening" }
  | { kind: "editing" }
  | { kind: "confirming" }
  | { kind: "saving" }
  | { kind: "conflict" }
  | { kind: "refused"; code: string | null; opened: boolean };

export interface TextFileEditorProps {
  path: string;
  paneId: string;
  name: string;
  docked?: boolean;
  /** The person asked for it from a menu that is gone: the text takes the keyboard once it is there, unless something else has it. */
  takesKeyboard?: boolean;
  onDone: (saved: boolean) => void;
  onChanged: (changed: boolean) => void;
}

export function TextFileEditor({ path, paneId, name, docked = false, takesKeyboard = false, onDone, onChanged }: TextFileEditorProps) {
  const t = useT();
  const { fetchEditableText, saveEditableText } = useMachineApi();
  const key = draftKey(useMachineId(), path);
  const [file, setFile] = useState<EditableText | null>(null);
  const [draft, setDraft] = useState("");
  const [state, setState] = useState<EditorState>({ kind: "opening" });
  const [opens, setOpens] = useState(0);

  useEffect(() => {
    let live = true;
    const kept = opens === 0 ? draftOf(key) : undefined;
    if (kept !== undefined) {
      setFile(kept.file);
      setDraft(kept.draft);
      setState({ kind: "editing" });
      return;
    }
    keepDraft(key, null);
    setState({ kind: "opening" });
    fetchEditableText(path, paneId).then((opened) => {
      if (!live) return;
      setFile(opened);
      setDraft(opened.text);
      setState({ kind: "editing" });
    }, (reason: unknown) => {
      if (live) setState({ kind: "refused", code: reason instanceof ApiError ? reason.code : null, opened: false });
    });
    return () => { live = false; };
  }, [path, paneId, fetchEditableText, opens, key]);

  const changed = file !== null && draft !== file.text;
  useEffect(() => onChanged(changed), [changed, onChanged]);
  useEffect(() => {
    if (file === null) return;
    keepDraft(key, changed ? { file, draft } : null);
  }, [key, file, draft, changed]);
  const text = useRef<HTMLTextAreaElement>(null);
  const colours = useEditorColours(draft, file === null ? null : languageForPath(path));
  const opened = file !== null;
  useEffect(() => {
    const now = document.activeElement;
    if (!opened || !takesKeyboard || window.matchMedia("(pointer: coarse)").matches || (now !== null && now !== document.body && now.closest(".file-viewer-more-menu") === null)) return;
    text.current?.focus({ preventScroll: true });
    text.current?.setSelectionRange(0, 0);
  }, [opened, takesKeyboard]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const finish = (saved: boolean): void => {
    keepDraft(key, null);
    onChanged(false);
    onDone(saved);
  };

  const save = async (): Promise<void> => {
    if (file === null) return;
    setState({ kind: "saving" });
    try {
      const submitted = draftOf(key);
      await saveEditableText({ pane_id: paneId, path: file.path, revision: file.revision, text: draft });
      if (mounted.current) finish(true);
      else if (submitted !== undefined && draftOf(key) === submitted) keepDraft(key, null);
    } catch (reason) {
      if (!mounted.current) return;
      const code = reason instanceof ApiError ? reason.code : null;
      setState(code === "stale_revision" ? { kind: "conflict" } : { kind: "refused", code, opened: true });
    }
  };

  const refusal = (code: string | null): string => {
    switch (code) {
      case "outside_pane": return t("Only a file inside the pane's folder can be edited.");
      case "too_large": return t("This file is too large to edit here.");
      case "not_text": return t("Only a UTF-8 text file can be edited here.");
      case "mixed_line_endings": return t("This file mixes line endings. Edit it in the terminal.");
      case "unsupported_platform": return t("Saving files from the app isn't available on this PC yet.");
      case "not_writable": case "linked_file": case "not_owner": case "access_list": return t("This file can't be written here.");
      case "drive_only": case "read_only": return t("Only a device that drives this PC can edit its files.");
      case null:
      default: return t("The file could not be saved.");
    }
  };

  const barClass = "file-editor-bar flex-none flex flex-wrap items-center justify-end gap-[var(--space-2)]";
  const alertBarClass = `${barClass} file-editor-alert rounded-md px-[var(--space-3)] py-[var(--space-2)] bg-notice-tint border-b border-border-hairline text-notice`;
  const statusClass = "file-editor-status flex-[1_1_12rem] min-w-0 text-text-dim text-sm";
  const alertStatusClass = "file-editor-status flex-[1_1_12rem] min-w-0 text-notice font-medium text-sm [@media(max-width:600px)]:basis-full";
  const cancel = <button type="button" className="btn btn-ghost" onClick={() => finish(false)}>{t("Cancel")}</button>;
  const bar = (() => {
    switch (state.kind) {
      case "opening":
        return <p className="file-viewer-note mt-[var(--space-3)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center" role="status">{t("Opening…")}</p>;
      case "editing":
        return <div className={barClass}>
          <span className={statusClass}>{changed ? t("Unsaved changes") : null}</span>
          {cancel}
          <button type="button" className="btn btn-primary" disabled={!changed} onClick={() => setState({ kind: "confirming" })}>{t("Save")}</button>
        </div>;
      case "confirming":
        return <div className={barClass} role="group" aria-label={t("Save changes to {name}?", { name })}>
          <span className={statusClass}>{t("Save changes to {name}?", { name })}</span>
          <button type="button" className="btn btn-ghost" onClick={() => setState({ kind: "editing" })}>{t("Keep editing")}</button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => void save()}>{t("Save")}</button>
        </div>;
      case "saving":
        return <div className={barClass}>
          <span className={statusClass} role="status">{t("Saving…")}</span>
        </div>;
      case "conflict":
        return <div className={alertBarClass} role="alert">
          <span className={alertStatusClass}>{t("This file changed since you opened it, so your changes were not saved. Copy them before you reload it.")}</span>
          {cancel}
          <button type="button" className="btn" onClick={() => setOpens((count) => count + 1)}>{t("Reload file")}</button>
        </div>;
      case "refused":
        return <div className={alertBarClass} role="alert">
          <span className={alertStatusClass}>{refusal(state.code)}</span>
          {cancel}
          {state.opened && <button type="button" className="btn" onClick={() => setState({ kind: "editing" })}>{t("Keep editing")}</button>}
        </div>;
    }
  })();

  return <div className={docked
    ? "file-editor flex-auto self-stretch min-w-0 min-h-[min(60dvh,28rem)] flex flex-col gap-[var(--space-2)] px-[var(--space-3)]"
    : "file-editor flex-auto self-stretch min-w-0 min-h-[min(60dvh,28rem)] flex flex-col gap-[var(--space-2)]"}>
    {bar}
    {file !== null && <div className="file-editor-field relative flex-auto min-h-0 flex flex-col rounded-md bg-input">
      <textarea ref={text} className={`file-editor-text ${TYPE_CLS} flex-auto min-h-0 w-full m-0 border border-border-hairline rounded-md bg-transparent text-text resize-none`} value={draft} onChange={(event) => setDraft(event.target.value)}
        readOnly={state.kind === "saving" || state.kind === "confirming"} aria-label={t("Text of {name}", { name })} data-coloured={colours === null ? undefined : ""}
        spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      {colours !== null && <EditorColours className={TYPE_CLS} text={draft} colours={colours} field={text} />}
    </div>}
  </div>;
}
