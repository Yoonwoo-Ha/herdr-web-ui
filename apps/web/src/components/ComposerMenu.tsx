import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { BookOpen, X } from "lucide-react";

import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { briefDescription, COMMAND_GROUPS, commandGroup } from "../lib/compose.ts";
import type { ActiveTrigger } from "../lib/mentions.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import {
  COMPOSER_MENU_CLOSE_CLS,
  COMPOSER_MENU_CLS,
  COMPOSER_MENU_HEADING_CLS,
  COMPOSER_MENU_HINT_CLS,
  COMPOSER_MENU_ITEM_CLS,
  COMPOSER_MENU_MAIN_CLS,
  COMPOSER_MENU_NAMED_CLS,
  COMPOSER_MENU_NOTE_CLS,
  COMPOSER_MENU_SOURCE_CLS,
} from "./composerClasses.ts";

export const SOURCE_LABEL: Record<SlashCommand["source"], string> = {
  builtin: "Built in",
  user: "User",
  project: "Project",
  skill: "Skills",
  plugin: "Plugins",
};

/** Whether a plugin skill's name begins with its plugin's (`plugin:skill`). `skill:` is no plugin: some agents write it before every skill's name. */
const namesItsPlugin = (name: string): boolean => name.includes(":") && !name.startsWith("skill:");

/** What a row says at its end about where it comes from; null where its name says it already, or nothing needs saying. */
function sourceWords(command: SlashCommand): string | null {
  if (command.source !== "skill" || command.origin === undefined) return command.source === "builtin" ? null : SOURCE_LABEL[command.source];
  if (command.origin === "plugin" && namesItsPlugin(command.name)) return null;
  return SOURCE_LABEL[command.origin === "bundled" ? "builtin" : command.origin];
}

export interface ComposerMenusProps {
  menuId: string;
  trigger: ActiveTrigger | null;
  menuOpen: boolean;
  filesFailedShown: boolean;
  slashUnmatched: boolean;
  selectedIndex: number;
  atChoices: readonly SlashCommand[];
  hasAtSkills: boolean;
  files: readonly string[];
  filesFailed: boolean;
  orderedCommands: readonly SlashCommand[];
  groupedBySource: boolean;
  skillTriggers: readonly string[];
  onPick: (choice: SlashCommand | string, trigger: ActiveTrigger) => void;
  onClose: (event: MouseEvent<HTMLButtonElement>) => void;
}

/** The close button stays put while the list scrolls: marks the rows it is over now, which then end before it. */
function markUnderClose(menu: HTMLElement | null): void {
  const close = menu?.querySelector(".composer-menu-close")?.getBoundingClientRect();
  if (!menu || !close) return;
  const rows = [...menu.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => ({ row, box: row.getBoundingClientRect() }));
  for (const { row, box } of rows) row.toggleAttribute("data-under-close", box.top < close.bottom && box.bottom > close.top);
}

