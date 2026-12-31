<p align="center">
  <img src="apps/web/public/icons/icon-192.png" alt="Ovis" width="100">
</p>

<h1 align="center">Ovis</h1>

<p align="center">
  <strong>코딩 에이전트를 데스크톱, 휴대폰, 브라우저에서.</strong>
  <br>
  내 컴퓨터에서 돌아가는 Claude Code, Codex 같은 에이전트와 채팅하고, 탭 한 번으로 답합니다.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-666666?labelColor=333333" alt="MIT license"></a>
  <a href="https://github.com/ovis-sh/ovis/releases/latest"><img src="https://img.shields.io/github/v/release/ovis-sh/ovis?label=release&labelColor=333333&color=666666" alt="Latest release"></a>
  <a href="https://github.com/ovis-sh/ovis/stargazers"><img src="https://img.shields.io/github/stars/ovis-sh/ovis?labelColor=333333&color=666666&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/herdrdev/herdr"><img src="https://img.shields.io/badge/herdr-0.9.3%2B-666666?labelColor=333333" alt="herdr 0.9.3+"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <strong>한국어</strong>
  <br>
  <a href="https://ovis.sh/">웹사이트</a> ·
  <a href="#install">설치</a> ·
  <a href="https://ovis.sh/demo/">데모</a> ·
  <a href="docs/guide.md">문서</a> ·
  <a href="https://ovis.sh/discord">디스코드</a>
</p>

<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/desktop-and-phone.webp" width="830" alt="데스크톱 브라우저와 휴대폰에서 본 Ovis. 데스크톱에는 워크스페이스와 에이전트 목록 옆에 Claude Code와의 대화가 채팅으로 보이고, 휴대폰에는 Codex가 git push origin feat/export-guard를 실행해도 되는지 묻는 Allow command? 카드가 Yes, Yes and don't ask again for git push, No 선택지와 함께 보입니다."></a>
</p>

