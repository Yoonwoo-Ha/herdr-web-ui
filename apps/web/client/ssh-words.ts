import { language } from "./words.ts";

/** What is said of a PC over SSH: where it is added, and wherever it is not reached. `why` is by the host's own names (SshPcFailure, packages/protocol/machines.ts), each of which apps/host/services/machines/ssh-pc.contract.test.ts looks for here. */
const en = {
  desc: "Reach another PC with this PC's own SSH. Its Ovis is found and started, and pairs without a code.", to: "SSH host", such: "user@host or a name from the SSH config",
  known: "PCs this PC knows", connects: (pc: string) => `Connecting to ${pc}…`, installs: (pc: string) => `Installing Ovis on ${pc}. This may take a few minutes.`, install: "Install Ovis there",
  installNote: "This runs the official installer for your account on that PC.", run: "In a terminal on this PC:", runThere: "Or by hand, on that PC:", approve: "Approve in Tailscale", again: "Try again", failed: "That PC could not be added. Try again.",
  why: {
    target: "Enter user@host, host:port or a name from this PC's SSH config.", windows: "Ovis on Windows cannot reach other PCs over SSH yet. Add that PC by its address or through your account.",
    no_ssh: "This PC has no ssh command. Install the OpenSSH client first.", host_key: "This PC does not know that PC's host key yet. Connect once in a terminal and check the fingerprint.",
    host_key_changed: "That PC's host key has changed. Only if you expect that, remove the old key and check the new one.", auth: "That PC took no SSH key of this PC. Ovis types no password or passphrase, so give that PC a key first.",
    approval: "Tailscale wants this SSH login approved first.", unreachable: "SSH does not reach that PC. Is it awake and online?", unsupported: "Ovis reaches only Linux and macOS over SSH.",
    unsafe: "Others could change where Ovis is registered on that PC, so it is not trusted.", no_ovis: "Ovis is not installed on that PC.", not_running: "Ovis is not running on that PC.",
    not_started: "Ovis did not start on that PC. Start or update it there.", install: "Ovis could not be installed on that PC.", no_forward: "SSH works, but Ovis there does not answer through it. Check AllowTcpForwarding in that PC's SSH server.",
    no_pairing: "Ovis on that PC did not let this PC in.", added: "That PC is already added.", self: "That is this PC itself.",
  } as Readonly<Record<string, string>>,
};
const ko: typeof en = {
  desc: "이 PC의 SSH로 다른 PC에 연결해요. 그 PC의 Ovis를 찾아 켜고, 코드 없이 페어링해요.", to: "SSH 호스트", such: "user@host 또는 SSH 설정에 있는 이름",
  known: "이 PC가 아는 PC", connects: (pc) => `${pc}에 연결하는 중…`, installs: (pc) => `${pc}에 Ovis를 설치하는 중이에요. 몇 분 걸릴 수 있어요.`, install: "그 PC에 Ovis 설치",
  installNote: "그 PC의 내 계정에서 공식 설치 프로그램을 실행해요.", run: "이 PC의 터미널에서:", runThere: "또는 그 PC에서 직접:", approve: "Tailscale에서 승인", again: "다시 시도", failed: "그 PC를 추가하지 못했어요. 다시 시도하세요.",
  why: {
    target: "user@host, host:포트 또는 이 PC의 SSH 설정에 있는 이름을 입력하세요.", windows: "Windows의 Ovis는 아직 SSH로 다른 PC에 연결하지 못해요. 주소나 계정으로 추가하세요.",
    no_ssh: "이 PC에 ssh 명령이 없어요. OpenSSH 클라이언트를 먼저 설치하세요.", host_key: "이 PC가 그 PC의 호스트 키를 아직 몰라요. 터미널에서 한 번 접속해 지문을 확인하세요.",
    host_key_changed: "그 PC의 호스트 키가 바뀌었어요. 바뀔 이유가 있을 때만 옛 키를 지우고 새 키를 확인하세요.", auth: "그 PC가 이 PC의 SSH 키를 받지 않았어요. Ovis는 비밀번호나 암호문을 입력하지 않으니, 먼저 그 PC에 키를 등록하세요.",
    approval: "먼저 Tailscale에서 이 SSH 로그인을 승인해야 해요.", unreachable: "SSH로 그 PC에 닿지 못했어요. PC가 깨어 있고 네트워크에 연결돼 있나요?", unsupported: "SSH로는 Linux와 macOS에만 연결할 수 있어요.",
    unsafe: "그 PC에서 Ovis가 등록된 곳을 다른 사용자가 바꿀 수 있어서 믿지 않았어요.", no_ovis: "그 PC에 Ovis가 설치되어 있지 않아요.", not_running: "그 PC에서 Ovis가 실행되고 있지 않아요.",
    not_started: "그 PC에서 Ovis가 시작되지 않았어요. 그 PC에서 켜거나 업데이트하세요.", install: "그 PC에 Ovis를 설치하지 못했어요.", no_forward: "SSH는 되지만 그 PC의 Ovis가 응답하지 않아요. 그 PC의 SSH 서버에서 AllowTcpForwarding을 확인하세요.",
    no_pairing: "그 PC의 Ovis가 이 PC를 받아 주지 않았어요.", added: "이미 추가된 PC예요.", self: "이 PC 자신이에요.",
  },
};
const ja: typeof en = {
  desc: "この PC の SSH で別の PC に接続します。その PC の Ovis を見つけて起動し、コードなしでペアリングします。", to: "SSH ホスト", such: "user@host または SSH 設定にある名前",
  known: "この PC が知っている PC", connects: (pc) => `${pc} に接続中…`, installs: (pc) => `${pc} に Ovis をインストールしています。数分かかることがあります。`, install: "その PC に Ovis をインストール",
  installNote: "その PC のあなたのアカウントで公式インストーラーを実行します。", run: "この PC のターミナルで:", runThere: "または、その PC で直接:", approve: "Tailscale で承認", again: "再試行", failed: "その PC を追加できませんでした。もう一度お試しください。",
  why: {
    target: "user@host、host:ポート、またはこの PC の SSH 設定にある名前を入力してください。", windows: "Windows の Ovis は、まだ SSH でほかの PC に接続できません。アドレスかアカウントで追加してください。",
    no_ssh: "この PC に ssh コマンドがありません。先に OpenSSH クライアントをインストールしてください。", host_key: "この PC はその PC のホスト鍵をまだ知りません。ターミナルで一度接続し、フィンガープリントを確認してください。",
    host_key_changed: "その PC のホスト鍵が変わりました。心当たりがある場合だけ、古い鍵を削除して新しい鍵を確認してください。", auth: "その PC はこの PC の SSH 鍵を受け付けませんでした。Ovis はパスワードやパスフレーズを入力しないので、先にその PC に鍵を登録してください。",
    approval: "先に Tailscale でこの SSH 接続を承認してください。", unreachable: "SSH でその PC に接続できません。PC は起動していて、ネットワークにつながっていますか？", unsupported: "SSH で接続できるのは Linux と macOS だけです。",
    unsafe: "その PC で Ovis の登録場所をほかのユーザーが変更できるため、信頼しませんでした。", no_ovis: "その PC に Ovis がインストールされていません。", not_running: "その PC で Ovis が動いていません。",
    not_started: "その PC で Ovis が起動しませんでした。その PC で起動するか更新してください。", install: "その PC に Ovis をインストールできませんでした。", no_forward: "SSH は通じますが、その PC の Ovis が応答しません。その PC の SSH サーバーの AllowTcpForwarding を確認してください。",
    no_pairing: "その PC の Ovis がこの PC を受け入れませんでした。", added: "その PC はすでに追加されています。", self: "それはこの PC 自身です。",
  },
};
const zh: typeof en = {
  desc: "用此电脑自己的 SSH 连接另一台电脑。会找到并启动那里的 Ovis，无需配对码即可配对。", to: "SSH 主机", such: "user@host 或 SSH 配置中的名称",
  known: "此电脑已知的电脑", connects: (pc) => `正在连接 ${pc}…`, installs: (pc) => `正在 ${pc} 上安装 Ovis，可能需要几分钟。`, install: "在那台电脑上安装 Ovis",
  installNote: "这会在那台电脑上以你的账户运行官方安装程序。", run: "在此电脑的终端中：", runThere: "或在那台电脑上手动运行：", approve: "在 Tailscale 中批准", again: "重试", failed: "无法添加那台电脑。请重试。",
  why: {
    target: "请输入 user@host、host:端口，或此电脑 SSH 配置中的名称。", windows: "Windows 上的 Ovis 还不能通过 SSH 连接其他电脑。请按地址或通过账号添加。",
    no_ssh: "此电脑没有 ssh 命令。请先安装 OpenSSH 客户端。", host_key: "此电脑还不认识那台电脑的主机密钥。请在终端中连接一次并核对指纹。",
    host_key_changed: "那台电脑的主机密钥已更改。只有在你预期如此时，才删除旧密钥并核对新密钥。", auth: "那台电脑没有接受此电脑的 SSH 密钥。Ovis 不会输入密码或口令，请先在那台电脑上登记密钥。",
    approval: "请先在 Tailscale 中批准此次 SSH 登录。", unreachable: "SSH 无法连接那台电脑。它是否已唤醒并联网？", unsupported: "通过 SSH 只能连接 Linux 和 macOS。",
    unsafe: "那台电脑上的其他用户可以更改 Ovis 的登记位置，因此未予信任。", no_ovis: "那台电脑上没有安装 Ovis。", not_running: "那台电脑上的 Ovis 没有运行。",
    not_started: "那台电脑上的 Ovis 没有启动。请在那里启动或更新它。", install: "无法在那台电脑上安装 Ovis。", no_forward: "SSH 可用，但那里的 Ovis 没有响应。请检查那台电脑 SSH 服务器的 AllowTcpForwarding。",
    no_pairing: "那台电脑上的 Ovis 没有允许此电脑进入。", added: "那台电脑已添加。", self: "那就是此电脑本身。",
  },
};
export const ssh = { en, ko, ja, zh }[language];
