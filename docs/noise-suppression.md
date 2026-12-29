# Choosing a microphone noise filter

Rooftop desktop offers **AI** (DeepFilterNet3), **Standard** (lighter filtering) and **None**. Pick one noise filter for your microphone. Running two can cut off quiet speech.

## Using Krisp on Windows or macOS

If you already use the Krisp desktop app, try its virtual microphone with Rooftop desktop or web.

1. In Krisp, select your physical microphone and enable microphone noise cancellation.
2. In Rooftop's voice settings, choose **Krisp Microphone** as the input. Leave the speaker unchanged if you only want to filter what others hear.
3. Set Rooftop noise suppression to **None** (**Aucune** in French). Keep the same input level while comparing filters.
4. Ask a friend how a quiet sentence sounds while you type. If the first words disappear, check that only one filter is active. If the microphone is missing, check that Krisp is running and that the browser or desktop app has microphone access.

To switch back, choose the physical microphone in Rooftop and select **AI** or **Standard**. If Krisp is the system default, choose the microphone by name.

This uses [Krisp's virtual audio device](https://help.krisp.ai/hc/en-us/articles/360017441080-Set-up-any-app-with-Krisp). Rooftop does not include Krisp or a Krisp subscription. These steps do not cover mobile or Linux.

## Evaluating a built-in option

Keep the existing local filters available on every supported desktop build. A built-in Krisp option would require a [commercial SDK license](https://developers-docs.krisp.ai/docs/licensing-information). The [LiveKit deployment comparison](https://docs.livekit.io/intro/cloud/) lists Krisp among Cloud enhancements. A self-hosted server alone does not provide that option.

Before adding a provider, confirm distribution rights for open-source clients, platform coverage, cost and offline operation. Keep microphone processing local. Evaluate the native and browser paths separately.

- On desktop, compare against the 48 kHz, 10 ms frames and overload handling in [MicDenoiser](../clients/desktop/crates/rooftop-audio/src/audio/voice/denoiser.rs).
- On the web, verify input switching, startup failure and overload fallback in [microphone capture](../clients/web/runtime/voice/capture.ts).
- Compare identical samples of quiet speech, keyboard noise and fans with each filter separately. Measure CPU, missed frame deadlines and added delay. Check that unplugging the device and reconnecting a call preserve the selected input and never enable two filters.

No comparative audio measurements or hardware compatibility results are available from this assessment.
