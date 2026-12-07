package sh.ovis.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The preview build's and the Nightly's own updates (build types "preview" and "nightly" in build.gradle): only they
 * have a feed, BuildConfig.PREVIEW_FEED (OVIS_PREVIEW_FEED for a preview; the android-nightly prerelease for the
 * Nightly), and the permission to hand an APK to the system installer (src/preview, src/nightly AndroidManifest.xml).
 * Every other build has neither, and its state is "off". The feed is a folder with version.json, {"versionCode": 1021,
 * "versionName": "1.0.6-preview.21", "apk": "<file>", "sha256": "<hex>"}, beside the APK it names. The Nightly also has
 * Get beta updates in Settings → About: off, the app no longer checks by itself when it opens.
 */
final class PreviewUpdater {
    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
    private static final int TIMEOUT_MS = 20_000;
    private static final int VERSION_FILE_MAX = 16 * 1024;
    private static final long CHECK_EVERY_MS = 30L * 60 * 1000;
    private static final int REDIRECTS_MAX = 5;
    private static final String PREFERENCES = "ovis-updates";
    private static final String BETA_UPDATES = "betaUpdates";

    static final class Release {
        final int code;
        final String name;
        final String apk;
        final String sha256;

        Release(int code, String name, String apk, String sha256) {
            this.code = code;
            this.name = name;
            this.apk = apk;
            this.sha256 = sha256;
        }
    }

    private PreviewUpdater() {}

    /** The feed `value` names when it is an https folder (ending in "/"), else null. */
    static String feedOf(String value) {
        if (value == null || value.isEmpty() || !value.endsWith("/")) return null;
        try {
            URI uri = new URI(value);
            return "https".equals(uri.getScheme()) && uri.getHost() != null ? value : null;
        } catch (URISyntaxException e) {
            return null;
        }
    }

    static boolean enabled() {
        return feedOf(BuildConfig.PREVIEW_FEED) != null;
    }

    /** Get beta updates: the Nightly's switch alone, the preview build always checks */
    static boolean hasSwitch(String buildType) {
        return "nightly".equals(buildType);
    }

    static boolean checksByItself(Context context) {
        return !hasSwitch(BuildConfig.BUILD_TYPE) || context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getBoolean(BETA_UPDATES, true);
    }

    static void setChecksByItself(Context context, boolean on) {
        if (hasSwitch(BuildConfig.BUILD_TYPE)) context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putBoolean(BETA_UPDATES, on).apply();
    }

    /**
     * Where a redirect from `from` leads: https only. The feed's own server sends it (GitHub hands a release's files out
     * from its asset host), and the APK's SHA-256 in version.json still decides what is installed.
     */
    static String redirectTarget(String from, String location) throws IOException {
        URI next;
        try {
            next = new URI(from).resolve(location);
        } catch (URISyntaxException | IllegalArgumentException e) {
            throw new IOException(from + " redirected to " + location);
        }
        if (!"https".equals(next.getScheme()) || next.getHost() == null) throw new IOException(from + " redirected off https to " + location);
        return next.toString();
    }

    /** version.json read against `feed`: the APK it names resolves beside it and must stay on the feed's origin. */
    static Release parse(String json, String feed) throws JSONException {
        JSONObject body = new JSONObject(json);
        String sha = body.getString("sha256").toLowerCase(Locale.ROOT);
        if (!SHA256.matcher(sha).matches()) throw new JSONException("sha256 is not 64 hex digits");
        URI base = URI.create(feed);
        URI apk = base.resolve(body.getString("apk"));
        if (!"https".equals(apk.getScheme()) || !base.getHost().equals(apk.getHost()) || base.getPort() != apk.getPort()) {
            throw new JSONException("the APK is not on the feed's origin");
        }
        return new Release(body.getInt("versionCode"), body.getString("versionName"), apk.toString(), sha);
    }

    static boolean newer(Release release, int current) {
        return release.code > current;
    }

    // The one update in flight, shared by the check when the app opens (offer) and Settings (HerdrShellPlugin)
    private static String phase = "idle";
    private static String update;
    private static String error;
    private static File downloaded;
    private static boolean running;
    private static long checkedAt;
    private static String offered;
    private static final List<Consumer<JSObject>> waiting = new ArrayList<>();

    /**
     * The state in Settings → About's shape (src/lib/desktopUpdate.ts AppUpdate), with the app's name for the row and,
     * in the Nightly, Get beta updates as the channel: "beta" on, "stable" off.
     */
    static synchronized JSObject state(Context context) {
        JSObject state = new JSObject();
        state.put("version", BuildConfig.VERSION_NAME);
        state.put("phase", enabled() ? phase : "off");
        state.put("name", context.getString(R.string.app_name));
        if (enabled() && hasSwitch(BuildConfig.BUILD_TYPE)) state.put("channel", checksByItself(context) ? "beta" : "stable");
        if (update != null) state.put("update", update);
        if (error != null) state.put("error", error);
        return state;
    }

