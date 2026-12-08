package com.vibestream.app

import android.content.Intent
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class VoiceAssistantModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "RNVoiceAssistantService"

    @ReactMethod
    fun startListeningService(promise: Promise) {
        val intent = Intent(reactContext, VoiceAssistantService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactContext.startForegroundService(intent)
            } else {
                reactContext.startService(intent)
            }
            promise.resolve(true)
        } catch (error: SecurityException) {
            promise.reject("VOICE_SERVICE_PERMISSION_DENIED", error.message, error)
        } catch (error: IllegalStateException) {
            promise.reject("VOICE_SERVICE_START_FAILED", error.message, error)
        }
    }

    @ReactMethod
    fun stopListeningService(promise: Promise) {
        try {
            reactContext.stopService(Intent(reactContext, VoiceAssistantService::class.java))
            promise.resolve(true)
        } catch (error: SecurityException) {
            promise.reject("VOICE_SERVICE_STOP_FAILED", error.message, error)
        }
    }
}
