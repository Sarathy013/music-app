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
