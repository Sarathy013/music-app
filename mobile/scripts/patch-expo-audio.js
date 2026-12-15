/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');

const AUDIO_ROOT = path.join(
  __dirname,
  '..',
  'node_modules',
  'expo-audio',
  'android',
  'src',
  'main',
  'java',
  'expo',
  'modules',
  'audio'
);

function patchFile(relativePath, marker, transforms) {
  const fullPath = path.join(AUDIO_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) {
    console.log(`[patch-expo-audio] Skipping missing file: ${relativePath}`);
    return;
  }

  let content = fs.readFileSync(fullPath, 'utf8');
  if (content.includes(marker)) {
    console.log(`[patch-expo-audio] Already patched: ${relativePath}`);
    return;
  }

  for (const { target, replacement } of transforms) {
    if (!content.includes(target)) {
      throw new Error(`[patch-expo-audio] Anchor not found in ${relativePath}: ${target.slice(0, 80)}`);
    }
    content = content.replace(target, replacement);
  }

  fs.writeFileSync(fullPath, content, 'utf8');
  console.log(`[patch-expo-audio] Patched ${relativePath}`);
}

patchFile(
  path.join('service', 'AudioMediaSessionCallback.kt'),
  '// VIBESTREAM_TRACK_NAV_PATCHED',
  [
    {
      target: `            // Remove track navigation commands
            .remove(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .remove(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .remove(Player.COMMAND_SEEK_TO_PREVIOUS)
            .remove(Player.COMMAND_SEEK_TO_NEXT)`,
      replacement: `            // VIBESTREAM_TRACK_NAV_PATCHED - Keep Previous & Next song controls enabled on Play Bar
            .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_TO_PREVIOUS)
            .add(Player.COMMAND_SEEK_TO_NEXT)`,
    },
  ]
);

