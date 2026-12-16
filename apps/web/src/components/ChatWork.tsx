import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { Brain, Check, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleSlash, Copy, FilePenLine, FilePlus2, FileText, GitBranch, Globe, ListChecks, LoaderCircle, Search, SquareTerminal, Wrench, type LucideProps } from "lucide-react";

import { legacyEditText } from "../../../../packages/protocol/edit-output.ts";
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
import { askedQuestions } from "../../../../packages/protocol/askQuestions.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { foldToolOutput } from "../../../../packages/protocol/markdown.ts";
import { showFoldedBlock, useFindableTail } from "../lib/textFold.ts";
import { toolPathLabel } from "../lib/workspacePath.ts";
import { linkFilePaths } from "./FilePathLink.tsx";
import { patchText } from "../../../../packages/protocol/patch.ts";
import { workRowLabel } from "../lib/workRowLabel.ts";
import { toolDisplayName } from "../lib/toolVerbs.ts";
import { machinePath } from "../../../../packages/protocol/machines.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { lineDiff } from "../lib/diff.ts";
import { formatTokens } from "../lib/compose.ts";
import { taskCallItems } from "../lib/omoTasks.ts";
import { sendUserFileCall } from "../lib/sendUserFile.ts";
import { LINE_IMAGES_SHOWN, LINE_IMAGES_SHOWN_TOUCH, lineImages, linePictures, previewPlace, workImages, type WorkImage } from "../lib/workImages.ts";
import type { ConversationPart } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useLiveElapsedRef } from "../lib/liveClock.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { useResourceUrl } from "../lib/useResourceUrl.ts";
import { WorkingMark } from "./WorkingSpark.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses, UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import {
  CHAT_CMD_COPY_CLS,
  CHAT_CMD_LINE_CLS,
  CHAT_CMD_PROMPT_CLS,
  CHAT_CODE_MORE_CLS,
  CHAT_TOOL_IO_CLS,
  chatToolIoCls,
  WORK_BLOCK_CARET_CLS,
  WORK_BLOCK_HEAD_CLS,
  WORK_PENDING_HEAD_CLS,
  WORK_ROW_CARET_CLS,
  WORK_ROW_DIFFSTAT_CLS,
  WORK_ROW_HEAD_CLS,
} from "./chatClasses.ts";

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
  return <ul className="chat-checklist m-0 px-[var(--space-3)] py-[var(--space-2)] list-none text-xs">{rows.map((row, index) => (
    <li key={index} className={row.heading ? "chat-checklist-phase mt-[var(--space-2)] text-text-dim font-semibold" : row.done ? "is-done text-text-dim line-through" : row.active ? "is-active" : undefined}>
      {!row.heading && <span className={`chat-checklist-box inline-block w-[var(--space-4)] ${row.active ? "text-status-working" : "text-text-dim"}`} aria-hidden="true">{row.done ? "✓" : "•"}</span>}{row.label}
    </li>
  ))}</ul>;
}

const TODO_ICONS: Record<TodoStatus, ComponentType<LucideProps>> = {
  completed: CircleCheck, in_progress: CircleDot, pending: Circle, blocked: CircleAlert, dropped: CircleSlash,
};
const TODO_LABELS: Record<TodoStatus, string> = {
  completed: "done", in_progress: "in progress", pending: "to do", blocked: "blocked", dropped: "dropped",
};
const TODO_ITEM_TONES: Record<TodoStatus, string> = {
  completed: "text-text-dim", in_progress: "text-text-strong font-medium", pending: "", blocked: "", dropped: "text-text-dim line-through",
};
const TODO_ICON_TONES: Record<TodoStatus, string> = {
  completed: "text-status-done", in_progress: "text-status-working", pending: "text-text-dim", blocked: "text-status-blocked", dropped: "text-text-dim",
};

function TodoList({ items, compact = false }: { items: TodoItem[]; compact?: boolean }) {
  const groups: { phase: string | null; items: TodoItem[] }[] = [];
  for (const item of items) {
    const group = groups[groups.length - 1];
    if (group && group.phase === item.phase) group.items.push(item); else groups.push({ phase: item.phase, items: [item] });
  }
  return <div className={`todo-list ${compact ? "p-0" : "px-[var(--space-3)] py-[var(--space-1)]"}`}>{groups.map((group, index) => (
    <div key={index} className="todo-group">
      {group.phase !== null && <p className="todo-phase mt-[var(--space-2)] mb-[var(--space-1)] text-text-dim text-meta font-semibold tracking-[var(--tracking-caps)] uppercase">{group.phase}</p>}
      <ul className="m-0 p-0 list-none">{group.items.map((item, row) => {
        const Icon = TODO_ICONS[item.status];
        return <li key={row} className={`todo-item is-${item.status} flex items-start gap-[var(--space-2)] py-[var(--space-1)] text-[length:var(--chat-fs-sm)] leading-[var(--lh-base)] ${TODO_ITEM_TONES[item.status]}`}>
          <Icon className={`todo-icon flex-none w-[calc(var(--icon-size)*0.9)] h-[calc(var(--icon-size)*0.9)] mt-[0.15em] ${TODO_ICON_TONES[item.status]}`} aria-hidden="true" />
          <span className="todo-label min-w-0 wrap-anywhere">{item.label}<span className="sr-only"> ({TODO_LABELS[item.status]})</span>{item.note && <span className="todo-note block text-text-dim text-[length:var(--chat-fs-xs)]">{item.note}</span>}</span>
        </li>;
      })}</ul>
    </div>
  ))}</div>;
}

const DIFF_ADD_CLS = "chat-diff-add bg-[color-mix(in_srgb,var(--status-done)_13%,transparent)] shadow-[inset_2px_0_0_var(--status-done)] text-status-done";
const DIFF_DEL_CLS = "chat-diff-del bg-[color-mix(in_srgb,var(--status-blocked)_13%,transparent)] shadow-[inset_2px_0_0_var(--status-blocked)] text-status-blocked";
const DIFF_HEAD_CLS = "chat-diff-head py-[2px] bg-[color-mix(in_srgb,var(--bg-elevated)_65%,transparent)] text-text-dim font-semibold";
const DIFF_LINE_CLS = "chat-diff-line block px-[var(--space-3)] min-w-max";
const DIFF_PRE_CLS = "chat-diff block m-0 py-[var(--space-1)] font-mono text-xs leading-[var(--lh-code)] whitespace-pre overflow-x-auto max-h-[calc(var(--row-h)*6)] overflow-y-auto";
const EDIT_SCRIPT_PRE_CLS = `chat-tool-io ${DIFF_PRE_CLS} w-full px-0 border-[length:var(--hairline)] border-solid border-border-hairline rounded-md bg-surface-frame-panel shadow-highlight text-text`;
const DIFF_CARD_CLS = cn("chat-diff-card w-full", frameClasses(undefined, { radius: "lg" }));
const DIFF_CARD_HEAD_CLS = "chat-diff-card-head flex items-center justify-between gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-1)]";

