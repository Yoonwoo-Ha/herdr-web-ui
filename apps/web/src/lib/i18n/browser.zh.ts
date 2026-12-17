/**
 * Simplified Chinese for the keys only the browser panel files use:
 * components/BrowserPanelFacts.tsx.
 * Register and fixed terms follow ../i18n.zh.ts; a key another feature also uses goes there.
 */
export const BROWSER_ZH: Record<string, string> = {
  "About this page": "关于此页面",
  "Served by": "提供页面的电脑",
  "{pc}, over SSH": "{pc}（通过 SSH 连接）",
  "Shown in": "显示位置",
  "This window, with this browser's own cookies and sign-ins": "此窗口，使用此浏览器自己的 Cookie 和登录状态",
  "Held by tab": "所属标签页",
  "{tab} in {workspace}": "{workspace} 中的 {tab}",
  "None: this window alone shows it": "无，仅在此窗口中显示",
  "Closing it": "关闭后",
  "Closes the page in this window. What serves the page keeps running.": "在此窗口中关闭页面。提供页面的服务器继续运行。",
  "Ends the page for that tab, and closes the SSH port Ovis opened for it once nothing else shows that port. What serves the page keeps running.": "结束该标签页的页面；如果没有其他页面使用该端口，还会关闭 Ovis 为它打开的 SSH 端口。提供页面的服务器继续运行。",
  "Ends the page for that tab. What serves the page keeps running.": "结束该标签页的页面。提供页面的服务器继续运行。",
  "Opening {address} on {pc}…": "正在打开 {pc} 上的 {address}…",
  "This page was closed.": "此页面已关闭。",
  "{pc} already keeps as many pages as Ovis shows for one PC. Close one first.": "{pc} 上打开的页面已达到一台电脑的上限。请先关闭一个。",
  "Ovis shows pages of this PC and of PCs connected over SSH. {pc} is reached another way.": "Ovis 只能显示此电脑和通过 SSH 连接的电脑上的页面。{pc} 是通过其他方式连接的。",
  "A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address.": "电脑 localhost 上的页面无法通过中继显示。请用该电脑自己的地址打开 Ovis。",
  "This page is forwarded to the PC that runs Ovis. Open Ovis on that PC to see it.": "此页面会转发到运行 Ovis 的电脑。在那台电脑上打开 Ovis 即可查看。",
  "Ovis could not open an SSH port to {pc} for this page.": "无法为此页面打开到 {pc} 的 SSH 端口。",
  "The pane this page was opened from is closed.": "打开此页面的窗格已关闭。",
  "{pc} is disconnected.": "{pc} 已断开连接。",
  "Only the owner's own signed-in or paired devices can open a page of an SSH PC.": "只有所有者自己登录或配对的设备才能打开 SSH 电脑上的页面。",
  "Update Ovis to open pages of other PCs.": "更新 Ovis 后才能打开其他电脑上的页面。",
  "The page could not be opened.": "无法打开页面。",
};
