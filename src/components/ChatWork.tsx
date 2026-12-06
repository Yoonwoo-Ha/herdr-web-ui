import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { Brain, Check, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleSlash, Copy, FilePenLine, FilePlus2, FileText, GitBranch, Globe, ListChecks, LoaderCircle, Search, SquareTerminal, Wrench, type LucideProps } from "lucide-react";

import { legacyEditText } from "../../shared/edit-output.ts";
import { copyText } from "../lib/clipboard.ts";
import { activeWorkStep, formatCompactCount, splitDisplayPath, toolDiffStats, toolIconKind, type DiffStats, type ToolIconKind } from "../lib/toolMeta.ts";
import { AnimatedHeight } from "./AnimatedHeight.tsx";
import { Markdown, ReservedImage, type InlineImages } from "./Markdown.tsx";
import { ChatRowMemoryContext, useChatRowToggle, useRowFocus } from "../lib/chatRowState.tsx";
import { useWholeOutput as useScopedOutput } from "../lib/useWholeOutput.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { imageMentionTokens, toolGalleryImage, userMessageImages } from "../lib/chatImages.ts";
import { uploadedImagesChanged, uploadedImagesRevision } from "../lib/uploadedImages.ts";
import { labelsUpload } from "../lib/imageLabels.ts";
import { formatWorkElapsed, todoGroups, visibleWorkParts, workFailed, workSummary, type TodoAttempt, type TodoGroup, type ToolPart as ToolPartType } from "../lib/workBlocks.ts";
import { phaseRows, planRows, taskRows, todoRows, type ChecklistRow } from "../lib/checklist.ts";
import { isTodoTool, parseTodoAnswer, todoCallSummary, todoSnapshot, type TodoItem, type TodoStatus } from "../lib/todos.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { askedQuestions } from "../../shared/askQuestions.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { foldToolOutput } from "../../shared/markdown.ts";
import { showFoldedBlock, useFindableTail } from "../lib/textFold.ts";
import { toolPathLabel } from "../lib/workspacePath.ts";
import { linkFilePaths } from "./FilePathLink.tsx";
import { patchText } from "../../shared/patch.ts";
import { workRowLabel } from "../lib/workRowLabel.ts";
import { toolDisplayName } from "../lib/toolVerbs.ts";
import { machinePath } from "../../shared/machines.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { lineDiff } from "../lib/diff.ts";
import { formatTokens } from "../lib/compose.ts";
import { taskCallItems } from "../lib/omoTasks.ts";
import { sendUserFileCall } from "../lib/sendUserFile.ts";
import { LINE_IMAGES_SHOWN, LINE_IMAGES_SHOWN_TOUCH, lineImages, linePictures, previewPlace, workImages, type WorkImage } from "../lib/workImages.ts";
import type { ConversationPart } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useLiveElapsedRef } from "../lib/liveClock.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { useResourceUrl } from "../lib/useResourceUrl.ts";
import { WorkingMark } from "./WorkingSpark.tsx";

export const ChatPaneContext = createContext<string | null>(null);
export const ChatHistoryContext = createContext("");
/**
 * The viewer is held by ChatView, not by the row: a virtualized row unmounts once it scrolls out of
 * the render window (the transcript follows new output while the viewer is open), and it must not
 * take the open viewer with it.
 */
export const ImageViewerContext = createContext<(images: GalleryImage[], index: number) => void>(() => {});
export const ToolPathRootContext = createContext<string | null>(null);

function ChecklistView({ rows }: { rows: ChecklistRow[] }) {
  return <ul className="chat-checklist">{rows.map((row, index) => (
    <li key={index} className={row.heading ? "chat-checklist-phase" : row.done ? "is-done" : row.active ? "is-active" : undefined}>
      {!row.heading && <span className="chat-checklist-box" aria-hidden="true">{row.done ? "✓" : "•"}</span>}{row.label}
    </li>
  ))}</ul>;
}

const TODO_ICONS: Record<TodoStatus, ComponentType<LucideProps>> = {
  completed: CircleCheck, in_progress: CircleDot, pending: Circle, blocked: CircleAlert, dropped: CircleSlash,
};
const TODO_LABELS: Record<TodoStatus, string> = {
  completed: "done", in_progress: "in progress", pending: "to do", blocked: "blocked", dropped: "dropped",
};

function TodoList({ items }: { items: TodoItem[] }) {
  const groups: { phase: string | null; items: TodoItem[] }[] = [];
  for (const item of items) {
    const group = groups[groups.length - 1];
    if (group && group.phase === item.phase) group.items.push(item); else groups.push({ phase: item.phase, items: [item] });
  }
  return <div className="todo-list">{groups.map((group, index) => (
    <div key={index} className="todo-group">
      {group.phase !== null && <p className="todo-phase">{group.phase}</p>}
      <ul>{group.items.map((item, row) => {
        const Icon = TODO_ICONS[item.status];
        return <li key={row} className={`todo-item is-${item.status}`}>
          <Icon className="todo-icon" aria-hidden="true" />
          <span className="todo-label">{item.label}<span className="sr-only"> ({TODO_LABELS[item.status]})</span>{item.note && <span className="todo-note">{item.note}</span>}</span>
        </li>;
      })}</ul>
    </div>
  ))}</div>;
}

function ompEditLineClass(line: string): string | undefined {
  if (line.startsWith("+-") || line.startsWith("-") || /^(CUT|REM)\b/.test(line)) return "chat-diff-del";
  if (line.startsWith("+")) return "chat-diff-add";
  if (/^(PUT|MV)/.test(line) || line.startsWith("[")) return "chat-diff-head";
  return undefined;
}

