# App Store: TestFlight, then review

Everything for an App Store upload of the iOS app that does not need the owner's Apple login: the
build, the listing, the privacy and age answers, and the review notes. Screenshots are in
`apps/mobile/store/ios/`.

## 1. What the project sets

`apps/mobile/ios/App/App.xcodeproj` sets the bundle ID `sh.ovis.app`, iPhone and iPad
(`TARGETED_DEVICE_FAMILY = "1,2"`, so the listing needs iPad screenshots too), and the version
(`MARKETING_VERSION`) and build (`CURRENT_PROJECT_VERSION`) in the project's build settings, which
the app and its extension share (not a target's General tab). Signing is automatic with no team
set: the owner picks the team in Xcode (section 3). GitHub Actions signs by hand instead, changing
only its own checkout (section 3). `Info.plist` holds the camera
text and `ITSAppUsesNonExemptEncryption = false`, so uploads skip the export
compliance question. The privacy manifest is `apps/mobile/ios/App/App/PrivacyInfo.xcprivacy` (section 5).

## 2. Apple's sites (the owner)

The App Store Connect record: name `Ovis for herdr`, primary language English (U.S.), bundle ID
`sh.ovis.app`, SKU `ovis-ios`.

**API key**, for GitHub Actions uploads and review submissions: App Store Connect > Users and Access > Integrations >
App Store Connect API > Team Keys > +, name `ovis-upload`, role **App Manager** (it reads the provisioning profiles,
uploads builds and submits versions). Download the `.p8` once and keep it with the Key ID and Issuer ID in your
password manager; it never goes into the repository.

**Distribution certificate and profiles**: the team has no registered devices, so Xcode cannot make the development
profile automatic signing needs, and CI signs by hand. In the Apple Developer portal, keep one Apple Distribution
certificate (export it with its private key as a `.p12`) and an **App Store** provisioning profile with that
certificate for each of `sh.ovis.app` and `sh.ovis.app.notifications`. CI finds the active profiles that hold the
certificate by itself, so a renewed profile needs no change here.

Create the GitHub environment `ios-release` restricted to deployment branch `main`, and add its secrets (all required):
- `IOS_ASC_KEY_P8` (raw PEM or base64), `IOS_ASC_KEY_ID`, `IOS_ASC_ISSUER_ID`
- `IOS_DIST_CERT_P12` (base64 `.p12` of the Apple Distribution certificate) and `IOS_DIST_CERT_P12_PASSWORD`

The repository variable `APPLE_TEAM_ID` overrides the team (default `5987KT43TJ`). The repository variable
`STORE_RELEASE_IOS` set to `on` makes every Release run submit its tag for review (below).

Xcode's own local upload needs no key.

## 3. Build and upload

### From GitHub Actions (no Mac required)

With `STORE_RELEASE_IOS` on, the Release run calls this workflow for its tag once the shell is attached, with
`submit_for_review` on: what is left by hand is to answer App Review. The run writes What's New and nothing else of the
page. Where the description, the pictures (section 4) or the notes for App Review (section 7) have changed, run
**Actions → Store pages → Run workflow** on `main` before the release: it writes them from this folder on the
version being prepared, or on a new one, which the run then uses (`scripts/store-pages.ts`). By hand, run **Actions →
iOS TestFlight → Run workflow** on `main` (or via `gh`):

```bash
gh workflow run store-pages.yml --ref main -f store=ios -f check=true                       # what differs on the page
gh workflow run store-pages.yml --ref main -f store=ios                                     # write it
gh workflow run ios-testflight.yml --ref main -f tag=v0.5.18                                # TestFlight only
gh workflow run ios-testflight.yml --ref main -f tag=v0.5.18 -f submit_for_review=true      # and App Review
```

Runs of this workflow wait for each other (one group for the app), and only the newest published release ships.

- `verify` (no secrets, no checkout) checks that the release is published and is the newest release (an older
  one would go out as an update over it; `upload` and `submit` ask again, so re-running an older release's failed
  job is refused too), downloads `dist-shell.tar.gz`, verifies its SHA-256 and `release.yml@refs/heads/main`
  build attestation, and outputs the attested commit SHA.
- `prepare` (no secrets, Xcode 26) checks out that immutable commit SHA, runs `check.sh`, installs packages,
  and packs the verified release shell via `bun run sync`.
- `upload` (`environment: ios-release`, Xcode 26) takes the tag's `MARKETING_VERSION` with its patch raised past
  every version of the same X.Y on App Store Connect that can no longer take a build (1.0.8 becomes 1.0.9 once
  1.0.8 is on sale; a 1.0.9 still being prepared is used again), takes the build number one above the highest on
  App Store Connect, imports the distribution certificate into a temporary keychain, fetches the App Store
  profiles that hold it, sets manual signing in the Release configurations of App and OvisNotifications in its
  checkout only (`scripts/ios-manual-signing.ts`, `scripts/app-store-connect.ts`), archives, verifies every file and provenance field inside
  `App.app/bundled-shell`, and uploads to TestFlight.
- `submit` (`environment: ios-release`, only with `submit_for_review`) waits up to an hour for the build to be
  valid, creates the version or reuses its own record (released once approved), sets What's New in every
  localization (`release_notes`, and `release_notes_ko` for Korean), attaches the build and submits the version
  for review (`scripts/app-store-connect.ts`). A version still in review with an older build is replaced: its
  review is cancelled (only when that submission holds nothing else) and the same version goes back with the new
  build. A retry that finds this build in review does nothing, and a newer build, in review or attached to the
  version still being prepared (a later run of the same tag), is never replaced, nor is one it cannot tell. It never
  renames another version, uses the draft that holds this version or else an empty one, and reads the draft and
  the version's build again just before submitting: anything else in the draft, or another run's build on the
  version, stops the run, which names it. A rejected submission (answer or cancel it in App Store Connect first),
  or release notes over What's New's 4,000 characters, stops it before anything changes.
- `version` / `build_number`: optional overrides. A `version` must be above the one on the App Store; a
  `build_number` already uploaded for that version fails the run before the archive. With
  `submit_for_review`, whatever `submit` would refuse (another version being prepared or approved and on its way
  to release, a rejected submission) fails `upload` before the archive, and so does a tag that has shipped (a
  version out or in review holds a build uploaded after its release came out) unless `version` is given. A run
  without `submit_for_review` never touches a review: it goes past a version in review to the next one.
- `upload=false`: runs an unsigned archive and bundled-shell verification in `prepare` without touching `ios-release`.
- When updating Swift packages on a Mac, commit `Package.resolved` so CI locks resolution with
  `-onlyUsePackageVersionsFromResolvedFile`.

### Locally (on a Mac with Xcode)

What App Store Connect has:

| Version (build) | Built from | Where it went |
|---|---|---|
| 1.0.10 (19) | tag `v0.6.0` | sent for review on 2027-01-01 |
| 1.0.9 (18) | tag `v0.5.18` | approved, on sale since 2026-12-21 |
| 1.0.8 (17) | tag `v0.5.17` | approved, on sale from 2026-12-17 until 1.0.9 |
| 1.0.7 (16) | tag `v0.5.15` | internal TestFlight testing only |
| 1.0.6 (15) | tag `v0.5.14` | internal TestFlight testing only |
| 1.0.5 (14) | tag `v0.5.13` | internal TestFlight testing only |
| 1.0.4 (13) | tag `v0.5.12` | internal TestFlight testing only |
| 1.0.3 (12) | tag `v0.5.11` (`ba4d41e3`) | internal TestFlight testing only, not submitted for review |
| 1.0.2 (11) | main at `d30527fd` | approved, on sale from 2026-11-20 until 1.0.8 |
| build 10 | `0c4f0673` | the build before build 11 |

Check App Store Connect for a later build before uploading. The App and OvisNotifications targets
inherit the same project-level build number in Debug and Release.

The app carries the hosted shell of a release,
and Xcode archives `sh.ovis.app` only with one: the tag's `dist-shell.tar.gz`, checked against the SHA-256 the release
published with it, never a shell built on this Mac, and never none. Build from the same tag, as the Android app is
(`apps/mobile/store/android.md`), so the native code and the shell it serves are one release's:

These commands are for tags that contain `apps/mobile`. For an older tag such as `v0.5.16`,
read the instructions from that tag with `git show "$tag:app/store/ios.md"`.

```bash
tag=vX.Y.Z   # the release whose shell the app carries
git switch --detach "$tag"
sh apps/mobile/ios/check.sh                                     # the app's Swift tests
bun install                                             # the app is a workspace: this installs its packages too
dir="$(mktemp -d)"
gh release download "$tag" --pattern 'dist-shell.tar.gz*' --dir "$dir"
cd apps/mobile && OVIS_APP_SHELL_ARCHIVE="$dir/dist-shell.tar.gz" OVIS_APP_SHELL_SHA256="$(cut -d ' ' -f 1 "$dir/dist-shell.tar.gz.sha256")" \
  OVIS_APP_SHELL_TAG="$tag" bun run sync                # build:web, then cap sync ios
bun run open                                            # Xcode
```

In Xcode: target App > Signing & Capabilities > Team: your team (Automatically manage signing
stays on). Destination Any iOS Device (arm64). Product > Archive. When the Organizer opens:
Distribute App > App Store Connect > Upload, keep the defaults, Upload.

The build shows under App Store Connect > the app > TestFlight after Apple processes it (minutes
to an hour). Internal testing (you and up to 100 people on your team) needs no review; external
testers need a short beta review.

## 4. Store listing (App Store Connect > the app > App Store > the iOS version's page)

**Name** (30 at most): `Ovis: Coding Agent Remote`

**Subtitle** (30 at most): `Watch and answer from anywhere`

**Promotional text** (170 at most):

> See and steer the coding agents on your PC from your phone: read their conversations, answer
> their questions, type into their terminals.

**Description:**

> Ovis puts the herdr terminal multiplexer on your phone. See every coding agent running on your
> PC, read its conversation, answer its questions and type into its terminal.
>
> How it works:
> - Install Ovis on your PC (ovis.sh) and open it there.
> - In the app, scan the pairing QR code from Settings > PCs & devices > Connect on the PC, or type
>   its address.
> - The app connects only to your own PC: over Tailscale or your own network, or, once you turn it
>   on on the PC, through the Ovis relay, end-to-end encrypted.
>
> Sign in with GitHub, Google or Apple, or start without an account. No ads, no tracking. Anonymous
> usage counts can be turned off in Settings.
>
> No PC yet? On the first screen, tap Address · Link and type demo to look around with made-up agents.
>
> Ovis is open source: https://github.com/ovis-sh/ovis

**Store pages** (section 3) writes it from here: a text changed in App Store Connect is changed here too, or the next
run puts this one back. The Korean page is in [ko.md](ko.md).

**Keywords** (100 at most): `herdr,terminal,multiplexer,coding agent,ai agent,remote,developer,shell,cli,tailscale`

| Field | Value |
|---|---|
| Support URL | `https://ovis.sh/support/` |
| Marketing URL | `https://ovis.sh` |
| Privacy policy URL | `https://ovis.sh/privacy/` |
| Category | Developer Tools; secondary Productivity |
| Copyright | `2026 devswha` |
| Price | Free |

**Screenshots** (in `apps/mobile/store/ios/`, no real PC in them): the screens of 0.6, taken in the iOS
simulator on 2026-12-31 from a build of main at `37c7532d`. 1 is the first screen, Connect a PC; 2 a chat of
the bundled demo, with a finished answer, the file it changed and the agent's question; 3 the demo's list of
workspaces and agents, which the iPad shows beside the chat. The bar with Demo and Exit is the demo's own.

| Display | Files | Size | Simulator |
|---|---|---|---|
| iPhone 6.9" | `iphone-1-connect.png`, `iphone-2-chat.png`, `iphone-3-workspaces.png` | 1320 x 2868 | iPhone 18 Pro Max, iOS 27.3 |
| iPad 13" | `ipad-1-connect.png`, `ipad-2-chat.png` | 2064 x 2752 | iPad Pro 13-inch (M5), iPadOS 27.3, set to Full Screen Apps |

App Store Connect scales these down for the smaller displays it asks about. All are RGB PNGs
without transparency, with the status bar set to 9:41.

## 5. App Privacy (App Store Connect > the app > App Privacy)

Apple counts data as collected when it leaves the device "in a way that allows you and/or your
third-party partners to access it". What the app shows and sends goes only to a computer the
user runs, so it is not collected in Apple's sense. That holds through the Ovis relay too, on
the terms of its trust model (`docs/relay.md`, Trust model): a PC paired that way is reached
through the developer's `relay.ovis.sh` (or its regional endpoint `relay-ap.ovis.sh`), end-to-end
encrypted between the phone and the PC, so
the relay cannot read the content, and it keeps no logs and stores nothing. The encryption ends
in the app the phone runs for that PC, which is code the developer serves from `app.ovis.sh`
(Cloudflare Pages): it holds the phone's key and shows what the PC sends, so it protects the
content from the relay, not from that code. That code is open source, built by the Release
workflow from each tag and published with its SHA-256, and sends the content only to the PC.
`app.ovis.sh` sees requests for its static files (the phone's address and the PC's relay ID; a
file path or pane the page shows stays in the address's fragment, which is never sent); no code
of the developer's runs on them and the developer keeps no log of them.
One route does reach the developer: the app tells the PC, by fixed names alone, which of its controls were
used and shown and which of its settings were changed (`apps/web/client/count.tsx`), and the Ovis server on the PC puts
that into its anonymous usage counts, which it sends to the developer's telemetry Worker
(`apps/host/services/telemetry.ts`, stored by `apps/telemetry/worker.ts`).
They are on by default (opt-out), start only after the client has shown its notice, and stop when
turned off under Settings > About > Anonymous usage counts (in the app or on the PC), or with
`OVIS_TELEMETRY=0` on the PC. They hold a random ID made on the PC, which settings were changed and
whether they were kept, how often the app's buttons and features were used (never what was typed or which pane),
and the country the receiver reads from the PC's address (the address is not stored); the full list is in
[the guide](../../../docs/guide.md#anonymous-usage-counts).
A second route reaches the developer only once the user signs in (signing in is optional): the
app signs in with the developer's account service, `account.ovis.sh` (`docs/account.md`), which
keeps a random account ID and, for each sign-in method added, a one-way hash of that provider's
ID for the user and, for GitHub and Google, a keyed fingerprint (HMAC) of the verified email
address, used only to say that an account made with another provider may exist (never the address
itself, a name or the provider's tokens); one-way hashes of each signed-in
device's tokens and the push subscription it registered; for each PC added, its name, relay ID and
public key; and, for a join or link-page request, the device's name and public key and the country
and city Cloudflare saw it come from, deleted within about a day, so an approval can show roughly
where it came from (`https://ovis.sh/privacy/#account` lists it all). The device and PC names the user types and the system a device reports (such as iOS or Linux) are
labels for the approval card, not personal info or a device identifier, so they add no data type. Delete account (first screen >
Manage account) erases it at once, as App Review asks of an app that lets people make an account.

Get Started > *Do you or your third-party partners collect data from this app?* **Yes, we collect
data from this app.** Then declare:

| Data type | Use | Linked to the user | Tracking |
|---|---|---|---|
| Usage Data > Product Interaction (which settings were changed in the app and kept, daily use, how often its buttons, menus, fields and shortcuts are used, and which of them were shown) | Analytics | Yes | No |
| Identifiers > Device ID (the random install ID the PC makes; once signed in, the account service's device push subscriptions and PC relay IDs and keys) | Analytics, App Functionality | Yes | No |
| Location > Coarse Location (the country, two letters, of the usage counts; once signed in, the country and city of a join or link-page request) | Analytics, App Functionality | Yes | No |
| Identifiers > User ID (the random account ID, only when signed in) | App Functionality | Yes | No |
| Contact Info > Email Address (a keyed hash of the verified address, kept for the sign-in hint, only when signed in with GitHub or Google; Apple counts a hashed identifier as the data type) | App Functionality | Yes | No |

Not yet in these answers: the device's push token, which the push relay keeps per device since push
shipped with `OvisNotifications` (Device ID, App Functionality, linked, not tracking). The privacy
manifest needs the same line.

The usage counts count as linked: Apple's definition covers data tied to a device-level identifier, and the
receiver stores them with the PC's persistent install ID (random, with no account, name or contact
behind it). None is used for tracking: nothing is combined with other companies' data or shared
with data brokers or advertisers. What the account service keeps is
linked to the account. The privacy manifest lists the same five types with the same purposes, and
`https://ovis.sh/privacy/` describes both routes in full. Privacy policy URL:
`https://ovis.sh/privacy/`.

## 6. Age rating (App Information > Age Rating > Edit)

Every content question: None. Contests: No. Gambling: No. Loot boxes: No. User-generated content
shared with other users: No. Messaging or chat with other users: No. **Unrestricted web access:
Yes**: the connect screen takes any http or https address and opens it in the app's web view, so
a user can open any website, which is what Apple's definition covers ("users can navigate to any
webpage within the app"). Apple then rates the app **16+**. (Only links inside the opened page
that lead elsewhere go to Safari.) If a lower rating ever matters, the app would first have to
refuse addresses that are not an Ovis server, which is an app change, not a form answer.

## 7. App Review information (version page > App Review Information)

- Sign-in required: **No** (signing in is optional, and the demo below needs no account).
- Contact: your name, phone and email.
- Notes:

> Ovis is the phone app for Ovis, an open-source program people run on their own computer to
> watch and control their coding agents and terminals (https://ovis.sh). The app connects only
> to the user's own computer, directly or through the end-to-end encrypted Ovis relay that
> computer turns on. Signing in is optional. To review the whole app without a computer: on the
> first screen, Connect a PC, tap Address · Link (the last button), type demo in the field "Link or
> address of a PC" and tap Connect. This opens the full interface with made-up agents and terminals,
> entirely on the phone. It needs no internet: without it the steps are the same. Exit, at the top,
> leaves it. "Scan QR" uses the camera only to read the pairing code a computer shows.

## 8. Guideline 4.2

Apple may ask about guideline 4.2 (an app that is "mostly a website"). The first screen, Connect a PC,
is the page of `app.ovis.sh`, the one a browser shows too, though the app carries it and opens it with no
internet. So the answer is what the app does natively that no website can:

- a connect screen of its own, which stands in where the first screen does not open: open a PC by its
  address, scan its QR code, and list, open, forget and manage the PCs this phone saved;
- an SSH client: it adds a PC over SSH from the phone, checks and pins its host key, and keeps the
  phone's own SSH key on the device (the setup, Manage and removal screens are the app's);
- the QR scanner (the camera reads a PC's pairing code);
- push notifications through the app (`OvisPush`, with the Notification Service Extension
  `OvisNotifications`);
- direct connections to a PC on the same network (`OvisDirect`), which a page cannot open;
- the bridge the PC's pages use for all of these, and the bundled demo, which runs the whole interface
  offline.

## 9. Every upload

- CI raises the patch of `MARKETING_VERSION` past App Store Connect's and picks the build number itself; raise
  the major or minor in the project by hand. Both are project build settings, so the app and its extension keep
  one version. Archiving locally in Xcode, which picks neither, raise `CURRENT_PROJECT_VERSION` first, and
  `MARKETING_VERSION` too once its version is on the App Store or in review (1.0.9 is live: archive 1.0.10).
- While the repository variable `STORE_RELEASE_IOS` is `on`, the Release run uploads and submits it (section 3).
  Otherwise: run the workflow with `-f submit_for_review=true`, or archive and upload as in section 3, try the
  build in TestFlight on a phone, then select it on the version page > Add for Review > Submit.