patchFile(
  path.join('service', 'AudioControlsService.kt'),
  '// VIBESTREAM_MEDIA_BAR_PATCHED',
  [
    {
      target: `        ACTION_SEEK_FORWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition + SEEK_INTERVAL_MS)
        ACTION_SEEK_BACKWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition - SEEK_INTERVAL_MS)`,
      replacement: `        ACTION_SEEK_FORWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition + SEEK_INTERVAL_MS)
        ACTION_SEEK_BACKWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition - SEEK_INTERVAL_MS)
        ACTION_NEXT -> sendMediaControlBroadcast("next")
        ACTION_PREVIOUS -> sendMediaControlBroadcast("previous")`,
    },
    {
      target: `      if (currentOptions?.showSeekBackward == true) {
        builder.addAction(
          NotificationCompat.Action(
            androidx.media3.session.R.drawable.media3_icon_skip_back,
            "Seek Backward",
            buildActionPendingIntent(ACTION_SEEK_BACKWARD)
          )
        )
        compactViewIndices.add(currentIndex)
        currentIndex++
      }`,
      replacement: `      builder.addAction(
        NotificationCompat.Action(
          android.R.drawable.ic_media_previous,
          "Previous",
          buildActionPendingIntent(ACTION_PREVIOUS)
        )
      )
      compactViewIndices.add(currentIndex)
      currentIndex++`,
    },
    {
      target: `      if (currentOptions?.showSeekForward == true) {
        builder.addAction(
          NotificationCompat.Action(
            androidx.media3.session.R.drawable.media3_icon_skip_forward,
            "Seek Forward",
            buildActionPendingIntent(ACTION_SEEK_FORWARD)
          )
        )
        compactViewIndices.add(currentIndex)
      }`,
      replacement: `      builder.addAction(
        NotificationCompat.Action(
          android.R.drawable.ic_media_next,
          "Next",
          buildActionPendingIntent(ACTION_NEXT)
        )
      )
      compactViewIndices.add(currentIndex)`,
    },
    {
      target: `  private fun updateSessionCustomLayout(isPlaying: Boolean) {
    val session = mediaSession ?: return
    val mediaButtons = mutableListOf<CommandButton>()`,
      replacement: `  private fun updateSessionCustomLayout(isPlaying: Boolean) {
    val session = mediaSession ?: return
    if (currentOptions?.showSeekBackward != true && currentOptions?.showSeekForward != true) {
      session.setCustomLayout(emptyList())
      return
    }
    val mediaButtons = mutableListOf<CommandButton>()`,
    },
    {
      target: `  private fun resolveSessionPlayer(player: AudioPlayer, options: AudioLockScreenOptions?): Player {
    val isLive = options?.isLiveStream ?: player.isLive
    if (!isLive) {
      return player.ref
    }

    return object : ForwardingPlayer(player.ref) {
      override fun getAvailableCommands(): Player.Commands {
        return super.getAvailableCommands().buildUpon()
          .remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
          .build()
      }
    }
  }`,
      replacement: `  // VIBESTREAM_MEDIA_BAR_PATCHED
  private fun sendMediaControlBroadcast(command: String) {
    try {
      sendBroadcast(
        Intent("com.vibestream.app.MEDIA_CONTROL")
          .setPackage(packageName)
          .putExtra("command", command)
      )
    } catch (_: Exception) {}
  }

  private fun resolveSessionPlayer(player: AudioPlayer, options: AudioLockScreenOptions?): Player {
    val isLive = options?.isLiveStream ?: player.isLive
    return object : ForwardingPlayer(player.ref) {
      override fun isCommandAvailable(command: Int): Boolean {
        if (
          command == Player.COMMAND_SEEK_TO_NEXT ||
          command == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM ||
          command == Player.COMMAND_SEEK_TO_PREVIOUS ||
          command == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM
        ) {
          return true
        }
        if (isLive && command == Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM) return false
        return super.isCommandAvailable(command)
      }

      override fun getAvailableCommands(): Player.Commands {
        val builder = super.getAvailableCommands().buildUpon()
          .add(Player.COMMAND_SEEK_TO_NEXT)
          .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
        if (isLive) {
          builder.remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
        }
        return builder.build()
      }

      override fun hasNextMediaItem(): Boolean = true
      override fun hasPreviousMediaItem(): Boolean = true

      override fun seekToNext() {
        sendMediaControlBroadcast("next")
      }

      override fun seekToNextMediaItem() {
        sendMediaControlBroadcast("next")
      }

      override fun seekToPrevious() {
        sendMediaControlBroadcast("previous")
      }

      override fun seekToPreviousMediaItem() {
        sendMediaControlBroadcast("previous")
      }
    }
  }`,
    },
    {
      target: `    const val ACTION_SEEK_FORWARD = "expo.modules.audio.action.SEEK_FORWARD"
    const val ACTION_SEEK_BACKWARD = "expo.modules.audio.action.SEEK_BACKWARD"`,
      replacement: `    const val ACTION_SEEK_FORWARD = "expo.modules.audio.action.SEEK_FORWARD"
    const val ACTION_SEEK_BACKWARD = "expo.modules.audio.action.SEEK_BACKWARD"
    const val ACTION_NEXT = "expo.modules.audio.action.NEXT"
    const val ACTION_PREVIOUS = "expo.modules.audio.action.PREVIOUS"`,
    },
  ]
);

