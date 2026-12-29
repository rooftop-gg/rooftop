package gg.rooftop.Rooftop;

import static org.junit.Assert.*;

import android.media.AudioManager;
import android.view.KeyEvent;
import org.junit.Test;

public class CallVolumeKeysTest {

    @Test
    public void inACallTheVolumeKeysMoveTheMediaVolume() {
        assertEquals(AudioManager.ADJUST_RAISE, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_VOLUME_UP, true));
        assertEquals(AudioManager.ADJUST_LOWER, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_VOLUME_DOWN, true));
    }

    @Test
    public void outsideACallOrForOtherKeysAndroidKeepsThem() {
        assertEquals(0, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_VOLUME_UP, false));
        assertEquals(0, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_VOLUME_DOWN, false));
        assertEquals(0, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_VOLUME_MUTE, true));
        assertEquals(0, MainActivity.callVolumeDirection(KeyEvent.KEYCODE_BACK, true));
    }
}
