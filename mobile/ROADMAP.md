# Grimoire Android — Status & Roadmap

**Updated:** 2026-11 · **App version:** taken from `package.json` (1.2.2) · **Status:** beta, daily-usable

This file tracks the Android app: how it is built, what works, and what is left.
Build and install instructions for users are in [ANDROID.md](../ANDROID.md).

---

## How the Android app is built

There is one codebase. The Android app is the same React bundle as the desktop
app, wrapped by Capacitor 8:

```
src/ (shared UI)  ──vite build──▶  dist/  ──npx cap sync android──▶  android/ (Gradle project)  ──gradlew──▶  APK / AAB
```

- `capacitor.config.ts` (repo root) — `webDir: "dist"`, app id `com.loudmumble.grimoire`.
- `src/lib/bridge/index.ts` picks the bridge at runtime: Electron IPC on desktop,
  `src/lib/bridge/capacitor.ts` on Android. Every `invoke("<command>")` the UI
  makes has an Android implementation in that file's `switch`.
- Android-only helpers: `src/lib/bridge/mobileSearch.ts` (search engine, TS port
  of the Rust one), `src/lib/bridge/mobileEmbeddings.ts` (Ollama embeddings),
  `src/components/layout/MobileFolderPicker.tsx` (vault picker).
- Version: `android/app/build.gradle` reads `versionName` from `package.json`.
  **Bump `versionCode` there for every APK you publish.**

The `mobile/` folder holds only this file. (An earlier plan to build from a
separate `mobile/www` override pipeline was dropped in favour of the shared
bridge above.)

---

## Commands

Run from the repo root.

| Task | Command |
|---|---|
| One-time setup (SDK, NDK, Rust Android targets, JDK pin, keystore) | `./setup-android.sh` |
| Signed release APK (rebuilds web bundle, syncs, builds, verifies signature) | `GRIMOIRE_KEYSTORE_PASSWORD=… make package-android` |
| Signed Play Store bundle (.aab) | `GRIMOIRE_KEYSTORE_PASSWORD=… make package-android-bundle` |
| Debug APK (no keystore needed) | `npm run cap:build && (cd android && ./gradlew assembleDebug)` |
| Web bundle + sync only | `npm run cap:build` |
| Open in Android Studio | `npm run cap:open` |
| Install and launch the last synced build on a device/emulator | `npm run cap:run` |
| Install release APK | `adb install -r android/app/build/outputs/apk/release/app-release.apk` |
| Install debug APK | `adb install -r android/app/build/outputs/apk/debug/app-debug.apk` |
| Watch logs | `adb logcat \| grep -iE "Capacitor\|chromium\|grimoire"` |
| Inspect the WebView (DevTools) | debug build → Chrome on desktop → `chrome://inspect` |

Release outputs: `android/app/build/outputs/apk/release/` and
`android/app/build/outputs/bundle/release/`.

If `./gradlew` fails with "Unsupported class file major version", Gradle picked
a JDK newer than 21: re-run `./setup-android.sh` (it pins JDK 17/21) or prefix
the command with `JAVA_HOME=/usr/lib/jvm/java-21-openjdk`.

---

## What works today

