package com.loudmumble.grimoire

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Captures incoming Android ACTION_SEND (text/plain) share intents and forwards
 * them to the Grimoire WebView so users can clip links and quotes directly into
 * their vault from any Android app.
 */
@CapacitorPlugin(name = "ShareTarget")
class ShareTargetPlugin : Plugin() {
    private var pendingShare: JSObject? = null

    override fun load() {
        super.load()
        activity?.intent?.let { extractShare(it, emit = false) }
    }

    override fun handleOnNewIntent(intent: Intent?) {
        super.handleOnNewIntent(intent)
        if (intent != null) {
            extractShare(intent, emit = true)
        }
    }

    private fun extractShare(intent: Intent, emit: Boolean) {
        if (intent.action != Intent.ACTION_SEND) return
        val mime = intent.type ?: ""
        if (!mime.startsWith("text/")) return

        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: ""
        val payload = JSObject().apply {
            put("text", text)
            put("subject", subject)
        }
        pendingShare = payload
        if (emit) {
            notifyListeners("shareReceived", payload)
        }
    }

    @PluginMethod
    fun getPendingShare(call: PluginCall) {
        val payload = pendingShare
        pendingShare = null
        if (payload != null) {
            call.resolve(payload)
        } else {
            call.resolve(JSObject())
        }
    }
}
