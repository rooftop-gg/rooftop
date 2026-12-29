# Keep native JNI entrypoints & LiveKit E2EEManager field for SFrame epoch keyIndex sync.
-keep class gg.rooftop.Rooftop.core.crypto.NativeVoiceCall { *; }
-keep class gg.rooftop.Rooftop.core.crypto.NativeE2eeEngine { *; }
-keep class gg.rooftop.Rooftop.core.crypto.** { *; }
-keep class io.livekit.android.e2ee.E2EEManager { *; }
-keep class livekit.org.webrtc.** { *; }