| Area | Android | Notes |
|---|---|---|
| Open/create vault in shared storage, recent vaults | ✅ | Needs All-files access (see ANDROID.md) |
| Notes & folders: create, rename (with link updates), move, delete, folder copy, bulk actions | ✅ | |
| Edit / Source / Read modes, Vim mode, properties, templates, embeds, math, Mermaid, Excalidraw | ✅ | Shared code |
| Backlinks (incl. `[[folder/Note]]`), unlinked mentions | ✅ | Same matcher as desktop (`src/lib/linkScan.ts`) |
| Tags, Tasks, Kanban, note health, queries | ✅ | `scan_vault_meta`, same as desktop |
| Vault search incl. regex | ✅ | `mobileSearch.ts`, no file cap |
| Smart Connections, chat with vault (RAG) | ✅ | Needs an Ollama server reachable from the phone |
| AI assistant, selection toolbar, vault consolidation | ✅ | Shared code |
| Grip sync | ✅ | |
| Android Share-Sheet (`ACTION_SEND`) | ✅ | `ShareTargetPlugin.kt` clips shared text/URLs into today's Daily Note |
| External file changes | ✅ | Polled every ~5 s (no native file watcher) |
| Export (Markdown / PDF) | ✅ | Goes through the share sheet |
| **Git panel, Version History, git status** | ✅ | Lazy-loaded `isomorphic-git` (`src/lib/bridge/mobileGit.ts`) |
| **Audio transcription & Voice-to-Note** | ✅ | `VoiceCaptureModal` (`MediaRecorder` + `<input type="file" accept="audio/*">`) |
| Multi-window, open-from-file-manager | — | Desktop concepts, not planned |

---

## Remaining work

### Phase A — Git on Android
- [ ] Add `isomorphic-git` with a Capacitor-Filesystem `fs` adapter (`src/lib/bridge/mobileGit.ts`).
- [ ] Implement in `capacitor.ts`: `git_status` (same `{branch, changes, is_git_repo}` shape as desktop), `git_init`, `git_log`, `git_diff`, `git_commit`, `git_stage`, `git_unstage`, `git_add_to_gitignore`, `git_file_log`, `git_show_file`, `git_commit_file_diff`.
- [ ] Remove the mobile hiding of git UI (`RightSidebar` tabs, `CommandPalette` `GIT_COMMAND_IDS`, `NoteActionsMenu`, `Sidebar` git items, `StatusIndicators` chip).
- [ ] Accept: slower on big histories; no hooks/signing/system git config.
- **Done when:** commit, history and restore work on a device for a vault with 1k+ commits.

### Phase B — Audio transcription
- [ ] Record with the WebView's `MediaRecorder` (add `RECORD_AUDIO` to `AndroidManifest.xml` and request it at runtime), or pick a file with an `<input type="file" accept="audio/*">`.
- [ ] Feed the blob to the existing `transcribeAudio()` in `src/lib/aiClient.ts` (same Whisper endpoint as desktop) and drop the "not available" notice in `App.tsx`.
- **Done when:** a 1-minute recording is transcribed into the open note on a device.

### Phase C — Rust native library
`setup-android.sh` cross-compiles `src-rust` (`--features android`) into `android/app/src/main/jniLibs/`, but no Android code calls it — every command runs in TypeScript. Decide one:
- [ ] Wire it through a Capacitor plugin for search/indexing on big vaults, **or**
- [ ] Stop building it (drop step 5–6 of `setup-android.sh` and the `jniLibs` requirement in ANDROID.md) to cut setup time and APK size.

### Phase D — Performance
- [ ] Cold start: `adb shell am start -W com.loudmumble.grimoire/.MainActivity` — target < 2.5 s on a mid-range 2022 phone.
- [ ] Large vault (5k notes): file-tree scroll, search latency, poll cost on battery.
- [ ] Typing latency and scroll on a 5k-word note; confirm KaTeX / Mermaid / Excalidraw load lazily.

### Phase E — Stability
- [ ] Background / kill / relaunch keeps unsaved edits and the open note.
- [ ] Revoked storage permission is reported, not shown as an empty vault.
- [ ] 30-minute `adb logcat` soak with no crashes or ANRs.

### Phase F — Release checklist (every APK)
- [ ] Bump `versionCode` in `android/app/build.gradle`.
- [ ] `GRIMOIRE_KEYSTORE_PASSWORD=… make package-android` (signature is verified at the end).
- [ ] On an emulator and a physical device: open vault, edit + save, search, wikilink navigation, backlinks, graph, Grip sync round-trip, RAG, rotate, keyboard, background/restore.
- [ ] Attach the APK to the GitHub release (not to the repo — `release/` and build outputs are gitignored).