function ompEditLineClass(line: string): string | undefined {
  if (line.startsWith("+-") || line.startsWith("-") || /^(CUT|REM)\b/.test(line)) return DIFF_DEL_CLS;
  if (line.startsWith("+")) return DIFF_ADD_CLS;
  if (/^(PUT|MV)/.test(line) || line.startsWith("[")) return DIFF_HEAD_CLS;
  return undefined;
}

function SplitPathText({ text }: { text: string }) {
  const { dir, base } = splitDisplayPath(text);
  if (!dir) return <>{base}</>;
  return <><span className="path-dir text-text-dim font-normal">{dir}</span><span className="path-base text-text-strong font-medium">{base}</span></>;
}

function ToolFile({ path, suffix }: { path: string; suffix?: string | undefined }) {
  const t = useT();
  const open = useContext(OpenFileContext);
  const shown = toolPathLabel(path, useContext(ToolPathRootContext));
  if (open === null) return <p className="chat-tool-file m-0 text-text-strong font-mono text-xs min-w-0 overflow-hidden text-ellipsis" title={path}><span data-raw-path={path}>{shown}</span>{suffix}</p>;
  return <p className="chat-tool-file m-0 text-text-strong font-mono text-xs min-w-0 overflow-hidden text-ellipsis"><button type="button" className="chat-tool-file-link p-0 border-0 bg-transparent text-inherit text-left underline decoration-dotted underline-offset-[0.2em] wrap-anywhere cursor-pointer select-text [-webkit-touch-callout:default] hover:text-accent hover:decoration-solid [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation" title={t("Open {path}", { path })} data-raw-path={path} onClick={() => open(path)}>{shown}</button>{suffix}</p>;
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

const TOOL_ICON_TONES: Partial<Record<ToolIconKind, string>> = {
  edit: "text-accent",
  write: "text-status-done",
  run: "text-status-working",
  todo: "text-[var(--syntax-meta)]",
  task: "text-[var(--syntax-meta)]",
};

const ACTIVE_ICON_TONES: Partial<Record<ToolIconKind, string>> = {
  edit: "text-accent",
  write: "text-status-done",
  run: "text-status-working",
};

function DiffStatBadge({ stats }: { stats: DiffStats }) {
  return <span className={WORK_ROW_DIFFSTAT_CLS} aria-hidden="true">
    {stats.added > 0 && <span className="diffstat-add text-status-done">+{formatCompactCount(stats.added)}</span>}
    {stats.removed > 0 && <span className="diffstat-del text-status-blocked">-{formatCompactCount(stats.removed)}</span>}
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
  return <button type="button" className={`${CHAT_CMD_COPY_CLS}${copied ? " is-copied" : ""}`} aria-label={t(copied ? "Copied" : "Copy command")} title={t(copied ? "Copied" : "Copy command")} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </button>;
}

function EditDiff({ before, after, path }: { before: string; after: string; path?: string }) {
  const { changes, stats } = useMemo(() => lineDiff(before, after), [before, after]);
  const body = <pre className={DIFF_PRE_CLS}>{changes.map(({ kind, lines }, index) => {
    const prefix = kind === "add" ? "+ " : kind === "del" ? "- " : "  ";
    const style = kind === "add" ? DIFF_ADD_CLS : kind === "del" ? DIFF_DEL_CLS : "";
    return <span key={index} className={style ? `${DIFF_LINE_CLS} ${style}` : DIFF_LINE_CLS}>{prefix}{lines.join("\n" + prefix)}{"\n"}</span>;
  })}</pre>;
  if (path === undefined) return body;
  return <div className={DIFF_CARD_CLS}>
    <div className={DIFF_CARD_HEAD_CLS}>
      <ToolFile path={path} />
      {(stats.added > 0 || stats.removed > 0) && <DiffStatBadge stats={stats} />}
    </div>
    <UiFramePanel className="overflow-hidden">{body}</UiFramePanel>
  </div>;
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
    line.startsWith("@@") || line.startsWith("*** Move to:") ? `${DIFF_LINE_CLS} ${DIFF_HEAD_CLS}`
      : line.startsWith("+") ? `${DIFF_LINE_CLS} ${DIFF_ADD_CLS}`
        : line.startsWith("-") ? `${DIFF_LINE_CLS} ${DIFF_DEL_CLS}` : DIFF_LINE_CLS;
  return <div className="chat-diff-cards flex flex-col gap-[var(--space-2)] w-full">{sections.map((section, index) => <div key={index} className={DIFF_CARD_CLS}>
    {section.file !== null && <div className={DIFF_CARD_HEAD_CLS}>
      <ToolFile path={section.file} suffix={section.action === "Update" ? undefined : ` (${section.action.toLowerCase()})`} />
      {(section.added > 0 || section.removed > 0) && <DiffStatBadge stats={{ added: section.added, removed: section.removed }} />}
    </div>}
    {section.lines.length > 0 && <UiFramePanel className="overflow-hidden"><pre className={DIFF_PRE_CLS}>{section.lines.map((line, at) => <span key={at} className={lineClass(line)}>{line}{"\n"}</span>)}</pre></UiFramePanel>}
  </div>)}</div>;
}

function ToolInputView({ part, integrated = false }: { part: ToolPartType; integrated?: boolean }) {
  const open = useContext(OpenFileContext);
  const t = useT();
  if (part.edits?.length) return <div className="chat-diff-cards flex flex-col gap-[var(--space-2)] w-full">{part.edits.map((edit, index) =>
    <EditDiff key={index} path={edit.path} before={edit.before} after={edit.after} />
  )}</div>;
  if (part.arguments_omitted) return <pre className={chatToolIoCls({ integrated })}>{t("Arguments omitted (too large)")}</pre>;
  const after = isTodoTool(part.name) ? parseTodoAnswer(part.output) ?? todoSnapshot(part) : null;
  if (after !== null && after.length > 0) return <TodoList items={after} />;
  const patch = patchText(part.input);
  if (patch !== null) return <PatchView patch={patch} />;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(part.input) as Record<string, unknown>; }
  catch { return <pre className={chatToolIoCls({ integrated })}>{part.input}</pre>; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return <pre className={chatToolIoCls({ integrated })}>{part.input}</pre>;
  const asked = askedQuestions(part.name, parsed);
  if (asked !== null) return <ol className="chat-ask-questions m-0 pl-[var(--space-5)] text-text wrap-anywhere">{asked.map((question, index) => <li key={index} className="chat-ask-question [&+&]:mt-[var(--space-4)] [&_p]:m-0 [&_p]:whitespace-pre-wrap">
    {question.header !== null && <p className="chat-ask-header text-text-dim text-xs">{question.header}</p>}
    <p className="chat-ask-text font-semibold">{question.question}</p>
    {question.multi && <p className="chat-ask-meta text-text-dim text-xs">{t("More than one could be picked")}</p>}
    {question.options.length > 0 && <ol className="chat-ask-options mt-[var(--space-2)] mb-0 pl-[var(--space-5)] [&>li+li]:mt-[var(--space-2)]">{question.options.map((option, at) => <li key={at}>
      <p className="chat-ask-label font-semibold">{option.label}{question.recommended === at && <> <span className="chat-ask-meta text-text-dim text-xs">({t("Recommended")})</span></>}</p>
      {option.description !== null && <p className="chat-ask-description text-text-dim text-xs">{option.description}</p>}
      {option.preview !== null && <pre className="chat-ask-preview mt-[var(--space-1)] mb-0 p-[var(--space-2)] border-[length:var(--hairline)] border-solid border-border rounded-md bg-panel font-mono text-xs whitespace-pre-wrap">{option.preview}</pre>}
    </li>)}</ol>}
  </li>)}</ol>;
  const spawned = part.name === "task" ? taskCallItems(parsed) : null;
  if (spawned !== null) return <ol className="chat-task-calls flex flex-col gap-[var(--space-2)] w-full m-0 p-0 list-none">{spawned.map((item, index) => <li key={index} className="chat-task-call">
    <p className="chat-task-call-head flex flex-wrap items-baseline gap-[var(--space-2)] m-0 mb-[var(--space-1)] text-sm"><span className="chat-task-call-title text-text wrap-anywhere">{item.title}</span>{item.agent !== null && <span className={cn("chat-task-call-agent", badgeClasses("[&.chat-task-call-agent]:font-mono", { tone: "neutral" }))}>{item.agent}</span>}</p>
    {item.prompt.length > 0 && <pre className={`${CHAT_TOOL_IO_CLS} chat-task-call-prompt whitespace-pre-wrap wrap-anywhere`}>{item.prompt}</pre>}
  </li>)}</ol>;
  const str = (key: string): string | undefined => typeof parsed[key] === "string" ? parsed[key] : undefined;
  const filePath = str("file_path") ?? str("path") ?? str("Path") ?? str("AbsolutePath") ?? str("TargetFile");
  const command = str("command") ?? str("cmd") ?? str("CommandLine");
  const commandMeta = str("cwd") ?? str("description") ?? str("toolSummary");
  if (command !== undefined) return <div className={`chat-cmd-card w-full overflow-hidden ${integrated ? "border-0 rounded-none bg-transparent" : framePanelClasses(undefined, { radius: "lg" })}`}>
    <div className={`chat-cmd-head flex items-start gap-[var(--space-2)] py-[var(--space-2)] pr-[var(--space-2)] pl-[var(--space-3)] ${integrated ? "bg-transparent" : "bg-[color-mix(in_srgb,var(--bg-elevated)_45%,transparent)]"}`}>
      <span className={CHAT_CMD_PROMPT_CLS} aria-hidden="true">$</span>
      <pre className={CHAT_CMD_LINE_CLS}>{linkFilePaths(command, open)}</pre>
      <CommandCopyButton command={command} />
    </div>
    {commandMeta !== undefined && <p className="chat-cmd-meta m-0 px-[var(--space-3)] py-[var(--space-1)] border-t-[length:var(--hairline)] border-t-border-hairline text-text-dim text-meta">{commandMeta}</p>}
  </div>;
  const oldString = str("old_string") ?? (str("Replacement") !== undefined ? str("Target") : undefined);
  const newString = str("new_string") ?? (str("Target") !== undefined ? str("Replacement") : undefined);
  if (oldString !== undefined || newString !== undefined) {
    const stats = toolDiffStats(part);
    return <div className={DIFF_CARD_CLS}>
      {filePath !== undefined && <div className={DIFF_CARD_HEAD_CLS}><ToolFile path={filePath} />{stats !== null && <DiffStatBadge stats={stats} />}</div>}
      <UiFramePanel className="overflow-hidden"><EditDiff before={oldString ?? ""} after={newString ?? ""} /></UiFramePanel>
    </div>;
  }
  if (Array.isArray(parsed["edits"]) && parsed["edits"].every((item) => item !== null && typeof item === "object")) {
    const edits = parsed["edits"] as Array<Record<string, unknown>>;
    const stats = toolDiffStats(part);
    return <div className={DIFF_CARD_CLS}>
      {filePath !== undefined && <div className={DIFF_CARD_HEAD_CLS}><ToolFile path={filePath} />{stats !== null && <DiffStatBadge stats={stats} />}</div>}
      <UiFramePanel className="overflow-hidden divide-y divide-border-hairline">
        {edits.map((item, index) =>
          <EditDiff key={index} before={typeof item["old_string"] === "string" ? item["old_string"] : ""} after={typeof item["new_string"] === "string" ? item["new_string"] : ""} />)}
      </UiFramePanel>
    </div>;
  }
  const sendUserFile = sendUserFileCall(parsed);
  if (sendUserFile !== null) return <div className={CHAT_TOOL_IO_CLS}>
    {sendUserFile.caption.length > 0 && <p className="chat-tool-io-meta text-text-dim text-meta">{sendUserFile.caption}</p>}
    {sendUserFile.files.map((file, index) => <ToolFile key={`${index}:${file}`} path={file} />)}
  </div>;
  const editScript = str("input");
  if (editScript !== undefined) return <pre className={EDIT_SCRIPT_PRE_CLS}>{editScript.split("\n").map((line, index) => <span key={index} className={ompEditLineClass(line)}>{line}{"\n"}</span>)}</pre>;
  const content = str("content") ?? (filePath !== undefined ? str("Content") : undefined);
  if (content !== undefined) return <div className={CHAT_TOOL_IO_CLS}>{filePath !== undefined && <ToolFile path={filePath} />}<pre>{content}</pre></div>;
  if (filePath !== undefined) {
    const startLine = typeof parsed["StartLine"] === "number" ? parsed["StartLine"] : undefined;
    const endLine = typeof parsed["EndLine"] === "number" ? parsed["EndLine"] : undefined;
    const lineSuffix = startLine !== undefined ? (endLine !== undefined ? `:${startLine}-${endLine}` : `:${startLine}`) : undefined;
    const suffix = str("pattern") !== undefined ? ` — /${str("pattern")}/` : lineSuffix;
    return <div className={CHAT_TOOL_IO_CLS}><ToolFile path={filePath} suffix={suffix} /></div>;
  }
  for (const [key, toRows] of [["list", phaseRows], ["todos", todoRows], ["plan", planRows], ["tasks", taskRows]] as const) {
    const value = parsed[key];
    if (Array.isArray(value)) {
      const rows = toRows(value);
      if (rows.length > 0) return <ChecklistView rows={rows} />;
    }
  }
  return <pre className={chatToolIoCls({ integrated })}>{part.input}</pre>;
}

const TOOL_OUTPUT_SECTION_CLS =
  "chat-tool-output w-full [&_h4]:m-0 [&_h4]:mb-[var(--space-1)] [&_h4]:text-text-dim [&_h4]:text-meta [&_h4]:font-semibold [&_h4]:uppercase [&_h4]:tracking-[var(--tracking-caps)]";
const TOOL_OUTPUT_HEAD_CLS =
  "chat-tool-output-head flex items-center justify-between gap-[var(--space-2)] [&>h4]:m-0";

function RawToolInput({ part }: { part: ToolPartType }) {
  const t = useT();
  return <UiFrame className="w-full"><section className={TOOL_OUTPUT_SECTION_CLS}><h4 className="px-[var(--space-2)] pt-[var(--space-half)]">{t("Input")}</h4>
    <UiFramePanel className="overflow-hidden"><pre className={chatToolIoCls({ integrated: true })}>{part.arguments_omitted ? t("Arguments omitted (too large)") : indentedJson(part.input)}</pre></UiFramePanel>
  </section></UiFrame>;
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

type ImageThumbLayout = "user-1" | "user-2" | "user-3-first" | "user-3" | "tool-single" | "tool-multi";

const IMAGE_THUMB_BASE =
  "chat-user-image relative p-0 overflow-hidden border-[length:var(--hairline)] border-solid border-border bg-elevated cursor-zoom-in max-w-full min-w-0 [&_img]:block";

const IMAGE_THUMB_LAYOUTS: Record<ImageThumbLayout, string> = {
  "user-1":
    "inline-flex items-center justify-center w-auto h-auto min-w-[96px] min-h-[72px] max-w-[min(100%,36rem)] max-h-[min(24rem,50vh)] rounded-lg [&_img]:w-auto [&_img]:h-auto [&_img]:max-w-full [&_img]:max-h-[min(24rem,50vh)] [&_img]:object-contain [&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-[min(100%,36rem)] [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:aspect-video [&_.image-slot.is-loading]:max-h-[min(24rem,50vh)] [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:aspect-video [&_.image-slot.is-failed]:max-h-[min(24rem,50vh)]",
  "user-2":
    "block w-full h-full rounded-md aspect-[4/3] [&_img]:w-full [&_img]:h-full [&_img]:max-h-none [&_img]:object-cover [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:h-full [&_.image-slot.is-loading]:max-h-none [&_.image-slot.is-loading]:aspect-auto [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:h-full [&_.image-slot.is-failed]:max-h-none [&_.image-slot.is-failed]:aspect-auto",
  "user-3-first":
    "block w-full h-full rounded-md row-[1/span_2] [&_img]:w-full [&_img]:h-full [&_img]:max-h-none [&_img]:object-cover [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:h-full [&_.image-slot.is-loading]:max-h-none [&_.image-slot.is-loading]:aspect-auto [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:h-full [&_.image-slot.is-failed]:max-h-none [&_.image-slot.is-failed]:aspect-auto",
  "user-3":
    "block w-full h-full rounded-md [&_img]:w-full [&_img]:h-full [&_img]:max-h-none [&_img]:object-cover [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:h-full [&_.image-slot.is-loading]:max-h-none [&_.image-slot.is-loading]:aspect-auto [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:h-full [&_.image-slot.is-failed]:max-h-none [&_.image-slot.is-failed]:aspect-auto",
  "tool-single":
    "block rounded-lg [&_img]:w-auto [&_img]:h-auto [&_img]:max-w-full [&_img]:max-h-[var(--chat-image-max-h)] [&_img]:object-contain [&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-full [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:max-h-[var(--chat-image-max-h)] [&_.image-slot.is-loading]:aspect-video [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:max-h-[var(--chat-image-max-h)] [&_.image-slot.is-failed]:aspect-video",
  "tool-multi":
    "block rounded-lg [&_img]:w-auto [&_img]:h-auto [&_img]:max-w-full [&_img]:max-h-[var(--chat-image-max-h)] [&_img]:object-contain [&:has(>.image-slot.is-loading,>.image-slot.is-failed)]:w-[calc((100%-var(--space-2))/2)] [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:max-h-[var(--chat-image-max-h)] [&_.image-slot.is-loading]:aspect-video [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:max-h-[var(--chat-image-max-h)] [&_.image-slot.is-failed]:aspect-video",
};

function ImageThumb({ image, number, layout, onOpen }: { image: GalleryImage; number?: number | undefined; layout: ImageThumbLayout; onOpen: () => void }) {
  const t = useT();
  // the focus is placed on the thumbnail before the viewer opens, so the viewer's focus trap
  // records it as the opener and gives the focus back here on close (Safari does not focus a
  // clicked button on its own)
  return <button type="button" className={`${IMAGE_THUMB_BASE} ${IMAGE_THUMB_LAYOUTS[layout]}`} title={t("Open image")} onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onOpen(); }}>
    <ReservedImage src={image.src} alt={image.name} slot />
    {number !== undefined && <span className="chat-user-image-number absolute top-[var(--space-1)] left-[var(--space-1)] px-[var(--space-2)] rounded-pill bg-[color-mix(in_srgb,var(--bg)_85%,transparent)] text-text-strong font-mono text-xs leading-[1.5] pointer-events-none">{t("[Image #{n}]", { n: number })}</span>}
  </button>;
}

