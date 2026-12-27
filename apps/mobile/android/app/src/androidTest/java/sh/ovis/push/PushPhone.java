package sh.ovis.push;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.res.Resources;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.google.firebase.messaging.RemoteMessage;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.TreeMap;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/** The phone's side of push for the instrumented tests, with no Firebase project and no relay: a PC's push as FCM hands it over, and what is up. */
public final class PushPhone {
    private static final class Service extends OvisMessagingService {
        private Runnable meanwhile;

        Service(Context context) {
            attachBaseContext(context);
        }

        /** onNewToken reads its words once it knows that a PC has a dead endpoint, and before it shows the notice. */
        @Override
        public Resources getResources() {
            Runnable now = meanwhile;
            meanwhile = null;
            if (now != null) now.run();
            return super.getResources();
        }
    }

    private PushPhone() {}

    public static void reset(Context context) {
        context.getSharedPreferences("ovis_push", Context.MODE_PRIVATE).edit().clear().commit();
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    public static void subscribed(Context context, String page, String vapidKey, String endpoint, String token) throws Exception {
        PushStore.saveSlot(context, page, endpoint, token, vapidKey, System.currentTimeMillis(), true);
    }

    /** What an app from before the slots kept: `entries`, by page origin. */
    public static void keptBefore(Context context, JSONObject entries) {
        context.getSharedPreferences("ovis_push", Context.MODE_PRIVATE).edit().remove("pcs").putString("endpoints", entries.toString()).commit();
    }

    /** The code of the refusal, or null, as `asking`'s page subscribes for `vapidKey` and `shown` is up once it is answered. */
    public static String subscribes(Context context, String asking, String shown, String vapidKey) {
        return subscribes(context, asking, shown, vapidKey, () -> {});
    }

    /** `meanwhile` happens after FCM gave the token and before the endpoint is kept. */
    public static String subscribes(Context context, String asking, String shown, String vapidKey, Runnable meanwhile) {
        String[] refused = { null };
        OvisPushPlugin plugin = new OvisPushPlugin() {
            @Override public Context getContext() { return context; }
            @Override String shownPc() { meanwhile.run(); return shown; }
            @Override String fcmToken() { return "t1"; }
        };
        plugin.register(new PluginCall(null, "OvisPush", "1", "subscribe", new JSObject().put(OvisPushPlugin.ASKED_BY, asking).put("applicationServerKey", vapidKey)) {
            @Override public void resolve(JSObject data) {}
            @Override public void reject(String message, String code, Exception error, JSObject data) { refused[0] = code; }
        }, false);
        return refused[0];
    }

    public static String endpointOf(Context context, String page) {
        PcSlots.Slot slot = PushStore.slotAt(context, page);
        return slot == null ? null : slot.endpoint;
    }

    public static void newToken(Context context, String token) {
        new Service(context).onNewToken(token);
    }

    /** `token` comes, and the last PC is opened between the look for dead endpoints and the notice; done once both are. */
    public static void newTokenAsTheLastPcOpens(Context context, String token, String page, String vapidKey, String endpoint) throws InterruptedException {
        Thread opens = new Thread(() -> {
            try {
                subscribed(context, page, vapidKey, endpoint, token);
            } catch (Exception e) {
                throw new AssertionError(e);
            }
            OvisMessagingService.settleMoved(context);
        });
        Service service = new Service(context);
        service.meanwhile = () -> {
            opens.start();
            try {
                opens.join(1000);
            } catch (InterruptedException e) {
                throw new AssertionError(e);
            }
        };
        service.onNewToken(token);
        opens.join();
    }

    /** `payload` encrypted for this phone (RFC 8291) and handed to the service as FCM does, sent at `sentAt`. */
    public static void arrives(Context context, JSONObject payload, long sentAt) throws Exception {
        PushKeys phone = PushStore.keys(context), pc = PushKeys.generate();
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(pc.privateKey());
        agreement.doPhase(PushKeys.publicKey(phone.publicPoint), true);
        byte[] salt = new byte[16];
        byte[] ikm = hmac(hmac(phone.auth, agreement.generateSecret()), text("WebPush: info\0"), phone.publicPoint, pc.publicPoint, new byte[] { 1 });
        byte[] prk = hmac(salt, ikm);
        byte[] cek = Arrays.copyOf(hmac(prk, text("Content-Encoding: aes128gcm\0"), new byte[] { 1 }), 16);
        byte[] nonce = Arrays.copyOf(hmac(prk, text("Content-Encoding: nonce\0"), new byte[] { 1 }), 12);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(cek, "AES"), new GCMParameterSpec(128, nonce));
        byte[] plain = text(payload + "\2");
        byte[] sealed = cipher.doFinal(plain);
        ByteBuffer message = ByteBuffer.allocate(86 + sealed.length).put(salt).putInt(4096).put((byte) 65).put(pc.publicPoint).put(sealed);
        Bundle bundle = new Bundle();
        bundle.putString("ovis", Base64.getEncoder().encodeToString(message.array()));
        bundle.putLong("google.sent_time", sentAt);
        new Service(context).onMessageReceived(new RemoteMessage(bundle));
    }

    /** What is up, by tag, once the system lists `count` of them, or as it is after a few seconds. */
    public static Map<String, StatusBarNotification> up(Context context, int count) throws InterruptedException {
        Map<String, StatusBarNotification> up = new TreeMap<>();
        for (int tries = 0; tries < 50; tries++) {
            up.clear();
            for (StatusBarNotification shown : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
                // the system adds a summary of its own over several alerts
                if ((shown.getNotification().flags & Notification.FLAG_GROUP_SUMMARY) == 0) up.put(shown.getTag(), shown);
            }
            if (up.size() == count) return up;
            Thread.sleep(100);
        }
        return up;
    }

    private static byte[] text(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] hmac(byte[] key, byte[]... data) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        for (byte[] part : data) mac.update(part);
        return mac.doFinal();
    }
}