Ovis는 에이전트가 돌아가는 바로 그 컴퓨터에서 실행되고, 휴대폰이나 어느 브라우저에서든 그 컴퓨터에 접속합니다. [herdr](https://github.com/herdrdev/herdr) 위에서 만들었고, herdr나 [Herdr 앱](https://herdr.dev/download/)에서 보는, 지금 돌아가는 바로 그 터미널을 보여 줄 수 있어 함께 쓰면 됩니다. [서로 어떻게 맞물리는지 →](docs/guide.md#how-ovis-fits-with-herdr)

<a id="install"></a>

## 설치

**앱으로:** [Apple Silicon Mac](https://ovis.sh/Ovis-mac-arm64.dmg), [Intel Mac](https://ovis.sh/Ovis-mac-x64.dmg), [Windows](https://ovis.sh/Ovis-win-x64.exe), Linux([.deb](https://ovis.sh/Ovis-linux-x64.deb), [AppImage](https://ovis.sh/Ovis-linux-x64.AppImage))용을 내려받아 열고 **이 컴퓨터**를 고르세요. Ovis를 알아서 준비하고, 트레이에서 바로 에이전트에게 답할 수 있습니다. 이미 Ovis가 설치된 PC에서는 그 Ovis를 엽니다. [데스크톱 앱 →](docs/guide.md#the-desktop-app)

**터미널에서,** 세 단계로:

1. **설치:** Linux나 macOS에서는 `curl -fsSL https://ovis.sh/install.sh | sh`, Windows에서는 PowerShell에서 `irm https://ovis.sh/install.ps1 | iex`.
2. **열기:** http://127.0.0.1:7317 (화면이 있는 PC라면 설치 프로그램이 대신 열어 줍니다).
3. **런타임:** Linux와 macOS에 새로 설치하면 herdr-core를 설치해 씁니다(Herdr 앱이 있으면 그 앱의 것을 씁니다). herdr나 예전에 설치한 Ovis 플러그인이 있으면 herdr를 그대로 씁니다. Herdr 앱이 있어도 그 herdr-core가 응답하지 않으면 herdr를 쓰고, herdr-core를 내려받지 않습니다. Windows에서는 herdr-core만 있고 herdr가 없을 때를 빼고 herdr를 쓰며, 다른 방법으로 시작한 Ovis도 herdr를 씁니다. 어느 쪽인지는 **설정 > 런타임**에서 보고, 지원하는 릴리스에서는 바꿀 수 있습니다.

**휴대폰에서:** iPhone 앱은 [App Store](https://apps.apple.com/app/id6824664162)에, Android 앱은 [Google Play](https://play.google.com/store/apps/details?id=sh.ovis.app)에 있습니다(또는 서명된 [GitHub APK / Obtainium](docs/guide.md#android-apk-without-google-play)). 앱을 열면 **내 PC 연결** 화면이 나옵니다. [휴대폰 설정 →](docs/guide.md#on-your-phone)

<a href="https://apps.apple.com/app/id6824664162"><img src="ovis-site/assets/app-store/badge-ko.svg" alt="App Store에서 다운로드하기" height="48"></a> <a href="https://play.google.com/store/apps/details?id=sh.ovis.app"><img src="ovis-site/assets/google-play/badge-ko.svg" alt="Google Play에서 다운로드" height="48"></a>

## 어디서든 내 PC로

GitHub, Google, Apple 중 하나로 Ovis 계정에 로그인하세요(처음 로그인하면 계정이 만들어집니다). 그러면 계정에 든 컴퓨터가 내 다른 기기에 나타납니다. iPhone과 Android 앱, 그리고 [app.ovis.sh](https://app.ovis.sh)를 연 아무 브라우저에요. 앱은 컴퓨터와 같은 Wi-Fi나 Tailscale에 있으면 바로 연결되고, 그렇지 않을 때와 브라우저에서는 종단 간 암호화된 Ovis 릴레이를 거칩니다. 네트워크에는 따로 설정할 것이 없습니다. [계정이 하는 일 →](docs/guide.md#through-an-account)

- **컴퓨터 추가.** 그 컴퓨터에서 **설정 → PC와 기기 → 연결**을 열어 Ovis 릴레이를 켠 다음, **계정**에서 로그인하고 **이 PC 추가**를 누르세요.
- **휴대폰이나 다른 기기 추가.** 그 기기에서 같은 계정으로 로그인하고 컴퓨터를 여세요. 승인할 것은 없습니다. 로그인이 곧 열쇠입니다. 잃어버린 기기는 **설정 → PC와 기기 → 계정 관리**의 **제거**로 계정의 모든 컴퓨터에서 빼냅니다. 코드로 한 페어링은 그 컴퓨터에서 따로 제거합니다.
- **계정 없이.** Tailscale이나 같은 Wi-Fi로도 됩니다. 휴대폰에서는 첫 화면의 **주소 · 링크**에 주소를 넣고, 데스크톱에서는 **연결 → PC 추가**를 고르세요. [원격 PC →](docs/guide.md#remote-pcs)

## 기능

- **에이전트를 채팅으로.** Claude Code, Codex [등](docs/guide.md#supported-agents). 한 턴의 명령과 수정은 한 줄로 접힙니다.
- **요청과 승인은 카드로.** 탭 한 번으로 답합니다.
- **푸시 알림.** 앱이 닫혀 있어도 옵니다.
- **클릭 한 번이면 실제 터미널.** 휴대폰에는 키 바가 붙습니다.
- **어디서든 새 에이전트 시작.** 데스크톱에서든 휴대폰에서든 폴더만 고르면 됩니다.
- **모든 워크스페이스를 한 목록에.** 릴레이나 주소로 연결한 내 다른 PC까지.

[전체 기능 →](docs/guide.md#features)

<details>
<summary>움직이는 모습 보기 (25초 영상)</summary>
<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/hero.webp" alt="데모에서 녹화한 Ovis 화면: 데스크톱 브라우저에서 Claude Code에 후속 메시지를 보내자 턴이 단계별로 진행되고, 이어서 데스크톱과 휴대폰이 나란히 나와 git push origin feat/export-guard 실행을 묻는 Codex의 Allow command? 카드에서 휴대폰으로 Yes를 누르면 두 화면에서 함께 카드가 닫히고, 마지막으로 release 탭을 누르면 셸 패널이 git log와 bun test를 실행하는 실제 터미널로 열립니다."></a>
  <br>
  <sub>브라우저에서 바로 열리는 <a href="https://ovis.sh/demo/">데모</a>로 녹화했습니다.</sub>
</p>
</details>

**한계:** 내 컴퓨터가 켜져 있고 접속할 수 있는 상태여야 합니다(Ovis 릴레이, Tailscale, VPN, SSH 터널). 채팅 기능은 Claude Code에서 모두 갖춰져 있고, 다른 에이전트에서는 그보다 적습니다. 실제 터미널은 언제나 쓸 수 있습니다. Windows에서 한 줄 설치를 하면 처음에는 herdr로 실행되고, **설정 → 런타임**에서 Herdr 앱의 터미널로 바꿀 수 있습니다.

**개인정보:** 세션은 내 컴퓨터에 남고, 계정 없이 쓸 수 있습니다. 릴레이는 종단 간 암호화됩니다([신뢰 모델](docs/relay.md#trust-model)). 익명 사용 집계는 기본으로 켜져 있고, **설정 → 정보**나 `OVIS_TELEMETRY=0`으로 끕니다([보내는 내용](docs/guide.md#anonymous-usage-counts)).

## 문서

- **[사용자 가이드](docs/guide.md):** [빠른 시작](docs/guide.md#quick-start) · [지원 에이전트](docs/guide.md#supported-agents) · [휴대폰](docs/guide.md#on-your-phone) · [원격 PC](docs/guide.md#remote-pcs) · [설정](docs/guide.md#configuration) · [자주 묻는 질문](docs/guide.md#faq)
- **[INSTALL.md](INSTALL.md):** 한 줄 설치를 단계별로.
- **[코딩 에이전트로 PC 설정하기](docs/agent-setup.md):** 붙여 넣을 문장 하나와, 에이전트가 Ovis를 설치하고 PC를 내 계정에 추가할 때 따르는 [스킬](skills/ovis-setup/SKILL.md).
- **[Ovis 워크스페이스 스킬](skills/ovis-workspace/SKILL.md):** Ovis 터미널 안의 에이전트가 `ovis sdk call`로 자기 패널을 찾고, 열려 있는 것을 나열하고, 탭을 열고 패널을 분할합니다. 내가 연 탭은 건드리지 않습니다.
- **[데모](https://ovis.sh/demo/)** · **[변경 기록](CHANGELOG.md)**

문서는 영어로 쓰여 있습니다.

## 기여

준비 과정과 검사는 [CONTRIBUTING.md](CONTRIBUTING.md)에 있고, [개발 문서](docs/development.md)와 [SECURITY.md](SECURITY.md)도 참고하세요. 코딩 에이전트는 누군가의 설치를 도울 때 [INSTALL.md](INSTALL.md)를, PC를 설정해 계정에 추가할 때 [ovis-setup 스킬](skills/ovis-setup/SKILL.md)을 따릅니다.

## 감사

[herdr](https://github.com/herdrdev/herdr) 위에서 만들었고, [chatmux](https://github.com/devswha/chatmux)에서 영감을 받았으며, [libghostty](https://github.com/ghostty-org/ghostty), [React](https://react.dev), [Bun](https://bun.sh), [Lucide](https://lucide.dev)를 사용합니다. 기여해 주신 모든 분께 감사드립니다. 특히 [@Yoonwoo-Ha](https://github.com/Yoonwoo-Ha)님께 감사드립니다. 아이콘과 홈페이지 디자인을 도와주신 [@sanguneo](https://github.com/sanguneo)님께도 감사드립니다.

## 코드 서명 정책 (Code signing policy)

[SignPath.io](https://about.signpath.io)의 무료 코드 서명과 [SignPath Foundation](https://signpath.org)의 인증서를 신청하고 있으며, Windows 프로그램에는 아직 서명이 없습니다. 무엇에 서명하고 누가 승인하는지, Ovis가 무엇을 보내는지는 [정책](docs/code-signing.md)에 있습니다.

## 라이선스

[MIT](LICENSE). Copyright © 2026 devswha.