function SplitPathText({ text }: { text: string }) {
  const { dir, base } = splitDisplayPath(text);
  if (!dir) return <>{base}</>;
  return <><span className="path-dir">{dir}</span><span className="path-base">{base}</span></>;
}

function ToolFile({ path, suffix }: { path: string; suffix?: string }) {
  const t = useT();
  const open = useContext(OpenFileContext);
  const shown = toolPathLabel(path, useContext(ToolPathRootContext));
  if (open === null) return <p className="chat-tool-file" title={path}><span data-raw-path={path}>{shown}</span>{suffix}</p>;
  return <p className="chat-tool-file"><button type="button" className="chat-tool-file-link" title={t("Open {path}", { path })} data-raw-path={path} onClick={() => open(path)}>{shown}</button>{suffix}</p>;
}

const TOOL_ICONS: Record<ToolIconKind, ComponentType<LucideProps>> = {
  read: FileText,
  search: Search,
  edit: FilePenLine,
  write: FilePlus2,
  run: SquareTerminal,
  web: Globe,
  task: GitBranch,
  todo: ListChecks,
  tool: Wrench,
};

function DiffStatBadge({ stats }: { stats: DiffStats }) {
  return <span className="work-row-diffstat" aria-hidden="true">
    {stats.added > 0 && <span className="diffstat-add">+{formatCompactCount(stats.added)}</span>}
    {stats.removed > 0 && <span className="diffstat-del">-{formatCompactCount(stats.removed)}</span>}
  </span>;
}

function CommandCopyButton({ command }: { command: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    const ok = await copyText(command);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return <button type="button" className={`icon-button chat-cmd-copy${copied ? " is-copied" : ""}`} aria-label={t(copied ? "Copied" : "Copy command")} title={t(copied ? "Copied" : "Copy command")} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </button>;
}

function EditDiff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return <pre className="chat-diff">{lines.map((line, index) =>
    <span key={index} className={line.kind === "add" ? "chat-diff-line chat-diff-add" : line.kind === "del" ? "chat-diff-line chat-diff-del" : "chat-diff-line"}>{line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}{line.text}{"\n"}</span>)}</pre>;
}

function PatchView({ patch }: { patch: string }) {
  const sections = useMemo(() => {
    const out: Array<{ file: string | null; action: string; lines: string[]; added: number; removed: number }> = [];
    for (const line of patch.split("\n")) {
      const file = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
      if (file !== null) { out.push({ file: file[2]!.trim(), action: file[1]!, lines: [], added: 0, removed: 0 }); continue; }
      if (/^\*\*\* (Begin|End) Patch/.test(line)) continue;
      if (out.length === 0) out.push({ file: null, action: "", lines: [], added: 0, removed: 0 });
      const current = out.at(-1)!;
      if (line.startsWith("+")) current.added += 1;
      else if (line.startsWith("-")) current.removed += 1;
      current.lines.push(line);
    }
    for (const section of out) while (section.lines.at(-1)?.trim() === "") section.lines.pop();
    return out;
  }, [patch]);
  const lineClass = (line: string): string =>
    line.startsWith("@@") || line.startsWith("*** Move to:") ? "chat-diff-line chat-diff-head"
      : line.startsWith("+") ? "chat-diff-line chat-diff-add"
        : line.startsWith("-") ? "chat-diff-line chat-diff-del" : "chat-diff-line";
  return <div className="chat-diff-cards">{sections.map((section, index) => <div key={index} className="chat-diff-card">
    {section.file !== null && <div className="chat-diff-card-head">
      <ToolFile path={section.file} suffix={section.action === "Update" ? undefined : ` (${section.action.toLowerCase()})`} />
      {(section.added > 0 || section.removed > 0) && <DiffStatBadge stats={{ added: section.added, removed: section.removed }} />}
    </div>}
    {section.lines.length > 0 && <pre className="chat-diff">{section.lines.map((line, at) => <span key={at} className={lineClass(line)}>{line}{"\n"}</span>)}</pre>}
  </div>)}</div>;
}

