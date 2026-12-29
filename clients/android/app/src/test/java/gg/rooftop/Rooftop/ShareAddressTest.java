package gg.rooftop.Rooftop;

import static org.junit.Assert.*;

import org.junit.Test;

public class ShareAddressTest {

    @Test
    public void keepsOnlyAnotherAppsContentAddresses() {
        String own = "gg.rooftop.Rooftop";
        assertTrue(MainActivity.isForeignAddress("content", "com.google.android.apps.photos.contentprovider", own));
        // Rooftop's own FileProvider would hand out its private files.
        assertFalse(MainActivity.isForeignAddress("content", own + ".fileprovider", own));
        assertFalse(MainActivity.isForeignAddress("content", own, own));
        // A user id before « @ » still reaches Rooftop's own provider.
        assertFalse(MainActivity.isForeignAddress("content", "0@" + own + ".fileprovider", own));
        assertTrue(MainActivity.isForeignAddress("content", "10@com.android.providers.media.documents", own));
        assertFalse(MainActivity.isForeignAddress("file", null, own));
        assertFalse(MainActivity.isForeignAddress("content", "", own));
        assertFalse(MainActivity.isForeignAddress("https", "example.com", own));
    }
}
