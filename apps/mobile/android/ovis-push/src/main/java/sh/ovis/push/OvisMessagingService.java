package sh.ovis.push;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The relay sends FCM a data message whose "ovis" field is the PC's ciphertext
 * (standard base64); it is decrypted here with this phone's keys and shown as the browser's
 * service worker shows it (apps/web/public/sw.js): the PC's title and body, one notification per tag.
 */
public class OvisMessagingService extends FirebaseMessagingService {
    public static final String ACTION_OPEN_ALERT = "sh.ovis.push.OPEN_ALERT";
    /** the tap of the account's doorbell ring, which names no PC: MainActivity has the shell find the join (AccountRing) */
    public static final String ACTION_OPEN_RING = "sh.ovis.push.OPEN_RING";
    private static final String ACCOUNT_RING_TAG = "ovis-account";
    /** the one page an alert shown by an app from before EXTRA_PAGES names, which may be tapped after the update */
    public static final String EXTRA_ORIGIN = "sh.ovis.push.origin";
    /** the pages that lead to the PC that sent the alert (PcSlots), as the app keys its saved PCs, the last used first */
    public static final String EXTRA_PAGES = "sh.ovis.push.pages";
    public static final String EXTRA_SERVER_ID = "sh.ovis.push.server_id";
    public static final String EXTRA_MACHINE = "sh.ovis.push.machine_id";
    public static final String EXTRA_WORKSPACE = "sh.ovis.push.workspace_id";
    public static final String EXTRA_PANE = "sh.ovis.push.pane_id";

    private static final String CHANNEL = "agent-alerts";
    private static final String TAG = "OvisPush";
    private static final String MOVED_TAG = "ovis-moved";

    @Override
    public void onMessageReceived(RemoteMessage message) {
        String title = "Ovis";
        String body = getString(R.string.ovis_push_fallback);
        String tag = "herdr";
        JSONObject alert = null;
        String sealed = message.getData().get("ovis");
        if (sealed != null) {
            try {
                byte[] plain = WebPushDecrypt.decrypt(Base64.getDecoder().decode(sealed), PushStore.read(this));
                JSONObject payload = new JSONObject(new String(plain, StandardCharsets.UTF_8));
                title = payload.optString("title", "").isEmpty() ? title : payload.getString("title");
                body = payload.optString("body", "");
                tag = payload.optString("tag", "").isEmpty() ? tag : payload.getString("tag");
                alert = payload;
            } catch (GeneralSecurityException | IllegalArgumentException | JSONException e) {
                Log.w(TAG, "a push could not be read: " + e.getClass().getSimpleName());
            }
        }
        show(title, body, tag, alert, sentAt(message.getSentTime(), System.currentTimeMillis()));
    }

    /**
     * FCM gave this phone another token: every endpoint made for the one before is dead, and a PC learns the new one only
     * from its own page (OvisPushPlugin.subscribe), so the phone says that the PCs are to be opened, as they would
     * otherwise just stay silent. The first token of an install finds no endpoint, and says nothing.
     */
    @Override
    public void onNewToken(String token) {
        PushStore.saveToken(this, token);
        // the last PC opened between the look and the notice would take back one that is not up yet (settleMoved)
        synchronized (PushStore.class) {
            if (!PushStore.anyDead(this) || !mayNotify()) return;
            String body = getString(R.string.ovis_push_moved_body);
            Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
            NotificationManagerCompat.from(this).notify(MOVED_TAG, 0, builder(getString(R.string.ovis_push_moved), body)
                .setContentIntent(open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build());
        }
    }

    /** onNewToken's notice goes once no PC has a dead endpoint left. */
    static void settleMoved(Context context) {
        synchronized (PushStore.class) {
            if (!PushStore.anyDead(context)) NotificationManagerCompat.from(context).cancel(MOVED_TAG, 0);
        }
    }

    /** When the alert was sent, for one that comes late: FCM's own time, or now where it gives none or its clock is ahead. */
    static long sentAt(long sent, long now) {
        return sent <= 0 || sent > now ? now : sent;
    }

    private static String field(JSONObject payload, String name) {
        return ShownAlerts.field(payload, name);
    }

    private boolean mayNotify() {
        return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private NotificationCompat.Builder builder(String title, String body) {
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL, getString(R.string.ovis_push_channel), NotificationManager.IMPORTANCE_HIGH)
        );
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_ovis)
            .setColor(0xFF2E3A59)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true);
    }

    private void show(String title, String body, String tag, JSONObject alert, long at) {
        if (!mayNotify()) return;
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        String pane = field(alert, "pane_id");
        if (open != null && pane != null) {
            String endpoint = field(alert, "endpoint");
            open.setAction(ACTION_OPEN_ALERT)
                .putExtra(EXTRA_PAGES, PushStore.pagesOf(this, endpoint).toArray(new String[0]))
                .putExtra(EXTRA_SERVER_ID, field(alert, "server_id"))
                .putExtra(EXTRA_MACHINE, field(alert, "machine_id"))
                .putExtra(EXTRA_WORKSPACE, field(alert, "workspace_id"))
                .putExtra(EXTRA_PANE, pane)
                .putExtra(AlertProof.EXTRA, PushStore.alertProof(this));
        }
        // one tap per notification: Android tells PendingIntents apart by their intent's action, data
        // and component, never its extras, so a shared one would open the latest alert's pane from
        // every notification. The tag, in the data, is what the notification is shown under, so the
        // same alert again replaces both; a request code alone (a hash of the tag) could collide.
        if (open != null && pane != null) open.setData(Uri.fromParts("ovis-alert", tag, null));
        // the account service's ring: one generic line naming no pane, read from what this phone decrypted
        if (open != null && alert != null && pane == null && ACCOUNT_RING_TAG.equals(field(alert, "tag"))) {
            open.setAction(ACTION_OPEN_RING)
                .putExtra(AlertProof.EXTRA, PushStore.alertProof(this))
                .setData(Uri.fromParts("ovis-ring", tag, null));
        }
        PendingIntent tap = open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        ShownAlerts.show(this, tag, alert, builder(title, body).setWhen(at).setShowWhen(true).setContentIntent(tap));
    }
}