function ToolInputView({ part }: { part: ToolPartType }) {
  const open = useContext(OpenFileContext);
  const t = useT();
  if (part.edits?.length) return <div className="chat-diff-cards">{part.edits.map((edit, index) => {
    const lines = lineDiff(edit.before, edit.after);
    let added = 0, removed = 0;
    for (const line of lines) { if (line.kind === "add") added += 1; else if (line.kind === "del") removed += 1; }
    return <div key={index} className="chat-diff-card">
      <div className="chat-diff-card-head">
        <ToolFile path={edit.path} />
        {(added > 0 || removed > 0) && <DiffStatBadge stats={{ added, removed }} />}
      </div>
      <EditDiff before={edit.before} after={edit.after} />
    </div>;
  })}</div>;
  if (part.arguments_omitted) return <pre className="chat-tool-io">{t("Arguments omitted (too large)")}</pre>;
  const after = isTodoTool(part.name) ? parseTodoAnswer(part.output) ?? todoSnapshot(part) : null;
  if (after !== null && after.length > 0) return <TodoList items={after} />;
  const patch = patchText(part.input);
  if (patch !== null) return <PatchView patch={patch} />;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(part.input) as Record<string, unknown>; }
  catch { return <pre className="chat-tool-io">{part.input}</pre>; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return <pre className="chat-tool-io">{part.input}</pre>;
  const asked = askedQuestions(part.name, parsed);
  if (asked !== null) return <ol className="chat-ask-questions">{asked.map((question, index) => <li key={index} className="chat-ask-question">
    {question.header !== null && <p className="chat-ask-header">{question.header}</p>}
    <p className="chat-ask-text">{question.question}</p>
    {question.multi && <p className="chat-ask-meta">{t("More than one could be picked")}</p>}
    {question.options.length > 0 && <ol className="chat-ask-options">{question.options.map((option, at) => <li key={at}>
      <p className="chat-ask-label">{option.label}{question.recommended === at && <> <span className="chat-ask-meta">({t("Recommended")})</span></>}</p>
      {option.description !== null && <p className="chat-ask-description">{option.description}</p>}
      {option.preview !== null && <pre className="chat-ask-preview">{option.preview}</pre>}
    </li>)}</ol>}
  </li>)}</ol>;
  const spawned = part.name === "task" ? taskCallItems(parsed) : null;
  if (spawned !== null) return <ol className="chat-task-calls">{spawned.map((item, index) => <li key={index} className="chat-task-call">
    <p className="chat-task-call-head"><span className="chat-task-call-title">{item.title}</span>{item.agent !== null && <span className="chat-task-call-agent">{item.agent}</span>}</p>
    {item.prompt.length > 0 && <pre className="chat-tool-io chat-task-call-prompt">{item.prompt}</pre>}
  </li>)}</ol>;
  const str = (key: string): string | undefined => typeof parsed[key] === "string" ? parsed[key] : undefined;
  const filePath = str("file_path") ?? str("path") ?? str("Path") ?? str("AbsolutePath") ?? str("TargetFile");
  const command = str("command") ?? str("cmd") ?? str("CommandLine");
  const commandMeta = str("cwd") ?? str("description") ?? str("toolSummary");
  if (command !== undefined) return <div className="chat-cmd-card">
    <div className="chat-cmd-head">
      <span className="chat-cmd-prompt" aria-hidden="true">$</span>
      <pre className="chat-cmd-line">{linkFilePaths(command, open)}</pre>
      <CommandCopyButton command={command} />
    </div>
    {commandMeta !== undefined && <p className="chat-cmd-meta">{commandMeta}</p>}
  </div>;
  const oldString = str("old_string") ?? (str("Replacement") !== undefined ? str("Target") : undefined);
  const newString = str("new_string") ?? (str("Target") !== undefined ? str("Replacement") : undefined);
  if (oldString !== undefined || newString !== undefined) {
    const stats = toolDiffStats(part);
    return <div className="chat-diff-card">
      {filePath !== undefined && <div className="chat-diff-card-head"><ToolFile path={filePath} />{stats !== null && <DiffStatBadge stats={stats} />}</div>}
      <EditDiff before={oldString ?? ""} after={newString ?? ""} />
    </div>;
  }
  if (Array.isArray(parsed["edits"]) && parsed["edits"].every((item) => item !== null && typeof item === "object")) {
    const edits = parsed["edits"] as Array<Record<string, unknown>>;
    const stats = toolDiffStats(part);
    return <div className="chat-diff-card">
      {filePath !== undefined && <div className="chat-diff-card-head"><ToolFile path={filePath} />{stats !== null && <DiffStatBadge stats={stats} />}</div>}
      {edits.map((item, index) =>
        <EditDiff key={index} before={typeof item["old_string"] === "string" ? item["old_string"] : ""} after={typeof item["new_string"] === "string" ? item["new_string"] : ""} />)}
    </div>;
  }
  const sendUserFile = sendUserFileCall(parsed);
  if (sendUserFile !== null) return <div className="chat-tool-io">
    {sendUserFile.caption.length > 0 && <p className="chat-tool-io-meta">{sendUserFile.caption}</p>}
    {sendUserFile.files.map((file, index) => <ToolFile key={`${index}:${file}`} path={file} />)}
  </div>;
  const editScript = str("input");
  if (editScript !== undefined) return <pre className="chat-tool-io chat-diff">{editScript.split("\n").map((line, index) => <span key={index} className={ompEditLineClass(line)}>{line}{"\n"}</span>)}</pre>;
  const content = str("content") ?? (filePath !== undefined ? str("Content") : undefined);
  if (content !== undefined) return <div className="chat-tool-io">{filePath !== undefined && <ToolFile path={filePath} />}<pre>{content}</pre></div>;
  if (filePath !== undefined) {
    const startLine = typeof parsed["StartLine"] === "number" ? parsed["StartLine"] : undefined;
    const endLine = typeof parsed["EndLine"] === "number" ? parsed["EndLine"] : undefined;
    const lineSuffix = startLine !== undefined ? (endLine !== undefined ? `:${startLine}-${endLine}` : `:${startLine}`) : undefined;
    const suffix = str("pattern") !== undefined ? ` — /${str("pattern")}/` : lineSuffix;
    return <div className="chat-tool-io"><ToolFile path={filePath} suffix={suffix} /></div>;
  }
  for (const [key, toRows] of [["list", phaseRows], ["todos", todoRows], ["plan", planRows], ["tasks", taskRows]] as const) {
    const value = parsed[key];
    if (Array.isArray(value)) {
      const rows = toRows(value);
      if (rows.length > 0) return <ChecklistView rows={rows} />;
    }
  }
  return <pre className="chat-tool-io">{part.input}</pre>;
}

function RawToolInput({ part }: { part: ToolPartType }) {
  const t = useT();
  return <section className="chat-tool-output"><h4>{t("Input")}</h4>
    <pre className="chat-tool-io">{part.arguments_omitted ? t("Arguments omitted (too large)") : indentedJson(part.input)}</pre>
  </section>;
}

function indentedJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

