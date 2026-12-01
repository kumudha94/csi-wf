# Build Local Android APK (Gradle)

Path: `/home/kgd122/personal/CSI-WF/mobile/android`

## Standalone install: use Release, not Debug

`assembleDebug` does **not** embed the JS bundle in this project's Gradle
config (`debuggableVariants` is left at its default `['debug']`, so the
bundling task is skipped for that variant) — a debug APK installed on a
device with no Metro server reachable just hangs on the splash screen
forever (`Unable to load script` in logcat, confirmed 2026-09-09). For
anyone testing/using the app standalone (including the actual handoff
build for mom), build **`assembleRelease`** instead — it's signed with the
same `debug.keystore` (see `app/build.gradle`'s `signingConfigs`, no
separate release key needed) and does embed the bundle.

## Debug APK (needs a running Metro server — dev-loop only, not for handoff)

```bash
cd /home/kgd122/personal/CSI-WF/mobile/android
./gradlew assembleDebug
```

Output:

``` bash
mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

## Release APK (standalone — use this one)

```bash
cd /home/kgd122/personal/CSI-WF/mobile/android
./gradlew assembleRelease
```

Output:

``` bash
mobile/android/app/build/outputs/apk/release/app-release.apk
```

## Clean build (if stale build issues)

```bash
cd /home/kgd122/personal/CSI-WF/mobile/android
./gradlew clean
./gradlew assembleDebug
```

## Install directly on connected device/emulator

```bash
adb install -r /home/kgd122/personal/CSI-WF/mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

## Notes

- Backend URL is baked in from `mobile/.env` (`EXPO_PUBLIC_API_URL`) at build time. Only rebuild if that value changes — a backend redeploy to the same URL does not require a rebuild.
- No EAS build configured (`eas.json` doesn't exist) — this Gradle path is the actual build path, not a fallback.
