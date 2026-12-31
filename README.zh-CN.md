<p align="center">
  <img src="apps/web/public/icons/icon-192.png" alt="Ovis" width="100">
</p>

<h1 align="center">Ovis</h1>

<p align="center">
  <strong>你的编程智能体，在桌面、手机和浏览器上。</strong>
  <br>
  与在你电脑上运行的 Claude Code、Codex 等智能体聊天，轻点一下即可回答。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-666666?labelColor=333333" alt="MIT license"></a>
  <a href="https://github.com/ovis-sh/ovis/releases/latest"><img src="https://img.shields.io/github/v/release/ovis-sh/ovis?label=release&labelColor=333333&color=666666" alt="Latest release"></a>
  <a href="https://github.com/ovis-sh/ovis/stargazers"><img src="https://img.shields.io/github/stars/ovis-sh/ovis?labelColor=333333&color=666666&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/herdrdev/herdr"><img src="https://img.shields.io/badge/herdr-0.9.3%2B-666666?labelColor=333333" alt="herdr 0.9.3+"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
  <br>
  <a href="https://ovis.sh/">官网</a> ·
  <a href="#install">安装</a> ·
  <a href="https://ovis.sh/demo/">演示</a> ·
  <a href="docs/guide.md">文档</a> ·
  <a href="https://ovis.sh/discord">Discord</a>
</p>

<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/desktop-and-phone.webp" width="830" alt="桌面浏览器和手机上的 Ovis。桌面上，工作区和智能体列表旁边是以聊天形式显示的 Claude Code 对话。手机上，Codex 通过 Allow command? 卡片询问是否运行 git push origin feat/export-guard，选项为 Yes、Yes and don't ask again for git push 和 No。"></a>
</p>