function useWholeOutput(ref: string | undefined): { text: string | null; state: "idle" | "loading" | "failed"; load: () => void } {
  const paneId = useContext(ChatPaneContext);
  const machineId = useMachineId();
  const history = useContext(ChatHistoryContext);
  const url = ref === undefined || paneId === null ? null : machinePath(machineId, `pane/conversation/tool-output?${new URLSearchParams({ pane_id: paneId, ref }).toString()}`);
  const memory = useContext(ChatRowMemoryContext);
  const saved = ref === undefined ? undefined : memory?.outputs.get(ref);
  const result = useScopedOutput(saved === undefined ? url : null, history);
  useLayoutEffect(() => {
    if (ref !== undefined && result.text !== null && memory && memory.outputs.get(ref) !== result.text) {
      memory.outputs.set(ref, result.text);
    }
  }, [ref, memory, result.text]);
  return saved === undefined ? result : { text: saved, state: "idle", load: result.load };
}

function ImageThumb({ image, number, onOpen }: { image: GalleryImage; number?: number; onOpen: () => void }) {
  const t = useT();
  // the focus is placed on the thumbnail before the viewer opens, so the viewer's focus trap
  // records it as the opener and gives the focus back here on close (Safari does not focus a
  // clicked button on its own)
  return <button type="button" className="chat-user-image" title={t("Open image")} onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onOpen(); }}>
    <ReservedImage src={image.src} alt={image.name} slot />
    {number !== undefined && <span className="chat-user-image-number">{t("[Image #{n}]", { n: number })}</span>}
  </button>;
}

/** `numbered`: each thumbnail carries the number its chip in the message's words shows (useUserImages). */
export function ImageGallery({ images, className, numbered = false }: { images: GalleryImage[]; className: string; numbered?: boolean }) {
  const openViewer = useContext(ImageViewerContext);
  const count = images.length === 1 ? "1" : images.length === 2 ? "2" : images.length === 3 ? "3" : images.length > 3 ? "many" : undefined;
  return <div className={className} data-count={count}>
    {images.map((image, index) => <ImageThumb key={image.src} image={image} number={numbered ? index + 1 : undefined} onOpen={() => openViewer(images, index)} />)}
  </div>;
}

/**
 * A user message's images, attachments first, and the chips its words draw for the ones they name, each
 * opening its image as its thumbnail does: the sent turn and the waiting row before it read them alike.
 */
export function useUserImages(paneId: string, parts: readonly ConversationPart[], text: string): { images: GalleryImage[]; inline: InlineImages | null; words: boolean } {
  const t = useT();
  const machineId = useMachineId();
  const openViewer = useContext(ImageViewerContext);
  // an upload's own copy that is let go is revoked: the turn draws the server's copy from then on
  const uploads = useSyncExternalStore(uploadedImagesChanged, uploadedImagesRevision, uploadedImagesRevision);
  return useMemo(() => {
    const { images, mentions, words } = userMessageImages(machineId, paneId, parts, text, t);
    // only an upload, which the box showed as its label, becomes a chip: a path the user typed stays as typed
    const chips = mentions.filter((mention) => labelsUpload(machineId, mention.path));
    const tokens = imageMentionTokens(text, chips);
    return { images, words: words || chips.length < mentions.length, inline: tokens === null ? null : { ...tokens, text, open: (mention) => openViewer(images, mention.n - 1) } };
  }, [machineId, paneId, parts, text, t, openViewer, uploads]);
}

/** Images a tool returned (pi reads a picture into the result), shown whole in the opened row. */
function ToolImages({ paneId, part }: { paneId: string; part: ToolPartType }) {
  const t = useT();
  const machineId = useMachineId();
  const images = workImages([part]);
  if (images.length === 0) return null;
  return <ImageGallery images={images.map((image) => toolGalleryImage(machineId, paneId, image, t))} className="chat-tool-images" />;
}

function LinePreview({ image, tool, place, anchor }: { image: GalleryImage; tool: string; place: string; anchor: HTMLElement }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const own = box.current;
    if (own === null) return;
    const place = () => {
      const target = anchor.getBoundingClientRect();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      setAt(!anchor.isConnected || target.bottom < 0 || target.top > viewport.height ? null : previewPlace(target, own.getBoundingClientRect(), viewport));
    };
    place();
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [anchor]);
  return createPortal(<div ref={box} className="work-image-preview" aria-hidden="true" style={at === null ? { visibility: "hidden" } : { left: at.left, top: at.top }}>
    <ReservedImage src={image.src} alt="" slot />
    <div className="work-image-preview-bar"><span className="work-image-preview-tool">{tool}</span><span>{place}</span></div>
  </div>, document.body);
}

function LineThumb({ image, onOpen, onHover, onFocused, onFailed }: {
  image: GalleryImage; onOpen: (target: HTMLElement) => void; onHover?: (anchor: HTMLElement | null) => void; onFocused?: (target: HTMLElement) => void; onFailed: () => void;
}) {
  const src = useResourceUrl(image.src);
  // the strip holds a screenshot's shape for a picture that has not arrived (.work-image.is-loading);
  // one the browser already holds is complete before `onLoad` can fire
  const [arrived, setArrived] = useState<string | null>(null);
  return <button type="button" className={`work-image${src !== null && arrived === src ? "" : " is-loading"}`} aria-label={image.name}
    onClick={(event) => onOpen(event.currentTarget)}
    onPointerEnter={onHover ? (event) => { if (event.pointerType !== "touch") onHover(event.currentTarget); } : undefined}
    onPointerLeave={onHover ? () => onHover(null) : undefined}
    onFocus={onFocused ? (event) => { if (event.currentTarget.matches(":focus-visible")) onFocused(event.currentTarget); } : undefined}
    onBlur={onHover ? () => onHover(null) : undefined}>
    <img ref={(node) => { if (node !== null && src !== null && arrived !== src && node.complete && node.naturalWidth > 0) setArrived(src); }}
      src={src ?? undefined} alt="" loading="lazy" onLoad={() => setArrived(src)} onError={onFailed} />
  </button>;
}

