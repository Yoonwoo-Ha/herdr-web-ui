<p align="center">
  <img src="apps/web/public/icons/icon-192.png" alt="Ovis" width="100">
</p>

<h1 align="center">Ovis</h1>

<p align="center">
  <strong>Your coding agents, on desktop, phone and browser.</strong>
  <br>
  Chat with Claude Code, Codex and other agents running on your computer, and answer them with a tap.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-666666?labelColor=333333" alt="MIT license"></a>
  <a href="https://github.com/ovis-sh/ovis/releases/latest"><img src="https://img.shields.io/github/v/release/ovis-sh/ovis?label=release&labelColor=333333&color=666666" alt="Latest release"></a>
  <a href="https://github.com/ovis-sh/ovis/stargazers"><img src="https://img.shields.io/github/stars/ovis-sh/ovis?labelColor=333333&color=666666&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/herdrdev/herdr"><img src="https://img.shields.io/badge/herdr-0.9.3%2B-666666?labelColor=333333" alt="herdr 0.9.3+"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
  <br>
  <a href="https://ovis.sh/">website</a> ·
  <a href="#install">install</a> ·
  <a href="https://ovis.sh/demo/">demo</a> ·
  <a href="docs/guide.md">docs</a> ·
  <a href="https://ovis.sh/discord">discord</a>
</p>

<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/desktop-and-phone.webp" width="830" alt="Ovis in a desktop browser and on a phone. The desktop shows a sidebar of workspaces and agents beside a Claude Code conversation read as a chat. The phone shows a Codex pane asking Allow command? for git push origin feat/export-guard, with Yes, Yes and don't ask again for git push, and No as the choices."></a>
</p>

