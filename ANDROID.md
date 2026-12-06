# Grimoire — Android Build Guide

## Requirements

| Requirement | Version |
|---|---|
| Android SDK | API 36 (Android 16) |
| Min SDK (device) | API 24 (Android 7.0) |
| JDK | 17 or 21 (Gradle 8.14.x does not support JDK 22+) |
| Node.js | 22.12+ |
| Rust | 1.77.2+ (with Android targets) |

## What works on Android

The Android app runs the same interface code as the desktop app, through a Capacitor bridge (`src/lib/bridge/capacitor.ts`) instead of Electron.

| Feature | Android |
|---|---|
| Notes, folders, folder copy, bulk actions, rename with link updates | Yes |
| Backlinks, unlinked mentions, Tags, Tasks, Kanban, note health | Yes (same matching as desktop) |
| Vault search incl. regex, Smart Connections, chat with vault | Yes (Smart Connections / RAG need a reachable Ollama) |
| AI assistant, selection toolbar, vault consolidation | Yes |
| Grip sync | Yes |
| **Android Share-Sheet (`ACTION_SEND`)** | **Yes** — share text/URLs from any app straight into today's Daily Note |
| **Voice-to-Note & Audio Transcription** | **Yes** — built-in microphone recorder (`MediaRecorder`) and audio file picker |
| **Git panel, Version History, git status** | **Yes** — on-device Git powered by lazy-loaded `isomorphic-git` |
| Multi-window, open from file manager | No (desktop only) |
| External file changes | Picked up by polling (up to ~5 s delay) |

## Quick Start

The `setup-android.sh` script handles everything: SDK/NDK detection, Rust cross-compilation, jniLibs, Capacitor sync, keystore generation, and JDK configuration.

```bash
chmod +x setup-android.sh && ./setup-android.sh
cd android && JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleRelease
```

Output APK: `android/app/build/outputs/apk/release/app-release.apk`

For a debug build (faster, auto-signed with debug keystore):

```bash
cd android && JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleDebug
```

Output APK: `android/app/build/outputs/apk/debug/app-debug.apk`

## What `setup-android.sh` Does

1. Installs Android SDK command-line tools (if not present)
2. Auto-detects installed NDK version
3. Installs Rust Android targets (arm64-v8a, armeabi-v7a, x86_64, x86)
4. Installs cargo-ndk
5. Cross-compiles the Rust native library for all 4 Android ABIs
6. Copies `.so` files to `android/app/src/main/jniLibs/`
7. Builds the Vite frontend and syncs with Capacitor
8. Auto-detects JDK 17 or 21 (Gradle requires JDK ≤21)
9. Writes `android/local.properties` with the SDK path
10. Generates a release keystore at `android/grimoire-release.keystore` (if not present)

## JDK Version

Gradle 8.14.x requires JDK 17 or 21. JDK 22+ (including JDK 26) will fail with "Unsupported class file major version". `setup-android.sh` auto-detects JDK 17/21 and **pins it** via `org.gradle.java.home` in `android/gradle.properties`, so `./gradlew` uses the right JDK even if your system default is newer. `make package-android` also auto-detects a compatible JDK. If invoking Gradle manually on a machine where setup hasn't pinned it, pass the JDK explicitly:

```bash
JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleRelease
```

## Release APK Signing

Android requires release APKs to be signed. The setup script generates a keystore at `android/grimoire-release.keystore` (gitignored). The build config in `android/app/build.gradle` signs release builds **only when** both the keystore file and the `GRIMOIRE_KEYSTORE_PASSWORD` environment variable are present — the password is never hardcoded. If the variable is unset, the release build still completes but is **unsigned** (and `make package-android` will flag it via `apksigner verify`).

Build a signed release in one command:

```bash
export GRIMOIRE_KEYSTORE_PASSWORD=your_keystore_password   # the password the keystore was created with
make package-android          # rebuilds web bundle, cap sync, assembleRelease, verifies signature
# or, for Play Store:
make package-android-bundle    # produces a signed .aab
```

> The default password printed by `setup-android.sh` (`grimoire123`) applies only to a *freshly generated* keystore. If a keystore already exists, it keeps whatever password it was created with — `GRIMOIRE_KEYSTORE_PASSWORD` must match that.

**Important**: Back up the keystore file. You need the same keystore to sign ALL future updates. If you lose it, you cannot update the app — you must publish under a new package name.

### Regenerating the keystore

