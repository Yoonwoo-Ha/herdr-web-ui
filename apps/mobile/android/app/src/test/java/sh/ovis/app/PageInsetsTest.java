package sh.ovis.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PageInsetsTest {
    @Test
    public void stripsImeAlreadyAppliedAsDecorViewPadding() {
        // Measured on Android 16 (420 dpi, gesture nav): SystemBars sets DecorView paddingBottom = 757
        // and forwards ime.bottom = 757 untouched. Forwarding that again to WebView double-counts the keyboard.
        PageInsets out = PageInsets.compute(0, 0, 63, 0, 0, 0, 757, 757);
        assertEquals(0, out.clearLeft);
        assertEquals(0, out.clearRight);
        assertEquals(0, out.clearBottom);
        assertEquals(0, out.remainingImeBottom);
        assertTrue(out.stripIme);
        assertTrue(out.changesInsets());
    }

    @Test
    public void stripsImeOnThreeButtonNavigationWithoutDoublingBottomClearance() {
        // 3-button nav (126 px buttons) with docked keyboard (757 px) already padded on DecorView.
        PageInsets out = PageInsets.compute(0, 0, 126, 0, 0, 126, 757, 757);
        assertEquals(0, out.clearBottom);
        assertEquals(0, out.remainingImeBottom);
        assertTrue(out.stripIme);
        assertFalse(out.clearsBars());
        assertTrue(out.changesInsets());
    }

    @Test
    public void subtractsPartialDecorPaddingFromIme() {
        PageInsets out = PageInsets.compute(0, 0, 63, 0, 0, 0, 757, 500);
        assertEquals(257, out.remainingImeBottom);
        assertTrue(out.stripIme);
        assertTrue(out.changesInsets());
    }

    @Test
    public void keepsImeIntactWhenDecorViewHasNoBottomPadding() {
        // E.g. SOFT_INPUT_ADJUST_NOTHING: DecorView was not padded, so WebView must keep the IME inset.
        PageInsets out = PageInsets.compute(0, 0, 63, 0, 0, 0, 757, 0);
        assertEquals(757, out.remainingImeBottom);
        assertFalse(out.stripIme);
        assertFalse(out.changesInsets());
    }

    @Test
    public void keepsThreeButtonBottomClearanceWhenKeyboardClosedOrFloating() {
        // Closed keyboard or floating keyboard (ime.bottom == 0): 3-button bottom bar must stay clear.
        PageInsets out = PageInsets.compute(0, 0, 126, 0, 0, 126, 0, 0);
        assertEquals(0, out.clearLeft);
        assertEquals(0, out.clearRight);
        assertEquals(126, out.clearBottom);
        assertEquals(0, out.remainingImeBottom);
        assertFalse(out.stripIme);
        assertTrue(out.clearsBars());
        assertTrue(out.changesInsets());
    }

    @Test
    public void keepsLandscapeSideNavClearanceWhileStrippingDockedIme() {
        // Landscape 3-button bar on the right (126 px) with docked keyboard (600 px) padded on DecorView.
        PageInsets out = PageInsets.compute(0, 126, 0, 0, 126, 0, 600, 600);
        assertEquals(0, out.clearLeft);
        assertEquals(126, out.clearRight);
        assertEquals(0, out.clearBottom);
        assertEquals(0, out.remainingImeBottom);
        assertTrue(out.stripIme);
        assertTrue(out.clearsBars());
        assertTrue(out.changesInsets());
    }

    @Test
    public void leavesGestureNavigationUntouchedWhenKeyboardClosed() {
        // Gesture nav has no tappable bottom inset; page stays edge-to-edge under the gesture pill.
        PageInsets out = PageInsets.compute(0, 0, 63, 0, 0, 0, 0, 0);
        assertEquals(0, out.clearLeft);
        assertEquals(0, out.clearRight);
        assertEquals(0, out.clearBottom);
        assertEquals(0, out.remainingImeBottom);
        assertFalse(out.stripIme);
        assertFalse(out.changesInsets());
    }

    @Test
    public void convertsImePixelsToCssDpAcrossFractionalDensities() {
        assertEquals(0, PageInsets.imeDp(0, 2.625f));
        assertEquals(0, PageInsets.imeDp(-10, 2.625f));
        assertEquals(288, PageInsets.imeDp(757, 2.625f));
        assertEquals(288, PageInsets.imeDp(792, 2.75f));
        assertEquals(288, PageInsets.imeDp(1008, 3.5f));
        assertEquals(288, PageInsets.imeDp(432, 1.5f));
        assertEquals(1, PageInsets.imeDp(1, 3.5f));
        assertEquals(757, PageInsets.imeDp(757, 0f));
    }
}
