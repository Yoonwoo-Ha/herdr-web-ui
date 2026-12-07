package sh.ovis.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import org.json.JSONException;
import org.junit.Test;

public class PreviewUpdaterTest {
    private static final String FEED = "https://preview.example:17512/android/";
    private static final String SHA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    private static String version(String apk, String sha) {
        return "{\"versionCode\":1021,\"versionName\":\"1.0.6-preview.21\",\"apk\":\"" + apk + "\",\"sha256\":\"" + sha + "\"}";
    }

    @Test
    public void readsTheFeedsVersionFileAndFindsItsApkBesideIt() throws JSONException {
        PreviewUpdater.Release release = PreviewUpdater.parse(version("Ovis-Preview-21.apk", SHA.toUpperCase()), FEED);
        assertEquals(1021, release.code);
        assertEquals("1.0.6-preview.21", release.name);
        assertEquals("https://preview.example:17512/android/Ovis-Preview-21.apk", release.apk);
        assertEquals(SHA, release.sha256);
        assertTrue(PreviewUpdater.newer(release, 1020));
        assertFalse(PreviewUpdater.newer(release, 1021));
    }

    @Test
    public void refusesAnApkOffTheFeedsOriginOrWithoutAChecksum() {
        assertThrows(JSONException.class, () -> PreviewUpdater.parse(version("https://elsewhere.example/a.apk", SHA), FEED));
        assertThrows(JSONException.class, () -> PreviewUpdater.parse(version("http://preview.example:17512/android/a.apk", SHA), FEED));
        assertThrows(JSONException.class, () -> PreviewUpdater.parse(version("a.apk", "not-a-checksum"), FEED));
    }

    @Test
    public void takesOnlyAnHttpsFolderAsAFeed() {
        assertEquals(FEED, PreviewUpdater.feedOf(FEED));
        assertNull(PreviewUpdater.feedOf("http://preview.example/android/"));
        assertNull(PreviewUpdater.feedOf("https://preview.example/android"));
        assertNull(PreviewUpdater.feedOf(""));
    }

    @Test
    public void followsRedirectsOnHttpsOnly() throws IOException {
        String feed = "https://github.com/ovis-sh/ovis/releases/download/android-nightly/version.json";
        assertEquals("https://release-assets.githubusercontent.com/a?b=c", PreviewUpdater.redirectTarget(feed, "https://release-assets.githubusercontent.com/a?b=c"));
        assertEquals("https://github.com/ovis-sh/ovis/releases/download/other/version.json", PreviewUpdater.redirectTarget(feed, "../other/version.json"));
        assertThrows(IOException.class, () -> PreviewUpdater.redirectTarget(feed, "http://release-assets.githubusercontent.com/a"));
        assertThrows(IOException.class, () -> PreviewUpdater.redirectTarget(feed, "file:///sdcard/a.apk"));
        assertThrows(IOException.class, () -> PreviewUpdater.redirectTarget(feed, "https://bad host/"));
    }

    @Test
    public void onlyThePreviewAndTheNightlyHaveAFeedAndTheInstallPermission() throws IOException {
        // the preview variant's own unit run carries OVIS_PREVIEW_FEED when it is set, a Nightly's OVIS_NIGHTLY_FEED
        if ("nightly".equals(BuildConfig.BUILD_TYPE) && System.getenv("OVIS_NIGHTLY_FEED") == null) {
            assertEquals("https://github.com/ovis-sh/ovis/releases/download/android-nightly/", BuildConfig.PREVIEW_FEED);
            assertTrue(PreviewUpdater.enabled());
        } else if (!"preview".equals(BuildConfig.BUILD_TYPE) && !"nightly".equals(BuildConfig.BUILD_TYPE)) {
            assertEquals("", BuildConfig.PREVIEW_FEED);
            assertFalse(PreviewUpdater.enabled());
        }
        String main = new String(Files.readAllBytes(Paths.get("src/main/AndroidManifest.xml")), StandardCharsets.UTF_8);
        assertFalse(main.contains("REQUEST_INSTALL_PACKAGES"));
        for (String build : new String[] {"preview", "nightly"}) {
            String manifest = new String(Files.readAllBytes(Paths.get("src/" + build + "/AndroidManifest.xml")), StandardCharsets.UTF_8);
            assertTrue(build, manifest.contains("android.permission.REQUEST_INSTALL_PACKAGES"));
        }
    }
}
