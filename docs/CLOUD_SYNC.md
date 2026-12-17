# Cloud sync: Google Drive, OneDrive and iCloud Drive

Grimoire can keep a vault in sync across your devices through **Google Drive** or
**OneDrive** (desktop, Android and iOS), or through **iCloud Drive** (Mac and Windows).

Open **Settings → Cloud Sync**.

| | Desktop (macOS, Windows, Linux) | Android | iPhone / iPad |
|---|---|---|---|
| Google Drive | ✅ built-in sync | ✅ built-in sync | ✅ built-in sync |
| OneDrive | ✅ built-in sync | ✅ built-in sync | ✅ built-in sync |
| iCloud Drive | ✅ Mac and Windows: keep the vault in iCloud Drive | ❌ no iCloud on Android | ⚠️ needs a signed build (see below) |

## How the Google Drive / OneDrive sync works

- **Two-way.** Every sync compares your vault, the cloud folder and a snapshot of what
  both looked like after the last sync. New and edited files go to whichever side is
  behind. Deletes follow too.
- **Nothing is lost when two devices edit the same note.** Your device keeps its version
  at the original path. The other version is saved beside it as
  `Note.conflict-<device>-<time>.md`, on every device. Merge by hand, then delete the
  copy. The command palette's **Clean Up Conflict Files** finds copies that are safe to remove.
- **Open notes are safe.** If a note has unsaved edits, or changes on disk while a sync is
  running, the incoming version becomes a conflict copy. It never overwrites your text.
  On desktop, a note that a download replaces is also kept in **File Recovery**.
- **Deletes are recoverable.** Files deleted in the cloud go to Grimoire's trash on this
  device (on mobile: `.grimoire/cloud-trash/`). Files deleted here go to the Google Drive
  trash or the OneDrive recycle bin.
- **Mass deletes are blocked.** If a sync would delete a large part of the vault, for
  example because the cloud folder was renamed or emptied, it stops and asks first.
- **When it runs:** a few seconds after the vault opens, every few minutes (you choose how
  often), when you switch back to the app, and when you press **Sync now**.
- **What isn't synced:** `.grimoire/` (search index, history, sync state; it belongs to
  each device), `.git/`, `.trash/`, `.DS_Store`, and Obsidian's `workspace.json` layout files.

Where the files live in the cloud:

- Google Drive: `My Drive / Grimoire / <cloud folder>`
- OneDrive: `Apps / <your app registration's name> / <cloud folder>`

The cloud folder defaults to the vault's name. **Use the same cloud folder name on every
device** that should share the vault.

> Use one sync method per vault. Don't also keep a Drive- or OneDrive-synced vault inside
> iCloud Drive, the OneDrive desktop folder or Google Drive for desktop.

## One-time setup: your own app registration

Grimoire is open source and doesn't run a server, so it doesn't ship shared Google or
Microsoft credentials. Each person registers a free "app" under their own account once,
and pastes its ID into Grimoire. Sign-in uses a short code that you approve in a browser,
on the same device or on your phone, so the same registration works on desktop, Android and iOS.

### Google Drive

1. Go to the [Google Cloud console](https://console.cloud.google.com/) and create a project
   (any name, for example "Grimoire").
2. **APIs & Services → Library**: enable the **Google Drive API**.
3. **Google Auth Platform → Branding / Audience** (the OAuth consent screen): choose
   **External**, fill in the app name and your email.
   - Under **Audience**, either add your Google account as a **test user**, or press
     **Publish app**. In "Testing" mode, Google signs you out after 7 days. Grimoire only
     asks for the `drive.file` scope (files this app created), which doesn't need Google's review.
4. **Clients → Create client**, application type **TVs and Limited Input devices**.
5. Copy the **Client ID** and **Client secret** into **Settings → Cloud Sync → Google Drive account**,
   press **Sign in**, and approve the code that appears.

Use the same client ID on all your devices: with `drive.file`, Grimoire can only see files
that this client created.

### OneDrive (personal or work/school)

1. Go to the [Microsoft Entra admin center](https://entra.microsoft.com/) → **App registrations → New registration**.
   - A personal Microsoft account needs a (free) Entra directory to create registrations in. Signing up
     for a free Azure account creates one.
2. Name it, for example "Grimoire". This becomes the folder name under `OneDrive/Apps/`.
3. **Supported account types:** "Accounts in any organizational directory and personal Microsoft accounts".
   No redirect URI is needed.
4. **Authentication → Advanced settings → Allow public client flows: Yes**, then save.
5. **API permissions → Add → Microsoft Graph → Delegated:** `Files.ReadWrite.AppFolder` and `offline_access`.
6. Copy the **Application (client) ID** into **Settings → Cloud Sync → OneDrive account**,
   press **Sign in**, and approve the code.

Grimoire only gets its own app folder in your OneDrive, not the rest of your files.

### Then, per vault

**Settings → Cloud Sync → This vault → Sync with:** choose Google Drive or OneDrive. The
first sync merges both sides. If a file exists on both sides with different contents,
both versions are kept.

## iCloud Drive

**Mac and Windows.** iCloud Drive is a normal folder that Apple keeps in sync, so a
vault placed in it syncs by itself. Use **Settings → Cloud Sync → iCloud Drive → Create…**
to make a vault in `iCloud Drive/Grimoire/`, or open an existing vault from iCloud Drive.

- With *Optimize Mac Storage* on, macOS offloads files to `.Name.md.icloud` placeholders.
  When you open a vault in iCloud Drive, Grimoire asks macOS to download them and then
  refreshes the vault.
- If the same note is edited on two devices, Grimoire's conflict handling keeps both
  versions, the same as for Drive and OneDrive.
- Windows needs [iCloud for Windows](https://support.apple.com/en-us/103232). Linux has no iCloud Drive client.

**iPhone and iPad.** An app can only read and write iCloud Drive if it is signed by a
paid Apple Developer Program account that has the iCloud capability. The current iOS
build is unsigned (installed with AltStore, Sideloadly and similar tools), so it can't
use iCloud. Until there is a signed build:

- use Google Drive or OneDrive sync on the iPhone and on your other devices, or
- open the vault in the Files app (**On My iPhone → Grimoire**) to copy files in or out.

A signed build would need an iCloud container (for example `iCloud.com.loudmumble.grimoire`)
registered to that developer account, plus a small native plugin that hands the
container's `Documents` folder to the vault.

## Troubleshooting

- **"Sign in to the provider again"**: the refresh token expired or was revoked. In Google's
  "Testing" mode this happens after 7 days, so publish the app (step 3 above).
- **"Sync paused to protect your files"**: the run would have deleted many files. Check that
  the cloud folder name matches your other devices. If the deletions are intended, press
  **Apply deletions and sync**.
- **A file keeps failing**: the status line shows the first error. Other files keep syncing,
  and the failed file is retried on the next sync.
- **Start over**: changing the cloud folder name resets the sync snapshot. The next run merges
  both sides again, keeping both versions of anything that differs.