/** `numbered`: each thumbnail carries the number its chip in the message's words shows (useUserImages). */
export function ImageGallery({ images, className, numbered = false }: { images: GalleryImage[]; className: string; numbered?: boolean }) {
  const openViewer = useContext(ImageViewerContext);
  const count = images.length === 1 ? "1" : images.length === 2 ? "2" : images.length === 3 ? "3" : images.length > 3 ? "many" : undefined;
  const isUser = className === "chat-user-images";
  const galleryCls = isUser
    ? count === "2" || count === "many"
      ? `${className} grid grid-cols-[repeat(2,minmax(0,1fr))] self-end w-[min(100%,34rem)] max-w-[min(100%,34rem)] gap-[var(--space-2)] mb-[var(--space-2)]`
      : count === "3"
        ? `${className} grid grid-cols-[3fr_2fr] grid-rows-[repeat(2,8.5rem)] self-end w-[min(100%,34rem)] max-w-[min(100%,34rem)] gap-[var(--space-2)] mb-[var(--space-2)]`
        : `${className} flex flex-wrap justify-end items-end self-stretch gap-[var(--space-2)] mb-[var(--space-2)]`
    : `${className} flex flex-wrap items-start gap-[var(--space-2)] mt-[var(--space-2)]`;
  const thumbLayout = (index: number): ImageThumbLayout => {
    if (!isUser) return images.length >= 2 ? "tool-multi" : "tool-single";
    if (count === "1" || count === undefined) return "user-1";
    if (count === "3") return index === 0 ? "user-3-first" : "user-3";
    return "user-2";
  };
  return <div className={galleryCls} data-count={count}>
    {images.map((image, index) => <ImageThumb key={image.src} image={image} number={numbered ? index + 1 : undefined} layout={thumbLayout(index)} onOpen={() => openViewer(images, index)} />)}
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
    if (paneId === "") return { images: [], inline: null, words: text.trim() !== "" };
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
  if (paneId === "" || images.length === 0) return null;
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
  return createPortal(<div ref={box} className="work-image-preview fixed z-[var(--z-popover)] w-[min(20rem,calc(100vw-2*var(--space-2)))] overflow-hidden border-[length:var(--hairline)] border-solid border-border-hairline-active rounded-lg bg-surface-overlay shadow-menu pointer-events-none [&_img]:block [&_img]:w-full [&_img]:aspect-video [&_img]:bg-bg [&_img]:object-contain [&_.image-slot.is-loading]:block [&_.image-slot.is-loading]:w-full [&_.image-slot.is-loading]:aspect-video [&_.image-slot.is-loading]:bg-bg [&_.image-slot.is-failed]:block [&_.image-slot.is-failed]:w-full [&_.image-slot.is-failed]:aspect-video [&_.image-slot.is-failed]:bg-bg" aria-hidden="true" style={at === null ? { visibility: "hidden" } : { left: at.left, top: at.top }}>
    <ReservedImage src={image.src} alt="" slot />
    <div className="work-image-preview-bar flex justify-between gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-2)] text-text-dim text-meta"><span className="work-image-preview-tool min-w-0 overflow-hidden text-text text-ellipsis whitespace-nowrap">{tool}</span><span>{place}</span></div>
  </div>, document.body);
}