function LineImages({ paneId, images, strip = false }: { paneId: string; images: readonly WorkImage[]; strip?: boolean }) {
  const t = useT();
  const machineId = useMachineId();
  const openViewer = useContext(ImageViewerContext);
  const touch = useMediaQuery("(pointer: coarse)");
  const [preview, setPreview] = useState<{ src: string; anchor: HTMLElement } | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const entries = useMemo(() => images.map((image) => ({ image: toolGalleryImage(machineId, paneId, image, t), tool: toolDisplayName(image.part.name) })), [images, machineId, paneId, t]);
  const usable = entries.filter((entry) => !failed.has(entry.image.src));
  if (usable.length === 0) return null;
  const gallery = usable.map((entry) => entry.image);
  const room = touch ? LINE_IMAGES_SHOWN_TOUCH : LINE_IMAGES_SHOWN;
  // a strip's `+1` tile would take the very cell of the one picture it stands for
  const { hidden, shown } = lineImages(usable, strip && usable.length === room + 1 ? usable.length : room);
  const open = (index: number, target: HTMLElement) => { setPreview(null); target.focus({ preventScroll: true }); openViewer(gallery, index); };
  // a thumbnail takes back only its own preview: leaving one must not close the next one's
  const hide = (src: string) => setPreview((current) => current?.src === src ? null : current);
  const at = !strip && preview !== null ? usable.findIndex((entry) => entry.image.src === preview.src) : -1;
  const previewed = at >= hidden ? usable[at] : undefined;
  const more = hidden > 0 ? <button type="button" className="work-image is-more" aria-label={t("All {count} pictures", { count: usable.length })} onClick={(event) => open(0, event.currentTarget)}>+{hidden}</button> : null;
  const totalShown = shown.length + (hidden > 0 ? 1 : 0);
  const count = totalShown === 1 ? "1" : totalShown === 2 ? "2" : totalShown === 3 ? "3" : totalShown > 3 ? "many" : undefined;
  return <div className={strip ? "work-images is-strip" : "work-images"} data-count={strip ? count : undefined} role="group" aria-label={t("Pictures from this work")}>
    {!strip && more}
    {shown.map(({ image }, offset) => <LineThumb key={image.src} image={image}
      onOpen={(target) => open(hidden + offset, target)}
      onHover={strip ? undefined : (anchor) => anchor === null ? hide(image.src) : setPreview({ src: image.src, anchor })}
      onFocused={strip ? undefined : (target) => setPreview({ src: image.src, anchor: target })}
      onFailed={() => { hide(image.src); setFailed((current) => new Set(current).add(image.src)); }} />)}
    {strip && more}
    {!strip && preview !== null && previewed !== undefined && <LinePreview image={previewed.image} tool={previewed.tool} anchor={preview.anchor}
      place={t("{n} of {count}", { n: at + 1, count: usable.length })} />}
  </div>;
}

function ToolOutputText({ stateKey, output, whole }: { stateKey: string; output: string; whole: boolean }) {
  const t = useT();
  const openFile = useContext(OpenFileContext);
  const fold = useMemo(() => foldToolOutput(output), [output]);
  const [chosen, setExpanded] = useChatRowToggle(stateKey, false);
  const expanded = chosen === true;
  const folded = fold !== null && !expanded;
  const tail = useFindableTail<HTMLSpanElement>(folded, setExpanded);
  const box = useRef<HTMLPreElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const folding = useRef(false);
  // an unfold from the keyboard (a click with no pointer press: detail 0); a pointer's leaves the focus where it was
  const revealing = useRef(false);
  useLayoutEffect(() => {
    const node = box.current;
    const view = node?.closest(".chat-view");
    if (folding.current) {
      folding.current = false;
      showFoldedBlock(node);
    }
    if (revealing.current) {
      revealing.current = false;
      const button = more.current;
      if (node && view && button && button.getBoundingClientRect().top >= view.getBoundingClientRect().bottom) node.focus({ preventScroll: false });
    }
  }, [expanded]);
  return <>
    {/* the head of a folded output links its paths as the whole text finds them: a path the fold cuts stays text */}
    <pre ref={box} tabIndex={-1} className={`chat-tool-io chat-tool-result${whole ? " is-whole" : ""}`}>{linkFilePaths(output, openFile, folded ? fold.head.length : output.length)}{folded && tail.findable && <span ref={tail.ref} className="chat-tool-result-tail">{output.slice(fold.head.length)}</span>}</pre>
    {fold !== null && <button ref={more} type="button" className="markdown-code-more chat-tool-result-more" aria-expanded={expanded}
      onClick={(event) => { folding.current = expanded; revealing.current = !expanded && event.detail === 0; setExpanded(!expanded); }}>
      {expanded ? t("Show less") : fold.lines !== null ? t("Show all {n} lines", { n: fold.lines }) : t("Show all {size} characters", { size: formatTokens(output.length) })}
    </button>}
  </>;
}

function OutputCopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return <button type="button" className={`icon-button chat-cmd-copy${copied ? " is-copied" : ""}`} aria-label={t(copied ? "Copied" : "Copy output")} title={t(copied ? "Copied" : "Copy output")} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </button>;
}