Ovis runs on the computer where your agents work, and your phone or any browser connects to it. It is built on [herdr](https://github.com/herdrdev/herdr) and can show the same live terminals as herdr and the [Herdr app](https://herdr.dev/download/), so they work side by side. [How they fit together →](docs/guide.md#how-ovis-fits-with-herdr)

## Install

**With the app:** download it for [Mac with Apple silicon](https://ovis.sh/Ovis-mac-arm64.dmg), [Mac with Intel](https://ovis.sh/Ovis-mac-x64.dmg), [Windows](https://ovis.sh/Ovis-win-x64.exe) or Linux ([.deb](https://ovis.sh/Ovis-linux-x64.deb), [AppImage](https://ovis.sh/Ovis-linux-x64.AppImage)), open it and choose **This computer**. It sets Ovis up, and answers your agents from the tray. Where Ovis is installed already, it opens that one. [The desktop app →](docs/guide.md#the-desktop-app)

**In a terminal,** in three steps:

1. **Install:** `curl -fsSL https://ovis.sh/install.sh | sh` on Linux or macOS, or `irm https://ovis.sh/install.ps1 | iex` in PowerShell on Windows.
2. **Open** http://127.0.0.1:7317 (on a PC with a desktop, the installer opens it for you).
3. **Runtime:** on a fresh Linux or macOS install the installer sets up herdr-core (with the Herdr app, its own), unless herdr or an earlier Ovis plugin is there, which keeps herdr; the Herdr app with no answering herdr-core also keeps herdr and never makes it download one. On Windows the installer keeps herdr unless herdr-core is installed and herdr is not, and Ovis started there any other way stays on herdr. **Settings > Runtime** shows which one runs and, on supported releases, changes it.

**On your phone:** the iPhone app is on the [App Store](https://apps.apple.com/app/id6824664162) and the Android app is on [Google Play](https://play.google.com/store/apps/details?id=sh.ovis.app) (or as a signed [GitHub APK / Obtainium](docs/guide.md#android-apk-without-google-play)). It opens on **Connect a PC**. [Phone setup →](docs/guide.md#on-your-phone)

<a href="https://apps.apple.com/app/id6824664162"><img src="ovis-site/assets/app-store/badge-en.svg" alt="Download on the App Store" height="48"></a> <a href="https://play.google.com/store/apps/details?id=sh.ovis.app"><img src="ovis-site/assets/google-play/badge-en.svg" alt="Get it on Google Play" height="48"></a>

## Your PCs, anywhere

Sign in to your Ovis account with GitHub, Google or Apple (your first sign-in makes it), and the computers in it show up on your other devices: the iPhone and Android apps, and any browser at [app.ovis.sh](https://app.ovis.sh). The apps connect directly when they share a Wi-Fi or Tailscale with the computer; otherwise, and in a browser, they go through the Ovis relay, end-to-end encrypted, with nothing to set up on your network. [How accounts work →](docs/guide.md#through-an-account)

- **Add a computer.** On it, open **Settings → PCs & devices → Connect** and turn on the Ovis relay, then sign in under **Account** and choose **Add this PC**.
- **Add a phone or another device.** Sign in to the same account on it and open the computer. Nothing to approve: the sign-in lets it in. **Remove**, under **Settings → PCs & devices → Manage account**, takes a lost device out of every computer it reached through the account; a pairing made with a code is removed on that computer.
- **Without an account.** Tailscale or your Wi-Fi work too: **Address · Link** on the phone's first page, or **Connect → Add PC** on the desktop. [Remote PCs →](docs/guide.md#remote-pcs)

## Features

- **Agents as a chat.** Claude Code, Codex and [more](docs/guide.md#supported-agents), with a turn's commands and edits folded into one line.
- **Answers with a tap.** Approvals and questions arrive as cards.
- **Push alerts.** Even with the app closed.
- **The real terminal, one click away.** With a key bar on phones.
- **New agents from anywhere.** In a folder you pick, from the desktop or the phone.
- **Every workspace in one list.** Your other PCs too, over the relay, over SSH or by address.

[All features →](docs/guide.md#features)

<details>
<summary>Watch it in motion (a 25-second clip)</summary>
<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/hero.webp" alt="Screen recording of Ovis on the demo: in a desktop browser, a follow-up is sent to Claude Code and its turn streams in step by step; then the desktop and a phone side by side, where Codex asks Allow command? for git push origin feat/export-guard, Yes is tapped on the phone and the card closes on both screens; then a click on the release tab opens a shell pane as a live terminal running git log and bun test."></a>
  <br>
  <sub>Recorded on the <a href="https://ovis.sh/demo/">demo</a>, which runs in your browser.</sub>
</p>
</details>

**Limits:** your computer has to be on and reachable (the Ovis relay, Tailscale, a VPN or an SSH tunnel). Chat is complete for Claude Code and thinner for other agents; the real terminal always works. On Windows, the one-line install starts on herdr until you switch to the Herdr app's terminals in **Settings → Runtime**.

**Privacy:** sessions stay on your computer, and no account is needed. The relay is end-to-end encrypted ([trust model](docs/relay.md#trust-model)). Anonymous usage counts are on by default; **Settings → About** or `OVIS_TELEMETRY=0` turns them off ([what is sent](docs/guide.md#anonymous-usage-counts)).

## Documentation

- **[User guide](docs/guide.md):** [quick start](docs/guide.md#quick-start) · [supported agents](docs/guide.md#supported-agents) · [phone](docs/guide.md#on-your-phone) · [remote PCs](docs/guide.md#remote-pcs) · [configuration](docs/guide.md#configuration) · [FAQ](docs/guide.md#faq)
- **[INSTALL.md](INSTALL.md):** the one-line install, step by step.
- **[Set up a PC with a coding agent](docs/agent-setup.md):** one sentence to paste, and the [skill](skills/ovis-setup/SKILL.md) the agent follows to install Ovis and add the PC to your account.
- **[Ovis workspace skill](skills/ovis-workspace/SKILL.md):** an agent in an Ovis terminal finds its own pane, lists what is open, opens a tab and splits a pane with `ovis sdk call`, and leaves the tabs you opened alone.
- **[Demo](https://ovis.sh/demo/)** · **[Changelog](CHANGELOG.md)**

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks, with [development](docs/development.md) and [SECURITY.md](SECURITY.md). Coding agents install Ovis for someone with [INSTALL.md](INSTALL.md), and set up a PC and add it to an account with the [ovis-setup skill](skills/ovis-setup/SKILL.md).

## Thanks

Built on [herdr](https://github.com/herdrdev/herdr), with inspiration from [chatmux](https://github.com/devswha/chatmux), and powered by [libghostty](https://github.com/ghostty-org/ghostty), [React](https://react.dev), [Bun](https://bun.sh) and [Lucide](https://lucide.dev). Thanks to everyone who has contributed, including [@Yoonwoo-Ha](https://github.com/Yoonwoo-Ha), and to [@sanguneo](https://github.com/sanguneo), who helped design the icon and the website.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). Ovis is applying for it, so the Windows programs are not signed yet. [The policy](docs/code-signing.md) says what is signed, who approves it and what Ovis sends.

## License

[MIT](LICENSE). Copyright © 2026 devswha.