const WORK_IMAGE_BASE_CLS =
  "work-image inline-flex items-center justify-center flex-none p-0 overflow-hidden border-[length:var(--hairline)] border-solid bg-elevated text-text-dim text-meta cursor-zoom-in focus-visible:border-border-strong hover:border-border-strong [&_img]:block";

function LineThumb({ image, strip, count, onOpen, onHover, onFocused, onFailed }: {
  image: GalleryImage; strip: boolean; count: "1" | "2" | "3" | "many" | undefined; onOpen: (target: HTMLElement) => void; onHover?: ((anchor: HTMLElement | null) => void) | undefined; onFocused?: ((target: HTMLElement) => void) | undefined; onFailed: () => void;
}) {
  const src = useResourceUrl(image.src);
  // the strip holds a screenshot's shape for a picture that has not arrived (.work-image.is-loading);
  // one the browser already holds is complete before `onLoad` can fire
  const [arrived, setArrived] = useState<string | null>(null);
  const loading = !(src !== null && arrived === src);
  const shapeCls = !strip
    ? "w-[var(--thumb-w)] h-[var(--thumb-h)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] border-border rounded-sm [&_img]:w-full [&_img]:h-full [&_img]:object-cover"
    : count === "3" || count === "many"
      ? "w-full h-full min-w-[var(--touch-target)] min-h-[var(--touch-target)] max-w-full max-h-none aspect-[16/10] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-md [&_img]:w-full [&_img]:h-full [&_img]:max-w-full [&_img]:max-h-none [&_img]:object-cover [&_img]:object-top"
      : count === "2"
        ? `w-full h-auto min-w-[var(--touch-target)] min-h-[var(--touch-target)] max-w-full max-h-[min(20rem,44vh)] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-lg [&_img]:w-full [&_img]:h-auto [&_img]:max-w-full [&_img]:max-h-[min(20rem,44vh)] [&_img]:object-contain${loading ? " aspect-[16/10]" : ""}`
        : `h-auto min-w-[var(--touch-target)] min-h-[var(--touch-target)] max-w-[min(100%,36rem)] max-h-[min(26rem,54vh)] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-lg [&_img]:w-auto [&_img]:h-auto [&_img]:max-w-full [&_img]:max-h-[min(26rem,54vh)] [&_img]:object-contain${loading ? " w-[min(100%,36rem)] aspect-[16/10]" : " w-auto"}`;
  return <button type="button" className={`${WORK_IMAGE_BASE_CLS} ${shapeCls}${loading ? " is-loading" : ""}`} aria-label={image.name}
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
  const entries = useMemo(() => paneId === "" ? [] : images.map((image) => ({ image: toolGalleryImage(machineId, paneId, image, t), tool: toolDisplayName(image.part.name) })), [images, machineId, paneId, t]);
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
  const totalShown = shown.length + (hidden > 0 ? 1 : 0);
  const count = totalShown === 1 ? "1" : totalShown === 2 ? "2" : totalShown === 3 ? "3" : totalShown > 3 ? "many" : undefined;
  const moreShape = !strip
    ? "w-[var(--thumb-w)] h-[var(--thumb-h)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] border-border rounded-sm"
    : count === "3" || count === "many"
      ? "w-full h-full min-w-[72px] min-h-[96px] max-w-full max-h-none aspect-[16/10] px-[var(--space-3)] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-md text-sm font-medium"
      : count === "2"
        ? "w-full h-auto min-w-[72px] min-h-[96px] max-w-full max-h-[min(20rem,44vh)] px-[var(--space-3)] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-lg text-sm font-medium"
        : "w-auto h-auto min-w-[72px] min-h-[96px] max-w-[min(100%,36rem)] max-h-[min(26rem,54vh)] px-[var(--space-3)] border-[color-mix(in_srgb,var(--border)_75%,transparent)] rounded-lg text-sm font-medium";
  const more = hidden > 0 ? <button type="button" className={`${WORK_IMAGE_BASE_CLS} is-more ${moreShape}`} aria-label={t("All {count} pictures", { count: usable.length })} onClick={(event) => open(0, event.currentTarget)}>+{hidden}</button> : null;
  const containerCls = !strip
    ? "work-images flex-none flex items-center gap-[var(--space-1)]"
    : count === "2" || count === "3" || count === "many"
      ? "work-images is-strip grid grid-cols-[repeat(2,minmax(0,1fr))] items-stretch w-[min(100%,42rem)] max-w-full gap-[var(--space-2)] mt-[var(--space-3)] mb-[var(--space-2)]"
      : "work-images is-strip flex flex-wrap items-start gap-[var(--space-2)] mt-[var(--space-3)] mb-[var(--space-2)]";
  return <div className={containerCls} data-count={strip ? count : undefined} role="group" aria-label={t("Pictures from this work")}>
    {!strip && more}
    {shown.map(({ image }, offset) => <LineThumb key={image.src} image={image} strip={strip} count={count}
      onOpen={(target) => open(hidden + offset, target)}
      onHover={strip ? undefined : (anchor) => anchor === null ? hide(image.src) : setPreview({ src: image.src, anchor })}
      onFocused={strip ? undefined : (target) => setPreview({ src: image.src, anchor: target })}
      onFailed={() => { hide(image.src); setFailed((current) => new Set(current).add(image.src)); }} />)}
    {strip && more}
    {!strip && preview !== null && previewed !== undefined && <LinePreview image={previewed.image} tool={previewed.tool} anchor={preview.anchor}
      place={t("{n} of {count}", { n: at + 1, count: usable.length })} />}
  </div>;
}