patchFile(
  'AudioModule.kt',
  '// VIBESTREAM_AUDIO_FOCUS_PATCHED',
  [
    {
      target: `        AudioManager.AUDIOFOCUS_LOSS -> {
          focusAcquired = false
          allPlayables.forEach { it.pause() }
        }

        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
          focusAcquired = false
          allPlayables.forEach { playable ->
            if (playable.isPlaying) {
              playable.isPaused = true
              playable.pause()
            }
          }
        }`,
      replacement: `        // VIBESTREAM_AUDIO_FOCUS_PATCHED
        AudioManager.AUDIOFOCUS_LOSS -> {
          focusAcquired = false
          allPlayables.forEach { playable ->
            if (playable.isPlaying) {
              playable.isPaused = true
              playable.pause()
            }
          }
          try {
            context.sendBroadcast(
              android.content.Intent("com.vibestream.app.AUDIO_INTERRUPTION")
                .setPackage(context.packageName)
                .putExtra("state", "lost")
            )
          } catch (_: Exception) {}
        }

        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
          focusAcquired = false
          allPlayables.forEach { playable ->
            if (playable.isPlaying) {
              playable.isPaused = true
              playable.pause()
            }
          }
          try {
            context.sendBroadcast(
              android.content.Intent("com.vibestream.app.AUDIO_INTERRUPTION")
                .setPackage(context.packageName)
                .putExtra("state", "transient")
            )
          } catch (_: Exception) {}
        }`,
    },
    {
      target: `          allPlayables.forEach { playable ->
            playable.setVolume(playable.previousVolume)
            if (playable.isPaused) {
              playable.isPaused = false
              playable.play()
            }
          }`,
      replacement: `          allPlayables.forEach { playable ->
            playable.setVolume(playable.previousVolume)
            if (playable.isPaused) {
              playable.isPaused = false
              playable.play()
            }
          }
          try {
            context.sendBroadcast(
              android.content.Intent("com.vibestream.app.AUDIO_INTERRUPTION")
                .setPackage(context.packageName)
                .putExtra("state", "gained")
            )
          } catch (_: Exception) {}`,
    },
    {
      target: `        if (it == InterruptionMode.DO_NOT_MIX) {
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
        } else {
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
        }
      } ?: AudioManager.AUDIOFOCUS_GAIN_TRANSIENT`,
      replacement: `        if (it == InterruptionMode.DO_NOT_MIX) {
          AudioManager.AUDIOFOCUS_GAIN
        } else {
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
        }
      } ?: AudioManager.AUDIOFOCUS_GAIN`,
    },
    {
      target: `      val requestType = if (interruptionMode == InterruptionMode.DO_NOT_MIX) {
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
      } else {`,
      replacement: `      val requestType = if (interruptionMode == InterruptionMode.DO_NOT_MIX) {
        AudioManager.AUDIOFOCUS_GAIN
      } else {`,
    },
  ]
);


patchFile(
  'AudioPlayer.kt',
  '// VIBESTREAM_GAPLESS_PLAYER_PATCHED',
  [
    {
      target: `  fun setMediaSource(source: MediaSource) {
    previousPlaybackState = Player.STATE_IDLE
    ref.setMediaSource(source)
    ref.prepare()
    startUpdating()
  }`,
      replacement: `  // VIBESTREAM_GAPLESS_PLAYER_PATCHED
  fun setMediaSource(source: MediaSource) {
    previousPlaybackState = Player.STATE_IDLE
    ref.setMediaSource(source)
    ref.prepare()
    startUpdating()
  }

  fun queueNextMediaSource(source: MediaSource) {
    while (ref.mediaItemCount > ref.currentMediaItemIndex + 1) {
      ref.removeMediaItem(ref.mediaItemCount - 1)
    }
    ref.addMediaSource(source)
    if (ref.playbackState == Player.STATE_IDLE) {
      ref.prepare()
    }
  }

  fun clearQueuedNext() {
    while (ref.mediaItemCount > ref.currentMediaItemIndex + 1) {
      ref.removeMediaItem(ref.mediaItemCount - 1)
    }
  }

  override fun onMediaItemChanged(mediaItem: androidx.media3.common.MediaItem?, reason: Int) {
    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && ref.currentMediaItemIndex > 0) {
      while (ref.currentMediaItemIndex > 0) {
        ref.removeMediaItem(0)
      }
      previousPlaybackState = ref.playbackState
      intendedPlayingState = ref.playWhenReady
      sendStatusUpdate(
        mapOf(
          "didAdvanceToNext" to true,
          "didJustFinish" to false,
          "playing" to ref.playWhenReady,
          "playbackState" to playbackStateToString(ref.playbackState),
          "currentTime" to 0.0,
          "duration" to duration
        )
      )
      return
    }
    super.onMediaItemChanged(mediaItem, reason)
  }`,
    },
    {
      target: `      "loop" to isLooping,
      "didJustFinish" to false,`,
      replacement: `      "loop" to isLooping,
      "didJustFinish" to false,
      "didAdvanceToNext" to false,`,
    },
    {
      target: `    if (isActiveForLockScreen) {
      serviceConnection.playbackServiceBinder?.service?.unregisterPlayer()
    }`,
      replacement: `    if (isActiveForLockScreen) {
      serviceConnection.playbackServiceBinder?.service?.unregisterPlayer(this)
    }`,
    },
  ]
);

