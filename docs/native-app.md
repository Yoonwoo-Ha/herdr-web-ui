# Native apps

Overview of the Android, iOS, macOS, Windows, and desktop wrappers under `app/`. Full historical design notes are preserved in Git history (`git log docs/native-app.md`).

## The app carries its client

The phone and desktop store apps bundle their own copy of the web client. Servers remain backward-compatible down to `MIN_SUPPORTED_CLIENT_VERSION` (`server/relay/client-floor.ts`).

## The bundled shell (Android)

The Android Capacitor wrapper (`app/android/`) bundles the hosted shell assets and bridges native auth, direct-LAN checks, and push registration.

## The shell inside the app (iOS)

The iOS Capacitor wrapper (`app/ios/`) embeds the hosted shell assets inside the app bundle and handles native auth, direct connections, and APNs push delivery.

### Checking cross-app paste on a signed iPhone

An in-app copy and paste does not test access to another app's clipboard. On a signed build, copy a known plain-text note from Notes, then a small image from Photos. Paste the text with the terminal input line both closed and open; paste the image into the open line. Use a test pane, not a live shell. Check the received text or attachment, not just whether a prompt appeared.

Repeat with **Paste from Other Apps** set to Ask, Allow and Deny when the setting is available. Record whether iOS prompted, what choice was made, and whether anything reached the pane. A denied or cancelled read must send nothing. `UIPasteboard` programmatic reads and a [system paste control](https://developer.apple.com/documentation/uikit/uipastecontrol) do not have the same permission flow. An empty result on an unsigned simulator does not establish that the source clipboard was empty or that a signed phone will show the same prompt.

## The app (app)

Platform wrappers, store metadata, and packaging scripts live in `app/` (`app/android`, `app/ios`, `app/electron`, `app/mac`, `app/windows`, `app/store`).

## Direct on the same network

Native wrappers probe direct LAN / Tailscale reachability before falling back to the end-to-end encrypted relay (`docs/relay.md`).

## Notifications

Native push notifications route through `push-relay/` and `server/push.ts`, delivering encrypted payloads without exposing terminal or chat content to the relay.

## Push in the app

The native wrappers lack Web Push service workers, so `src/lib/push.ts` and `src/lib/notifications.ts` ask the Capacitor `OvisPush` plugin for a `PushSubscription.toJSON()`-shaped registration and hand it to `server/push.ts` unchanged.

## Nightly Android APK (GitHub)

Daily signed Android APKs of `main` (`sh.ovis.app.nightly`, **Ovis Nightly**) are built and signed by `.github/workflows/beta.yml` (using the `nightly-signing` environment, separate from Google Play's upload key) and published on the `android-nightly` GitHub prerelease. Direct download and Obtainium tracking instructions live in [guide.md](guide.md#android-apk-without-google-play).

The Nightly updates itself with the preview build's updater (`PreviewUpdater`, `HerdrShell.previewUpdate`, Settings → About through `src/lib/previewAppUpdate.ts`). Its feed is `BuildConfig.PREVIEW_FEED` = `https://github.com/ovis-sh/ovis/releases/download/android-nightly/` (`OVIS_NIGHTLY_FEED` points a test build at another https folder). `android-publish` uploads the signed APK and its `.sha256` first, then `version.json` (`{"versionCode", "versionName", "apk", "sha256"}`, read from the signed APK with `aapt2`), so a reader never finds a `version.json` naming an APK that is not up yet. The updater follows GitHub's https redirect to its asset host, downloads the APK, checks its SHA-256 and hands it to the system installer; `REQUEST_INSTALL_PACKAGES` is in `src/nightly/AndroidManifest.xml` and `src/preview/AndroidManifest.xml` only. When the app opens it checks at most every half hour and offers a downloaded Nightly once. **Settings → About → Get beta updates** (the Nightly only, on by default) turns that check off; Check for updates still works by hand. A Nightly's version name carries its version code (`1.0.12-nightly.5540`), so About tells the running build from the one offered.

The store app never updates itself: `checkReleaseStoreUpdates` (`app/android/app/build.gradle`) fails every release build (assemble, bundle, package, install) whose merged manifest asks for `REQUEST_INSTALL_PACKAGES` or whose `PREVIEW_FEED` is not empty.
