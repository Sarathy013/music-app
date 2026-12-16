package com.vibestream.app

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * AudioFocusResumeModule
 *
 * Monitors incoming/active cellular and VoIP phone calls (TelephonyCallback / PhoneStateListener,
 * AudioManager.OnModeChangedListener on Android 12+, and AudioManager mode polling) as well as
 * external audio focus losses / external active audio playback so VibeStream automatically pauses
 * during calls or other apps' audio and reliably resumes natively once they finish.
 */
class AudioFocusResumeModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val telephonyManager = reactContext.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var listenerCount = 0
    private var appWantsPlaying = false
    private var interrupted = false
    private var pausedByCall = false
    private var pausedByTelephony = false
    private var interruptedAtMs = 0L
    private var idleConsecutiveChecks = 0

    private var controlReceiver: BroadcastReceiver? = null
    private var interruptionReceiver: BroadcastReceiver? = null
    private var playbackCallback: AudioManager.AudioPlaybackCallback? = null
    private var modeChangedListener: AudioManager.OnModeChangedListener? = null
    private var telephonyCallback: Any? = null
    @Suppress("DEPRECATION")
    private var phoneStateListener: PhoneStateListener? = null
    private var watcherScheduled = false

    override fun getName(): String = "AudioFocusResumeModule"

    @ReactMethod
    fun addListener(eventName: String) {
        if (listenerCount == 0) registerMonitors()
        listenerCount++
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        listenerCount = maxOf(0, listenerCount - count)
        if (listenerCount == 0) unregisterMonitors()
    }

    @ReactMethod
    fun registerCallStateMonitor() {
        mainHandler.post { attachTelephonyMonitorIfPermitted() }
    }

    @ReactMethod
    fun setPlaybackIntent(isPlaying: Boolean) {
        mainHandler.post {
            appWantsPlaying = isPlaying
            if (isPlaying) {
                interrupted = false
                pausedByCall = false
                pausedByTelephony = false
                idleConsecutiveChecks = 0
                stopMonitorLoop()
                schedulePlayingWatcher()
            }
        }
    }

    @ReactMethod
    fun clearInterruption() {
        mainHandler.post {
            interrupted = false
            pausedByCall = false
            pausedByTelephony = false
            appWantsPlaying = false
            idleConsecutiveChecks = 0
            stopMonitorLoop()
        }
    }

    private fun isCallOrRingtoneActive(): Boolean {
        val modeActive = try {
            val mode = audioManager.mode
            mode == AudioManager.MODE_RINGTONE ||
                mode == AudioManager.MODE_IN_CALL ||
                mode == AudioManager.MODE_IN_COMMUNICATION
        } catch (_: Exception) {
            false
        }
        return modeActive || pausedByTelephony
    }

    private fun hasExternalPlaybackActive(): Boolean {
        if (isCallOrRingtoneActive()) return true
        return try {
            // Note: While interrupted == true, VibeStream's own ExoPlayer is paused.
            // AudioManager.isMusicActive reports true only when audio is actively playing through system mixer,
            // avoiding paused AudioTrack handles in activePlaybackConfigurations on Android 10-15.
            audioManager.isMusicActive
        } catch (_: Exception) {
            false
        }
    }

    private fun triggerInterrupted(isCall: Boolean = false) {
        if (interrupted) {
            if (isCall) pausedByCall = true
            return
        }
        if (!appWantsPlaying) return

        interrupted = true
        pausedByCall = isCall || isCallOrRingtoneActive()
        appWantsPlaying = false
        interruptedAtMs = System.currentTimeMillis()
        idleConsecutiveChecks = 0

        sendNativeAudioControl("pause_interrupted")
        sendEvent("audioInterrupted", null)
        startMonitorLoop()
    }

    private fun triggerResumeAfterInterruption() {
        if (!interrupted) return
        interrupted = false
        pausedByCall = false
        pausedByTelephony = false
        appWantsPlaying = true
        idleConsecutiveChecks = 0
        stopMonitorLoop()

        // Resume natively first so screen-off / backgrounded phones resume without waiting on React UI
        sendNativeAudioControl("resume_interrupted")
        sendEvent("audioInterruptionEnded", null)
        schedulePlayingWatcher()
    }

    private fun sendNativeAudioControl(command: String, index: Int? = null) {
        try {
            val intent = Intent("com.vibestream.app.NATIVE_AUDIO_CONTROL").apply {
                setPackage(reactContext.packageName)
                putExtra("command", command)
                if (index != null) putExtra("index", index)
            }
            reactContext.sendBroadcast(intent)
        } catch (_: Exception) {}
    }

    private val monitorRunnable = object : Runnable {
        override fun run() {
            if (!interrupted) return

            val elapsed = System.currentTimeMillis() - interruptedAtMs
            if (elapsed > 45 * 60 * 1000L) {
                interrupted = false
                pausedByCall = false
                pausedByTelephony = false
                idleConsecutiveChecks = 0
                return
            }

            if (isCallOrRingtoneActive() || hasExternalPlaybackActive()) {
                idleConsecutiveChecks = 0
                mainHandler.postDelayed(this, 600L)
                return
            }

            if (elapsed >= 800L) {
                idleConsecutiveChecks++
            }
            if (idleConsecutiveChecks >= 2) {
                triggerResumeAfterInterruption()
            } else {
                mainHandler.postDelayed(this, 550L)
            }
        }
    }

    private val playingWatcherRunnable = object : Runnable {
        override fun run() {
            watcherScheduled = false
            if (appWantsPlaying && isCallOrRingtoneActive()) {
                triggerInterrupted(isCall = true)
                return
            }
            if (appWantsPlaying || interrupted) {
                schedulePlayingWatcher()
            }
        }
    }

    private fun schedulePlayingWatcher() {
        if (watcherScheduled) return
        watcherScheduled = true
        mainHandler.postDelayed(playingWatcherRunnable, 650L)
    }

    private fun startMonitorLoop() {
        mainHandler.removeCallbacks(monitorRunnable)
        mainHandler.postDelayed(monitorRunnable, 650L)
    }

    private fun stopMonitorLoop() {
        mainHandler.removeCallbacks(monitorRunnable)
    }

    private fun attachTelephonyMonitorIfPermitted() {
        val tm = telephonyManager ?: return
        val hasPerm = ContextCompat.checkSelfPermission(
            reactContext,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasPerm) return

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (telephonyCallback != null) return
                val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                    override fun onCallStateChanged(state: Int) {
                        handleTelephonyState(state)
                    }
                }
                tm.registerTelephonyCallback(ContextCompat.getMainExecutor(reactContext), cb)
                telephonyCallback = cb
            } else {
                if (phoneStateListener != null) return
                @Suppress("DEPRECATION")
                val listener = object : PhoneStateListener() {
                    @Deprecated("Deprecated in Java")
                    override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                        handleTelephonyState(state)
                    }
                }
                @Suppress("DEPRECATION")
                tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
                phoneStateListener = listener
            }
        } catch (_: Exception) {}
    }

    private fun handleTelephonyState(state: Int) {
        mainHandler.post {
            when (state) {
                TelephonyManager.CALL_STATE_RINGING, TelephonyManager.CALL_STATE_OFFHOOK -> {
                    pausedByTelephony = true
                    triggerInterrupted(isCall = true)
                }
                TelephonyManager.CALL_STATE_IDLE -> {
                    val wasTelephonyPaused = pausedByTelephony
                    pausedByTelephony = false
                    if (interrupted && (wasTelephonyPaused || pausedByCall)) {
                        idleConsecutiveChecks = maxOf(idleConsecutiveChecks, 1)
                        startMonitorLoop()
                    }
                }
            }
        }
    }

    private fun registerMonitors() {
        if (controlReceiver == null) {
            controlReceiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    val cmd = intent.getStringExtra("command") ?: return
                    when (cmd) {
                        "sync_playing", "play" -> {
                            appWantsPlaying = true
                            interrupted = false
                            pausedByCall = false
                            pausedByTelephony = false
                            idleConsecutiveChecks = 0
                            stopMonitorLoop()
                            schedulePlayingWatcher()
                        }
                        "sync_paused", "pause" -> {
                            appWantsPlaying = false
                            interrupted = false
                            pausedByCall = false
                            pausedByTelephony = false
                            idleConsecutiveChecks = 0
                            stopMonitorLoop()
                        }
                    }
                    val map = Arguments.createMap().apply {
                        putString("command", cmd)
                        if (intent.hasExtra("index")) {
                            putInt("index", intent.getIntExtra("index", -1))
                        }
                    }
                    sendEvent("remoteMediaControl", map)
                }
            }
            val filter = IntentFilter("com.vibestream.app.MEDIA_CONTROL")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                reactContext.registerReceiver(controlReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                reactContext.registerReceiver(controlReceiver, filter)
            }
        }

        if (interruptionReceiver == null) {
            interruptionReceiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    val state = intent.getStringExtra("state") ?: return
                    when (state) {
                        "lost", "transient" -> triggerInterrupted(isCall = isCallOrRingtoneActive())
                        "gained" -> {
                            if (interrupted && !isCallOrRingtoneActive()) {
                                mainHandler.postDelayed({
                                    if (interrupted && !isCallOrRingtoneActive() && !hasExternalPlaybackActive()) {
                                        triggerResumeAfterInterruption()
                                    }
                                }, 400L)
                            }
                        }
                    }
                }
            }
            val filter = IntentFilter("com.vibestream.app.AUDIO_INTERRUPTION")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                reactContext.registerReceiver(interruptionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                reactContext.registerReceiver(interruptionReceiver, filter)
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && modeChangedListener == null) {
            val listener = AudioManager.OnModeChangedListener { mode ->
                mainHandler.post {
                    when (mode) {
                        AudioManager.MODE_RINGTONE,
                        AudioManager.MODE_IN_CALL,
                        AudioManager.MODE_IN_COMMUNICATION -> {
                            triggerInterrupted(isCall = true)
                        }
                        AudioManager.MODE_NORMAL -> {
                            if (interrupted && pausedByCall) {
                                idleConsecutiveChecks = maxOf(idleConsecutiveChecks, 1)
                                startMonitorLoop()
                            }
                        }
                    }
                }
            }
            audioManager.addOnModeChangedListener(ContextCompat.getMainExecutor(reactContext), listener)
            modeChangedListener = listener
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && playbackCallback == null) {
            playbackCallback = object : AudioManager.AudioPlaybackCallback() {
                override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
                    mainHandler.post {
                        if (appWantsPlaying && isCallOrRingtoneActive()) {
                            triggerInterrupted(isCall = true)
                        } else if (interrupted && !isCallOrRingtoneActive() && !hasExternalPlaybackActive()) {
                            idleConsecutiveChecks = maxOf(idleConsecutiveChecks, 1)
                            startMonitorLoop()
                        }
                    }
                }
            }
            audioManager.registerAudioPlaybackCallback(playbackCallback!!, mainHandler)
        }

        attachTelephonyMonitorIfPermitted()
        schedulePlayingWatcher()
    }

    private fun unregisterMonitors() {
        stopMonitorLoop()
        mainHandler.removeCallbacks(playingWatcherRunnable)
        watcherScheduled = false

        controlReceiver?.let {
            try { reactContext.unregisterReceiver(it) } catch (_: Exception) {}
            controlReceiver = null
        }
        interruptionReceiver?.let {
            try { reactContext.unregisterReceiver(it) } catch (_: Exception) {}
            interruptionReceiver = null
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeChangedListener?.let {
                try { audioManager.removeOnModeChangedListener(it) } catch (_: Exception) {}
                modeChangedListener = null
            }
            telephonyCallback?.let {
                try { telephonyManager?.unregisterTelephonyCallback(it as TelephonyCallback) } catch (_: Exception) {}
                telephonyCallback = null
            }
        }
        @Suppress("DEPRECATION")
        phoneStateListener?.let {
            try { telephonyManager?.listen(it, PhoneStateListener.LISTEN_NONE) } catch (_: Exception) {}
            phoneStateListener = null
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            playbackCallback?.let {
                try { audioManager.unregisterAudioPlaybackCallback(it) } catch (_: Exception) {}
                playbackCallback = null
            }
        }
    }

    private fun sendEvent(eventName: String, params: Any?) {
        try {
            if (reactContext.hasActiveReactInstance()) {
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit(eventName, params)
            }
        } catch (_: Exception) {}
    }

    override fun invalidate() {
        unregisterMonitors()
        super.invalidate()
    }
}
