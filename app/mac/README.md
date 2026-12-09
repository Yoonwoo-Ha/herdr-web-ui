# Ovis for Mac

Ovis on a Mac, served at `https://ovis.sh/Ovis.dmg` (the newest release's `Ovis.dmg`). Once the Ovis
server runs, the app opens Ovis in its own window. Until then, or when the server stops, the window
shows the one-click setup instead: it installs the server through the same `install.sh` and herdr
plugin actions a terminal user runs, and shows the QR code the phone app scans.

## The Ovis window

The window is a WKWebView on the server's own loopback address. The page's cookies and drafts stay
in the app's own WebKit store, apart from any browser's.

- Ovis's own downloads go to Downloads; a download from a site in a web panel opens in the default
  browser, which asks as it does for any site. A file field opens the file panel. The microphone
  (dictation) is the app's: macOS asks once, with the text in `Info.plist`, and a signed build
  carries the hardened runtime's `com.apple.security.device.audio-input` entitlement
  (`Ovis.entitlements`).
- Another app's link (a site in a web panel can make one) asks before it opens that app, as Safari
  does, and only the Ovis page itself opens app windows.
- **Browser for links** (Settings → Chat → Files, the default browser unless chosen): the page's
  web links (`kind` link in `src/lib/externalLink.ts`) open in the app chosen there, from the apps
  LaunchServices opens https with, or agent-browser when its program is on the Mac (headed, in a
  session `ovis-links` of its own). The page reaches it through the `ovisBrowsers` bridge
  (`LinkBrowsers.swift`), from the Ovis page's own main frame only, and names an app by its id. When
  the chosen app is gone or cannot open the link, the default browser opens it.
- A WKWebView has no web notifications or Web Push: the page's alerts setting reports them as
  unsupported here.

## Setup

Install sets up a LaunchAgent, `~/Library/LaunchAgents/sh.ovis.herdr-server.plist`, that runs
`herdr server` at login, so herdr's startup hook starts the Ovis server for a user who never opens a
terminal. herdr set up from a terminal has no LaunchAgent: Start then runs herdr for this login only
and makes no login item. herdr's output goes to `~/Library/Logs/Ovis/herdr-server.log`.

What it never does:
- It never boots out a loaded LaunchAgent, and Remove never stops herdr. That herdr may hold the
  user's agents, and stopping it would end them.
- It installs nothing system-wide and asks for no administrator password. install.sh installs for
  the user only.
- It is not in the Mac App Store: the App Store sandbox cannot install herdr, Bun or Node.

## Build

On a Mac with Xcode (the maintainer's test Mac, `ssh eamac`):

```sh
app/mac/build.sh                     # ad hoc signed, for a local try
(cd app/mac && swift test)           # the unit tests; no CI job runs them
OVIS_SIGN_IDENTITY="Developer ID Application: … (5987KT43TJ)" \
OVIS_NOTARY_KEY=~/.appstoreconnect/private_keys/AuthKey_<id>.p8 \
OVIS_NOTARY_KEY_ID=<id> OVIS_NOTARY_ISSUER=<issuer> \
app/mac/build.sh                     # signed, notarized and stapled, for ovis.sh
```

The output is `app/mac/build/Ovis.app` and `app/mac/build/Ovis.dmg`, a universal (arm64 and x86_64)
build for macOS 13 or newer. Only the Apple account holder can create a Developer ID Application
certificate; the API key can notarize with it.

To try it on a Mac without touching its user's herdr, give it an empty home. Foundation reads
`CFFIXED_USER_HOME`, and the LaunchAgent passes `HOME` on to herdr:

```sh
h=$(mktemp -d /tmp/ovish.XXXX)
open -n --env CFFIXED_USER_HOME="$h" --env HOME="$h" app/mac/build/Ovis.app
```

The LaunchAgent's label is the same for every home, so remove it after such a test:
`launchctl bootout gui/$(id -u)/sh.ovis.herdr-server`, then `HOME="$h" herdr server stop`.

## Releases

After the Release workflow publishes `vX.Y.Z`, its `mac-dmg` job runs
[mac-dmg.yml](../../.github/workflows/mac-dmg.yml) on a GitHub-hosted Mac: it builds the tag, signs,
notarizes and staples the DMG, and attaches it to the release as `Ovis.dmg`. Release publishes without
marking the release latest; this job, or the Windows app's, marks it latest once both `Ovis.dmg` and
`Ovis.exe` are attached (only when its tag is the newest `v*` tag).

The job needs these repository secrets (Settings → Secrets and variables → Actions):

| Secret | What it holds |
| --- | --- |
| `MAC_DEVELOPER_ID_P12` | The "Developer ID Application" certificate with its private key, exported from Keychain Access as a `.p12`, base64 encoded (`base64 -i developer-id.p12 \| pbcopy`). |
| `MAC_DEVELOPER_ID_P12_PASSWORD` | The password the `.p12` was exported with. |
| `MAC_NOTARY_KEY_P8` | An App Store Connect API key (`AuthKey_<id>.p8`, Users and Access → Integrations, Developer access), base64 encoded. |
| `MAC_NOTARY_KEY_ID` | That key's ID. |
| `MAC_NOTARY_ISSUER` | The issuer ID shown above the keys on the same page. |

Without all five the job skips with a notice naming the missing ones, and the release itself still
succeeds, but the previous release stays latest until it gets its DMG. To give a release its DMG
later (after setting the secrets, or when the job failed), run **Actions → Mac app → Run workflow** on `main` with the tag, or
`gh workflow run mac-dmg.yml --ref main -f tag=vX.Y.Z`. It replaces an `Ovis.dmg` already there.
