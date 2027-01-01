# Google Play: build, listing and answers

Everything for a Google Play upload: the upload key, the build, the store listing and the App
content answers.

## 1. The upload key (the owner runs this, once)

Play App Signing keeps the key that signs the app on phones; you upload builds signed with your
own **upload key**. The key and its passwords never go into the repository or to anyone else; the
repository's `.gitignore` ignores `*.jks`, `*.keystore` and `upload.properties` wherever they are
put, in case one ends up inside the checkout.

If `~/.config/ovis-android/ovis-upload.jks` and `~/.config/ovis-android/upload.properties`
already exist on your PC, you have one: skip to [the build](#2-the-build). To see its
fingerprint (no password is shown): `keytool -list -v -keystore ~/.config/ovis-android/ovis-upload.jks`.

Otherwise make one:

```bash
mkdir -p ~/.config/ovis-android && chmod 700 ~/.config/ovis-android
keytool -genkeypair -v -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 \
  -alias upload -keystore ~/.config/ovis-android/ovis-upload.jks
# it asks for a password (use the same one for the key) and your name
```

Then write `~/.config/ovis-android/upload.properties` (an absolute `storeFile`; a relative one
is taken from `apps/mobile/android/app`):

```properties
storeFile=/home/YOU/.config/ovis-android/ovis-upload.jks
storePassword=THE_PASSWORD
keyAlias=upload
keyPassword=THE_PASSWORD
```

```bash
chmod 600 ~/.config/ovis-android/upload.properties ~/.config/ovis-android/ovis-upload.jks
```

Keep a copy of the `.jks` file and the password in your password manager. If the upload key is
ever lost, Play Console can reset it (Setup > App signing > Request upload key reset), because
Play holds the app signing key.

## 2. The build

`apps/mobile/android/app/build.gradle` signs a release with the upload key when
`OVIS_UPLOAD_PROPERTIES` names that file. A missing file or a missing entry fails a release
build with what is wrong, never a debug build.

The app carries the hosted shell of a release,
and Gradle builds the store app only from one: the tag's `dist-shell.tar.gz`, checked against the SHA-256 the
release published with it, never a shell built on this machine, which would carry this machine's environment
(`OVIS_ACCOUNT_SERVICE_URL` and the like) into the app. Build from the same tag:

These commands are for tags that contain `apps/mobile`. For an older tag such as `v0.5.16`,
read the instructions from that tag with `git show "$tag:app/store/android.md"`.

```bash
tag=vX.Y.Z   # the release whose shell the app carries
git switch --detach "$tag"
bun install                                             # the app is a workspace: this installs its packages too
dir="$(mktemp -d)"
gh release download "$tag" --pattern 'dist-shell.tar.gz*' --dir "$dir"
cd apps/mobile && OVIS_APP_SHELL_ARCHIVE="$dir/dist-shell.tar.gz" OVIS_APP_SHELL_SHA256="$(cut -d ' ' -f 1 "$dir/dist-shell.tar.gz.sha256")" \
  OVIS_APP_SHELL_TAG="$tag" bun run build:web && bunx cap sync android
cd android && OVIS_GOOGLE_SERVICES=~/.config/ovis-push/google-services.json \
  OVIS_UPLOAD_PROPERTIES=~/.config/ovis-android/upload.properties ./gradlew bundleRelease   # without OVIS_GOOGLE_SERVICES the bundle has no push
# apps/mobile/android/app/build/outputs/bundle/release/app-release.aab
keytool -printcert -jarfile app/build/outputs/bundle/release/app-release.aab   # shows your upload key
```

### From GitHub Actions

The workflow **Android Google Play** (`.github/workflows/android-play.yml`) runs the same build from a tag and
releases it on Google Play. Create the GitHub environment `android-release`, restricted to deployment branch
`main`, with these secrets:

- `ANDROID_UPLOAD_KEYSTORE` (base64 of the upload `.jks`), `ANDROID_UPLOAD_STORE_PASSWORD`,
  `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`
- `ANDROID_GOOGLE_SERVICES_JSON` (the `google-services.json` for push)
- `PLAY_SERVICE_ACCOUNT_JSON`: the JSON key of a Google Cloud service account invited in Play Console (Users and
  permissions) with two permissions for this app: **Release to production, exclude devices, and use Play App Signing**,
  and **Manage store presence**, without which **Store pages** can read the page and not change it

With the repository variable `STORE_RELEASE_ANDROID` set to `on`, every Release run calls it for its tag once the
shell is attached, on the production track. It writes the release notes and nothing else. Where the name, the
descriptions or the phone pictures (section 3) have changed, run **Actions → Store pages → Run workflow** on `main`: it
writes them from this folder and sends them for review, together with what is in review (`scripts/store-pages.ts`).
The answers of section 4, App access among them, have no API: put a changed one into Play Console. By hand:

```bash
gh workflow run store-pages.yml --ref main -f store=android -f check=true      # what differs on the page
gh workflow run store-pages.yml --ref main -f store=android                    # write it
gh workflow run android-play.yml --ref main -f tag=v0.5.17                     # internal testing
gh workflow run android-play.yml --ref main -f tag=v0.5.17 -f track=production
```

- `verify` (no secrets, no checkout) checks the release and its `dist-shell.tar.gz` as the iOS workflow does:
  published, the newest release (`upload` asks again, so re-running an older release's failed job is refused
  too), SHA-256, and the `release.yml@refs/heads/main` build attestation.
- `prepare` (no secrets) checks out the attested commit, installs packages, runs `build:web` with the verified
  shell and `cap sync android`, and stages the Android project with the Capacitor modules it builds.
- `upload` (`environment: android-release`, Java 21, no package install) takes `versionCode` one above every
  code on Google Play and `versionName` from the tag's `build.gradle`, its patch raised past the highest patch of
  the same X.Y that Play has (`version_code` and `version_name` override them; a `version_code` must be above the
  track's highest and at most 2100000000), writes both into its checkout's `build.gradle` only, builds
  `bundleRelease` with `OVIS_UPLOAD_PROPERTIES` and `OVIS_GOOGLE_SERVICES`, checks that the upload key alone signed
  the bundle and that it carries the verified shell, and releases it on `track` (`internal` or `production`)
  with `release_notes` (en-US) and `release_notes_ko` (ko-KR) (`scripts/google-play.ts`). The release is named
  `versionCode (versionName) tag`. A tag already released on the track, completed, is done: a retry after a
  commit whose answer was lost builds and uploads nothing and succeeds. A release of the tag there in any other
  state (halted, draft, in progress) is refused.
- Right before it changes the track, `upload` reads the track again in its own edit and asks again whether the
  tag is the newest release, so a change made during the build stops it: a release added, or a rollout halted,
  staged or completed since `upload` picked the version (it compares every release's codes, status and rollout
  fraction). Committing the release sends it for
  review. On production, changes already in review (the last release, say) are withdrawn and sent again with
  it; on `internal`, Play refuses while anything is in review, and the job fails with nothing committed. While
  Play Console holds changes waiting for a manual **Send for review**, Play refuses as well: send those changes
  or save them for later in Publishing overview, then re-run the job.

`bundleRelease` refuses a shell that is not a release's (`apps/mobile/bundled-shell/shell-provenance.json`), one whose
`shell/index.html` misses a file it starts with, and a build that loads the shell from the network
(`OVIS_APP_SHELL=hosted`, the default with `OVIS_APP_URL`). The release that ships also adds its line to
`apps/host/relay/store-app-versions.json`, which the PCs' app floor reads.

| Field | Rule |
|---|---|
| `applicationId` | `sh.ovis.app`; never changes once uploaded |
| `versionCode` | raise it by one for every upload, test tracks included (`defaultConfig` in `apps/mobile/android/app/build.gradle`) |
| `versionName` | what people see; raise it for each public release |
| `targetSdkVersion` | Play asks for a recent target |

What Google Play has:

| Version (versionCode) | Built from | Where it went |
|---|---|---|
| 1.0.16 (24) | tag `v0.6.0` | live on Google Play since 2027-01-01 (production, every country) |
| 1.0.15 (23) | tag `v0.5.18` | live on Google Play from 2026-12-22 until 1.0.16 |
| 1.0.14 (22) | tag `v0.5.17` | live on Google Play from 2026-12-17 until 1.0.15 |
| 1.0.13 (21) | tag `v0.5.16` | internal testing |
| 1.0.12 (20) | tag `v0.5.15` | internal testing |
| 1.0.11 (19) | tag `v0.5.14` | internal testing |
| 1.0.10 (18) | tag `v0.5.13` | internal testing |
| 1.0.9 (17) | tag `v0.5.12` | internal testing |
| 1.0.8 (16) | tag `v0.5.11` | not recorded |
| 1.0.7 (15) | tag `v0.5.10` | internal testing only (2026-11-26), not sent to review |
| 1.0.6 (14) | main at `ab037b30` | internal testing, sent to production review on 2026-11-21, then live on Google Play until 1.0.14 |
| 1.0.5 (13) | main at `d30527fd` | live on Google Play from 2026-11-21 until 1.0.6 |

## 3. Store listing

Grow users > Store presence > Main store listing. Default language: English (United States).

The texts are the store's own, and **Store pages** ([section 2](#from-github-actions)) writes them from here: a text
changed in Play Console is changed here too, or the next run puts this one back. The Korean page is in [ko.md](ko.md).

**App name** (30 at most): `Ovis for herdr`

**Short description** (80 at most):

> Read and answer the Claude Code and Codex agents on your PC from your phone.

**Full description:**

> Ovis is the phone app for herdr, the terminal multiplexer for coding agents.
>
> Leave Claude Code, Codex and your other agents working on your computer, and keep up with them from your
> phone: read what they did, approve what they ask, answer their questions, and type into their terminal
> when you need to.
>
> • Every agent as a chat: the agent's own transcript, with code, diffs and tool calls folded neatly.
> • Approvals and questions as cards: answer "Allow command?" or a multiple-choice question with one tap.
> • The live terminal, one tap away, with a key bar for Esc, Tab, Ctrl and arrows.
> • Every workspace and pane of your herdr session, as on your PC.
> • Pair once with a QR code. No account needed.
>
> Your code stays on your PC. Ovis connects only to the computers you add: over your own network such as
> Tailscale or your Wi-Fi, or, once you turn it on on the PC, through the end-to-end encrypted Ovis relay.
> The app has no ads and no tracking. Anonymous usage counts can be turned off in Settings.
>
> What you need: a computer running Ovis, which is free and open source: the desktop app for Mac, Windows
> and Linux, or a one-line install. See https://ovis.sh for setup.
>
> No PC yet? On the first screen, tap Address · Link and type demo to look around with made-up agents.
> Nothing leaves your phone.

**Graphics** (in `apps/mobile/store/android/`):

| Asset | File | Play's rule |
|---|---|---|
| App icon | `icon-512.png` | 512 x 512 PNG |
| Feature graphic | `feature-graphic.png` | 1024 x 500, no transparency |
| Phone screenshots | `screenshots/phone-*.png`, in Korean `screenshots/ko-KR/phone-*.png` | 2 to 8, 1080 x 1920 here (9:16) |

The screenshots show the screens of 0.6, taken in an Android 16 emulator on 2026-12-31 from a build of main
at `37c7532d`, the Korean ones on 2027-01-01 with the pages of `v0.6.0`; no real PC or session is in them. 1 is a
chat of the bundled demo, with a finished answer, the file it changed and the agent's question; 2 the demo's list
of workspaces and agents; 3 the first screen, Connect a PC. The bar with Demo and Exit is the demo's own.

**Store settings:** category Tools; contact email: yours (Play shows it publicly); website
`https://ovis.sh`; privacy policy `https://ovis.sh/privacy/`.

## 4. App content answers (Policy > App content)

| Section | Answer |
|---|---|
| Privacy policy | `https://ovis.sh/privacy/` |
| App access | "All or some functionality is restricted". Instructions (500 characters at most), to send with the next upload (the ones sent with 1.0.6 name a "Direct" tab that is gone): *On the first screen, Connect a PC, tap Address · Link (the last button), type demo in the field and tap Connect. Without internet the steps are the same. The offline demo runs the full app with sample agents and terminals: chat, approvals, terminal, workspaces, Settings. No login, payment, network, QR code or PC is needed. Signing in is optional. Live use pairs with the user's own computer running Ovis (QR code, address, the relay or SSH; private keys stay on the phone). No paid content.* No login details. |
| Ads | No, the app has no ads |
| Content rating | Category "All other app types" (utility). Every question No: no violence, sexual content, profanity, drugs, gambling; no user-to-user chat or sharing between users; no location sharing; no digital purchases. Expected rating: Everyone / PEGI 3 |
| Target audience | 18 and over only (a developer tool; the privacy policy says it is not for children) |
| News app | No |
| Government app | No |
| Financial features | None |
| Health | None |
| Advertising ID | No, the app does not use it |
| Data safety | below |

**Data safety** (the answers cover push and the Ovis relay; saving a picture to the phone's
Downloads, through MediaStore with no storage permission, changes none of them; for SSH see
[PCs over SSH](#pcs-over-ssh)). Google
counts as collected anything the app sends off the phone, wherever it goes, so what travels to the user's own PC counts too. Its
exception for data a user sends to their own storage needs an app that "never collects or
accesses" that data, and Ovis shows it, so it does not apply. Three routes leave the phone:

- **To the user's own PC**: everything the app shows and sends while it is open. For a PC paired
  through the Ovis relay it travels through the developer's `relay.ovis.sh` (or its regional
  endpoint `relay-ap.ovis.sh`), end-to-end encrypted
  between the phone and the PC (`docs/relay.md`, Trust model): the relay sees each connection's
  PC relay ID (and, for the PC's own connection, its public key), its role, its address and when
  and how much passes, never the content, and keeps none of it (no logs, no storage; the
  address only rate-limits). The app such a PC opens in is static files from `app.ovis.sh`
  (Cloudflare Pages), which sees requests for those files: the phone's address and the PC's relay ID
  in the path. A file path or pane the page shows stays in the address's fragment, which the
  browser never sends. No code of the developer's runs on those requests (no Pages
  Functions) and the developer keeps no log of them. So for the encrypted content (the types in
  the table that the user sees and sends) the relay adds no type and no recipient: it still goes
  only to the user's PC. What the relay services do get, unencrypted, is checked against the
  form:
  - The PC's relay ID (`server_id`) names the user's PC, so it is a Device or other ID. The relay
    holds it only in memory for the life of a connection, but it is also in the `app.ovis.sh`
    page address, which passes through Cloudflare, so it is not counted as processed ephemerally.
    Device or other IDs is already declared (collected, required, App functionality), so the
    answer stands; the row below names the relay ID.
  - The connecting address (IP) of the phone and the PC is used only to rate-limit connections,
    never to infer a location and never stored. Play has no IP data type of its own and asks for
    IP addresses to be declared by what they are used for; no location is derived from it, so it
    adds no Approximate location answer (the declared one comes from the usage counts).
  - The phone's relay key goes to the PC in place of a cookie, under Device or other IDs.
- **On to the developer, from the PC**: the Ovis server on the PC sends anonymous usage counts to
  the developer's telemetry Worker (`apps/host/services/telemetry.ts`, `apps/telemetry/worker.ts`). The client the
  phone opens tells the PC, by fixed names alone, which of its controls were used and shown and which of its
  settings were changed (`apps/web/client/count.tsx`), and the PC puts that into those counts. Details below the table.
- **To the developer's account service, from the phone**: only once the user signs in (signing
  in is optional), the app signs in with `account.ovis.sh` (`docs/account.md`), which keeps a random
  account ID and, for each sign-in method added, a one-way hash of that provider's ID for the user
  and, for GitHub and Google, a keyed fingerprint (HMAC) of the verified email address, used only
  to say that an account made with another provider may exist (never the address itself, a name
  or the provider's tokens); one-way hashes of each signed-in device's
  tokens and the push subscription it registered; for each PC added, its name, relay ID and public
  key; and, for a join or link-page request, the device's name and public key and the country and
  city Cloudflare saw it come from, deleted within about a day. The device and PC names the user
  types and the system a device reports (such as iOS or Linux) are labels for the approval card,
  not personal info or a device identifier, so they add no data type. The app offers **Delete account** (first screen > Manage account), which erases them at
  once; `https://ovis.sh/privacy/#account` says how.
- **To the developer's push relay, from the phone**: once alerts are turned on, the app registers
  its FCM push token with `push.ovis.sh` (`apps/push-relay/`), which keeps it to forward the PC's
  end-to-end encrypted alerts through FCM.

Answers:

- *Does your app collect or share any of the required user data types?* **Yes.**
- *Is all of the user data collected by your app encrypted in transit?* **No** (a plain `http`
  address on a home network is allowed; over Tailscale, `https` and the Ovis relay it is
  encrypted; the usage counts go to the developer over `https`).
- *Do you provide a way for users to request that their data is deleted?* **Yes**: Delete account
  in the app (first screen > Manage account) erases the account and everything the account service keeps under
  it; the delete-account URL Play asks for is `https://ovis.sh/privacy/#account`. What goes to the
  PC is kept on the user's own computer, and the usage counts hold no account or contact to find
  a person by.
- Data types, each **collected, not shared, not processed ephemerally**:

| Data type | What it is in Ovis | Required or optional | Purpose |
|---|---|---|---|
| Messages > Other in-app messages | the agent conversations the app shows and the prompts typed | required | App functionality |
| Photos and videos > Photos, Videos | pictures and videos the user attaches in the composer | optional, user-initiated | App functionality |
| Audio > Music files, Other audio files | audio files the user attaches in the composer | optional, user-initiated | App functionality |
| Files and docs | files the user attaches in the composer, and files opened in the file viewer | optional, user-initiated | App functionality |
| App activity > Other user-generated content | what is typed into terminals | required | App functionality |
| App activity > App interactions | which settings were changed and whether they were kept (as fixed words), the kinds of screen the app was opened on and how they reached the PC, how many prompt answers were sent and alerts delivered and tapped, how often the app's buttons, menus, fields and shortcuts were used each day and which of them were shown, and how often features were used by agents on the PC (counts as ranges and a list of fixed names, never what was typed), in the PC's usage counts to the developer | optional (can be turned off) | Analytics |
| Device or other IDs | the sign-in cookie a PC gives the phone when it is paired, or for a PC paired through the Ovis relay the public half of the key the phone makes for it (to the PC); that PC's relay ID, in the requests to the developer's `relay.ovis.sh` (or `relay-ap.ovis.sh`) and `app.ovis.sh` that open it; the random ID the PC makes for its usage counts (to the developer); the phone's FCM push token, kept by the developer's push relay to forward the PC's encrypted alerts, only once alerts are turned on; once signed in, the push subscription each device registers with the developer's account service and the relay ID and public key of each PC added | required (cookie); optional (ID, push token, account service) | App functionality (cookie, push token, account service); Account management (account service); Analytics (ID) |
| Personal info > User IDs | the random account ID the developer's account service makes when the user signs in, and a one-way hash of the sign-in provider's ID for the user (GitHub, Google or Apple) | optional (only when signed in) | App functionality, Account management |
| Personal info > Email address | a keyed fingerprint (HMAC) of the email address GitHub or Google reports as verified, kept by the developer's account service only to tell a person signing in with a new method that an account made with another provider may exist; the address itself is not stored | optional (only when signed in with GitHub or Google) | App functionality, Account management |
| Location > Approximate location | the country (two letters) the developer's receiver reads from the address the usage counts come from; once signed in, the country and city the developer's account service keeps with a join or link-page request for about a day, so an approval shows roughly where it came from; the address is never stored | optional (counts can be turned off; signing in is optional) | Analytics (counts); App functionality, Account management (account service) |
| App info and performance > Diagnostics | connection traces the page reports to the PC for troubleshooting | required | Analytics |

The composer's attachment picker takes any file (`apps/web/client/composer.tsx`,
`apps/web/client/upload.ts`), so every file-like type above is listed as optional and
user-initiated: nothing is sent unless the user picks it. None of it is "shared": the PC is the
user's own, and the developer's receiver, push relay, Ovis relay, account service (`account.ovis.sh`) and
`app.ovis.sh` run on
Cloudflare (the regional relay endpoint `relay-ap.ovis.sh` on a server rented from a hosting
provider), and FCM carries the encrypted alerts, as service providers.

**The usage counts** are on by default (opt-out): the switch is under Settings > About > Anonymous
usage counts, in the PC's browser and in the app alike, and the PC's owner can also block them with
`OVIS_TELEMETRY=0` or `DO_NOT_TRACK=1`. Nothing goes out before the client has shown its
notice. They never include pane names, paths, terminal content, code or messages. What they hold
is in [the guide](../../../docs/guide.md#anonymous-usage-counts); `https://ovis.sh/privacy/` (and
`/ko/privacy/`) says the same.

### PCs over SSH

The phone signs in to the user's own SSH server and opens that PC's Ovis through a tunnel on the
phone's loopback. What Play's review needs to hear:

- **No new permission.** INTERNET and ACCESS_NETWORK_STATE were already there; no
  FOREGROUND_SERVICE (the connection is made again when the app comes back, so nothing runs in
  the background and no foreground-service type is declared), no VpnService, no
  QUERY_ALL_PACKAGES. The loopback listener is an ordinary socket inside the app's own process,
  reachable on the phone only, and answers nothing without the app's own cookie.
- **Keys.** The phone's own SSH key (ed25519) is made on the phone; its private half is sealed
  with an AES-GCM key held in the Android Keystore and never leaves the app. A private key the
  user pastes in, and its passphrase, are sealed the same way. A password is used once to sign
  in and never stored. Backups stay off (`allowBackup="false"`), so none of it goes to a
  Google backup either. Nothing of it reaches the developer.
- **Data safety**: Google counts what goes to the user's own PC as collected (above), and SSH
  adds no data type: the content is the same app's, now over SSH (encrypted), and goes only
  to the PC, with no relay, `app.ovis.sh` or developer service on the way. Two things are new
  and both fit rows already declared: the public half of the phone's SSH key, which the app
  adds to the PC's `~/.ssh/authorized_keys` when the user asks (Device or other IDs: name it
  in that row), and the SSH password, which is not a Play data type and goes only to the PC's
  sshd. The SSH account name the user types goes to that PC's sshd too: declare it under
  Personal info > User IDs (collected, not shared, sent only to the user's own PC, required for
  the SSH way only). Add "the public key of the phone's SSH key, kept by the user's own PC" to
  the Device or other IDs row when this ships.
- **App access**: the instructions (section 4) name SSH among the ways to pair and say the private keys stay on the
  phone (the public key goes to the PC's `authorized_keys`); the demo shows the same app without a PC. Do not hand
  Google a login to a real machine.
- **Policy**: an SSH client is allowed (Device and Network Abuse covers apps that interfere
  with other apps or networks, which this does not); the app reaches only the address the user
  types, on the port the user types.
- Store listing: one line in the full description, under how to connect: *Or add a computer you
  already reach over SSH: no relay, no account, no open port but SSH.*

## 5. Every upload (the owner)

While the repository variable `STORE_RELEASE_ANDROID` is `on`, the Release run builds and releases it on the
production track ([section 2](#from-github-actions)). Otherwise, or when that job fails, release it by hand: run
the workflow with `-f track=production` as in [section 2](#from-github-actions), or raise `versionCode`, build
as in [section 2](#2-the-build), and upload `app-release.aab` to the production track in Play Console (Test and
release).