Ovis 运行在智能体所在的那台电脑上，手机或任意浏览器都可以连接到它。它基于 [herdr](https://github.com/herdrdev/herdr) 构建，能显示你在 herdr 或 [Herdr 应用](https://herdr.dev/download/)里看到的同一批实时终端，所以两者可以同时使用。[它们之间的关系 →](docs/guide.md#how-ovis-fits-with-herdr)

<a id="install"></a>

## 安装

**用应用安装：** 下载适用于 [Apple 芯片 Mac](https://ovis.sh/Ovis-mac-arm64.dmg), [Intel Mac](https://ovis.sh/Ovis-mac-x64.dmg), [Windows](https://ovis.sh/Ovis-win-x64.exe) 或 Linux（[.deb](https://ovis.sh/Ovis-linux-x64.deb)、[AppImage](https://ovis.sh/Ovis-linux-x64.AppImage)）的版本，打开后选择 **这台电脑**。应用会准备好 Ovis，你可以直接在托盘里回答 Agent。已经装有 Ovis 的电脑，应用会直接打开它。[桌面应用 →](docs/guide.md#the-desktop-app)

**在终端里，** 三步：

1. **安装：** Linux 或 macOS 上运行 `curl -fsSL https://ovis.sh/install.sh | sh`，Windows 上在 PowerShell 里运行 `irm https://ovis.sh/install.ps1 | iex`。
2. **打开：** http://127.0.0.1:7317（有桌面的电脑上，安装程序会替你打开）。
3. **运行时：** 在 Linux 和 macOS 上全新安装时安装并使用 herdr-core（有 Herdr 应用时用它自带的）；只要已有 herdr 或以前装过的 Ovis 插件，就继续用 herdr。有 Herdr 应用但它的 herdr-core 没有响应时也用 herdr，不会去下载 herdr-core。在 Windows 上，除非装了 herdr-core 而没有 herdr，安装程序都用 herdr，用其他方式启动的 Ovis 也用 herdr。在 **设置 > 运行时** 里可以看到当前用的是哪一个，在受支持的版本上也可以更改。

**在手机上：** iPhone 应用已在 [App Store](https://apps.apple.com/app/id6824664162) 上架，Android 应用已在 [Google Play](https://play.google.com/store/apps/details?id=sh.ovis.app) 上架（也可通过签名的 [GitHub APK / Obtainium](docs/guide.md#android-apk-without-google-play) 安装）。打开应用就是 **连接你的电脑** 页面。[手机设置 →](docs/guide.md#on-your-phone)

<a href="https://apps.apple.com/app/id6824664162"><img src="ovis-site/assets/app-store/badge-zh.svg" alt="在 App Store 下载" height="48"></a> <a href="https://play.google.com/store/apps/details?id=sh.ovis.app"><img src="ovis-site/assets/google-play/badge-zh.svg" alt="去 Google Play 商店下载" height="48"></a>

## 随时随地访问你的电脑

用 GitHub、Google 或 Apple 登录你的 Ovis 账户（第一次登录即创建账户），账户里的电脑就会出现在你的其他设备上：iPhone 和 Android 应用，以及任意打开 [app.ovis.sh](https://app.ovis.sh) 的浏览器。应用与电脑在同一 Wi-Fi 或 Tailscale 上时直接连接；否则以及在浏览器中，通过端到端加密的 Ovis 中继连接，网络上无需任何设置。[账户如何工作 →](docs/guide.md#through-an-account)

- **添加电脑。** 在这台电脑上打开 **设置 → 电脑和设备 → 连接**，开启 Ovis 中继，然后在 **账号** 中登录并选择 **添加这台电脑**。
- **添加手机或其他设备。** 在该设备上登录同一账户并打开电脑。无需批准，登录就是钥匙。丢失的设备可在 **设置 → 电脑和设备 → 管理账号** 中用 **移除** 从账号的所有电脑移除。用配对码建立的配对需在那台电脑上移除。
- **不用账户。** 也可以用 Tailscale 或同一 Wi-Fi：在手机首页的 **地址 · 链接** 中输入地址，在桌面上选 **连接 → 添加电脑**。[远程电脑 →](docs/guide.md#remote-pcs)

## 功能

- **以聊天方式使用智能体。** Claude Code、Codex [等](docs/guide.md#supported-agents)。每一轮的命令和修改会折叠成一行。
- **审批和提问以卡片呈现。** 轻点即可回答。
- **推送通知。** 应用关闭时也能收到。
- **真正的终端，一键即达。** 手机上还有按键栏。
- **随时随地启动新智能体。** 在桌面或手机上选好文件夹即可。
- **所有工作区，一个列表。** 也包括通过中继或地址连接的你的其他电脑。

[全部功能 →](docs/guide.md#features)

<details>
<summary>看看实际操作（25 秒的录屏）</summary>
<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/hero.webp" alt="在演示中录制的 Ovis 画面：在桌面浏览器中向 Claude Code 发送后续消息后，它的这一轮逐步展开；接着桌面和手机并排出现，Codex 通过 Allow command? 卡片询问是否运行 git push origin feat/export-guard，在手机上点按 Yes 后两个屏幕上的卡片同时关闭；最后点击 release 标签页，一个 shell 窗格作为运行 git log 和 bun test 的真正终端打开。"></a>
  <br>
  <sub>录制自可在浏览器中运行的<a href="https://ovis.sh/demo/">演示</a>。</sub>
</p>
</details>

**限制：** 你的电脑需要开着并且能被访问（Ovis 中继、Tailscale、VPN 或 SSH 隧道）。聊天功能在 Claude Code 上是完整的，在其他智能体上要少一些；真正的终端始终可用。在 Windows 上，一行安装命令会先使用 herdr，可以在 **设置 → 运行时** 中切换到 Herdr 应用的终端。

**隐私：** 会话留在你的电脑上，不需要账户。中继采用端到端加密（[信任模型](docs/relay.md#trust-model)）。匿名使用计数默认启用，可在 **设置 → 关于** 中关闭，或设置 `OVIS_TELEMETRY=0`（[发送哪些内容](docs/guide.md#anonymous-usage-counts)）。

## 文档

- **[用户指南](docs/guide.md)：** [快速入门](docs/guide.md#quick-start) · [支持的智能体](docs/guide.md#supported-agents) · [手机](docs/guide.md#on-your-phone) · [远程电脑](docs/guide.md#remote-pcs) · [配置](docs/guide.md#configuration) · [常见问题](docs/guide.md#faq)
- **[INSTALL.md](INSTALL.md)：** 一行安装命令的分步说明。
- **[用编程智能体设置电脑](docs/agent-setup.md)：** 一句可直接粘贴的话，以及智能体安装 Ovis 并把电脑加入你账户时遵循的 [Skill](skills/ovis-setup/SKILL.md)。
- **[Ovis 工作区 Skill](skills/ovis-workspace/SKILL.md)：** 在 Ovis 终端里运行的智能体用 `ovis sdk call` 找到自己的窗格、列出已打开的内容、打开标签页并拆分窗格，不会动你打开的标签页。
- **[演示](https://ovis.sh/demo/)** · **[更新日志](CHANGELOG.md)**

文档以英文撰写。

## 参与贡献

环境准备和检查步骤见 [CONTRIBUTING.md](CONTRIBUTING.md)，另可参考[开发文档](docs/development.md)和 [SECURITY.md](SECURITY.md)。编程智能体在帮人安装时遵循 [INSTALL.md](INSTALL.md)，设置电脑并加入账户时遵循 [ovis-setup Skill](skills/ovis-setup/SKILL.md)。

## 致谢

本项目基于 [herdr](https://github.com/herdrdev/herdr) 构建，灵感来自 [chatmux](https://github.com/devswha/chatmux)，并使用了 [libghostty](https://github.com/ghostty-org/ghostty)、[React](https://react.dev)、[Bun](https://bun.sh) 和 [Lucide](https://lucide.dev)。感谢所有贡献者，包括 [@Yoonwoo-Ha](https://github.com/Yoonwoo-Ha)，也感谢帮助设计图标和网站的 [@sanguneo](https://github.com/sanguneo)。

## 代码签名政策 (Code signing policy)

正在申请由 [SignPath.io](https://about.signpath.io) 提供的免费代码签名和 [SignPath Foundation](https://signpath.org) 的证书，Windows 程序目前尚未签名。签名哪些程序、由谁批准、Ovis 会发送什么，见[政策](docs/code-signing.md)。

## 许可证

[MIT](LICENSE). Copyright © 2026 devswha.