function WorkRow({ paneId, part, stateKey, state }: { paneId: string; part: ToolPartType; stateKey: string; state?: TodoAttempt["state"] }) {
  const t = useT();
  const [chosen, setOpen] = useChatRowToggle(stateKey, false);
  const open = chosen === true;
  const focus = useRowFocus<HTMLButtonElement>(stateKey);
  const attempt = state !== undefined;
  const whole = useWholeOutput(part.output_ref);
  const summary = part.arguments_omitted ? t("Arguments omitted (too large)") : todoCallSummary(part) ?? part.summary;
  const { verb, narration } = useMemo(() => workRowLabel({ name: part.name, input: part.input }, summary), [part.name, part.input, summary]);
  const name = toolDisplayName(part.name);
  const renamed = narration || verb !== null || name !== part.name;
  const legacy = useMemo(() => legacyEditText(part.edits), [part.edits]);
  const raw = whole.text ?? part.output;
  const clippedEdit = legacy && raw.endsWith("\n… trimmed") && legacy.startsWith(raw.slice(0, -"\n… trimmed".length));
  const output = raw === legacy || clippedEdit || (!attempt && isTodoTool(part.name) && parseTodoAnswer(part.output) !== null) ? ""
    : legacy && raw.startsWith(`${legacy}\n`) ? raw.slice(legacy.length + 1) : raw;
  const canLoad = part.output_ref !== undefined && whole.text === null && (!clippedEdit || (part.output_size ?? 0) > legacy.length + 1);
  const stateWord = state === undefined || part.error ? null
    : state === "ok" ? t("succeeded") : state === "pending" ? t("pending") : state === "error" ? t("failed") : t("outcome not recorded");
  const images = useMemo(() => linePictures([part]), [part]);
  const iconKind = useMemo(() => toolIconKind(part.name, part.input), [part.name, part.input]);
  const ToolIcon = TOOL_ICONS[iconKind];
  const diffStats = useMemo(() => toolDiffStats(part), [part.name, part.input, part.edits]);
  const running = !attempt && part.state === "pending" && !part.error;
  const isPathSummary = !narration && (iconKind === "read" || iconKind === "edit" || iconKind === "write") && !summary.includes(" ");
  const hasOutput = output.length > 0 || (clippedEdit && canLoad);
  const unifiedCmd = !attempt && iconKind === "run";
  return <div className={`work-row${part.error ? " is-error" : ""}${running ? " is-running" : ""}`}>
    <div className="work-row-line">
      <button type="button" className="work-row-head" aria-expanded={open} title={renamed ? (summary.length > 0 ? `${part.name} · ${summary}` : part.name) : undefined} onClick={() => setOpen(!open)} {...focus}>
        <span className={`work-row-icon is-${iconKind}`} aria-hidden="true">{running ? <LoaderCircle className="work-row-spinner" /> : <ToolIcon />}</span>
        {!narration && (verb !== null ? <span className="work-row-name is-verb">{t(verb)}</span> : <span className="work-row-name">{name}</span>)}
        {/* the spaces are for a screen reader: the row is read as words, not "Ranbun test" */}
        {!narration && part.error && verb === null && <>{" "}<span className="work-row-failed">{t("failed")}</span></>}
        {summary.length > 0 && summary !== part.name && <>{" "}<span className="work-row-summary">{isPathSummary ? <SplitPathText text={summary} /> : summary}</span></>}
        {diffStats !== null && <DiffStatBadge stats={diffStats} />}
        {/* after a verb, or the agent's own sentence, the word follows it: "Ran pnpm test failed", not "Ran failed pnpm test" */}
        {part.error && (narration || verb !== null) && <>{" "}<span className="work-row-failed">{t("failed")}</span></>}
        {stateWord !== null && <>{" "}<span className={state === "error" ? "work-row-failed" : `work-row-state is-${state}`}>{stateWord}</span></>}
        <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
      </button>
      {/* opened, the row shows its pictures larger in its detail */}
      {!open && <LineImages paneId={paneId} images={images} />}
    </div>
    {open && <div className={`work-row-detail${unifiedCmd ? " is-cmd-shell" : ""}`}>{(verb !== null || name !== part.name) && <p className="work-row-tool">{part.name}</p>}{unifiedCmd ? <div className={`chat-cmd-shell${part.error ? " is-error" : ""}`}><ToolInputView part={part} /><ToolImages paneId={paneId} part={part} />{hasOutput && <section className="chat-tool-output is-integrated"><div className="chat-tool-output-head"><h4>{t(part.error ? "Error" : "Output")}</h4>{output.length > 0 && <OutputCopyButton text={output} />}</div>{output.length > 0 && <ToolOutputText key={whole.text !== null ? `whole:${part.output_ref ?? ""}` : "preview"} stateKey={`${stateKey}:${whole.text !== null ? `whole:${part.output_ref ?? ""}` : "output"}`} output={output} whole={whole.text !== null} />}{canLoad && <button type="button" className="btn btn-ghost chat-tool-more" disabled={whole.state === "loading"} onClick={whole.load}>{t(whole.state === "loading" ? "Loading the whole output…" : whole.state === "failed" ? "Couldn't load the whole output — retry" : "Show the whole output ({size} characters)", { size: formatTokens(part.output_size ?? 0) })}</button>}</section>}</div> : <>{attempt ? <RawToolInput part={part} /> : <ToolInputView part={part} />}<ToolImages paneId={paneId} part={part} />{hasOutput && <section className="chat-tool-output"><div className="chat-tool-output-head"><h4>{t(part.error ? "Error" : "Output")}</h4>{output.length > 0 && <OutputCopyButton text={output} />}</div>{/* each whole output folds on its own, whatever the preview or an earlier one was: another element, another key */}
      {output.length > 0 && <ToolOutputText key={whole.text !== null ? `whole:${part.output_ref ?? ""}` : "preview"} stateKey={`${stateKey}:${whole.text !== null ? `whole:${part.output_ref ?? ""}` : "output"}`} output={output} whole={whole.text !== null} />}
      {canLoad && <button type="button" className="btn btn-ghost chat-tool-more" disabled={whole.state === "loading"} onClick={whole.load}>
        {t(whole.state === "loading" ? "Loading the whole output…" : whole.state === "failed" ? "Couldn't load the whole output — retry" : "Show the whole output ({size} characters)", { size: formatTokens(part.output_size ?? 0) })}
      </button>}</section>}</>}</div>}
  </div>;
}

