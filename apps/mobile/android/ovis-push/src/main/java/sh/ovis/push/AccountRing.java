package sh.ovis.push;

/**
 * A ring of the account's doorbell tapped and not answered yet (OvisPushPlugin.takeRing), in memory
 * only: MainActivity marks it when its tap arrives; the shell's page looks at it, and takes it once
 * its answer is decided (apps/web/bridge/lib/account/doorbell.ts).
 */
public final class AccountRing {
    private static boolean tapped;

    private AccountRing() {}

    public static synchronized void tap() {
        tapped = true;
    }

    static synchronized boolean waiting() {
        return tapped;
    }

    static synchronized boolean take() {
        boolean was = tapped;
        tapped = false;
        return was;
    }
}
