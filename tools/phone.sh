#!/bin/sh
# Builds the 100% native Kotlin + Jetpack Compose Android debug APK into dist/phone-builds/rooftop.apk.
# Needs JDK 21 (JAVA_HOME) and Android SDK (ANDROID_HOME, default ~/Android/Sdk).
set -eu
cd "$(dirname "$0")/.."
[ "${1:-}" = android ] || { echo "usage: sh tools/phone.sh android" >&2; exit 2; }
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
(cd clients/android && ${ROOFTOP_GRADLE:-./gradlew} --quiet assembleDebug)
mkdir -p dist/phone-builds
cp clients/android/app/build/outputs/apk/debug/app-debug.apk dist/phone-builds/rooftop.apk
echo "dist/phone-builds/rooftop.apk"
