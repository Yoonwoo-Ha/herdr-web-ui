<p align="center">
  <img src="apps/web/public/icons/icon-192.png" alt="Ovis" width="100">
</p>

<h1 align="center">Ovis</h1>

<p align="center">
  <strong>コーディングエージェントを、デスクトップ、スマートフォン、ブラウザーで。</strong>
  <br>
  自分のコンピューターで動く Claude Code や Codex などのエージェントとチャットし、タップひとつで答えられます。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-666666?labelColor=333333" alt="MIT license"></a>
  <a href="https://github.com/ovis-sh/ovis/releases/latest"><img src="https://img.shields.io/github/v/release/ovis-sh/ovis?label=release&labelColor=333333&color=666666" alt="Latest release"></a>
  <a href="https://github.com/ovis-sh/ovis/stargazers"><img src="https://img.shields.io/github/stars/ovis-sh/ovis?labelColor=333333&color=666666&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/herdrdev/herdr"><img src="https://img.shields.io/badge/herdr-0.9.3%2B-666666?labelColor=333333" alt="herdr 0.9.3+"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>日本語</strong> · <a href="README.ko.md">한국어</a>
  <br>
  <a href="https://ovis.sh/">公式サイト</a> ·
  <a href="#install">インストール</a> ·
  <a href="https://ovis.sh/demo/">デモ</a> ·
  <a href="docs/guide.md">ドキュメント</a> ·
  <a href="https://ovis.sh/discord">Discord</a>
</p>

<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/desktop-and-phone.webp" width="830" alt="デスクトップのブラウザーとスマートフォンで見た Ovis。デスクトップには、ワークスペースとエージェントの一覧の横に Claude Code との会話がチャットとして表示されています。スマートフォンには、git push origin feat/export-guard を実行してよいかを尋ねる Codex の Allow command? カードが、Yes、Yes and don't ask again for git push、No の選択肢とともに表示されています。"></a>
</p>

