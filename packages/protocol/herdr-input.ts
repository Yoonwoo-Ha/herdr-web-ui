/**
 * What the browser and the server both write into a herdr pane for the person typing, kept in one place so the two cannot
 * disagree: the server must not import apps/web/src/ (apps/host/conventions.test.ts), and the browser needs the same values.
 */

/**
 * Lines herdr scrolls a pane per wheel report: its `ui.mouse_scroll_lines` default. The browser
 * cannot read the PC's herdr config, so a changed value only changes how far one report goes.
 */
export const HERDR_MOUSE_SCROLL_LINES = 3;

/**
 * Ctrl+Enter for a program on a native Windows pane that reads the console's keys, as the key record herdr's own Windows
 * client writes for the real key: win32-input-mode (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`), press then release, VK_RETURN 13, scan
 * code 28, the LF that Ctrl+Enter types (10), LEFT_CTRL_PRESSED (8), one repeat. herdr's own key name `ctrl+enter` carries
 * no such record: into a pane that asked for no keyboard protocol herdr 0.9.5 types it as a plain CR. Typed as raw text
 * (`pane.send_text`, a control session's `terminal.input`) this reads as the real key. A program that reads text gets the
 * LF of it alone, which is a line break to Claude Code: CLAUDE_CTRL_ENTER.
 */
export const WINDOWS_CTRL_ENTER = "\u001b[13;28;10;1;8;1_\u001b[13;28;10;0;8;1_";

/**
 * Ctrl+Enter for Claude Code on a native Windows pane, typed as raw text. ConPTY hands it to the program as it is, and
 * Claude reads it whether or not its terminal has a keyboard protocol on (2.1.330 to 2.1.354, herdr 0.9.3 and 0.9.5).
 */
export const CLAUDE_CTRL_ENTER = "\u001b[13;5u";
