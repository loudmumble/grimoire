package com.loudmumble.grimoire

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Bridges Android's all-files-access (MANAGE_EXTERNAL_STORAGE) permission to JS.
 *
 * The vault lives on shared external storage (/storage/emulated/0) so a
 * Syncthing/Grip-synced folder is reachable. On Android 11+ that requires the
 * special "All files access" grant, which @capacitor/filesystem's normal
 * requestPermissions() does NOT cover — it has to be granted via a dedicated
 * Settings screen. Pre-Android 11 relies on the legacy READ/WRITE_EXTERNAL_STORAGE
 * permissions and is always considered granted here.
 */
@CapacitorPlugin(name = "StoragePermission")
class StoragePermissionPlugin : Plugin() {

    private fun isGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }
    }

    @PluginMethod
    fun hasAllFilesAccess(call: PluginCall) {
        val ret = JSObject()
        ret.put("granted", isGranted())
        call.resolve(ret)
    }

    @PluginMethod
    fun requestAllFilesAccess(call: PluginCall) {
        if (isGranted()) {
            val ret = JSObject()
            ret.put("granted", true)
            call.resolve(ret)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
            intent.data = Uri.parse("package:${activity.packageName}")
            startActivityForResult(call, intent, "allFilesResult")
        } else {
            val ret = JSObject()
            ret.put("granted", true)
            call.resolve(ret)
        }
    }

    /**
     * Always opens the all-files-access settings screen, even if the system
     * already reports the permission as granted. Needed because GrapheneOS
     * Storage Scopes can spoof isExternalStorageManager()=true while real access
     * is limited — the user must open settings to switch to true all-files access.
     */
    @PluginMethod
    fun openAllFilesAccessSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
            intent.data = Uri.parse("package:${activity.packageName}")
            startActivityForResult(call, intent, "allFilesResult")
        } else {
            val ret = JSObject()
            ret.put("granted", isGranted())
            call.resolve(ret)
        }
    }

    @ActivityCallback
    private fun allFilesResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val ret = JSObject()
        ret.put("granted", isGranted())
        call.resolve(ret)
    }
}