```bash
keytool -genkeypair -v \
  -keystore android/grimoire-release.keystore \
  -alias grimoire \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass grimoire123 -keypass grimoire123 \
  -dname "CN=Grimoire,O=LoudMubble,L=San Francisco,ST=California,C=US"
```

### Using a custom keystore

Set environment variables before building:

```bash
export GRIMOIRE_KEYSTORE_PASSWORD=your_secure_password
cd android && JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleRelease
```

## Installing on Android

### ADB (USB debugging)

```bash
adb install android/app/build/outputs/apk/release/app-release.apk
```

### Direct APK transfer

Transfer the APK to the device via USB, cloud storage, or any file transfer method. Open the APK on the device to install. On GrapheneOS, this uses the restricted installer by default — no global "unknown sources" toggle needed.

### Permissions

Grimoire requests:
- Storage access for vault file I/O
- On Android 11+, `MANAGE_EXTERNAL_STORAGE` may be required for full vault directory access

On GrapheneOS, the per-app "Files and media" toggle and **Storage Scopes** are *not* the same as the separate **All files access** special-access screen. If Open Vault shows folders as empty, grant Grimoire **All files access** (Settings → Apps → Grimoire → Permissions → Files and media → *Allow management of all files*), or add the vault's folder to **Storage Scopes**.

### Where your vault must live (IMPORTANT)

Grimoire can only open a vault that lives in **shared/external storage** — i.e. somewhere a normal file-manager app can see, under `/storage/emulated/0/...` (Documents, Download, a Syncthing folder, etc.).

It **cannot** open a folder inside another app's private sandbox. The most common trap is **Termux**: in Termux, `~` is `/data/data/com.termux/files/home`, Termux's *private* storage. A notebook extracted to `~/Downloads` there is invisible to Grimoire (and to every other app, and even to the Storage Access Framework) — Android isolates per-app private storage, so no permission can reach it. The Open Vault picker will correctly show **0 folders** because, from Grimoire's point of view, the folder genuinely isn't there.

To move a notebook into shared storage from Termux:

```bash
termux-setup-storage          # one-time: grant Termux access to shared storage
mkdir -p ~/storage/shared/Documents
tar xzf ~/storage/downloads/your-notebook.tar.gz -C ~/storage/shared/Documents/
```

`~/storage/shared` maps to `/storage/emulated/0`. Then in Grimoire: **Open Vault → Documents → your-notebook**.

Note also that each Android **user profile** has its own separate storage — open the vault in the same profile you extracted it into.

## Troubleshooting

**"SDK location not found"**: Run `./setup-android.sh` which creates `android/local.properties`, or manually:
```bash
echo "sdk.dir=$HOME/Android/Sdk" > android/local.properties
```

**"Unsupported class file major version 70" (or similar) when running `./gradlew`**: Your system default JDK is too new (70 = JDK 26; Gradle 8.14 needs JDK 17–21). `setup-android.sh` now pins a compatible JDK via `org.gradle.java.home` in `android/gradle.properties` — re-run it once. Or build via `make package-android` (auto-detects a good JDK), or prefix the command: `JAVA_HOME=/usr/lib/jvm/java-21-openjdk ./gradlew assembleRelease`.

**"App not installed" / `INSTALL_FAILED_UPDATE_INCOMPATIBLE` when installing the release APK**: An existing Grimoire is already installed with a *different* signing key (e.g. the debug build, or an older release). Android refuses to replace it. **Uninstall the existing Grimoire first** (in every user profile that has it), then install the release APK. Separately, if the APK is genuinely unsigned, ensure `android/grimoire-release.keystore` exists and `GRIMOIRE_KEYSTORE_PASSWORD` is set before building (`setup-android.sh` generates the keystore automatically).

**Open Vault shows "0 folders" / a notebook reads as empty**: The vault isn't in shared storage Grimoire can reach — most often it's inside Termux's private home (`~` = `/data/data/com.termux/...`). See "Where your vault must live" above; move it under `/storage/emulated/0/...` and grant All-files access / Storage Scopes.

**Build succeeds but APK crashes**: Ensure all 4 `.so` files are in `android/app/src/main/jniLibs/` (arm64-v8a, armeabi-v7a, x86_64, x86). The setup script copies these automatically.

## Known Limitations (Android Beta)

- **Beta status**: The Android build is functional but considered beta quality. See "What works on Android" above for the features that are desktop only.
- **No automatic updates**: Since this is a side-loaded APK (not from Play Store), updates must be installed manually by downloading and installing the new APK.
- **Storage access**: On Android 11+ with scoped storage, vault directory access may require granting `MANAGE_EXTERNAL_STORAGE` permission.