/** The composer's suggestion menus above the box: the slash or `@` list, a file list that could not be read, a slash word that matches nothing. */
export function ComposerMenus({
  menuId, trigger, menuOpen, filesFailedShown, slashUnmatched, selectedIndex, atChoices, hasAtSkills, files, filesFailed,
  orderedCommands, groupedBySource, skillTriggers, onPick, onClose,
}: ComposerMenusProps) {
  const t = useT();
  const phone = useMediaQuery("(max-width: 480px)");
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => markUnderClose(menuRef.current));
  const menuClose = (
    <button type="button" className={COMPOSER_MENU_CLOSE_CLS} aria-label={t("Close suggestions")} title={t("Close suggestions")}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClose}>
      <X aria-hidden="true" />
    </button>
  );
  return <>
    {menuOpen && trigger && (
      <div ref={menuRef} className={COMPOSER_MENU_CLS} onScroll={(event) => markUnderClose(event.currentTarget)}>
        {menuClose}
        <div id={menuId} className="composer-menu-list flex-none flex flex-col" role="listbox" aria-label={t(trigger.kind === "slash" ? "Slash commands" : hasAtSkills ? "Skills and files" : "Files")}>
        {(() => {
            const groupLabel = (group: ReturnType<typeof commandGroup>): string => {
              switch (group) {
                case "skill-user": return t("Your skills");
                case "skill-project": return t("Project skills");
                case "skill-bundled": return t("Built-in skills");
                case "skill-plugin": return t("Plugin skills");
                case "builtin": case "plugin": case "project": case "skill": case "user":
                default: return t(SOURCE_LABEL[group]);
              }
            };
            const ownerLabel = (origin: NonNullable<SlashCommand["origin"]>): string => {
              switch (origin) {
                case "user": return t("Your skill");
                case "project": return t("Project skill");
                case "bundled": return t("Built-in skill");
                case "plugin": return t("Plugin skill");
              }
            };
            const row = (command: SlashCommand, index: number, prefix: string, withSource: boolean) => {
              const description = briefDescription(command.description);
              const skill = command.source === "skill";
              const source = withSource ? sourceWords(command) : null;
              const from = skill && command.origin !== undefined ? ownerLabel(command.origin) : withSource ? t(SOURCE_LABEL[command.source]) : null;
              // a screen reader hears what the eye reads, in its order: a phone draws the source beside the name, over the description
              const heard = phone ? [from, description] : [description, from];
              return (
                <button
                  id={`${menuId}-${index}`}
                  key={`${command.source}:${command.name}`}
                  type="button"
                  className={COMPOSER_MENU_ITEM_CLS}
                  role="option"
                  aria-label={[`${prefix}${command.name}`, ...heard].filter(Boolean).join(", ")}
                  aria-selected={index === selectedIndex}
                  title={command.description.trim() !== "" ? command.description : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPick(command, trigger)}
                >
                  {skill && <BookOpen aria-hidden="true" />}
                  <span className={description === "" ? COMPOSER_MENU_MAIN_CLS : `${COMPOSER_MENU_MAIN_CLS} ${COMPOSER_MENU_NAMED_CLS}`}>{prefix}{command.name}</span>
                  {description !== "" && <span className={`${COMPOSER_MENU_HINT_CLS}${skill ? " [@media(max-width:480px)]:ps-[calc(var(--icon-size-md)+var(--space-2))]" : ""}`}>{description}</span>}
                  {source !== null && <span className={COMPOSER_MENU_SOURCE_CLS}>{t(source)}</span>}
                </button>
              );
            };
            if (trigger.kind === "file") {
              return <>
                {atChoices.length > 0 && (
                  <div className="composer-menu-group contents">
                    <div className={COMPOSER_MENU_HEADING_CLS}>{t("Skills")}</div>
                    {atChoices.map((command, index) => row(command, index, "@", command.origin !== undefined))}
                  </div>
                )}
                {(files.length > 0 || filesFailed) && (
                  <div className="composer-menu-group contents">
                    <div className={COMPOSER_MENU_HEADING_CLS}>{t("Files")}</div>
                    {files.map((file, index) => (
                      <button
                        id={`${menuId}-${atChoices.length + index}`}
                        key={file}
                        type="button"
                        className={COMPOSER_MENU_ITEM_CLS}
                        role="option"
                        aria-selected={atChoices.length + index === selectedIndex}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => onPick(file, trigger)}
                      >
                        <span className={COMPOSER_MENU_MAIN_CLS}>{file}</span>
                      </button>
                    ))}
                    {filesFailed && files.length === 0 && <p className={`${COMPOSER_MENU_NOTE_CLS} chat-inline-error`}>{t("Couldn't load suggestions. Keep typing to try again.")}</p>}
                  </div>
                )}
              </>;
            }
            const slashPrefix = (command: SlashCommand): string => skillTriggers.includes(trigger.prefix ?? "/") ? trigger.prefix ?? command.trigger ?? "/" : command.trigger ?? "/";
            if (!groupedBySource) return <div className="composer-menu-group contents">{orderedCommands.map((command, index) => row(command, index, slashPrefix(command), true))}</div>;
            return COMMAND_GROUPS.map((group) => {
              const rows = orderedCommands.filter((command) => commandGroup(command) === group);
              if (rows.length === 0) return null;
              return (
                <div className="composer-menu-group contents" key={group}>
                  <div className={COMPOSER_MENU_HEADING_CLS}>{groupLabel(group)}</div>
                  {rows.map((command) => row(command, orderedCommands.indexOf(command), slashPrefix(command), false))}
                </div>
              );
            });
          })()}
        </div>
      </div>
    )}

    {filesFailedShown && (
      <div className={COMPOSER_MENU_CLS}>
        {menuClose}
        <div className="composer-menu-group contents">
          <div className={COMPOSER_MENU_HEADING_CLS}>{t("Files")}</div>
          <p className={`${COMPOSER_MENU_NOTE_CLS} chat-inline-error`}>{t("Couldn't load suggestions. Keep typing to try again.")}</p>
        </div>
      </div>
    )}

    {slashUnmatched && (
      <div className={COMPOSER_MENU_CLS}>
        {menuClose}
        <div className="composer-menu-group contents">
          <div className={COMPOSER_MENU_HEADING_CLS}>{t("Slash commands")}</div>
          <p className={COMPOSER_MENU_NOTE_CLS} role="status">{t("No command matches. Keep typing, or change the word.")}</p>
        </div>
      </div>
    )}
  </>;
}
