package sh.ovis.app;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;

/**
 * Native Android clipboard bridge for the terminal and input line (apps/web/bridge/lib/clipboard.ts).
 * Android WebView refuses navigator.clipboard on plain-HTTP LAN addresses and across async
 * OSC 52 round trips; ClipboardManager reads and writes the device clipboard directly for
 * text and image URIs. The iOS twin: apps/mobile/ios/App/App/OvisClipboardPlugin.swift.
 */
@CapacitorPlugin(name = "OvisClipboard")
public class OvisClipboardPlugin extends Plugin {
    private AlertDialog confirmation;
    static final int MAX_TEXT_CHARS = 2 * 1024 * 1024;
    static final int MAX_IMAGE_BYTES = SavedImage.MAX_BYTES;

    @PluginMethod
    public void writeText(PluginCall call) {
        String text = call.getString("text");
        if (!isValidText(text)) {
            call.reject(text == null ? "Text is required" : "Text is too large for the clipboard",
                text == null ? "invalid_text" : "too_large");
            return;
        }
        getActivity().runOnUiThread(() -> {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            if (clipboard == null) {
                call.reject("Clipboard is unavailable", "unavailable");
                return;
            }
            clipboard.setPrimaryClip(ClipData.newPlainText("ovis", text));
            call.resolve();
        });
    }

    @PluginMethod
    public void readText(PluginCall call) {
        paste(call, false);
    }

    @PluginMethod
    public void read(PluginCall call) {
        paste(call, true);
    }

    enum Read { DENY, ALLOW, CONFIRM }

    static Read readPolicy(String sender, String visible, String bundled) {
        if (!PCStore.sameOrigin(sender, visible)) return Read.DENY;
        return PCStore.sameOrigin(sender, bundled) ? Read.ALLOW : Read.CONFIRM;
    }

    private void paste(PluginCall call, boolean includeImage) {
        // The listener accepts main-frame calls only. Use the origin fixed when this bridge was
        // created, not a page-provided label or the WebView's possibly already changing address.
        if (!OvisDirectPlugin.listenerBridge(bridge)) {
            call.reject("Clipboard read is unavailable", "not_allowed");
            return;
        }
        String server = bridge.getServerUrl();
        String sender = server != null ? PCStore.origin(server) : bridge.getScheme() + "://" + bridge.getHost();
        String bundled = BuildConfig.SHELL_BUNDLED && server != null ? BuildConfig.APP_ORIGIN : null;
        getActivity().runOnUiThread(() -> {
            if (getActivity().isFinishing() || getActivity().isDestroyed()) {
                call.reject("Clipboard read is unavailable", "not_allowed");
                return;
            }
            switch (readPolicy(sender, bridge.getWebView().getUrl(), bundled)) {
                case DENY:
                    call.reject("The requesting page changed", "not_allowed");
                    return;
                case ALLOW:
                    readBoard(call, includeImage);
                    return;
                case CONFIRM:
                    if (confirmation != null) {
                        call.reject("Another paste is pending", "not_allowed");
                        return;
                    }
                    boolean ko = Locale.getDefault().getLanguage().equals("ko");
                    confirmation = new AlertDialog.Builder(getActivity())
                        .setTitle(ko ? "클립보드 붙여넣기" : "Paste clipboard?")
                        .setMessage(ko ? sender + "에 붙여넣을까요?" : "Paste into " + sender + "?")
                        .setNegativeButton(android.R.string.cancel, (dialog, which) -> call.reject("Paste cancelled", "cancelled"))
                        .setOnCancelListener(dialog -> call.reject("Paste cancelled", "cancelled"))
                        .setPositiveButton(android.R.string.paste, (dialog, which) -> {
                            if (readPolicy(sender, bridge.getWebView().getUrl(), bundled) == Read.CONFIRM) readBoard(call, includeImage);
                            else call.reject("The requesting page changed", "not_allowed");
                        }).create();
                    confirmation.setOnDismissListener(dialog -> confirmation = null);
                    confirmation.show();
            }
        });
    }

    private void readBoard(PluginCall call, boolean includeImage) {
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
        String text = extractClipText(clip, getContext());
        if (!includeImage || !text.isEmpty()) {
            JSObject result = new JSObject();
            result.put("text", text);
            call.resolve(result);
            return;
        }
        Uri uri = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getUri() : null;
        if (uri == null) {
            JSObject empty = new JSObject();
            empty.put("text", "");
            call.resolve(empty);
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        String mime = resolver.getType(uri);
        if (!SavedImage.isImageType(mime)) {
            JSObject empty = new JSObject();
            empty.put("text", "");
            call.resolve(empty);
            return;
        }
        new Thread(() -> readImageUri(resolver, uri, mime, call), "ovis-clipboard-read").start();
    }

    private static void readImageUri(ContentResolver resolver, Uri uri, String mime, PluginCall call) {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) {
                JSObject empty = new JSObject();
                empty.put("text", "");
                call.resolve(empty);
                return;
            }
            byte[] bytes = readBounded(in, MAX_IMAGE_BYTES);
            if (bytes == null) {
                call.reject("The clipboard image is too large", "too_large");
                return;
            }
            if (bytes.length == 0) {
                JSObject empty = new JSObject();
                empty.put("text", "");
                call.resolve(empty);
                return;
            }
            JSObject image = new JSObject();
            image.put("type", mime);
            image.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
            JSObject result = new JSObject();
            result.put("image", image);
            call.resolve(result);
        } catch (IOException | RuntimeException failed) {
            call.reject("The clipboard image could not be read", "failed", failed);
        }
    }

    static boolean isValidText(String text) {
        return text != null && text.length() <= MAX_TEXT_CHARS;
    }

    /**
     * Reads up to `maxBytes` from `in`; returns null when the stream exceeds `maxBytes`.
     */
    static byte[] readBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int total = 0;
        int read;
        while ((read = in.read(chunk)) >= 0) {
            if (read == 0) continue;
            total += read;
            if (total > maxBytes) return null;
            out.write(chunk, 0, read);
        }
        return out.toByteArray();
    }

    private static String extractClipText(ClipData clip, Context context) {
        if (clip == null || clip.getItemCount() == 0) return "";
        ClipData.Item item = clip.getItemAt(0);
        CharSequence direct = item.getText();
        if (direct != null) return direct.toString();
        ClipDescription description = clip.getDescription();
        if (description != null && (description.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN)
            || description.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML))) {
            CharSequence coerced = item.coerceToText(context);
            return coerced == null ? "" : coerced.toString();
        }
        return "";
    }
}
