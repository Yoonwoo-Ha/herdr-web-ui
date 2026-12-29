package sh.ovis.push;

import android.Manifest;
import android.app.Activity;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The endpoint is the relay's, for this phone's FCM token; one per PC (PcSlots), as the
 * relay pins each endpoint to the PC key it was registered with.
 */
@CapacitorPlugin(
    name = "OvisPush",
    permissions = @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
)
public class OvisPushPlugin extends Plugin {
    private static final int RELAY_TIMEOUT_MS = 15_000;
    /** where a `subscribe` call keeps the page that asked: another PC's may be up once the person answered the permission */
    static final String ASKED_BY = "ovis.askedBy";

    /**
     * The open PC's subscription, or null: also for an endpoint that takes nothing any more, as FCM replaced this phone's
     * token, so the page subscribes again. With `endpointOnly` that one is given too, for the PC to drop, with those before it.
     */
    @PluginMethod
    public void getSubscription(PluginCall call) {
        boolean endpointOnly = Boolean.TRUE.equals(call.getBoolean("endpointOnly", false));
        PcSlots.Slot saved = PushStore.heldAt(getContext(), shownPc());
        if (saved != null && !endpointOnly && PushStore.dead(getContext(), saved)) saved = null;
        try {
            JSObject result = new JSObject();
            if (saved == null) result.put("subscription", JSONObject.NULL);
            else if (endpointOnly) {
                result.put("subscription", new JSObject().put("endpoint", saved.endpoint));
                result.put("earlier", new JSArray(saved.was));
            } else {
                PushKeys keys = PushStore.stored(getContext());
                result.put("subscription", keys == null ? JSONObject.NULL : subscription(saved.endpoint, keys));
            }
            call.resolve(result);
        } catch (PushKeys.Damaged damaged) {
            JSObject result = new JSObject();
            result.put("subscription", JSONObject.NULL);
            call.resolve(result);
        } catch (GeneralSecurityException e) {
            call.reject("The push keys could not be read", "failed", e);
        }
    }

