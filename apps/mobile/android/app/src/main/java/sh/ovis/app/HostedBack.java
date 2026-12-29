package sh.ovis.app;

import android.webkit.ValueCallback;
import android.webkit.WebView;

/**
 * The hosted shell's own Back, said before any other (apps/web/bridge/lib/nativeApp.ts, APP_BACK_EVENT): while it tries to
 * reach a PC it goes to Your PCs, which no entry of the history holds.
 */
final class HostedBack {
    /** "true" where the page took the press. */
    private static final String SCRIPT = "!window.dispatchEvent(new Event('ovis-back',{cancelable:true}))";
    /** How long Back waits for the page's word: a page too busy to say it cannot hold Back. */
    private static final long ANSWER_MS = 300;
    /** Whether a press waits for the page's word: another one until then is that same press. */
    private boolean asking;

    /** Runs `otherwise` once the page had nothing of its own for the press. */
    void ask(WebView view, Runnable otherwise) {
        if (asking) return;
        asking = true;
        ValueCallback<String> answer = new ValueCallback<String>() {
            private boolean done;

            @Override
            public void onReceiveValue(String taken) {
                if (done) return;
                done = true;
                asking = false;
                if (!"true".equals(taken)) otherwise.run();
            }
        };
        view.evaluateJavascript(SCRIPT, answer);
        view.postDelayed(() -> answer.onReceiveValue(null), ANSWER_MS);
    }
}
