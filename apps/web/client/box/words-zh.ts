import { megabytes } from "./megabytes.ts";
import type { Words } from "./words.ts";

export const zh: Words = {
  marks: { new: "新文件", changed: "自上次提交后有更改" },
  show: "显示", files: "文件", changesTab: "更改", documents: "文档", documentsOnly: "仅文档", noDocuments: "此文件夹中没有 Markdown 文件。", firstDocuments: (n) => `只查找了前 ${n} 个文档。其余的请打开下级文件夹查看。`, homeFolder: "主文件夹", readAgain: "刷新列表", openFiles: "已打开的文件", closeFile: (name) => `关闭 ${name}`,
  compare: "比较", staged: "已暂存", commits: "提交", branch: "分支", fromCommit: "起始提交", toCommit: "目标提交", baseBranch: "比较的分支", mainBranch: "主分支", foldAround: "更改前后只显示一行", nameCommit: "请填写起始提交，然后按“比较”。", noBranch: "无分支", hideTests: "隐藏测试文件", showTests: "显示测试文件", noTests: "这里没有测试文件", testsHidden: (n) => `已隐藏 ${n} 个测试文件`, onlyTests: "这里仅更改了测试文件。",
  foldAll: "折叠所有文件夹", unfoldAll: "展开所有文件夹", oneColumn: "上下显示", twoColumns: "并排显示", noRoom: "并排显示需要更宽的区域", findInLines: "在这些行中查找", previous: "上一个匹配", nextMatch: "下一个匹配", closeSearch: "关闭搜索", noMatch: "无匹配", matchOf: (n, all) => `${n} / ${all}`, copyPatch: "复制补丁", emptyFile: "此文件为空。",
  findFile: "按名称查找文件", newFile: "新建文件", newFolder: "新建文件夹", make: "创建", nameOfNew: "名称，或 文件夹/名称", showHidden: "显示隐藏文件", hideHidden: "不显示隐藏文件", onlyHidden: "只有隐藏文件",
  notMade: "无法创建。", noneNamed: "没有匹配的文件。", severalNamed: (name, isFolder) => `有多个名为 ${name} 的${isFolder ? "文件夹" : "文件"}：`, moreNamed: "还有更多。", bestNamed: (n) => `只查看最匹配的 ${n} 个。请输入更多名称内容。`, emptyFolder: "空",
  openFile: (name) => `打开 ${name}`, notCommitted: "工作区更改", comparedWith: (main) => `与 ${main} 比较`, viewed: "已查看", viewedFile: (name) => `已查看：${name}`, seenOf: (n, all) => `已查看 ${n} / ${all}`, nothingChanged: "没有任何更改。", reading: "阅读", source: "源代码", contents: "目录", longToRead: "排版耗时过长，因此显示源文本。", noWrap: "不自动换行",
  page: "页面", scriptsOff: "此页面的脚本已关闭。", scriptsSend: "脚本运行时，此页面可以把自身内容及其文件夹中的文件发送出去。", runScripts: "运行脚本", tookKeyboard: "此页面抢占了键盘输入，脚本已再次关闭。",
  longToColour: "内容过长，未以颜色显示。",
  onlyBeginning: (here, all) => `仅显示 ${megabytes(all, Math.ceil)} 中的前 ${megabytes(here, Math.round)}。要阅读全部内容，请下载文件。`,
  noLine: (line, all) => `此文件共 ${all} 行，没有第 ${line} 行。`, notShownHere: (line) => `第 ${line} 行不在这里显示的部分中。`,
  pageOf: (n, all) => `第 ${n}/${all} 页`, goToPage: (n) => `转到第 ${n} 页`, firstPages: (n) => `仅显示前 ${n} 页。`, pictureLeftOut: "此页上的一张图片太大，无法显示。", pageNotShown: "无法显示此页。",
  copyPath: "复制路径", download: "下载", openAlone: "在新标签页中打开", openRaw: "打开原始文件", copyLink: "复制链接", large: "放大显示", besidePane: "在窗格旁显示", reopenBox: "重新打开刚关闭的内容", notShown: "Ovis 无法显示此文件。", unchanged: (n) => `${n} 行未更改`,
  downloading: "正在下载…",
  downloaded: { saved: "已保存到“下载”。", again: "文件已收到。请再按一次“下载”。", too_large: "文件太大，无法保存到手机。请在电脑上下载。", update: "请更新 Ovis 应用以下载文件。", failed: "无法保存文件。" },
  lineAt: { added: (n) => `新增行 ${n}`, removed: (n) => `删除行 ${n}`, unchanged: (n) => `未更改行 ${n}` }, pickLine: "选择要添加备注的行。",
  pickByKeys: "用方向键选择，按 Enter 书写。", addNote: "添加备注", note: "备注", aboutThisLine: "关于这一行，Agent 需要知道什么？", addToMessage: "添加到下一条消息",
  noteAdded: (chat) => `备注已添加，会放在发给“${chat}”的下一条消息开头。`, noteNotKept: "无法在此设备上保存此备注。", viewLarger: "放大查看", onItsOwn: "在下方单独显示", closeAll: "全部关闭", pin: "固定在这里", unpin: "取消固定",
  widthOfBoxes: "区域宽度。拖动可调整，双击恢复", heightOfBoxes: "上下区域的高度。拖动可调整，双击平分", reload: "重新加载", whichPage: "此电脑上的地址", onlyLocalPages: "这里只能打开此电脑提供的页面，例如 localhost:5173。",
  notFramed: "此页面使用 http，而 Ovis 通过 https 打开，浏览器不会在其中显示它。", onOtherPc: (name) => `只有 ${name} 自己能访问此页面。`, inBrowserOf: (name) => `在 ${name} 的浏览器中打开`, showsNoPage: (name) => `${name} 上的 Ovis 版本太旧，无法在这里显示网页。请先更新它。`, save: "保存", saving: "正在保存…",
  notSaved: "未能保存。", dropEdit: "放弃你的更改？", changedMeanwhile: "期间电脑上的此文件已被更改。要保留哪一份？", yours: "你的更改", onThePc: "电脑上的内容",
  fromLine: (n) => `从第 ${n} 行起`, putMine: "用我的版本覆盖", takeTheirs: "使用电脑上的版本，放弃我的修改", goOnEditing: "继续编辑", helper: "助手",
  folderAbove: "上级文件夹", andMore: "还有更多。",
  noFile: {
    connection: "没有连接。", failed: "无法读取。", not_found: "没有这个文件。", secret: "Ovis 不会打开密钥、密码及其自身的记录。", too_large: "文本太长，无法在这里显示。",
    not_allowed: "电脑不允许此操作。", exists: "已有同名的内容。", invalid: "这个名称不能用于文件或文件夹。", linked: "此文件在磁盘上还有另一个名称，因此 Ovis 不会打开它。", older: "此电脑上的 Ovis 版本太旧，无法比较。请先更新它。", no_commit: "此仓库中没有这个提交。", no_file: "这不是普通文件。", moved: "文件刚刚被替换。请重试。",
    outside: "只能编辑此终端文件夹之内的文件。", git_unavailable: "此电脑未安装 git。", no_repository: "此文件夹不在 Git 仓库中。", not_trusted: "此文件夹属于其他用户，因此 Git 不信任它。", no_base: "此仓库没有可供比较的主分支。", no_shared: "该分支与当前分支没有共同的历史。", too_slow: "Git 未能及时响应。", read_only: "此设备只能查看。", drive_only: "只有已登录的设备才能执行此操作。", elsewhere: "这台电脑通过 herdr-core 连接，因此无法在此对其文件执行此操作。",
    ovis_missing: "此文件所在的电脑通过 herdr-core 连接：只有当那台电脑也在运行 Ovis 时才能在此打开，但未找到 Ovis。", ovis_off: "此文件所在的电脑没有运行 Ovis。请在那台电脑上启动它，然后即可打开。", ovis_old: "此文件所在电脑的 Ovis 版本太旧，无法在此打开。请先更新那台电脑上的 Ovis。",
  },
};
