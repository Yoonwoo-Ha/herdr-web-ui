package sh.ovis.push;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The PCs' alerts up on this phone, for the page of a PC to close those that are over, as a browser's page does with its
 * worker's (apps/web/bridge/lib/notifications.ts closeAlerts). Each carries in its extras what it is about and the endpoint it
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

    /** Shows the alert under `tag`; `about` is the PC's decrypted alert, null for one that could not be read. */
    static synchronized void show(Context context, String tag, JSONObject about, NotificationCompat.Builder notification) {
        String id = UUID.randomUUID().toString();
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