patchFile(
  path.join('service', 'AudioControlsService.kt'),
  '// VIBESTREAM_SERVICE_GAPLESS_PATCHED',
  [
    {
      target: `    playbackListener = null
    currentPlayer?.isActiveForLockScreen = false
    hideNotification()`,
      replacement: `    val hadActivePlayer = currentPlayer != null
    playbackListener = null
    currentPlayer?.isActiveForLockScreen = false
    if (player == null || !hadActivePlayer) {
      hideNotification()
    }`,
    },
    {
      target: `  fun unregisterPlayer() {
    clearSessionInternal()
  }`,
      replacement: `  // VIBESTREAM_SERVICE_GAPLESS_PATCHED
  fun unregisterPlayer(player: AudioPlayer? = null) {
    if (player != null && currentPlayer != null && player !== currentPlayer) {
      return
    }
    clearSessionInternal()
  }`,
    },
  ]
);

patchFile(
  'AudioModule.kt',
  '// VIBESTREAM_QUEUE_NEXT_PATCHED',
  [
    {
      target: `      Function("setActiveForLockScreen") { ref: AudioPlayer, active: Boolean, metadata: Metadata?, options: AudioLockScreenOptions? ->`,
      replacement: `      // VIBESTREAM_QUEUE_NEXT_PATCHED
      Function("queueNext") { player: AudioPlayer, source: AudioSource ->
        runOnMain {
          if (player.ref.availableCommands.contains(Player.COMMAND_CHANGE_MEDIA_ITEMS)) {
            val mediaSource = createMediaItem(source)
            mediaSource?.let {
              player.queueNextMediaSource(it)
            }
          }
        }
      }

      Function("clearQueuedNext") { player: AudioPlayer ->
        runOnMain {
          player.clearQueuedNext()
        }
      }

      Function("setActiveForLockScreen") { ref: AudioPlayer, active: Boolean, metadata: Metadata?, options: AudioLockScreenOptions? ->`,
    },
  ]
);


patchFile(
  path.join('service', 'AudioMediaSessionCallback.kt'),
  '// VIBESTREAM_TWS_MEDIA_BUTTON_PATCHED',
  [
    {
      target: `import android.os.Bundle`,
      replacement: `import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent`,
    },
    {
      target: `            .add(Player.COMMAND_SEEK_TO_NEXT)`,
      replacement: `            .add(Player.COMMAND_SEEK_TO_NEXT)
            .add(Player.COMMAND_PLAY_PAUSE)`,
    },
    {
      target: `    return super.onCustomCommand(session, controller, command, args)
  }
}`,
      replacement: `    return super.onCustomCommand(session, controller, command, args)
  }

  // VIBESTREAM_TWS_MEDIA_BUTTON_PATCHED
  override fun onMediaButtonEvent(
    session: MediaSession,
    controllerInfo: MediaSession.ControllerInfo,
    intent: Intent
  ): Boolean {
    if (Intent.ACTION_MEDIA_BUTTON != intent.action) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }
    val keyEvent: KeyEvent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
    }
    if (keyEvent == null) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }
    val code = keyEvent.keyCode
    val handled = code == KeyEvent.KEYCODE_MEDIA_NEXT ||
      code == KeyEvent.KEYCODE_MEDIA_PREVIOUS ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY ||
      code == KeyEvent.KEYCODE_MEDIA_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_STOP ||
      code == KeyEvent.KEYCODE_HEADSETHOOK
    if (!handled) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }
    if (keyEvent.action == KeyEvent.ACTION_DOWN && keyEvent.repeatCount == 0) {
      when (code) {
        KeyEvent.KEYCODE_MEDIA_NEXT -> session.player.seekToNext()
        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> session.player.seekToPrevious()
        KeyEvent.KEYCODE_MEDIA_PLAY -> session.player.play()
        KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> session.player.pause()
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> {
          if (session.player.isPlaying) session.player.pause() else session.player.play()
        }
      }
    }
    return true
  }
}`,
    },
  ]
);

