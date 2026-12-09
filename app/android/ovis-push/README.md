# ovis-push: Android push through FCM

The Android half of the phone app's push (push-relay/README.md). The PC's
`server/push.ts` sends Web Push as it does to a browser; the push relay (`push-relay/`) hands
each push to Firebase Cloud Messaging (FCM) as a data message holding the PC's ciphertext; this
module receives it, decrypts it with keys only the phone holds, and shows it. Neither the relay
nor Google can read a push.

## What is here

The `OvisPush` Capacitor plugin (`OvisPushPlugin`) answers the client's `src/lib/push.ts` like a
browser's push manager, as the iOS app's plugin does (`app/ios/App/App/OvisPushPlugin.swift`). `OvisMessagingService` receives the FCM data messages,
decrypts them (`WebPushDecrypt`, RFC 8291 / RFC 8188 `aes128gcm`) and shows them.

The module is wired in from `app/android/settings.gradle`, which includes it and adds it to
`:app`, and its manifest merges into the app's (the service, the provider, `POST_NOTIFICATIONS`).

## Setting it up (the owner)

1. **Firebase project**: console.firebase.google.com > Add project (any name, for example
   `ovis`), Google Analytics off.
2. **Android app in it**: Project overview > Add app > Android. Package name `sh.ovis.app`,
   nickname `Ovis`. No SHA-1 is needed for FCM. Download `google-services.json`.
3. **Put it in the build**: copy it to `app/android/app/google-services.json`. That path is
   ignored by git; never commit it. (Or keep it anywhere and set `OVIS_GOOGLE_SERVICES` to its
   path when building.) `ovis-push/build.gradle` reads it and gives Firebase what the
   google-services Gradle plugin would, so no plugin is needed. Without the file the app builds
   and runs with push unavailable. `google-services.example.json` shows the shape with fake
   values.
4. **Relay credentials**: Firebase console > Project settings > Service accounts > Generate new
   private key. That JSON is a secret: it goes only into the relay, as
   `wrangler secret put FCM_SERVICE_ACCOUNT < key.json` (push-relay/README.md), then delete
   the downloaded file.
5. **Relay address**: the app registers with `https://push.ovis.sh`
   (`res/values/strings.xml`, `ovis_push_relay`); a self-hosted relay goes there.

## Privacy

The phone's FCM token goes to the relay, which keeps it to forward pushes (push-relay/README.md,
"What it keeps"). Google Play's Data safety answers declare it under Device or other IDs
(`app/store/android.md`), and the privacy policy says the same. Firebase's own automatic token
is off until a PC or the account's doorbell subscribes (`firebase_messaging_auto_init_enabled`), so a
phone that never turns alerts on never contacts FCM.

## Tests

`./gradlew :ovis-push:testDebugUnitTest` in `app/android`: decryption of RFC 8291's example, a
changed ciphertext and other keys refused, and generated keys whose halves match.
