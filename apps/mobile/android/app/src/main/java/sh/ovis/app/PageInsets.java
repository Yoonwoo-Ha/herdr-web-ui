package sh.ovis.app;

/**
 * Pure inset math for {@link MainActivity#keepClearOfNavigationButtons()}.
 * Keeps the WebView clear of tappable 3-button navigation bars and strips IME bottom inset
 * that Capacitor's SystemBars already applied as padding on DecorView, preventing WebView
 * from shrinking the visual viewport a second time by the keyboard height (#3328, #3329).
 */
final class PageInsets {
    final int clearLeft;
    final int clearRight;
    final int clearBottom;
    final int remainingImeBottom;
    final boolean stripIme;

    PageInsets(int clearLeft, int clearRight, int clearBottom, int remainingImeBottom, boolean stripIme) {
        this.clearLeft = clearLeft;
        this.clearRight = clearRight;
        this.clearBottom = clearBottom;
        this.remainingImeBottom = remainingImeBottom;
        this.stripIme = stripIme;
    }

    boolean clearsBars() {
        return clearLeft != 0 || clearRight != 0 || clearBottom != 0;
    }

    boolean changesInsets() {
        return clearsBars() || stripIme;
    }

    static int imeDp(int imeBottomPx, float density) {
        if (imeBottomPx <= 0) return 0;
        if (!(density > 0f) || Float.isNaN(density) || Float.isInfinite(density)) return imeBottomPx;
        return Math.max(1, Math.round(imeBottomPx / density));
    }

    static PageInsets compute(
        int underLeft,
        int underRight,
        int underBottom,
        int buttonsLeft,
        int buttonsRight,
        int buttonsBottom,
        int imeBottom,
        int decorPaddingBottom
    ) {
        boolean keyboard = imeBottom > 0;
        int clearLeft = Math.min(buttonsLeft, underLeft);
        int clearRight = Math.min(buttonsRight, underRight);
        int clearBottom = keyboard ? 0 : Math.min(buttonsBottom, underBottom);
        int appliedDecorBottom = Math.max(0, decorPaddingBottom);
        int remainingImeBottom = Math.max(0, imeBottom - appliedDecorBottom);
        boolean stripIme = keyboard && remainingImeBottom < imeBottom;
        return new PageInsets(clearLeft, clearRight, clearBottom, remainingImeBottom, stripIme);
    }
}