patchFile(
  path.join('service', 'AudioControlsService.kt'),
  '// VIBESTREAM_TWS_SERVICE_V2_PATCHED',
  [
    {
      target: `        ACTION_PLAY -> {
          if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
          }
        }
        ACTION_PAUSE -> currentPlayerRef.pause()
        ACTION_TOGGLE ->
          if (currentPlayerRef.isPlaying) {
            currentPlayerRef.pause()
          } else if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
          }`,
      replacement: `        ACTION_PLAY -> {
          if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
            sendMediaControlBroadcast("play")
          }
        }
        ACTION_PAUSE -> {
          currentPlayerRef.pause()
          sendMediaControlBroadcast("pause")
        }
        ACTION_TOGGLE ->
          if (currentPlayerRef.isPlaying) {
            currentPlayerRef.pause()
            sendMediaControlBroadcast("pause")
          } else if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
            sendMediaControlBroadcast("play")
          }`,
    },
    {
      target: `      override fun hasNextMediaItem(): Boolean = true
      override fun hasPreviousMediaItem(): Boolean = true

      override fun seekToNext() {`,
      replacement: `      override fun hasNextMediaItem(): Boolean = true
      override fun hasPreviousMediaItem(): Boolean = true

      override fun play() {
        super.play()
        sendMediaControlBroadcast("play")
      }

      override fun pause() {
        super.pause()
        sendMediaControlBroadcast("pause")
      }

      override fun seekToNext() {`,
    },
    {
      target: `    if (player != null) {
      mediaSession?.release()
      sessionMetadataPlayer = null

      appContext?.mainQueue?.launch {
        val context = appContext?.reactContext ?: return@launch
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val session = MediaSession.Builder(context, sessionPlayer)
          .setCallback(AudioMediaSessionCallback())
          .build()`,
      replacement: `    // VIBESTREAM_TWS_SERVICE_V2_PATCHED
    if (player != null) {
      mediaSession?.release()
      mediaSession = null
      sessionMetadataPlayer = null

      appContext?.mainQueue?.launch {
        mediaSession?.release()
        mediaSession = null
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val sessionBuilder = MediaSession.Builder(this@AudioControlsService, sessionPlayer)
          .setId("VibeStreamPlaybackSession_" + System.currentTimeMillis())
          .setCallback(AudioMediaSessionCallback())
        buildContentIntent()?.let { sessionBuilder.setSessionActivity(it) }
        val session = sessionBuilder.build()`,
    },
    {
      target: `      mediaSession?.release()
      sessionMetadataPlayer = null
      appContext?.mainQueue?.launch {
        val context = appContext?.reactContext ?: return@launch
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val session = MediaSession.Builder(context, sessionPlayer)
          .setCallback(AudioMediaSessionCallback())
          .build()`,
      replacement: `      mediaSession?.release()
      mediaSession = null
      sessionMetadataPlayer = null
      appContext?.mainQueue?.launch {
        mediaSession?.release()
        mediaSession = null
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val sessionBuilder = MediaSession.Builder(this@AudioControlsService, sessionPlayer)
          .setId("VibeStreamPlaybackSession_" + System.currentTimeMillis())
          .setCallback(AudioMediaSessionCallback())
        buildContentIntent()?.let { sessionBuilder.setSessionActivity(it) }
        val session = sessionBuilder.build()`,
    },
  ]
);

patchFile(
  'AudioPlayer.kt',
  '// VIBESTREAM_WAKE_AND_TWS_V2_PATCHED',
  [
    {
      target: `  player = ExoPlayer.Builder(context)
    .setLooper(context.mainLooper)
    .setAudioAttributes(AudioAttributes.DEFAULT, false)
    .setSeekForwardIncrementMs(SEEK_JUMP_INTERVAL_MS)
    .setSeekBackIncrementMs(SEEK_JUMP_INTERVAL_MS)`,
      replacement: `  player = ExoPlayer.Builder(context)
    .setLooper(context.mainLooper)
    .setAudioAttributes(AudioAttributes.DEFAULT, false)
    .setWakeMode(C.WAKE_MODE_NETWORK)
    .setHandleAudioBecomingNoisy(true)
    .setSeekForwardIncrementMs(SEEK_JUMP_INTERVAL_MS)
    .setSeekBackIncrementMs(SEEK_JUMP_INTERVAL_MS)`,
    },
    {
      target: `  fun clearQueuedNext() {
    while (ref.mediaItemCount > ref.currentMediaItemIndex + 1) {
      ref.removeMediaItem(ref.mediaItemCount - 1)
    }
  }`,
      replacement: `  // VIBESTREAM_WAKE_AND_TWS_V2_PATCHED
  fun clearQueuedNext() {
    while (ref.mediaItemCount > ref.currentMediaItemIndex + 1) {
      ref.removeMediaItem(ref.mediaItemCount - 1)
    }
  }

  fun skipToQueuedNextMediaSource(): Boolean {
    if (ref.currentMediaItemIndex + 1 < ref.mediaItemCount) {
      ref.seekToNextMediaItem()
      while (ref.currentMediaItemIndex > 0) {
        ref.removeMediaItem(0)
      }
      previousPlaybackState = ref.playbackState
      intendedPlayingState = true
      ref.play()
      return true
    }
    return false
  }`,
    },
  ]
);

