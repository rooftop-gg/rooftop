package gg.rooftop.Rooftop

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** What the shade really holds after several pushes of one conversation. */
@RunWith(AndroidJUnit4::class)
class PushRepeatedLineAndroidTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val shade = context.getSystemService(NotificationManager::class.java)
    private val service = PushService()

    @Before
    fun setUp() {
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().uiAutomation
                .grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        ContextWrapper::class.java.getDeclaredMethod("attachBaseContext", Context::class.java)
            .apply { isAccessible = true }.invoke(service, context)
        shade.cancelAll()
    }

    @After
    fun tearDown() = shade.cancelAll()

    private fun lines(): List<String> = shade.activeNotifications.filter { it.tag == "dm:essai" }.flatMap { shown ->
        NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(shown.notification)!!.messages.map { it.text.toString() }
    }

    private fun push(body: String, id: String, expected: List<String>) {
        service.show("dm:essai", "Ada", body, false, id)
        val until = SystemClock.uptimeMillis() + 5_000
        while (lines() != expected && SystemClock.uptimeMillis() < until) SystemClock.sleep(50)
        assertEquals(expected, lines())
        SystemClock.sleep(250)
    }

    @Test
    fun theSameLineIsCountedAndAPushDeliveredTwiceIsNot() {
        push("sent you a message", "1", listOf("sent you a message"))
        push("sent you a message", "2", listOf("sent you a message (2)"))
        push("sent you a message", "2", listOf("sent you a message (2)"))
        push("sent you a message", "3", listOf("sent you a message (3)"))
        push("hello", "4", listOf("sent you a message (3)", "hello"))
        push("sent you a message", "5", listOf("sent you a message (3)", "hello", "sent you a message"))
    }
}