Ovis は、エージェントが作業しているコンピューター上で動き、スマートフォンやどのブラウザーからでもそこに接続できます。[herdr](https://github.com/herdrdev/herdr) を基盤としており、herdr や [Herdr アプリ](https://herdr.dev/download/)で見ているのと同じ、実際に動いているターミナルを表示できるので、両方を一緒に使えます。[それぞれの関係 →](docs/guide.md#how-ovis-fits-with-herdr)

<a id="install"></a>

## インストール

**アプリで：** [Apple シリコンの Mac](https://ovis.sh/Ovis-mac-arm64.dmg), [Intel の Mac](https://ovis.sh/Ovis-mac-x64.dmg), [Windows](https://ovis.sh/Ovis-win-x64.exe)、Linux（[.deb](https://ovis.sh/Ovis-linux-x64.deb)、[AppImage](https://ovis.sh/Ovis-linux-x64.AppImage)）用をダウンロードして開き、**このコンピューター** を選びます。Ovis の準備はアプリが行い、トレイからそのままエージェントに回答できます。すでに Ovis がある PC では、その Ovis を開きます。[デスクトップアプリ →](docs/guide.md#the-desktop-app)

**ターミナルから、** 3 ステップで：

1. **インストール：** Linux か macOS では `curl -fsSL https://ovis.sh/install.sh | sh`、Windows では PowerShell で `irm https://ovis.sh/install.ps1 | iex`。
2. **開く：** http://127.0.0.1:7317（画面のある PC ではインストーラーが開きます）。
3. **ランタイム：** Linux と macOS に新しく入れると herdr-core を入れて使います（Herdr アプリがあればそのアプリのものを使います）。herdr か以前の Ovis プラグインがあれば herdr のままです。Herdr アプリがあってもその herdr-core が応答しなければ herdr を使い、herdr-core はダウンロードしません。Windows では herdr-core があって herdr がないときを除いて herdr を使い、ほかの方法で起動した Ovis も herdr を使います。どちらで動いているかは **設定 > ランタイム** で確認でき、サポートされているリリースでは変更もできます。

**スマートフォンで：** iPhone アプリは [App Store](https://apps.apple.com/app/id6824664162)、Android アプリは [Google Play](https://play.google.com/store/apps/details?id=sh.ovis.app) にあります（署名済み [GitHub APK / Obtainium](docs/guide.md#android-apk-without-google-play) も利用できます）。アプリは **PC を接続** 画面から始まります。[スマートフォンの設定 →](docs/guide.md#on-your-phone)

<a href="https://apps.apple.com/app/id6824664162"><img src="ovis-site/assets/app-store/badge-ja.svg" alt="App Store からダウンロード" height="48"></a> <a href="https://play.google.com/store/apps/details?id=sh.ovis.app"><img src="ovis-site/assets/google-play/badge-ja.svg" alt="Google Play で手に入れよう" height="48"></a>

## どこからでも自分の PC へ

GitHub、Google、Apple のいずれかで Ovis アカウントにサインインすると（最初のサインインでアカウントができます）、アカウントに入っているコンピューターがほかのデバイスに表示されます。iPhone と Android のアプリ、そして [app.ovis.sh](https://app.ovis.sh) を開いた任意のブラウザです。アプリはコンピューターと同じ Wi-Fi や Tailscale にあれば直接つながり、そうでないときとブラウザではエンドツーエンドで暗号化された Ovis リレーを通ります。ネットワーク側の設定はいりません。[アカウントのしくみ →](docs/guide.md#through-an-account)

- **コンピューターを追加。** そのコンピューターで **設定 → PC とデバイス → 接続** を開いて Ovis リレーをオンにし、**アカウント** でサインインして **この PC を追加** を選びます。
- **スマートフォンやほかのデバイスを追加。** そのデバイスで同じアカウントにサインインし、コンピューターを開きます。承認は不要で、サインインがそのまま鍵になります。なくしたデバイスは **設定 → PC とデバイス → アカウント管理** の **削除** で、アカウントのすべてのコンピューターから外せます。コードでのペアリングは、そのコンピューターで削除します。
- **アカウントなしで。** Tailscale や同じ Wi-Fi でも使えます。スマートフォンでは最初の画面の **アドレス · リンク** にアドレスを入力し、デスクトップでは **接続 → PC を追加** を選びます。[リモート PC →](docs/guide.md#remote-pcs)

## 機能

- **エージェントをチャットで。** Claude Code、Codex [など](docs/guide.md#supported-agents)。1 ターンのコマンドや編集は 1 行にまとまります。
- **確認や質問はカードで。** タップで答えます。
- **プッシュ通知。** アプリを閉じていても届きます。
- **本物のターミナルをワンクリックで。** スマートフォンにはキーバー付き。
- **どこからでも新しいエージェントを開始。** 選んだフォルダーで、デスクトップからでもスマートフォンからでも。
- **すべてのワークスペースをひとつのリストに。** リレーやアドレスでつないだ自分の別の PC も。

[すべての機能 →](docs/guide.md#features)

<details>
<summary>動いている様子を見る（25 秒の動画）</summary>
<p align="center">
  <a href="https://ovis.sh/demo/"><img src="docs/media/readme/hero.webp" alt="デモで収録した Ovis の画面：デスクトップのブラウザーで Claude Code に続きのメッセージを送るとターンが一歩ずつ進み、次にデスクトップとスマートフォンが並び、git push origin feat/export-guard を確認する Codex の Allow command? カードでスマートフォンから Yes をタップすると両方の画面でカードが閉じ、最後に release タブをクリックするとシェルのペインが git log と bun test を実行する本物のターミナルとして開きます。"></a>
  <br>
  <sub>ブラウザーで動く<a href="https://ovis.sh/demo/">デモ</a>で収録しました。</sub>
</p>
</details>

**制約：** 自分のコンピューターが起動していて、接続できる状態である必要があります（Ovis リレー、Tailscale、VPN、SSH トンネルのいずれか）。チャットの機能は Claude Code ではすべてそろっていて、ほかのエージェントではそれより少なくなります。本物のターミナルはいつでも使えます。Windows で 1 行のインストールを使うと最初は herdr で動き、**設定 → ランタイム** で Herdr アプリのターミナルに切り替えられます。

**プライバシー：** セッションは自分のコンピューターに残り、アカウントは不要です。リレーはエンドツーエンドで暗号化されます（[信頼モデル](docs/relay.md#trust-model)）。匿名の使用状況の集計はデフォルトで有効で、**設定 → 情報** か `OVIS_TELEMETRY=0` でオフにできます（[送信される内容](docs/guide.md#anonymous-usage-counts)）。

## ドキュメント

- **[ユーザーガイド](docs/guide.md)：** [クイックスタート](docs/guide.md#quick-start) · [対応エージェント](docs/guide.md#supported-agents) · [スマートフォン](docs/guide.md#on-your-phone) · [リモート PC](docs/guide.md#remote-pcs) · [設定](docs/guide.md#configuration) · [よくある質問](docs/guide.md#faq)
- **[INSTALL.md](INSTALL.md)：** 1 行のインストールを手順を追って説明しています。
- **[コーディングエージェントで PC をセットアップ](docs/agent-setup.md)：** 貼り付ける 1 文と、エージェントが Ovis をインストールして PC をアカウントに追加するときに従う[スキル](skills/ovis-setup/SKILL.md)。
- **[Ovis ワークスペーススキル](skills/ovis-workspace/SKILL.md)：** Ovis のターミナル内のエージェントが `ovis sdk call` で自分のペインを見つけ、開いているものを一覧し、タブを開いてペインを分割します。あなたが開いたタブには触れません。
- **[デモ](https://ovis.sh/demo/)** · **[変更履歴](CHANGELOG.md)**

ドキュメントは英語で書かれています。

## コントリビュート

セットアップとチェックの手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。[開発ドキュメント](docs/development.md)、[SECURITY.md](SECURITY.md) も参照してください。コーディングエージェントは、インストールを手伝うときは [INSTALL.md](INSTALL.md) に、PC をセットアップしてアカウントに追加するときは [ovis-setup スキル](skills/ovis-setup/SKILL.md)に従います。

## 謝辞

[herdr](https://github.com/herdrdev/herdr) を基盤とし、[chatmux](https://github.com/devswha/chatmux) から着想を得て、[libghostty](https://github.com/ghostty-org/ghostty)、[React](https://react.dev)、[Bun](https://bun.sh)、[Lucide](https://lucide.dev) を使用しています。[@Yoonwoo-Ha](https://github.com/Yoonwoo-Ha) をはじめ、貢献してくださったすべての方に感謝します。アイコンとウェブサイトのデザインを手伝ってくださった [@sanguneo](https://github.com/sanguneo) にも感謝します。

## コード署名ポリシー (Code signing policy)

[SignPath.io](https://about.signpath.io) の無料コード署名と [SignPath Foundation](https://signpath.org) の証明書を申請中で、Windows 用プログラムにはまだ署名がありません。署名の対象、承認する人、Ovis が送信する内容は[ポリシー](docs/code-signing.md)にあります。

## ライセンス

[MIT](LICENSE). Copyright © 2026 devswha.
