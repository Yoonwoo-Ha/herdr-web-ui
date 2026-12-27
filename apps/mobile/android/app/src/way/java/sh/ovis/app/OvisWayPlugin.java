package sh.ovis.app;

import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import sh.ovis.phone.Ways;

/**
 * The way to a PC from any network for the app's own page (next/bridge/tunnel.ts). What a PC has is asked through a
 * door on 127.0.0.1 that `open` names, not through here.
 */
@CapacitorPlugin(name = "OvisWay")
public class OvisWayPlugin extends Plugin {
    @Override
    public void load() {
        OvisWays.page = (pc) -> {
            // as it is by now, and one after the other: two changes may come at once
            synchronized (this) {
                if (isOurs()) notifyListeners("changed", new JSObject().put("pc", pc).put("state", OvisWays.of(getContext()).state(pc)));
            }
        };
    }

    /** As OvisDirect: the app's own page alone. That of a PC, or a frame, would hear of the doors to all other PCs. */
    private boolean isOurs() {
        return OvisDirectPlugin.listenerBridge(bridge) && BuildConfig.APP_ORIGIN.equals(bridge.getServerUrl());
    }

    private boolean listens;

    @Override
    protected void handleOnStart() {
        // not in load: the bridge takes another list of listeners after that
        if (!listens) bridge.addWebViewListener(new WebViewListener() {
            // whatever the page before it held open
            @Override
            public void onPageStarted(WebView webView) {
                bridge.execute(OvisWays::left);
            }
        });
        listens = true;
        bridge.execute(() -> OvisWays.screen(true));
    }

    @Override
    protected void handleOnStop() {
        bridge.execute(() -> OvisWays.screen(false));
    }

    private interface Asked {
        Object of(Ways ways, String pc) throws Exception;
    }

    private void answer(PluginCall call, Asked asked) {
        if (!isOurs()) {
            call.reject("OvisWay answers only the app's own page", "not_allowed");
            return;
        }
        try {
            call.resolve(new JSObject().put("is", asked.of(OvisWays.of(getContext()), call.getString("pc", ""))));
        } catch (Exception | LinkageError failed) {
            call.reject(String.valueOf(failed.getMessage()));
        }
    }

    /** The key that a PC is to know this phone by. */
    @PluginMethod
    public void key(PluginCall call) {
        answer(call, (ways, pc) -> ways.key(pc));
    }

    /** Forgets the key to a PC: the next one is new. */
    @PluginMethod
    public void drop(PluginCall call) {
        answer(call, (ways, pc) -> {
            ways.drop(pc);
            return null;
        });
    }

    /** Where a PC is to be found, as it says itself: a JSON list. */
    @PluginMethod
    public void keep(PluginCall call) {
        answer(call, (ways, pc) -> {
            ways.keep(pc, call.getString("addresses", ""));
            return null;
        });
    }

    /** The state of the line to a PC, which is held from now until `close`: a JSON object with the door the page asks it at. Refused where the phone does not know yet where the PC is. */
    @PluginMethod
    public void open(PluginCall call) {
        answer(call, (ways, pc) -> ways.open(pc));
    }

    @PluginMethod
    public void close(PluginCall call) {
        answer(call, (ways, pc) -> {
            ways.close(pc);
            return null;
        });
    }

    @PluginMethod
    public void again(PluginCall call) {
        answer(call, (ways, pc) -> {
            ways.again(pc);
            return null;
        });
    }

    /** The address of one file of a PC, for a picture or a frame. */
    @PluginMethod
    public void file(PluginCall call) {
        answer(call, (ways, pc) -> ways.file(pc, call.getString("path", "")));
    }

    /** Drops the keys of all PCs but those in `pcs`, a JSON list. */
    @PluginMethod
    public void only(PluginCall call) {
        answer(call, (ways, pc) -> {
            ways.only(call.getString("pcs", ""));
            return null;
        });
    }
}
