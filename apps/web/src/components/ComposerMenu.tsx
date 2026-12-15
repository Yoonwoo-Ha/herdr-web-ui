import type { MouseEvent } from "react";
import { FolderGit2, Package, Puzzle, UserRound, X, type LucideIcon } from "lucide-react";

import type { SlashCommand } from "../../../../packages/protocol/protocol.ts";
import { briefDescription, COMMAND_GROUPS, commandGroup } from "../lib/compose.ts";
import type { ActiveTrigger } from "../lib/mentions.ts";
import { useT } from "../lib/i18n.ts";
import {
  COMPOSER_MENU_CLOSE_CLS,
  COMPOSER_MENU_CLS,
  COMPOSER_MENU_HINT_CLS,
  COMPOSER_MENU_ITEM_CLS,
  COMPOSER_MENU_MAIN_CLS,
} from "./composerClasses.ts";
import { MENU_HEADING_CLS } from "./ui/menuClasses.ts";

export const SOURCE_LABEL: Record<SlashCommand["source"], string> = {
  builtin: "Built in",
  user: "User",
  project: "Project",
  skill: "Skills",
  plugin: "Plugins",
};
const ORIGIN_ICON: Record<NonNullable<SlashCommand["origin"]>, LucideIcon> = { user: UserRound, project: FolderGit2, bundled: Package, plugin: Puzzle };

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

/** The composer's suggestion menus above the box: the slash or `@` list, a file list that could not be read, a slash word that matches nothing. */
export function ComposerMenus({
  menuId, trigger, menuOpen, filesFailedShown, slashUnmatched, selectedIndex, atChoices, hasAtSkills, files, filesFailed,
  orderedCommands, groupedBySource, skillTriggers, onPick, onClose,
}: ComposerMenusProps) {
  const t = useT();
  const menuClose = (
    <button type="button" className={COMPOSER_MENU_CLOSE_CLS} aria-label={t("Close suggestions")} title={t("Close suggestions")}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClose}>
      <X aria-hidden="true" />
    </button>
  );
  return <>
    {menuOpen && trigger && (
      <div className={COMPOSER_MENU_CLS}>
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
              const owner = command.origin === undefined ? null : ownerLabel(command.origin);
              const Owner = command.origin === undefined ? null : ORIGIN_ICON[command.origin];
              return (
                <button
                  id={`${menuId}-${index}`}
                  key={`${command.source}:${command.name}`}
                  type="button"
                  className={COMPOSER_MENU_ITEM_CLS}
                  role="option"
                  aria-selected={index === selectedIndex}
                  data-origin={command.origin}
                  title={command.description.trim() !== "" ? command.description : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPick(command, trigger)}
                >
                  {Owner !== null && <Owner aria-hidden="true" />}
                  <span className={COMPOSER_MENU_MAIN_CLS}>{prefix}{command.name}</span>
                  {owner !== null && <span className="visually-hidden">{owner}</span>}
                  <span className={`${COMPOSER_MENU_HINT_CLS}${command.origin !== undefined ? " [@media(max-width:480px)]:pl-[calc(var(--icon-size-md)+var(--space-2))]" : ""}`}>{withSource && owner === null ? `${t(SOURCE_LABEL[command.source])}${description ? " · " : ""}` : ""}{description}</span>
                </button>
              );
            };
            if (trigger.kind === "file") {
              return <>
                {atChoices.length > 0 && (
                  <div className="composer-menu-group contents">
                    <div className={MENU_HEADING_CLS}>{t("Skills")}</div>
                    {atChoices.map((command, index) => row(command, index, "@", false))}
                  </div>
                )}
                {(files.length > 0 || filesFailed) && (
                  <div className="composer-menu-group contents">
                    <div className={MENU_HEADING_CLS}>{t("Files")}</div>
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
                    {filesFailed && files.length === 0 && <p className="chat-inline-state chat-inline-error">{t("Couldn't load suggestions. Keep typing to try again.")}</p>}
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
                  <div className={MENU_HEADING_CLS}>{groupLabel(group)}</div>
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
          <div className={MENU_HEADING_CLS}>{t("Files")}</div>
          <p className="chat-inline-state chat-inline-error">{t("Couldn't load suggestions. Keep typing to try again.")}</p>
        </div>
      </div>
    )}

    {slashUnmatched && (
      <div className={COMPOSER_MENU_CLS}>
        {menuClose}
        <div className="composer-menu-group contents">
          <div className={MENU_HEADING_CLS}>{t("Slash commands")}</div>
          <p className="chat-inline-state" role="status">{t("No command matches. Keep typing, or change the word.")}</p>
        </div>
      </div>
    )}
  </>;
}
