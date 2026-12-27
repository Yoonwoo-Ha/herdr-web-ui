package sh.ovis.push;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Bundle;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The PCs' alerts up on this phone, for the page of a PC to close those that are over, as a browser's page does with its
 * worker's (next/bridge/lib/notifications.ts closeAlerts). Each carries in its extras what it is about and the endpoint it
 * was sent to, so a page is told of its own PC's alone; one that names none (an older PC, an older app) stays.
 */
final class ShownAlerts {
    private static final String ID = "sh.ovis.push.alert_id";
    private static final String ENDPOINT = "sh.ovis.push.endpoint";
    private static final String MACHINE = "sh.ovis.push.machine_id";
    private static final String PANE = "sh.ovis.push.pane_id";
    private static final String KIND = "sh.ovis.push.kind";

    /** The alert shown last under each tag: the system lists the one before it for a moment after it was replaced. */
    private static final Map<String, String> latest = new HashMap<>();

    private ShownAlerts() {}

    /** Shows the alert under `tag` as `id`, a new one; `about` is the PC's decrypted alert, null for one that could not be read. */
    static synchronized void show(Context context, String tag, String id, JSONObject about, NotificationCompat.Builder notification) {
        Bundle extras = new Bundle();
        extras.putString(ID, id);
        extras.putString(ENDPOINT, field(about, "endpoint"));
        extras.putString(MACHINE, field(about, "machine_id"));
        extras.putString(PANE, field(about, "pane_id"));
        extras.putString(KIND, field(about, "kind"));
        latest.put(tag, id);
        NotificationManagerCompat.from(context).notify(tag, 0, notification.addExtras(extras).build());
    }

    /** `pc`'s pane alerts as the page reads them: { id, pane_id, machine_id, kind }, the last two null where the PC named none. */
    static List<JSONObject> of(Context context, PcSlots.Slot pc) throws JSONException {
        List<JSONObject> alerts = new ArrayList<>();
        for (StatusBarNotification shown : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
            Bundle extras = shown.getNotification().extras;
            if (!sentBy(pc, extras) || extras.getString(PANE) == null) continue;
            alerts.add(new JSONObject().put("id", extras.getString(ID)).put("pane_id", extras.getString(PANE))
                .put("machine_id", orNull(extras.getString(MACHINE))).put("kind", orNull(extras.getString(KIND))));
        }
        return alerts;
    }

    /** Closes those of `pc`'s alerts named in `ids`, and none that took the place of one meanwhile. */
    static synchronized void dismiss(Context context, PcSlots.Slot pc, Collection<String> ids) {
        for (StatusBarNotification shown : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
            Bundle extras = shown.getNotification().extras;
            String id = extras == null ? null : extras.getString(ID);
            if (sentBy(pc, extras) && ids.contains(id) && isLatest(shown.getTag(), id)) NotificationManagerCompat.from(context).cancel(shown.getTag(), shown.getId());
        }
    }

    /** The alert that is up under `tag`, or null. */
    static StatusBarNotification under(Context context, String tag) {
        for (StatusBarNotification shown : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
            if (tag.equals(shown.getTag()) && isLatest(tag, idOf(shown.getNotification()))) return shown;
        }
        return null;
    }

    static String idOf(Notification alert) {
        return String.valueOf(alert.extras.getString(ID));
    }

    /** Says `text` in place of what `alert` says, without its buttons. It opens what it did. */
    static void say(Context context, String tag, Notification alert, int text, boolean silent) {
        String said = context.getString(text);
        again(context, tag, alert, new NotificationCompat.Builder(context, alert).setContentText(said).setStyle(new NotificationCompat.BigTextStyle().bigText(said)).setSubText(null).clearActions(), silent);
    }

    /**
     * `say`, as an alert of its own, for whoever pressed may look elsewhere by now; and until it stands there: Android drops
     * what an app says too often in a second, and nothing else follows.
     */
    static void sayLast(Context context, String tag, Notification alert, int text) {
        for (int tries = 0; tries < 4; tries++) {
            say(context, tag, alert, text, false);
            SystemClock.sleep(250);
            StatusBarNotification up = under(context, tag);
            if (up == null || !idOf(up.getNotification()).equals(idOf(alert)) || context.getString(text).contentEquals(up.getNotification().extras.getCharSequence(Notification.EXTRA_TEXT, ""))) return;
        }
    }

    /** Says `text` over what `alert` says, and leaves the rest as it is: whoever answers from it has to read the question. */
    static void hint(Context context, String tag, Notification alert, int text) {
        again(context, tag, alert, new NotificationCompat.Builder(context, alert).setSubText(context.getString(text)), true);
    }

    /** Unless a newer one took its place. */
    private static synchronized void again(Context context, String tag, Notification alert, NotificationCompat.Builder now, boolean silent) {
        if (isLatest(tag, idOf(alert))) NotificationManagerCompat.from(context).notify(tag, 0, now.setOnlyAlertOnce(silent).setSilent(silent).build());
    }

    /** Closes `alert`, and none that took its place. */
    static synchronized void close(Context context, String tag, Notification alert) {
        if (isLatest(tag, idOf(alert))) NotificationManagerCompat.from(context).cancel(tag, 0);
    }

    static synchronized boolean isLatest(String tag, String id) {
        String last = latest.get(tag);
        return last == null || last.equals(id);
    }

    private static boolean sentBy(PcSlots.Slot pc, Bundle extras) {
        return extras != null && extras.getString(ID) != null && pc.had(extras.getString(ENDPOINT));
    }

    static String field(JSONObject payload, String name) {
        if (payload == null || payload.isNull(name)) return null;
        String value = payload.optString(name, "");
        return value.isEmpty() ? null : value;
    }

    private static Object orNull(String value) {
        return value == null ? JSONObject.NULL : value;
    }
}
