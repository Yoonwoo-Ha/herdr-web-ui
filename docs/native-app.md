# Native apps

Overview of the Android, iOS, macOS, Windows, and desktop wrappers under `app/`. Full historical design notes are preserved in Git history (`git log docs/native-app.md`).

## The app carries its client

The phone and desktop store apps bundle their own copy of the web client. Servers remain backward-compatible down to `MIN_SUPPORTED_CLIENT_VERSION` (`server/relay/client-floor.ts`).

## The bundled shell (Android)

The Android Capacitor wrapper (`app/android/`) bundles the hosted shell assets and bridges native auth, direct-LAN checks, and push registration.

## The shell inside the app (iOS)

The iOS Capacitor wrapper (`app/ios/`) embeds the hosted shell assets inside the app bundle and handles native auth, direct connections, and APNs push delivery.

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
