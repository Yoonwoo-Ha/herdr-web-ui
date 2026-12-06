/**
 * What the browser and the server both write into a herdr pane for the person typing, kept in one place so the two cannot
 * disagree: the server must not import src/ (server/conventions.test.ts), and the browser needs the same values.
 */

/**
 * Lines herdr scrolls a pane per wheel report: its `ui.mouse_scroll_lines` default. The browser
 * cannot read the PC's herdr config, so a changed value only changes how far one report goes.
 */
export const HERDR_MOUSE_SCROLL_LINES = 3;

/**
 * Ctrl+Enter for a program on a native Windows pane, as the console key record herdr's own Windows client writes for the
 * real key: win32-input-mode (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`), press then release, VK_RETURN 13, scan code 28, the LF that
 * Ctrl+Enter types (10), LEFT_CTRL_PRESSED (8), one repeat. herdr's own key name `ctrl+enter` carries no such record: into a
 * pane that asked for no keyboard protocol (Claude Code on Windows) herdr 0.9.5 types it as a plain CR, which Claude Code
 * queues instead of sending now. Typed as raw text (`pane.send_text`, a control session's `terminal.input`) this reads as
 * the real key.
 */
export const WINDOWS_CTRL_ENTER = "\u001b[13;28;10;1;8;1_\u001b[13;28;10;0;8;1_";