function ToolOutputText({ stateKey, output, whole, integrated = false }: { stateKey: string; output: string; whole: boolean; integrated?: boolean }) {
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
    <pre ref={box} tabIndex={-1} className={`${chatToolIoCls({ unbounded: true, integrated })} chat-tool-result${whole ? " is-whole" : ""}`}>{linkFilePaths(output, openFile, folded ? fold.head.length : output.length)}{folded && tail.findable && <span ref={tail.ref} className="chat-tool-result-tail block">{output.slice(fold.head.length)}</span>}</pre>
    {fold !== null && <button ref={more} type="button" className={`${CHAT_CODE_MORE_CLS} chat-tool-result-more`} aria-expanded={expanded}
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
  return <button type="button" className={`${CHAT_CMD_COPY_CLS}${copied ? " is-copied" : ""}`} aria-label={t(copied ? "Copied" : "Copy output")} title={t(copied ? "Copied" : "Copy output")} onClick={() => void copy()}>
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
  const iconTone = part.error ? "text-status-blocked" : running ? "text-status-working" : (TOOL_ICON_TONES[iconKind] ?? "text-text-dim");
  const nameTone = part.error ? "text-status-blocked" : verb !== null ? "text-text-dim" : "text-text";
  const failedCls = cn("work-row-failed", badgeClasses(undefined, { tone: "danger", radius: "sm" }));
  const stateTone = state === "ok" ? "success" : state === "pending" ? "info" : "neutral";
  return <div className={`work-row${part.error ? " is-error" : ""}${running ? " is-running" : ""} relative flex flex-col`}>
    <div className="work-row-line flex items-center gap-[var(--space-2)]">
      <button type="button" className={`${WORK_ROW_HEAD_CLS} flex-1 min-w-0`} aria-expanded={open} title={renamed ? (summary.length > 0 ? `${part.name} · ${summary}` : part.name) : undefined} onClick={() => setOpen(!open)} {...focus}>
        <span className={`work-row-icon is-${iconKind} flex-none inline-flex items-center justify-center w-[16px] h-[16px] [&_svg]:w-[14px] [&_svg]:h-[14px] ${iconTone}`} aria-hidden="true">{running ? <LoaderCircle className="work-row-spinner" /> : <ToolIcon />}</span>
        {!narration && (verb !== null ? <span className={`work-row-name is-verb flex-none font-ui text-sm font-medium ${nameTone}`}>{t(verb)}</span> : <span className={`work-row-name flex-none font-medium ${nameTone}`}>{name}</span>)}
        {/* the spaces are for a screen reader: the row is read as words, not "Ranbun test" */}
        {!narration && part.error && verb === null && <>{" "}<span className={failedCls}>{t("failed")}</span></>}
        {summary.length > 0 && summary !== part.name && <>{" "}<span className="work-row-summary min-w-0 overflow-hidden text-ellipsis whitespace-nowrap group-aria-expanded/head:whitespace-normal group-aria-expanded/head:wrap-anywhere">{isPathSummary ? <SplitPathText text={summary} /> : summary}</span></>}
        {diffStats !== null && <DiffStatBadge stats={diffStats} />}
        {/* after a verb, or the agent's own sentence, the word follows it: "Ran pnpm test failed", not "Ran failed pnpm test" */}
        {part.error && (narration || verb !== null) && <>{" "}<span className={failedCls}>{t("failed")}</span></>}
        {stateWord !== null && <>{" "}<span className={state === "error" ? failedCls : cn(`work-row-state is-${state}`, badgeClasses(undefined, { tone: stateTone, radius: "sm" }))}>{stateWord}</span></>}
        <span className={WORK_ROW_CARET_CLS} aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
      </button>
      {/* opened, the row shows its pictures larger in its detail */}
      {!open && <LineImages paneId={paneId} images={images} />}
    </div>
    {open && <div className={`work-row-detail${unifiedCmd ? " is-cmd-shell" : ""} flex flex-col gap-[var(--space-2)] mt-[var(--space-1)] mb-[var(--space-2)] ml-[var(--space-3)] pl-[var(--space-3)] border-l-[length:var(--hairline)] border-l-border-hairline-active`}>{(verb !== null || name !== part.name) && <p className="work-row-tool m-0 text-text-dim font-mono text-meta wrap-anywhere">{part.name}</p>}{unifiedCmd ? <UiFrame className={cn("chat-cmd-shell w-full", part.error && "is-error border [border-width:var(--hairline)] border-[color-mix(in_srgb,var(--status-blocked)_55%,transparent)]")}><UiFramePanel className="overflow-hidden"><ToolInputView part={part} integrated /><ToolImages paneId={paneId} part={part} />{hasOutput && <section className={`${TOOL_OUTPUT_SECTION_CLS} is-integrated border-t-[length:var(--hairline)] border-t-border-hairline`}><div className={`${TOOL_OUTPUT_HEAD_CLS} pt-[var(--space-1)] pr-[var(--space-2)] pb-0 pl-[var(--space-3)]`}><h4>{t(part.error ? "Error" : "Output")}</h4>{output.length > 0 && <OutputCopyButton text={output} />}</div>{output.length > 0 && <ToolOutputText key={whole.text !== null ? `whole:${part.output_ref ?? ""}` : "preview"} stateKey={`${stateKey}:${whole.text !== null ? `whole:${part.output_ref ?? ""}` : "output"}`} output={output} whole={whole.text !== null} integrated />}{canLoad && <button type="button" className="btn btn-ghost chat-tool-more mt-[var(--space-1)] text-xs" disabled={whole.state === "loading"} onClick={whole.load}>{t(whole.state === "loading" ? "Loading the whole output…" : whole.state === "failed" ? "Couldn't load the whole output — retry" : "Show the whole output ({size} characters)", { size: formatTokens(part.output_size ?? 0) })}</button>}</section>}</UiFramePanel></UiFrame> : <>{attempt ? <RawToolInput part={part} /> : <ToolInputView part={part} />}<ToolImages paneId={paneId} part={part} />{hasOutput && <UiFrame className="w-full"><section className={TOOL_OUTPUT_SECTION_CLS}><div className={`${TOOL_OUTPUT_HEAD_CLS} px-[var(--space-2)] py-[var(--space-half)]`}><h4>{t(part.error ? "Error" : "Output")}</h4>{output.length > 0 && <OutputCopyButton text={output} />}</div>{/* each whole output folds on its own, whatever the preview or an earlier one was: another element, another key */}
      {output.length > 0 && <UiFramePanel className="overflow-hidden"><ToolOutputText key={whole.text !== null ? `whole:${part.output_ref ?? ""}` : "preview"} stateKey={`${stateKey}:${whole.text !== null ? `whole:${part.output_ref ?? ""}` : "output"}`} output={output} whole={whole.text !== null} integrated /></UiFramePanel>}
      {canLoad && <button type="button" className="btn btn-ghost chat-tool-more mt-[var(--space-1)] text-xs" disabled={whole.state === "loading"} onClick={whole.load}>
        {t(whole.state === "loading" ? "Loading the whole output…" : whole.state === "failed" ? "Couldn't load the whole output — retry" : "Show the whole output ({size} characters)", { size: formatTokens(part.output_size ?? 0) })}
      </button>}</section></UiFrame>}</>}</div>}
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
  return <div className="work-row work-todo-group relative flex flex-col" data-todo-group={group.id}>
    <button type="button" className={WORK_ROW_HEAD_CLS} aria-expanded={open} onClick={() => setOpen(!open)} {...focus}>
      <span className="work-row-icon is-todo flex-none inline-flex items-center justify-center w-[16px] h-[16px] [&_svg]:w-[14px] [&_svg]:h-[14px] text-[var(--syntax-meta)]" aria-hidden="true"><ListChecks /></span>
      <span className="work-row-name is-verb flex-none text-text-dim font-ui text-sm font-medium">{t("Plan")}</span>
      {" "}<span className="work-row-summary min-w-0 overflow-hidden text-ellipsis whitespace-nowrap group-aria-expanded/head:whitespace-normal group-aria-expanded/head:wrap-anywhere font-ui text-sm">{t("{n} updates", { n: group.attempts.length })} · {status}</span>
      {/* the counts beside it are never the part a narrow row cuts */}
      {group.pending > 0 && <>{" "}<span className={cn("work-row-state is-pending", badgeClasses(undefined, { tone: "info", radius: "sm" }))}>{t("{n} pending", { n: group.pending })}</span></>}
      {group.failed > 0 && <>{" "}<span className={cn("work-row-failed", badgeClasses(undefined, { tone: "danger", radius: "sm" }))}>{t("{n} failed", { n: group.failed })}</span></>}
      <span className={WORK_ROW_CARET_CLS} aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
    </button>
    {open && <div className="work-row-detail work-todo-detail flex flex-col gap-[var(--space-2)] mt-[var(--space-1)] mb-[var(--space-2)] ml-[var(--space-3)] pl-[var(--space-3)] border-l-[length:var(--hairline)] border-l-border">
      <p className="work-todo-caption m-0 text-text-dim text-xs wrap-anywhere">{caption}</p>
      {items !== null && (items.length > 0 ? <TodoList items={items} compact /> : <p className="work-todo-caption m-0 text-text-dim text-xs wrap-anywhere">{t("The list is empty.")}</p>)}
      <section className="work-todo-attempts flex flex-col [&>h4]:m-0 [&>h4]:mb-[var(--space-1)] [&>h4]:text-text-dim [&>h4]:text-meta [&>h4]:font-semibold [&>h4]:uppercase [&>h4]:tracking-[var(--tracking-caps)]" aria-label={t("Every update, in order")}>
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
  return <div className="work-row work-row-thinking relative flex flex-col"><button type="button" className={WORK_ROW_HEAD_CLS} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="work-row-icon is-thinking flex-none inline-flex items-center justify-center w-[16px] h-[16px] [&_svg]:w-[14px] [&_svg]:h-[14px] text-text-dim" aria-hidden="true"><Brain /></span>
      <span className="work-row-name flex-none italic text-text-dim font-medium">{t("thinking")}</span>
      <span className={WORK_ROW_CARET_CLS} aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
    </button>
    {open && <div className="work-row-detail work-thinking-text flex flex-col gap-[var(--space-2)] mt-[var(--space-1)] mb-[var(--space-2)] ml-[var(--space-3)] px-[var(--space-3)] py-[var(--space-2)] border-[length:var(--hairline)] border-solid border-border-hairline rounded-lg bg-[color-mix(in_srgb,var(--bg-panel)_65%,transparent)] shadow-inset text-text-dim text-sm italic leading-[var(--lh-base)] whitespace-pre-wrap wrap-anywhere">{text}</div>}
  </div>;
}

export function PendingWorkHead({ title, className = "", reserved = false, startedAt = null }: { title: string; className?: string; reserved?: boolean; startedAt?: string | null }) {
  const visibleRef = useVisibleAnimation(!reserved);
  return <div ref={visibleRef} className={`work-block is-live is-pending w-full flex flex-col ${className}`} role="status" aria-hidden={reserved || undefined}>
    <div className={WORK_PENDING_HEAD_CLS}><span className={WORK_BLOCK_CARET_CLS} aria-hidden="true" /><span className="work-block-title flex-[0_1_auto] inline-flex items-center gap-[var(--space-2)] text-text font-medium [font-variant-numeric:var(--font-numeric)] whitespace-nowrap"><WorkingMark prefix="work-block" /><span className="work-block-title-text">{title}</span></span>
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
  return <span ref={ref} className="work-block-elapsed empty:hidden flex-none text-text-dim font-normal [font-variant-numeric:var(--font-numeric)] whitespace-nowrap" aria-hidden="true" />;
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
  const hasActiveStep = activeStepText.length > 0 && activeStepKind !== null && ActiveStepIcon !== null;
  const blockTitleCls = `work-block-title flex-[0_1_auto] [font-variant-numeric:var(--font-numeric)] whitespace-nowrap ${live ? `inline-flex items-center gap-[var(--space-2)] ${waiting ? "text-text-dim" : "text-text"} font-medium` : "text-text-dim font-normal"}`;
  return <section ref={visibleRef} className={`work-block${live ? " is-live" : ""}${waiting ? " is-waiting" : ""}${open ? "" : " is-folded"} w-full flex flex-col`}>
    <div className="work-block-line flex items-center gap-[var(--space-2)]">
      <button type="button" className={`${WORK_BLOCK_HEAD_CLS} flex-1 min-w-0`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={WORK_BLOCK_CARET_CLS} aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className={blockTitleCls}>{live && !waiting && <WorkingMark prefix="work-block" />}<span className="work-block-title-text">{title}</span></span>
        {hasActiveStep && <span className="work-block-active-step inline-flex items-center gap-[5px] flex-[0_1_auto] min-w-0 overflow-hidden text-text font-mono text-xs whitespace-nowrap">
          <span className="work-block-sep flex-none text-text-dim font-ui" aria-hidden="true">·</span>
          <span className={`work-block-active-icon is-${activeStepKind} flex-none inline-flex items-center justify-center w-[14px] h-[14px] [&_svg]:w-[13px] [&_svg]:h-[13px] ${ACTIVE_ICON_TONES[activeStepKind] ?? "text-text-dim"}`} aria-hidden="true">{activeStepRunning ? <LoaderCircle className="work-row-spinner" /> : <ActiveStepIcon />}</span>
          <span className="work-block-active-text min-w-0 overflow-hidden text-ellipsis">{activeStepText}</span>
        </span>}
        {live && !waiting && <ElapsedBadge startTs={startedAt} />}
        {summary.length > 0 && <span className={`work-block-summary flex-[0_2_auto] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-variant-numeric:var(--font-numeric)] ${hasActiveStep ? "[@media(max-width:480px)]:hidden" : ""}`}>· {summary}</span>}
        {/* its own span: the counts before it are cut on a narrow screen, a failure never is */}
        {failed > 0 && <span className="work-block-failed flex-none whitespace-nowrap">· {t("{n} failed", { n: failed })}</span>}
      </button>
    </div>
    {/* folded, the block promotes its tools' pictures (linePictures) into an inline media strip below the header; opened, each row carries its own */}
    {!open && <LineImages paneId={paneId} images={images} strip />}
    {/* the rows open and fold at the block's measured height; folded and settled, they are not drawn */}
    <AnimatedHeight open={open} animateContent={false}>
      <div className="work-block-rows relative flex flex-col gap-[1px] mt-[var(--space-1)] ml-[10px] py-[2px] pl-[var(--space-3)] border-l-[length:var(--hairline)] border-l-border-hairline-active" onFocus={keepOpen} onPointerDown={keepOpen}>{visible.map((part) =>
        part.kind === "thinking" ? <ThinkingRow key={`thinking:${at.get(part)}`} stateKey={`thinking:${at.get(part)}`} text={part.text} defaultOpen={expandThinking} />
          : part.kind === "text" ? <div key={`text:${at.get(part)}`} className={`work-narration pt-[var(--space-1)] pb-[var(--space-2)] ${live ? "text-text" : "text-text-dim"}`}><Markdown copyQuotes>{part.text}</Markdown></div>
            : part.kind === "tool" ? groups.has(part) ? <TodoGroupRow key={groups.get(part)!.id} paneId={paneId} group={groups.get(part)!} stateKeyOf={toolKey} />
              : grouped.has(part) ? null : <WorkRow key={toolKey(part)} stateKey={toolKey(part)} paneId={paneId} part={part} /> : null)}
      </div>
    </AnimatedHeight>
  </section>;
}