patchFile(
  'AudioModule.kt',
  '// VIBESTREAM_AUDIO_FOCUS_KEEP_AND_SKIP_V2_PATCHED',
  [
    {
      target: `          player.onPlaybackStateChange = { isPlaying ->
            if (!isPlaying && shouldReleaseFocus()) {
              releaseAudioFocus()
            }
          }`,
      replacement: `          // VIBESTREAM_AUDIO_FOCUS_KEEP_AND_SKIP_V2_PATCHED
          player.onPlaybackStateChange = { isPlaying ->
            if (!isPlaying && !shouldPlayInBackground && shouldReleaseFocus()) {
              releaseAudioFocus()
            }
          }`,
    },
    {
      target: `      Function("clearQueuedNext") { player: AudioPlayer ->
        runOnMain {
          player.clearQueuedNext()
        }
      }`,
      replacement: `      Function("clearQueuedNext") { player: AudioPlayer ->
        runOnMain {
          player.clearQueuedNext()
        }
      }

      Function("skipToNextQueued") { player: AudioPlayer ->
        runOnMain {
          if (!focusAcquired && audioEnabled) {
            requestAudioFocus()
          }
          player.skipToQueuedNextMediaSource()
        }
      }`,
    },
  ]
);


patchFile(
  path.join('service', 'AudioMediaSessionCallback.kt'),
  '// VIBESTREAM_TWS_ACTION_UP_FALLBACK_V3',
  [
    {
      target: `class AudioMediaSessionCallback : MediaSession.Callback {`,
      replacement: `class AudioMediaSessionCallback : MediaSession.Callback {
  // VIBESTREAM_TWS_ACTION_UP_FALLBACK_V3
  private var lastDownKeyCode: Int = -1

  private fun dispatchMediaKeyCode(session: MediaSession, code: Int) {
    when (code) {
      KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD -> session.player.seekToNext()
      KeyEvent.KEYCODE_MEDIA_PREVIOUS, KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD -> session.player.seekToPrevious()
      KeyEvent.KEYCODE_MEDIA_PLAY -> session.player.play()
      KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> session.player.pause()
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> {
        if (session.player.isPlaying) session.player.pause() else session.player.play()
      }
    }
  }`,
    },
    {
      target: `    val code = keyEvent.keyCode
    val handled = code == KeyEvent.KEYCODE_MEDIA_NEXT ||
      code == KeyEvent.KEYCODE_MEDIA_PREVIOUS ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY ||
      code == KeyEvent.KEYCODE_MEDIA_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_STOP ||
      code == KeyEvent.KEYCODE_HEADSETHOOK
    if (!handled) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }
    if (keyEvent.action == KeyEvent.ACTION_DOWN && keyEvent.repeatCount == 0) {
      when (code) {
        KeyEvent.KEYCODE_MEDIA_NEXT -> session.player.seekToNext()
        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> session.player.seekToPrevious()
        KeyEvent.KEYCODE_MEDIA_PLAY -> session.player.play()
        KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> session.player.pause()
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> {
          if (session.player.isPlaying) session.player.pause() else session.player.play()
        }
      }
    }
    return true`,
      replacement: `    val code = keyEvent.keyCode
    val handled = code == KeyEvent.KEYCODE_MEDIA_NEXT ||
      code == KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD ||
      code == KeyEvent.KEYCODE_MEDIA_PREVIOUS ||
      code == KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_PLAY ||
      code == KeyEvent.KEYCODE_MEDIA_PAUSE ||
      code == KeyEvent.KEYCODE_MEDIA_STOP ||
      code == KeyEvent.KEYCODE_HEADSETHOOK
    if (!handled) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }
    if (keyEvent.action == KeyEvent.ACTION_DOWN && keyEvent.repeatCount == 0) {
      lastDownKeyCode = code
      dispatchMediaKeyCode(session, code)
    } else if (keyEvent.action == KeyEvent.ACTION_UP) {
      if (lastDownKeyCode == code) {
        lastDownKeyCode = -1
      } else {
        dispatchMediaKeyCode(session, code)
      }
    }
    return true`,
    },
  ]
);