function TodoGroupRow({ paneId, group, stateKeyOf }: { paneId: string; group: TodoGroup; stateKeyOf: (part: ToolPartType) => string }) {
  const t = useT();
  const memory = useContext(ChatRowMemoryContext);
  const groupKey = `todo-group:${group.id}`;
  const [chosen, setOpen] = useChatRowToggle(groupKey, group.attempts.some((attempt) => memory?.toggles.get(stateKeyOf(attempt.part)) === true));
  const focus = useRowFocus<HTMLButtonElement>(groupKey, group.attempts.map((attempt) => stateKeyOf(attempt.part)));
  useLayoutEffect(() => { if (chosen === true && memory !== null && !memory.toggles.has(groupKey)) memory.toggles.set(groupKey, true); }, [chosen, memory, groupKey]);
  const open = chosen === true;
  const { current } = group;
  const items = current?.items ?? null;
  const done = items?.filter((item) => item.status === "completed").length ?? 0;
  const status = current === null ? t("no update completed")
    : items === null ? t("latest list unreadable")
      : current.state === "ok" ? t("{done}/{total} done", { done, total: items.length })
        : t("{done}/{total} done, outcome not recorded", { done, total: items.length });
  const caption = current === null ? t("No update has completed, so there is no current list.")
    : items === null ? t(current.state === "ok" ? "The latest successful update's list can't be read. An earlier list is not shown in its place." : "The latest update's list can't be read. An earlier list is not shown in its place.")
      : current.state === "ok" ? t("Current list") : t("Latest list. The transcript does not record whether this update succeeded.");
  return <div className="work-row work-todo-group" data-todo-group={group.id}>
    <button type="button" className="work-row-head" aria-expanded={open} onClick={() => setOpen(!open)} {...focus}>
      <span className="work-row-icon is-todo" aria-hidden="true"><ListChecks /></span>
      <span className="work-row-name is-verb">{t("Plan")}</span>
      {" "}<span className="work-row-summary">{t("{n} updates", { n: group.attempts.length })} · {status}</span>
      {/* the counts beside it are never the part a narrow row cuts */}
      {group.pending > 0 && <>{" "}<span className="work-row-state is-pending">{t("{n} pending", { n: group.pending })}</span></>}
      {group.failed > 0 && <>{" "}<span className="work-row-failed">{t("{n} failed", { n: group.failed })}</span></>}
      <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
    </button>
    {open && <div className="work-row-detail work-todo-detail">
      <p className="work-todo-caption">{caption}</p>
      {items !== null && (items.length > 0 ? <TodoList items={items} /> : <p className="work-todo-caption">{t("The list is empty.")}</p>)}
      <section className="work-todo-attempts" aria-label={t("Every update, in order")}>
        <h4>{t("Every update, in order")}</h4>
        {group.attempts.map((attempt) => <WorkRow key={stateKeyOf(attempt.part)} stateKey={stateKeyOf(attempt.part)} paneId={paneId} part={attempt.part} state={attempt.state} />)}
      </section>
    </div>}
  </div>;
}

function ThinkingRow({ text, stateKey, defaultOpen }: { text: string; stateKey: string; defaultOpen: boolean }) {
  const t = useT();
  const [chosen, setOpen] = useChatRowToggle(stateKey, null);
  const open = chosen ?? defaultOpen;
  return <div className="work-row work-row-thinking"><button type="button" className="work-row-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="work-row-icon is-thinking" aria-hidden="true"><Brain /></span>
      <span className="work-row-name">{t("thinking")}</span>
      <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
    </button>
    {open && <div className="work-row-detail work-thinking-text">{text}</div>}
  </div>;
}

export function PendingWorkHead({ title, className = "", reserved = false, startedAt = null }: { title: string; className?: string; reserved?: boolean; startedAt?: string | null }) {
  const visibleRef = useVisibleAnimation(!reserved);
  return <div ref={visibleRef} className={`work-block is-live is-pending ${className}`} role="status" aria-hidden={reserved || undefined}>
    <div className="work-block-head"><span className="work-row-caret" aria-hidden="true" /><span className="work-block-title"><WorkingMark prefix="work-block" /><span className="work-block-title-text">{title}</span></span>
      {!reserved && <ElapsedBadge startTs={startedAt} />}
    </div>
  </div>;
}

interface TurnWork {
  at: ReadonlyMap<ConversationPart, number>;
  groups: ReadonlyMap<ToolPartType, TodoGroup>;
  grouped: ReadonlySet<ConversationPart>;
}

export function turnWork(parts: ConversationPart[], rowKey: string): TurnWork {
  const groups = todoGroups(parts, rowKey);
  return {
    at: new Map(parts.map((part, index) => [part, index])),
    groups,
    grouped: new Set([...groups.values()].flatMap((group) => group.attempts.slice(1).map((attempt) => attempt.part))),
  };
}