    /**
     * Reads the feed and downloads a newer preview, then hands the state to `done` on the main thread. A check asked
     * for while one runs waits for it.
     */
    static void check(Activity activity, Consumer<JSObject> done) {
        String feed = feedOf(BuildConfig.PREVIEW_FEED);
        synchronized (PreviewUpdater.class) {
            waiting.add(done);
            if (running) return;
            if (feed == null) {
                finish(activity);
                return;
            }
            running = true;
            phase = "checking";
            error = null;
            checkedAt = System.currentTimeMillis();
        }
        File folder = new File(activity.getCacheDir(), "preview-update");
        new Thread(() -> {
            String next;
            String nextUpdate = null;
            String nextError = null;
            File file = null;
            try {
                Release release = parse(fetch(feed + "version.json"), feed);
                if (!newer(release, BuildConfig.VERSION_CODE)) {
                    next = "latest";
                } else {
                    synchronized (PreviewUpdater.class) {
                        phase = "downloading";
                        update = release.name;
                    }
                    file = download(release, folder);
                    next = "ready";
                    nextUpdate = release.name;
                }
            } catch (IOException | JSONException | IllegalArgumentException e) {
                next = "failed";
                nextError = String.valueOf(e.getMessage());
            }
            synchronized (PreviewUpdater.class) {
                phase = next;
                update = nextUpdate;
                error = nextError;
                downloaded = file;
                running = false;
                finish(activity);
            }
        }).start();
    }

    private static void finish(Activity activity) {
        JSObject state = state(activity);
        List<Consumer<JSObject>> answer = new ArrayList<>(waiting);
        waiting.clear();
        activity.runOnUiThread(() -> answer.forEach((each) -> each.accept(state)));
    }

    /**
     * On opening (unless Get beta updates is off): a check at most every half hour, and once a newer build is
     * downloaded, one offer to install it.
     */
    static void offer(Activity activity, boolean korean) {
        if (!enabled() || !checksByItself(activity)) return;
        synchronized (PreviewUpdater.class) {
            if (System.currentTimeMillis() - checkedAt < CHECK_EVERY_MS) return;
        }
        check(activity, (state) -> {
            String version = state.optString("update", "");
            if (!"ready".equals(state.optString("phase")) || version.isEmpty() || version.equals(offered) || activity.isFinishing()) return;
            offered = version;
            String name = activity.getString(R.string.app_name);
            new AlertDialog.Builder(activity)
                .setTitle(korean ? name + " " + version + " 준비됨" : name + " " + version + " is ready")
                .setMessage(korean ? "새 버전을 지금 설치할까요?" : "Install the new version now?")
                .setPositiveButton(korean ? "업데이트" : "Update", (dialog, which) -> install(activity))
                .setNegativeButton(korean ? "나중에" : "Later", null)
                .show();
        });
    }

    /**
     * Hands the downloaded APK to the system installer; until this app may install apps, opens the setting that
     * allows it instead (the user comes back and installs).
     */
    static void install(Activity activity) {
        File file;
        synchronized (PreviewUpdater.class) {
            file = downloaded;
        }
        if (file == null || !file.isFile()) return;
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            return;
        }
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
        activity.startActivity(new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    private static HttpURLConnection open(String address) throws IOException {
        for (int redirects = 0; ; redirects++) {
            HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
            // followed here, https only (redirectTarget): HttpURLConnection's own would also follow one to http
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setUseCaches(false);
            int status = connection.getResponseCode();
            if (status == HttpURLConnection.HTTP_OK) return connection;
            String location = connection.getHeaderField("Location");
            connection.disconnect();
            boolean redirect = status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
            if (!redirect || location == null || redirects == REDIRECTS_MAX) throw new IOException(address + " answered " + status);
            address = redirectTarget(address, location);
        }
    }

    private static String fetch(String address) throws IOException {
        HttpURLConnection connection = open(address);
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int read; (read = in.read(buffer)) != -1; ) {
                out.write(buffer, 0, read);
                if (out.size() > VERSION_FILE_MAX) throw new IOException("version.json is too large");
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            connection.disconnect();
        }
    }

    private static File download(Release release, File folder) throws IOException {
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("cannot make " + folder);
        // written to a part file and kept under its digest only once it matches: the installer URI of an earlier
        // download never names bytes still being written or not yet checked
        File part = new File(folder, "download.part");
        File file = new File(folder, "ovis-preview-" + release.sha256 + ".apk");
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
        HttpURLConnection connection = open(release.apk);
        try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = in.read(buffer)) != -1; ) {
                digest.update(buffer, 0, read);
                out.write(buffer, 0, read);
            }
        } finally {
            connection.disconnect();
        }
        StringBuilder hex = new StringBuilder();
        for (byte each : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", each));
        if (!hex.toString().equals(release.sha256)) {
            part.delete();
            throw new IOException("the downloaded APK does not match its sha256");
        }
        if (!part.renameTo(file)) throw new IOException("cannot keep " + file);
        File[] old = folder.listFiles();
        if (old != null) for (File each : old) if (!each.equals(file)) each.delete();
        return file;
    }
}