    /**
     * Asks for notifications (Android 13 and later), then gets this PC an endpoint, reusing the saved
     * one while its FCM token and PC key are unchanged. `applicationServerKey`: the PC's VAPID public
     * key (its GET /api/push), base64url, as a browser's pushManager.subscribe takes it; the relay pins
     * the endpoint to it. `renew`: the page has its PC drop the endpoints it had before (`earlier` in the answer,
     * apps/web/bridge/lib/push.ts subscribeApp), so one that grows old is replaced before the relay drops it.
     * A page that does not say so keeps the old one: its PC would ring twice.
     */
    @PluginMethod
    public void subscribe(PluginCall call) {
        String page = shownPc();
        if (page == null) {
            call.reject("Push needs an open PC", "no_pc");
            return;
        }
        call.getData().put(ASKED_BY, page);
        if (!isPublicKey(call.getString("applicationServerKey"))) {
            call.reject("applicationServerKey must be the PC's VAPID public key", "invalid_key");
            return;
        }
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.reject("This build of the app has no push set up (google-services.json)", "unavailable");
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsAnswered");
            return;
        }
        getBridge().execute(() -> register(call, false));
    }

    /**
     * The account's doorbell (apps/web/bridge/lib/account/doorbell.ts): this phone at the relay for the account
     * service's key (`applicationServerKey`), kept apart from every PC's endpoint. It never asks for
     * notifications: it answers `permission` unless they are allowed. Any page with the bridge may call
     * it, as subscribe: what it hands back is an endpoint pinned to the key the page named and the
     * phone's one key pair, which every PC this phone subscribed for holds already.
     */
    @PluginMethod
    public void subscribeAccount(PluginCall call) {
        if (!isPublicKey(call.getString("applicationServerKey"))) {
            call.reject("applicationServerKey must be the account service's VAPID public key", "invalid_key");
            return;
        }
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.reject("This build of the app has no push set up (google-services.json)", "unavailable");
            return;
        }
        boolean allowed = Build.VERSION.SDK_INT >= 33
            ? getPermissionState("notifications") == PermissionState.GRANTED
            : NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        if (!allowed) {
            call.reject("Notifications are off for Ovis", "permission");
            return;
        }
        getBridge().execute(() -> register(call, true));
    }

    /** The doorbell's endpoint is forgotten once the sign-in is gone, which the account service was told first. */
    @PluginMethod
    public void unsubscribeAccount(PluginCall call) {
        PushStore.forgetAccount(getContext());
        call.resolve();
    }

    /** { ring }: whether a ring of the doorbell waits (AccountRing), taken unless `keep` only looks. */
    @PluginMethod
    public void takeRing(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ring", Boolean.TRUE.equals(call.getBoolean("keep", false)) ? AccountRing.waiting() : AccountRing.take());
        call.resolve(result);
    }

    /**
     * { notifications: "granted" | "denied" | "prompt" | "prompt-with-rationale" }, which the client
     * reads in place of a browser's Notification.permission. Before Android 13 there is no
     * permission to ask (Capacitor's own answer would be "prompt", and asking would fail), only
     * whether the user left the app's notifications on.
     */
    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) super.checkPermissions(call);
        else call.resolve(notificationsEnabled());
    }

    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) super.requestPermissions(call);
        else call.resolve(notificationsEnabled());
    }

    private JSObject notificationsEnabled() {
        JSObject result = new JSObject();
        result.put("notifications", NotificationManagerCompat.from(getContext()).areNotificationsEnabled() ? "granted" : "denied");
        return result;
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        if (getPermissionState("notifications") == PermissionState.GRANTED) getBridge().execute(() -> register(call, false));
        else call.reject("Notifications are off for Ovis", "permission");
    }

    /**
     * The client asks once the PC has dropped the subscription: the
     * relay keeps the endpoint live, so forgetting it before would leave the PC pushing to this phone.
     */
    @PluginMethod
    public void unsubscribe(PluginCall call) {
        String page = shownPc();
        try {
            if (page != null) PushStore.forget(getContext(), page);
            OvisMessagingService.settleMoved(getContext());
            call.resolve();
        } catch (JSONException e) {
            call.reject("Could not forget the endpoint", "failed", e);
        }
    }

    /** { alerts: [{ id, pane_id, machine_id, kind }] }: the open PC's pane alerts up on this phone, never another PC's (ShownAlerts). */
    @PluginMethod
    public void listAlerts(PluginCall call) {
        PcSlots.Slot pc = PushStore.slotAt(getContext(), shownPc());
        try {
            JSArray alerts = new JSArray();
            if (pc != null) for (JSONObject alert : ShownAlerts.of(getContext(), pc)) alerts.put(alert);
            JSObject result = new JSObject();
            result.put("alerts", alerts);
            call.resolve(result);
        } catch (JSONException e) {
            call.reject("The alerts could not be listed", "failed", e);
        }
    }

    /** Closes the open PC's alerts of `ids` (listAlerts), each alone: one that took its place meanwhile stays. */
    @PluginMethod
    public void dismiss(PluginCall call) {
        PcSlots.Slot pc = PushStore.slotAt(getContext(), shownPc());
        JSArray named = call.getArray("ids", new JSArray());
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < named.length(); i++) ids.add(named.optString(i));
        if (pc != null) ShownAlerts.dismiss(getContext(), pc, ids);
        call.resolve();
    }

    /** The saved PC whose page is loaded now (PcPage), or null; asked on the UI thread, as only it reads the WebView. */
    String shownPc() {
        Activity activity = getActivity();
        if (!(activity instanceof PcPage)) return null;
        CompletableFuture<String> shown = new CompletableFuture<>();
        activity.runOnUiThread(() -> shown.complete(((PcPage) activity).shownPc()));
        try {
            return shown.get(5, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (ExecutionException | TimeoutException unanswered) {
            return null;
        }
    }

    String fcmToken() throws ExecutionException, InterruptedException, TimeoutException {
        FirebaseMessaging messaging = FirebaseMessaging.getInstance();
        // keeps the token fresh from now on; the manifest leaves it off until a PC subscribes
        messaging.setAutoInitEnabled(true);
        return Tasks.await(messaging.getToken(), 30, TimeUnit.SECONDS);
    }

    /** `account`: the doorbell's slot (subscribeAccount), else the open PC's. */
    void register(PluginCall call, boolean account) {
        String vapidKey = call.getString("applicationServerKey").replace("=", "");
        try {
            String known = PushStore.token(getContext());
            String token = fcmToken();
            PushStore.learnToken(getContext(), known, token);
            String endpoint;
            JSObject result = new JSObject();
            if (account) {
                PushStore.Endpoint saved = PushStore.accountEndpoint(getContext());
                boolean live = saved != null && token.equals(saved.token) && vapidKey.equals(saved.vapidKey.replace("=", ""));
                endpoint = live ? saved.endpoint : registerWithRelay(token, vapidKey);
                PushStore.saveAccountEndpoint(getContext(), endpoint, token, vapidKey);
            } else {
                String page = call.getData().optString(ASKED_BY);
                boolean renew = Boolean.TRUE.equals(call.getBoolean("renew", false));
                endpoint = pcEndpoint(page, token, vapidKey, renew);
                if (!page.equals(shownPc())) {
                    call.reject("Push needs an open PC", "no_pc");
                    return;
                }
                result.put("earlier", new JSArray(PushStore.saveSlot(getContext(), page, endpoint, token, vapidKey, System.currentTimeMillis(), renew).was));
                OvisMessagingService.settleMoved(getContext());
            }
            result.put("subscription", subscription(endpoint, PushStore.keys(getContext())));
            call.resolve(result);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            call.reject("Push setup was interrupted", "failed", e);
        } catch (ExecutionException | TimeoutException | IOException | GeneralSecurityException | JSONException e) {
            call.reject("Could not set up push: " + e.getMessage(), "failed", e);
        }
    }

    /** The PC's endpoint: the kept one while it was made for this token, and with `renew` a new one in time, where the relay gives it. */
    private String pcEndpoint(String page, String token, String vapidKey, boolean renew) throws IOException, JSONException {
        PcSlots.Slot saved = PushStore.slotOf(getContext(), vapidKey, page);
        if (saved == null || !token.equals(saved.token)) return registerWithRelay(token, vapidKey);
        if (!renew || !saved.ageing(System.currentTimeMillis())) return saved.endpoint;
        try {
            return registerWithRelay(token, vapidKey);
        } catch (IOException | JSONException later) {
            return saved.endpoint;
        }
    }

    /** POST /v1/register on the relay (apps/push-relay/worker.ts): this FCM token gets a new endpoint, pinned to the PC's key. */
    private String registerWithRelay(String token, String vapidKey) throws IOException, JSONException {
        String relay = getContext().getString(R.string.ovis_push_relay);
        HttpURLConnection connection = (HttpURLConnection) new URL(relay + "/v1/register").openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(RELAY_TIMEOUT_MS);
            connection.setReadTimeout(RELAY_TIMEOUT_MS);
            connection.setDoOutput(true);
            connection.setRequestProperty("content-type", "application/json");
            byte[] body = new JSONObject().put("service", "fcm").put("token", token).put("vapid_key", vapidKey).toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
            int status = connection.getResponseCode();
            if (status != 201) throw new IOException("the push relay answered " + status);
            String answer;
            try (InputStream in = connection.getInputStream()) {
                answer = readAll(in);
            }
            String endpoint = new JSONObject(answer).getString("endpoint");
            if (!endpoint.startsWith(relay + "/v1/push/")) throw new IOException("the push relay gave an endpoint elsewhere");
            return endpoint;
        } finally {
            connection.disconnect();
        }
    }

    /** The whole stream as UTF-8 (InputStream.readAllBytes needs Android 13). */
    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        for (int read; (read = in.read(buffer)) != -1; ) out.write(buffer, 0, read);
        return out.toString("UTF-8");
    }

    /** An uncompressed P-256 point in base64url, as the Push API's applicationServerKey is. */
    private static boolean isPublicKey(String value) {
        if (value == null) return false;
        try {
            byte[] point = Base64.getUrlDecoder().decode(value.replace("=", ""));
            return point.length == 65 && point[0] == 4;
        } catch (IllegalArgumentException notBase64Url) {
            return false;
        }
    }

    private JSObject subscription(String endpoint, PushKeys keys) {
        Base64.Encoder url = Base64.getUrlEncoder().withoutPadding();
        JSObject keyFields = new JSObject();
        keyFields.put("p256dh", url.encodeToString(keys.publicPoint));
        keyFields.put("auth", url.encodeToString(keys.auth));
        JSObject subscription = new JSObject();
        subscription.put("endpoint", endpoint);
        subscription.put("expirationTime", JSONObject.NULL);
        subscription.put("keys", keyFields);
        return subscription;
    }
}