const liveElapsedLabel = (ms: number): string => ms < 1000 ? "" : `· ${formatWorkElapsed(Math.round(ms / 1000))}`;

export function ElapsedBadge({ startTs }: { startTs: string | null }) {
  const [mountedAt] = useState(Date.now);
  const parsed = startTs === null ? NaN : Date.parse(startTs);
  const ref = useLiveElapsedRef(Number.isFinite(parsed) ? parsed : mountedAt, liveElapsedLabel);
  // A per-second mutation must not change the live announcement or the disclosure button's name.
  return <span ref={ref} className="work-block-elapsed" aria-hidden="true" />;
}

export function WorkBlockView({ paneId, parts, work, memoryKey, duration, startedAt = null, live, waiting, defaultOpen, showThinking, expandThinking, pendingHead }: { paneId: string; parts: ConversationPart[]; work: TurnWork; memoryKey: string; duration: string | null; startedAt?: string | null; live: boolean; waiting: boolean; defaultOpen: boolean; showThinking: boolean; expandThinking: boolean; pendingHead: boolean }) {
  const t = useT();
  const visibleRef = useVisibleAnimation();
  const [chosenOpen, setOpen] = useChatRowToggle(memoryKey, null);
  const open = chosenOpen ?? defaultOpen;
  // reading or working inside the block is a choice to keep it: the fold at the end of the turn
  // must not take the rows from under the reader's focus or close the row they opened
  const keepOpen = () => { if (chosenOpen === null) setOpen(true); };
  const { at, groups, grouped } = work;
  const toolKey = (part: ConversationPart) => `tool:${at.get(part)}`;
  const images = useMemo(() => linePictures(parts), [parts]);
  const activeStep = useMemo(() => (live && !waiting && !open ? activeWorkStep(parts) : null), [live, waiting, open, parts]);
  const activeStepText = useMemo(() => {
    if (activeStep === null) return "";
    const stepSummary = activeStep.arguments_omitted ? "" : todoCallSummary(activeStep) ?? activeStep.summary;
    const { verb, narration } = workRowLabel({ name: activeStep.name, input: activeStep.input }, stepSummary);
    const label = narration ? stepSummary : verb !== null ? `${t(verb)} ${stepSummary}` : stepSummary && stepSummary !== activeStep.name ? `${toolDisplayName(activeStep.name)} ${stepSummary}` : toolDisplayName(activeStep.name);
    return label.trim();
  }, [activeStep, t]);
  const activeStepKind = activeStep === null ? null : toolIconKind(activeStep.name, activeStep.input);
  const ActiveStepIcon = activeStepKind === null ? null : TOOL_ICONS[activeStepKind];
  const activeStepRunning = activeStep !== null && activeStep.state === "pending" && !activeStep.error;
  const visible = visibleWorkParts(parts, showThinking);
  if (visible.length === 0) return live && !waiting && pendingHead ? <PendingWorkHead title={t("Working…")} startedAt={startedAt} /> : null;
  const summary = workSummary(parts);
  const failed = workFailed(parts);
  const title = waiting ? t("Needs you") : live ? t("Working…") : duration !== null ? t("Worked for {duration}", { duration }) : t("Worked");
  return <section ref={visibleRef} className={`work-block${live ? " is-live" : ""}${waiting ? " is-waiting" : ""}${open ? "" : " is-folded"}`}>
    <div className="work-block-line">
      <button type="button" className="work-block-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="work-block-title">{live && !waiting && <WorkingMark prefix="work-block" />}<span className="work-block-title-text">{title}</span></span>
        {activeStepText.length > 0 && activeStepKind !== null && ActiveStepIcon !== null && <span className="work-block-active-step">
          <span className="work-block-sep" aria-hidden="true">·</span>
          <span className={`work-block-active-icon is-${activeStepKind}`} aria-hidden="true">{activeStepRunning ? <LoaderCircle className="work-row-spinner" /> : <ActiveStepIcon />}</span>
          <span className="work-block-active-text">{activeStepText}</span>
        </span>}
        {live && !waiting && <ElapsedBadge startTs={startedAt} />}
        {summary.length > 0 && <span className="work-block-summary">· {summary}</span>}
        {/* its own span: the counts before it are cut on a narrow screen, a failure never is */}
        {failed > 0 && <span className="work-block-failed">· {t("{n} failed", { n: failed })}</span>}
      </button>
    </div>
    {/* folded, the block promotes its tools' pictures (linePictures) into an inline media strip below the header; opened, each row carries its own */}
    {!open && <LineImages paneId={paneId} images={images} strip />}
    {/* the rows open and fold at the block's measured height; folded and settled, they are not drawn */}
    <AnimatedHeight open={open} animateContent={false}>
      <div className="work-block-rows" onFocus={keepOpen} onPointerDown={keepOpen}>{visible.map((part) =>
        part.kind === "thinking" ? <ThinkingRow key={`thinking:${at.get(part)}`} stateKey={`thinking:${at.get(part)}`} text={part.text} defaultOpen={expandThinking} />
          : part.kind === "text" ? <div key={`text:${at.get(part)}`} className="work-narration"><Markdown>{part.text}</Markdown></div>
            : part.kind === "tool" ? groups.has(part) ? <TodoGroupRow key={groups.get(part)!.id} paneId={paneId} group={groups.get(part)!} stateKeyOf={toolKey} />
              : grouped.has(part) ? null : <WorkRow key={toolKey(part)} stateKey={toolKey(part)} paneId={paneId} part={part} /> : null)}
      </div>
    </AnimatedHeight>
  </section>;
}