patchFile(
  path.join('service', 'AudioControlsService.kt'),
  '// VIBESTREAM_TWS_COMMANDS_LISTENER_V3',
  [
    {
      target: `import java.lang.ref.WeakReference`,
      replacement: `import java.lang.ref.WeakReference
import java.util.IdentityHashMap`,
    },
    {
      target: `        ACTION_NEXT -> sendMediaControlBroadcast("next")`,
      replacement: `        ACTION_NEXT -> {
          val advancedNatively = try { currentPlayer?.skipToQueuedNextMediaSource() == true } catch (_: Exception) { false }
          sendMediaControlBroadcast(if (advancedNatively) "next_advanced" else "next")
        }`,
    },
    {
      target: `  private fun resolveSessionPlayer(player: AudioPlayer, options: AudioLockScreenOptions?): Player {
    val isLive = options?.isLiveStream ?: player.isLive
    return object : ForwardingPlayer(player.ref) {`,
      replacement: `  // VIBESTREAM_TWS_COMMANDS_LISTENER_V3
  private fun mergeTrackNavCommands(commands: Player.Commands, isLive: Boolean): Player.Commands {
    val builder = commands.buildUpon()
      .add(Player.COMMAND_SEEK_TO_NEXT)
      .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
      .add(Player.COMMAND_SEEK_TO_PREVIOUS)
      .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
      .add(Player.COMMAND_PLAY_PAUSE)
    if (isLive) {
      builder.remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
    }
    return builder.build()
  }

  private fun resolveSessionPlayer(player: AudioPlayer, options: AudioLockScreenOptions?): Player {
    val isLive = options?.isLiveStream ?: player.isLive
    val commandListeners = IdentityHashMap<Player.Listener, Player.Listener>()
    return object : ForwardingPlayer(player.ref) {
      override fun addListener(listener: Player.Listener) {
        val wrapped = synchronized(commandListeners) {
          commandListeners.getOrPut(listener) {
            object : Player.Listener by listener {
              override fun onAvailableCommandsChanged(availableCommands: Player.Commands) {
                listener.onAvailableCommandsChanged(mergeTrackNavCommands(availableCommands, isLive))
              }
            }
          }
        }
        super.addListener(wrapped)
      }

      override fun removeListener(listener: Player.Listener) {
        val wrapped = synchronized(commandListeners) {
          commandListeners.remove(listener)
        }
        super.removeListener(wrapped ?: listener)
      }`,
    },
    {
      target: `      override fun getAvailableCommands(): Player.Commands {
        val builder = super.getAvailableCommands().buildUpon()
          .add(Player.COMMAND_SEEK_TO_NEXT)
          .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS)
          .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
        if (isLive) {
          builder.remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
        }
        return builder.build()
      }`,
      replacement: `      override fun getAvailableCommands(): Player.Commands {
        return mergeTrackNavCommands(super.getAvailableCommands(), isLive)
      }`,
    },
    {
      target: `      override fun seekToNext() {
        sendMediaControlBroadcast("next")
      }

      override fun seekToNextMediaItem() {
        sendMediaControlBroadcast("next")
      }`,
      replacement: `      override fun seekToNext() {
        val advancedNatively = try { player.skipToQueuedNextMediaSource() } catch (_: Exception) { false }
        sendMediaControlBroadcast(if (advancedNatively) "next_advanced" else "next")
      }

      override fun seekToNextMediaItem() {
        val advancedNatively = try { player.skipToQueuedNextMediaSource() } catch (_: Exception) { false }
        sendMediaControlBroadcast(if (advancedNatively) "next_advanced" else "next")
      }`,
    },
  ]
);
