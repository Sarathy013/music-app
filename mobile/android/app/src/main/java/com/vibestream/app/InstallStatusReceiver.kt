package com.vibestream.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

/**
 * Receives callbacks from Android PackageInstaller sessions committed by AppUpdateModule,
 * launches Android's confirmation dialog when STATUS_PENDING_USER_ACTION arrives, and
 * forwards status events back to the in-process AppUpdateModule.
 */
class InstallStatusReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_INSTALL_STATUS = "com.vibestream.app.INSTALL_SESSION_STATUS"
        const val ACTION_INTERNAL_INSTALL_EVENT = "com.vibestream.app.INTERNAL_INSTALL_EVENT"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                confirmIntent?.let {
                    it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        context.startActivity(it)
                        emitInternalEvent(context, "pending_user_action", null)
                    } catch (e: Exception) {
                        emitInternalEvent(context, "failed", e.message ?: "Unable to open installer prompt.")
                    }
                } ?: emitInternalEvent(context, "failed", "System did not provide an installer confirmation intent.")
            }

            PackageInstaller.STATUS_SUCCESS -> {
                emitInternalEvent(context, "success", null)
            }

            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                emitInternalEvent(context, "cancelled", "Update installation was cancelled.")
            }

            else -> {
                emitInternalEvent(context, "failed", message ?: "Installation failed (status $status).")
            }
        }
    }

    private fun emitInternalEvent(context: Context, status: String, message: String?) {
        try {
            val eventIntent = Intent(ACTION_INTERNAL_INSTALL_EVENT).apply {
                setPackage(context.packageName)
                putExtra("status", status)
                if (!message.isNullOrBlank()) {
                    putExtra("message", message)
                }
            }
            context.sendBroadcast(eventIntent)
        } catch (_: Exception) {}
    }
}
