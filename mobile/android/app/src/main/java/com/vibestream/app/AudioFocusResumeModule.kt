package com.vibestream.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * AudioFocusResumeModule
 *
 * Monitors incoming/active phone calls (AudioManager mode) and external audio
 * playback (focus changes + AudioPlaybackCallback) so music automatically pauses
 * during calls or external media and resumes cleanly once the call or external
 * audio stops. Also forwards Previous/Next Play Bar notification actions to JS.
 */
class AudioFocusResumeModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var listenerCount = 0
    private var appWantsPlaying = false
    private var interrupted = false
    private var interruptedAtMs = 0L
    private var idleConsecutiveChecks = 0

    private var controlReceiver: BroadcastReceiver? = null
    private var interruptionReceiver: BroadcastReceiver? = null
    private var playbackCallback: AudioManager.AudioPlaybackCallback? = null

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
    fun setPlaybackIntent(isPlaying: Boolean) {
        appWantsPlaying = isPlaying
        if (isPlaying) {
            interrupted = false
            idleConsecutiveChecks = 0
            stopMonitorLoop()
        }
    }

    @ReactMethod
    fun clearInterruption() {
        interrupted = false
        appWantsPlaying = false
        idleConsecutiveChecks = 0
        stopMonitorLoop()
    }

    private fun isCallOrRingtoneActive(): Boolean {
        return try {
            val mode = audioManager.mode
            mode == AudioManager.MODE_RINGTONE ||
                mode == AudioManager.MODE_IN_CALL ||
                mode == AudioManager.MODE_IN_COMMUNICATION
        } catch (_: Exception) {
            false
        }
    }

    private fun hasExternalPlaybackActive(): Boolean {
        return try {
            if (isCallOrRingtoneActive()) return true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val configs = audioManager.activePlaybackConfigurations
                configs.any { cfg ->
                    val usage = cfg.audioAttributes.usage
                    usage == AudioAttributes.USAGE_MEDIA ||
                        usage == AudioAttributes.USAGE_GAME ||
                        usage == AudioAttributes.USAGE_VOICE_COMMUNICATION ||
                        usage == AudioAttributes.USAGE_VOICE_COMMUNICATION_SIGNALLING ||
                        usage == AudioAttributes.USAGE_NOTIFICATION_RINGTONE ||
                        usage == AudioAttributes.USAGE_ALARM
                }
            } else {
                audioManager.isMusicActive
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun triggerInterrupted() {
        if (!appWantsPlaying && interrupted) return
        if (interrupted) return
        if (!appWantsPlaying) return

        interrupted = true
        appWantsPlaying = false
        interruptedAtMs = System.currentTimeMillis()
        idleConsecutiveChecks = 0
        sendEvent("audioInterrupted", null)
        startMonitorLoop()
    }

    private fun triggerResumeAfterInterruption() {
        if (!interrupted) return
        interrupted = false
        idleConsecutiveChecks = 0
        stopMonitorLoop()
        sendEvent("audioInterruptionEnded", null)
    }

    private val monitorRunnable = object : Runnable {
        override fun run() {
            if (!interrupted) return

            val elapsed = System.currentTimeMillis() - interruptedAtMs
            // Stop waiting after 45 minutes so a paused track doesn't unexpectedly play later
            if (elapsed > 45 * 60 * 1000L) {
                interrupted = false
                idleConsecutiveChecks = 0
                return
            }

            if (isCallOrRingtoneActive() || hasExternalPlaybackActive()) {
                idleConsecutiveChecks = 0
                mainHandler.postDelayed(this, 650L)
                return
            }

            // Require at least 2 consecutive clear checks (~1.2s) after external audio stops
            if (elapsed >= 900L) {
                idleConsecutiveChecks++
            }
            if (idleConsecutiveChecks >= 2) {
                triggerResumeAfterInterruption()
            } else {
                mainHandler.postDelayed(this, 600L)
            }
        }
    }

    private val playingWatcherRunnable = object : Runnable {
        override fun run() {
            if (appWantsPlaying && isCallOrRingtoneActive()) {
                triggerInterrupted()
                return
            }
            if (appWantsPlaying || interrupted) {
                mainHandler.postDelayed(this, 800L)
            }
        }
    }

    private fun startMonitorLoop() {
        mainHandler.removeCallbacks(monitorRunnable)
        mainHandler.postDelayed(monitorRunnable, 700L)
    }

    private fun stopMonitorLoop() {
        mainHandler.removeCallbacks(monitorRunnable)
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
                            idleConsecutiveChecks = 0
                            stopMonitorLoop()
                        }
                        "sync_paused", "pause" -> {
                            appWantsPlaying = false
                            interrupted = false
                            idleConsecutiveChecks = 0
                            stopMonitorLoop()
                        }
                    }
                    val map = Arguments.createMap().apply { putString("command", cmd) }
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
                        "lost", "transient" -> triggerInterrupted()
                        "gained" -> {
                            if (interrupted && !isCallOrRingtoneActive()) {
                                mainHandler.postDelayed({
                                    if (interrupted && !isCallOrRingtoneActive() && !hasExternalPlaybackActive()) {
                                        triggerResumeAfterInterruption()
                                    }
                                }, 450L)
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

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && playbackCallback == null) {
            playbackCallback = object : AudioManager.AudioPlaybackCallback() {
                override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
                    mainHandler.post {
                        if (appWantsPlaying && isCallOrRingtoneActive()) {
                            triggerInterrupted()
                        } else if (interrupted && !isCallOrRingtoneActive() && !hasExternalPlaybackActive()) {
                            idleConsecutiveChecks = maxOf(idleConsecutiveChecks, 1)
                            startMonitorLoop()
                        }
                    }
                }
            }
            audioManager.registerAudioPlaybackCallback(playbackCallback!!, mainHandler)
        }

        mainHandler.removeCallbacks(playingWatcherRunnable)
        mainHandler.postDelayed(playingWatcherRunnable, 1000L)
    }

    private fun unregisterMonitors() {
        stopMonitorLoop()
        mainHandler.removeCallbacks(playingWatcherRunnable)
        controlReceiver?.let {
            try { reactContext.unregisterReceiver(it) } catch (_: Exception) {}
            controlReceiver = null
        }
        interruptionReceiver?.let {
            try { reactContext.unregisterReceiver(it) } catch (_: Exception) {}
            interruptionReceiver = null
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
