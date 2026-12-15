package com.vibestream.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.FileInputStream

/**
 * AppUpdateModule
 *
 * Reads installed Android package version metadata, displays a one-time
 * Play-Store-style update notification when a newer version is released,
 * checks unknown-sources install permission, and launches Android's native
 * package installer directly from a downloaded APK via FileProvider.
 */
class AppUpdateModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        private const val UPDATE_CHANNEL_ID = "vibestream_app_updates"
        private const val UPDATE_NOTIFICATION_ID = 4429
    }

    override fun getName(): String = "AppUpdateModule"

    @ReactMethod
    fun getInstalledAppVersion(promise: Promise) {
        try {
            val pm = reactContext.packageManager
            val packageInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(reactContext.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(reactContext.packageName, 0)
            }

            val versionCodeLong = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                packageInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                packageInfo.versionCode.toLong()
            }

            val result = Arguments.createMap().apply {
                putString("versionName", packageInfo.versionName ?: "")
                putInt("versionCode", versionCodeLong.toInt())
                putString("packageName", reactContext.packageName)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("E_VERSION_INFO", e.message ?: "Unable to read installed app version", e)
        }
    }

    @ReactMethod
    fun canRequestPackageInstalls(promise: Promise) {
        try {
            val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactContext.packageManager.canRequestPackageInstalls()
            } else {
                true
            }
            promise.resolve(allowed)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun openInstallPermissionSettings(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${reactContext.packageName}")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                val launcher = reactContext.currentActivity ?: reactContext
                launcher.startActivity(intent)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("E_OPEN_INSTALL_SETTINGS", e.message ?: "Cannot open install permission settings", e)
        }
    }

    @ReactMethod
    fun consumeOpenUpdateFlag(promise: Promise) {
        try {
            val intent = reactContext.currentActivity?.intent
            val shouldOpen = intent?.getBooleanExtra("vibestream_open_update", false) == true
            if (shouldOpen) {
                intent?.removeExtra("vibestream_open_update")
            }
            promise.resolve(shouldOpen)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun showUpdateNotification(version: String, summary: String?, promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = ContextCompat.checkSelfPermission(
                    reactContext,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    promise.resolve(false)
                    return
                }
            }

            val manager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    UPDATE_CHANNEL_ID,
                    "App Updates",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Notifies once when a new VibeStream APK version is ready to install"
                    setSound(null, null)
                    enableVibration(false)
                }
                manager.createNotificationChannel(channel)
            }

            val launchIntent = Intent(Intent.ACTION_VIEW, Uri.parse("vibestream://?openUpdate=1"), reactContext, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("vibestream_open_update", true)
            }
            val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getActivity(reactContext, UPDATE_NOTIFICATION_ID, launchIntent, pendingFlags)

            val bodyText = if (!summary.isNullOrBlank()) {
                summary
            } else {
                "VibeStream v$version is ready. Tap to update in-app like Play Store."
            }

            val notification = NotificationCompat.Builder(reactContext, UPDATE_CHANNEL_ID)
                .setSmallIcon(R.drawable.notification_icon)
                .setContentTitle("Update Available · VibeStream v$version")
                .setContentText(bodyText)
                .setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setSound(null)
                .setOnlyAlertOnce(true)
                .setContentIntent(pendingIntent)
                .build()

            manager.notify(UPDATE_NOTIFICATION_ID, notification)
            promise.resolve(true)
        } catch (_: SecurityException) {
            promise.resolve(false)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun cancelUpdateNotification(promise: Promise) {
        try {
            val manager = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.cancel(UPDATE_NOTIFICATION_ID)
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun installApk(fileUri: String, promise: Promise) {
        try {
            val path = if (fileUri.startsWith("file://")) {
                Uri.parse(fileUri).path ?: fileUri.removePrefix("file://")
            } else {
                fileUri
            }
            val apkFile = File(path)
            if (!apkFile.exists() || apkFile.length() < 1_000_000L || !isValidZipArchive(apkFile)) {
                val res = Arguments.createMap().apply {
                    putString("status", "invalid_file")
                    putString("message", "Downloaded update file is incomplete or corrupted.")
                }
                promise.resolve(res)
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !reactContext.packageManager.canRequestPackageInstalls()) {
                val res = Arguments.createMap().apply {
                    putString("status", "permission_required")
                    putString("filePath", apkFile.absolutePath)
                }
                promise.resolve(res)
                return
            }

            val contentUri = FileProvider.getUriForFile(
                reactContext,
                "${reactContext.packageName}.update.fileprovider",
                apkFile
            )

            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
                putExtra(Intent.EXTRA_RETURN_RESULT, false)
            }

            val launcher = reactContext.currentActivity ?: reactContext
            launcher.startActivity(installIntent)

            val res = Arguments.createMap().apply {
                putString("status", "launched")
                putString("filePath", apkFile.absolutePath)
            }
            promise.resolve(res)
        } catch (e: Exception) {
            promise.reject("E_INSTALL_APK", e.message ?: "Unable to launch Android installer", e)
        }
    }

    private fun isValidZipArchive(file: File): Boolean {
        return try {
            FileInputStream(file).use { stream ->
                val header = ByteArray(2)
                val bytesRead = stream.read(header)
                bytesRead == 2 && header[0] == 0x50.toByte() && header[1] == 0x4B.toByte()
            }
        } catch (_: Exception) {
            false
        }
    }
}
