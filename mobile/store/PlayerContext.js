import React, { createContext, useContext, useReducer, useRef, useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, AppState, NativeEventEmitter, NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { isRunningInExpoGo } from 'expo';
import { getToken, historyAPI, musicAPI } from '../services/api';
import { REPEAT_MODES, SLEEP_TIMER_OPTIONS } from '../constants/config';
import { deduplicateTracks, getTrackDedupeTokens } from '../utils/helpers';

const PLAYBACK_STATE_KEY = '@vibestream_last_playback_state';

let Notifications = null;
// expo-notifications remote push functionality was removed from Expo Go in SDK 53+
// and throws a fatal error if loaded on Android Expo Go.
if (!isRunningInExpoGo() && Platform.OS !== 'web') {
  try {
    Notifications = require('expo-notifications');
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
  } catch {
    Notifications = null;
  }
}

const PlayerContext = createContext(null);
const PlayerProgressContext = createContext({ position: 0, duration: 0 });

const initialState = {
  currentTrack: null,
  queue: [],
  currentIndex: 0,
  isPlaying: false,
  isLoading: false,
  volume: 1.0,
  isShuffle: false,
  repeatMode: REPEAT_MODES.OFF,
  isPlayerVisible: false,
  error: null,
  // New state
  sleepTimerMinutes: 0,      // 0 = off
  sleepTimerEndsAt: null,    // timestamp ms
  eqPreset: 'flat',
};

function playerReducer(state, action) {
  switch (action.type) {
    case 'SET_TRACK':
      return { ...state, currentTrack: action.payload.track, currentIndex: action.payload.index, isLoading: true, error: null };
    case 'SET_QUEUE':
      return { ...state, queue: action.payload };
    case 'SET_PLAYING':
      return { ...state, isPlaying: action.payload };
    case 'SET_LOADING':
      return { ...state, isLoading: action.payload };
    case 'SET_VOLUME':
      return { ...state, volume: action.payload };
    case 'TOGGLE_SHUFFLE':
      return { ...state, isShuffle: !state.isShuffle };
    case 'SET_REPEAT':
      return { ...state, repeatMode: action.payload };
    case 'SHOW_PLAYER':
      return { ...state, isPlayerVisible: true };
    case 'HIDE_PLAYER':
      return { ...state, isPlayerVisible: false };
    case 'SET_ERROR':
      return { ...state, error: action.payload, isLoading: false };
    case 'SET_SLEEP_TIMER':
      return { ...state, sleepTimerMinutes: action.payload.minutes, sleepTimerEndsAt: action.payload.endsAt };
    case 'SET_EQ_PRESET':
      return { ...state, eqPreset: action.payload };
    case 'RESTORE_STATE':
      return {
        ...state,
        currentTrack: action.payload.track || null,
        queue: action.payload.queue || (action.payload.track ? [action.payload.track] : []),
        currentIndex: action.payload.currentIndex || 0,
        isShuffle: action.payload.isShuffle !== undefined ? action.payload.isShuffle : state.isShuffle,
        repeatMode: action.payload.repeatMode !== undefined ? action.payload.repeatMode : state.repeatMode,
        isPlaying: false,
        isLoading: false,
        isPlayerVisible: false,
      };
    default:
      return state;
  }
}

export function PlayerProvider({ children }) {
  const [state, dispatch] = useReducer(playerReducer, initialState);
  const [progress, setProgress] = useState({ position: 0, duration: 0 });
  const progressRef = useRef({ position: 0, duration: 0 });
  const soundRef = useRef(null);
  const stateRef = useRef(state);
  const sleepTimerRef = useRef(null);
  const lastSavedPosRef = useRef(0);
  const handleTrackEndRef = useRef(null);
  // Track whether we have already auto-played the restored session on this launch
  const sessionRestoredRef = useRef(false);
  // Track whether we already auto-played on bluetooth connect
  const btPlayedRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // ── Playback State Persistence ─────────────────────────────────────────────

  const persistState = useCallback(async (stateToSave) => {
    try {
      if (!stateToSave?.currentTrack) return;
      const data = {
        track: stateToSave.currentTrack,
        queue: stateToSave.queue,
        currentIndex: stateToSave.currentIndex,
        position: stateToSave.position ?? progressRef.current.position ?? 0,
        duration: stateToSave.duration || progressRef.current.duration || stateToSave.currentTrack?.duration || 0,
        isShuffle: stateToSave.isShuffle,
        repeatMode: stateToSave.repeatMode,
        savedAt: Date.now(),
      };
      await AsyncStorage.setItem(PLAYBACK_STATE_KEY, JSON.stringify(data));
    } catch (err) {
      console.warn('Failed to persist playback state:', err?.message || err);
    }
  }, []);

  // Restore previous playback state when app starts, then auto-play the last song
  useEffect(() => {
    const restorePlaybackState = async () => {
      try {
        const raw = await AsyncStorage.getItem(PLAYBACK_STATE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved && saved.track) {
            dispatch({ type: 'RESTORE_STATE', payload: saved });
            // Auto-play the restored track from where it was left off
            // Small delay to allow audio system to initialize
            setTimeout(() => {
              if (!sessionRestoredRef.current) {
                sessionRestoredRef.current = true;
                loadAndPlay(
                  saved.track,
                  saved.queue || [saved.track],
                  saved.currentIndex || 0,
                  saved.position || 0
                );
              }
            }, 800);
          }
        }
      } catch (err) {
        console.warn('Failed to restore playback state:', err);
      }
    };
    restorePlaybackState();
  }, [loadAndPlay]);

  // Save playback state when app goes to background or becomes inactive
  useEffect(() => {
    const handleAppStateChange = (nextAppState) => {
      if (nextAppState === 'background' || nextAppState === 'inactive') {
        persistState(stateRef.current);
      }
    };

    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => sub?.remove?.();
  }, [persistState]);

  // ── Bluetooth Auto-Resume ───────────────────────────────────────────────────
  // When a Bluetooth audio device connects, automatically resume the last played
  // track. This works while the app is in the foreground or background.
  // The AndroidBluetoothReceiver native module (registered in MainActivity.kt)
  // fires a 'bluetoothAudioConnected' event that we listen for here.
  useEffect(() => {
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;

    let btSubscription = null;

    const handleBluetoothConnected = async () => {
      // Avoid double-triggering within the same connection event
      if (btPlayedRef.current) return;
      btPlayedRef.current = true;
      // Reset the guard after 5 s so repeated connect events don't stack
      setTimeout(() => { btPlayedRef.current = false; }, 5000);

      try {
        const s = stateRef.current;
        if (s.currentTrack && soundRef.current) {
          // Audio is already loaded – just resume
          if (!s.isPlaying) {
            await soundRef.current.playAsync();
            dispatch({ type: 'SET_PLAYING', payload: true });
            persistState({ ...s, isPlaying: true });
          }
        } else {
          // No active audio – try to restore from storage and play
          const raw = await AsyncStorage.getItem(PLAYBACK_STATE_KEY);
          if (raw) {
            const saved = JSON.parse(raw);
            if (saved?.track) {
              await loadAndPlay(
                saved.track,
                saved.queue || [saved.track],
                saved.currentIndex || 0,
                saved.position || 0
              );
            }
          }
        }
      } catch (err) {
        console.warn('Bluetooth auto-resume error:', err);
      }
    };

    // Android: Use the RNBluetoothStateModule event emitter if available,
    // otherwise fall back to the DeviceEventEmitter shim exposed by our
    // custom BluetoothReceiver (see android/BluetoothResumeModule.kt).
    if (Platform.OS === 'android') {
      try {
        const { RNBluetoothStateModule } = NativeModules;
        if (RNBluetoothStateModule) {
          const emitter = new NativeEventEmitter(RNBluetoothStateModule);
          btSubscription = emitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        } else {
          // Fallback: listen on the global DeviceEventEmitter for the event
          // emitted by our custom BluetoothResumeModule
          const { DeviceEventEmitter } = require('react-native');
          btSubscription = DeviceEventEmitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        }
      } catch {
        // Native module unavailable — skip
      }
    }

    // iOS: AVAudioSession route-change notification is forwarded to JS via
    // a custom NativeEventEmitter.  Works on real devices, not simulators.
    if (Platform.OS === 'ios') {
      try {
        const { AudioSessionModule } = NativeModules;
        if (AudioSessionModule) {
          const emitter = new NativeEventEmitter(AudioSessionModule);
          btSubscription = emitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        }
      } catch {
        // Native module unavailable — skip
      }
    }

    return () => {
      btSubscription?.remove?.();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadAndPlay, persistState]);

  // ── Audio Setup ────────────────────────────────────────────────────────────

  const setupAudio = async () => {
    try {
      if (Platform.OS !== 'web' && typeof setAudioModeAsync === 'function') {
        await setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'doNotMix',
        });
      }
    } catch (e) {
      console.warn('Audio setup warning:', e?.message || e);
    }
  };

  // ── Notification Permissions ───────────────────────────────────────────────

  const requestNotificationPermissions = async () => {
    if (Platform.OS === 'web' || !Notifications) return false;
    try {
      const { status } = await Notifications.requestPermissionsAsync();
      return status === 'granted';
    } catch {
      return false;
    }
  };

  // ── Now-Playing Notification ───────────────────────────────────────────────

  const showNowPlayingNotification = async (track, isPlaying) => {
    if (Platform.OS === 'web' || !track || !Notifications) return;
    try {
      await Notifications.cancelAllScheduledNotificationsAsync();
      await Notifications.scheduleNotificationAsync({
        content: {
          title: track.title || 'Unknown Track',
          body: `${track.artist || 'Unknown Artist'}${track.album ? ' · ' + track.album : ''}`,
          data: { trackId: track.id, action: 'open_player' },
          categoryIdentifier: 'music-player',
          sound: false,
          badge: 0,
        },
        trigger: null,
      });
    } catch {
      // Notifications may not be available in Expo Go — silently ignore
    }
  };

  useEffect(() => {
    setupAudio();
    requestNotificationPermissions();

    return () => {
      if (soundRef.current) {
        try { soundRef.current.unloadAsync?.(); } catch {}
      }
      if (sleepTimerRef.current) {
        clearTimeout(sleepTimerRef.current);
      }
    };
  }, []);

  // Update notification when track or play state changes
  useEffect(() => {
    if (state.currentTrack) {
      showNowPlayingNotification(state.currentTrack, state.isPlaying);
    }
  }, [state.currentTrack, state.isPlaying]);

  // ── Core Player Methods ────────────────────────────────────────────────────

  const loadAndPlay = useCallback(async (track, queue = [], index = 0, initialSeekMs = 0) => {
    if (!track) return;
    try {
      let playableTrack = track;
      const initialPosition = Number.isFinite(initialSeekMs) ? Math.max(0, initialSeekMs) : 0;
      progressRef.current = { position: initialPosition, duration: 0 };
      setProgress(progressRef.current);

      // ── Instant Optimistic UI Reaction (<1ms) ─────────────────────────────────
      // Immediately set active track & show player so the UI responds with ZERO delay
      let cleanQueue = queue && queue.length > 0 ? queue : [playableTrack];
      let cleanIndex = index;
      if (queue && queue.length > 0) {
        cleanQueue = deduplicateTracks(queue);
        const trackTokens = getTrackDedupeTokens(playableTrack);
        const matchIdx = cleanQueue.findIndex(
          (t) => String(t.id) === String(playableTrack.id) || getTrackDedupeTokens(t).some((tk) => trackTokens.includes(tk))
        );
        cleanIndex = matchIdx >= 0 ? matchIdx : Math.min(index, cleanQueue.length - 1);
      }

      dispatch({ type: 'SET_TRACK', payload: { track: playableTrack, index: cleanIndex } });
      if (cleanQueue.length) dispatch({ type: 'SET_QUEUE', payload: cleanQueue });
      dispatch({ type: 'SHOW_PLAYER' });

      // Safely unload previous sound asynchronously in background without blocking UI
      const prevSound = soundRef.current;
      soundRef.current = null;
      if (prevSound) {
        Promise.resolve().then(async () => {
          try { await prevSound.pauseAsync?.(); } catch {}
          try { await prevSound.unloadAsync?.(); } catch {}
        });
      }

      // If streamUrl is missing (e.g. raw YouTube or unresolved track), resolve on the fly
      if (!playableTrack?.streamUrl) {
        dispatch({ type: 'SET_LOADING', payload: true });
        try {
          if (playableTrack?.id) {
            const resolved = await musicAPI.getTrack(playableTrack.id);
            if (resolved?.track?.streamUrl) {
              playableTrack = { ...playableTrack, ...resolved.track };
              dispatch({ type: 'SET_TRACK', payload: { track: playableTrack, index: cleanIndex } });
            }
          }
          if (!playableTrack?.streamUrl && playableTrack?.title) {
            const searchFallback = await musicAPI.search(`${playableTrack.title} ${playableTrack.artist || ''}`, 'tracks', 3);
            const found = (searchFallback?.results || []).find((t) => t.streamUrl);
            if (found) {
              playableTrack = { ...playableTrack, streamUrl: found.streamUrl, duration: found.duration || playableTrack.duration };
              dispatch({ type: 'SET_TRACK', payload: { track: playableTrack, index: cleanIndex } });
            }
          }
        } catch (resolutionError) {
          console.warn('Track stream resolution failed:', resolutionError?.message || resolutionError);
        }
      }

      if (!playableTrack?.streamUrl) {
        dispatch({ type: 'SET_ERROR', payload: 'This track is currently unavailable. Try another track.' });
        return;
      }

      let loadedSound = null;
      try {
        if (typeof createAudioPlayer === 'function') {
          const player = createAudioPlayer(
            { uri: playableTrack.streamUrl },
            { updateInterval: 500 }
          );

          player.volume = stateRef.current.volume;

          const subscription = player.addListener('playbackStatusUpdate', (status) => {
            if (!status) return;
            const posMs = Math.round((status.currentTime || 0) * 1000);
            const durMs = Math.round((status.duration || 0) * 1000);

            progressRef.current = { position: posMs, duration: durMs };
            setProgress({ position: posMs, duration: durMs });

            if (stateRef.current.isPlaying !== !!status.playing) {
              dispatch({ type: 'SET_PLAYING', payload: !!status.playing });
            }
            if (stateRef.current.isLoading !== !!status.isBuffering) {
              dispatch({ type: 'SET_LOADING', payload: !!status.isBuffering });
            }

            // Throttled persistence while playing
            if (Math.abs(posMs - lastSavedPosRef.current) > 3000) {
              lastSavedPosRef.current = posMs;
              persistState({
                ...stateRef.current,
                currentTrack: playableTrack,
                queue: cleanQueue,
                currentIndex: cleanIndex,
                position: posMs,
                duration: durMs,
              });
            }

            if (status.didJustFinish) handleTrackEndRef.current?.();
          });

          player.play();

          if (initialPosition > 0) {
            try {
              await player.seekTo(initialPosition / 1000);
              progressRef.current = { ...progressRef.current, position: initialPosition };
              setProgress(progressRef.current);
            } catch (seekError) {
              console.warn('Failed to restore playback position:', seekError?.message || seekError);
            }
          }

          // Enable lock screen controls with track metadata (required on Android for sustained background playback)
          if (Platform.OS !== 'web') {
            try {
              player.setActiveForLockScreen(true, {
                title: playableTrack.title || 'Unknown Track',
                artist: playableTrack.artist || 'Unknown Artist',
                albumTitle: playableTrack.album || undefined,
                artworkUrl: playableTrack.artworkUrl || undefined,
              });
            } catch {}
          }

          loadedSound = {
            unloadAsync: async () => {
              try { subscription?.remove?.(); } catch {}
              try { player.clearLockScreenControls?.(); } catch {}
              try { player.pause(); } catch {}
              try { player.remove(); } catch {}
            },
            pauseAsync: async () => {
              try { player.pause(); } catch {}
              dispatch({ type: 'SET_PLAYING', payload: false });
            },
            playAsync: async () => {
              try { player.play(); } catch {}
              dispatch({ type: 'SET_PLAYING', payload: true });
            },
            setPositionAsync: async (ms) => {
              try { await player.seekTo(ms / 1000); } catch {}
              progressRef.current = { ...progressRef.current, position: ms };
              setProgress((prev) => ({ ...prev, position: ms }));
            },
            setVolumeAsync: async (vol) => {
              try { player.volume = Math.max(0, Math.min(1, vol)); } catch {}
            },
          };
        } else {
          throw new Error('createAudioPlayer is not available');
        }
      } catch (audioErr) {
        console.warn('expo-audio createAudioPlayer error:', audioErr?.message || audioErr);
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.Audio) {
          const htmlAudio = new window.Audio();
          htmlAudio.preload = 'auto';
          htmlAudio.src = playableTrack.streamUrl;
          htmlAudio.volume = stateRef.current.volume;
          htmlAudio.ontimeupdate = () => {
            const pos = (htmlAudio.currentTime || 0) * 1000;
            const dur = (htmlAudio.duration || 0) * 1000;
            progressRef.current = { position: pos, duration: dur };
            setProgress({ position: pos, duration: dur });
            if (Math.abs(pos - lastSavedPosRef.current) > 3000) {
              lastSavedPosRef.current = pos;
              persistState({
                ...stateRef.current,
                currentTrack: playableTrack,
                queue: cleanQueue,
                currentIndex: cleanIndex,
                position: pos,
                duration: dur,
              });
            }
          };
          htmlAudio.onplaying = () => {
            dispatch({ type: 'SET_PLAYING', payload: true });
            dispatch({ type: 'SET_LOADING', payload: false });
          };
          htmlAudio.onwaiting = () => {
            dispatch({ type: 'SET_LOADING', payload: true });
          };
          htmlAudio.onended = () => handleTrackEndRef.current?.();
          htmlAudio.onerror = (e) => {
            console.warn('HTML5 Audio playback error:', e);
            dispatch({ type: 'SET_ERROR', payload: 'Unable to stream audio. Try another track.' });
          };

          await htmlAudio.play();

          if (initialPosition > 0) {
            try {
              htmlAudio.currentTime = initialPosition / 1000;
            } catch (seekError) {
              console.warn('Failed to restore playback position:', seekError?.message || seekError);
            }
          }

          loadedSound = {
            unloadAsync: async () => { htmlAudio.pause(); htmlAudio.src = ''; },
            pauseAsync: async () => { htmlAudio.pause(); dispatch({ type: 'SET_PLAYING', payload: false }); },
            playAsync: async () => { await htmlAudio.play(); dispatch({ type: 'SET_PLAYING', payload: true }); },
            setPositionAsync: async (ms) => { htmlAudio.currentTime = ms / 1000; },
            setVolumeAsync: async (vol) => { htmlAudio.volume = Math.max(0, Math.min(1, vol)); },
          };
        } else {
          throw audioErr;
        }
      }

      soundRef.current = loadedSound;
      dispatch({ type: 'SET_LOADING', payload: false });
      dispatch({ type: 'SET_PLAYING', payload: true });

      // Save playback state
      persistState({
        ...stateRef.current,
        currentTrack: playableTrack,
        queue: cleanQueue,
        currentIndex: cleanIndex,
        position: initialPosition,
        duration: playableTrack.duration || 0,
      });

      // Log to history (fire-and-forget)
      getToken()
        .then((token) => token ? historyAPI.add(track) : null)
        .catch((historyError) => {
          console.warn('Listening history save failed:', historyError?.message || historyError);
        });
    } catch (err) {
      console.error('loadAndPlay error:', err);
      dispatch({ type: 'SET_ERROR', payload: 'Failed to load track. Please try again.' });
    }
  }, [persistState]);

  const togglePlayPause = useCallback(async () => {
    if (!soundRef.current) {
      if (stateRef.current.currentTrack) {
        // Resuming restored track from previous session
        await loadAndPlay(
          stateRef.current.currentTrack,
          stateRef.current.queue,
          stateRef.current.currentIndex,
          progressRef.current.position
        );
      }
      return;
    }
    try {
      if (stateRef.current.isPlaying) {
        await soundRef.current.pauseAsync();
        dispatch({ type: 'SET_PLAYING', payload: false });
        persistState({
          ...stateRef.current,
          position: progressRef.current.position,
          duration: progressRef.current.duration,
          isPlaying: false,
        });
      } else {
        await soundRef.current.playAsync();
        dispatch({ type: 'SET_PLAYING', payload: true });
        persistState({
          ...stateRef.current,
          position: progressRef.current.position,
          duration: progressRef.current.duration,
          isPlaying: true,
        });
      }
    } catch (err) {
      console.warn('togglePlayPause error:', err);
    }
  }, [loadAndPlay, persistState]);

  const playCurrentSound = useCallback(async () => {
    if (soundRef.current) {
      try {
        await soundRef.current.playAsync();
        dispatch({ type: 'SET_PLAYING', payload: true });
        persistState({
          ...stateRef.current,
          position: progressRef.current.position,
          duration: progressRef.current.duration,
          isPlaying: true,
        });
      } catch (err) {
        console.warn('playCurrentSound error:', err);
      }
    } else if (stateRef.current.currentTrack) {
      await loadAndPlay(
        stateRef.current.currentTrack,
        stateRef.current.queue,
        stateRef.current.currentIndex,
        progressRef.current.position
      );
    }
  }, [loadAndPlay, persistState]);

  const seekTo = useCallback(async (positionMs) => {
    const safePosition = Number.isFinite(positionMs) ? Math.max(0, positionMs) : 0;
    progressRef.current = { ...progressRef.current, position: safePosition };
    setProgress((prev) => ({ ...prev, position: safePosition }));
    if (soundRef.current) {
      try {
        await soundRef.current.setPositionAsync(safePosition);
      } catch (err) {
        console.warn('seekTo error:', err);
      }
    }
    persistState({ ...stateRef.current, position: safePosition });
  }, [persistState]);

  const setVolume = useCallback(async (vol) => {
    dispatch({ type: 'SET_VOLUME', payload: vol });
    if (soundRef.current) {
      try {
        await soundRef.current.setVolumeAsync(vol);
      } catch (err) {
        console.warn('setVolume error:', err);
      }
    }
  }, []);

  const skipNext = useCallback(() => {
    const s = stateRef.current;
    if (!s.queue.length) return;
    let nextIndex;
    if (s.isShuffle) {
      nextIndex = getRandomQueueIndex(s.queue.length);
    } else {
      nextIndex = (s.currentIndex + 1) % s.queue.length;
    }
    loadAndPlay(s.queue[nextIndex], s.queue, nextIndex);
  }, [loadAndPlay]);

  const skipPrevious = useCallback(() => {
    const s = stateRef.current;
    if (progressRef.current.position > 3000) {
      seekTo(0);
      return;
    }
    if (!s.queue.length) return;
    const prevIndex = s.currentIndex === 0 ? s.queue.length - 1 : s.currentIndex - 1;
    loadAndPlay(s.queue[prevIndex], s.queue, prevIndex);
  }, [loadAndPlay, seekTo]);

  const handleTrackEnd = useCallback(() => {
    const s = stateRef.current;
    if (s.repeatMode === REPEAT_MODES.ONE) {
      seekTo(0);
      playCurrentSound();
    } else if (s.repeatMode === REPEAT_MODES.ALL || s.currentIndex < s.queue.length - 1) {
      skipNext();
    } else {
      dispatch({ type: 'SET_PLAYING', payload: false });
    }
  }, [playCurrentSound, seekTo, skipNext]);

  useEffect(() => {
    handleTrackEndRef.current = handleTrackEnd;
    return () => {
      handleTrackEndRef.current = null;
    };
  }, [handleTrackEnd]);

  const toggleShuffle = useCallback(() => dispatch({ type: 'TOGGLE_SHUFFLE' }), []);

  const cycleRepeat = useCallback(() => {
    const modes = [REPEAT_MODES.OFF, REPEAT_MODES.ALL, REPEAT_MODES.ONE];
    const current = modes.indexOf(stateRef.current.repeatMode);
    dispatch({ type: 'SET_REPEAT', payload: modes[(current + 1) % modes.length] });
  }, []);

  const showPlayer = useCallback(() => dispatch({ type: 'SHOW_PLAYER' }), []);
  const hidePlayer = useCallback(() => dispatch({ type: 'HIDE_PLAYER' }), []);

  const closePlayer = useCallback(async () => {
    if (soundRef.current) {
      try { await soundRef.current.pauseAsync?.(); } catch {}
      try { await soundRef.current.unloadAsync?.(); } catch {}
      soundRef.current = null;
    }
    // Persist the current track info so Bluetooth auto-resume still works after
    // the user explicitly closes the player UI (we only wipe the sound object,
    // not the saved track metadata).
    await persistState({
      ...stateRef.current,
      position: progressRef.current.position,
      duration: progressRef.current.duration,
    });
    dispatch({ type: 'SET_TRACK', payload: { track: null, index: 0 } });
    dispatch({ type: 'SET_PLAYING', payload: false });
    dispatch({ type: 'HIDE_PLAYER' });
  }, [persistState]);

  // ── Sleep Timer ────────────────────────────────────────────────────────────

  const setSleepTimer = useCallback((minutes) => {
    if (!SLEEP_TIMER_OPTIONS.includes(minutes)) {
      console.warn('Unsupported sleep timer duration:', minutes);
      return;
    }

    // Clear existing timer
    if (sleepTimerRef.current) {
      clearTimeout(sleepTimerRef.current);
      sleepTimerRef.current = null;
    }

    if (minutes === 0) {
      dispatch({ type: 'SET_SLEEP_TIMER', payload: { minutes: 0, endsAt: null } });
      return;
    }

    const endsAt = Date.now() + minutes * 60 * 1000;
    dispatch({ type: 'SET_SLEEP_TIMER', payload: { minutes, endsAt } });

    sleepTimerRef.current = setTimeout(async () => {
      if (soundRef.current) {
        await soundRef.current.pauseAsync();
      }
      dispatch({ type: 'SET_SLEEP_TIMER', payload: { minutes: 0, endsAt: null } });
    }, minutes * 60 * 1000);
  }, []);

  // ── EQ Preset ──────────────────────────────────────────────────────────────

  const setEqPreset = useCallback((preset) => {
    dispatch({ type: 'SET_EQ_PRESET', payload: preset });
    // Note: Audio EQ preset preference is stored here for UI controls
    // and can be used to show visual feedback in the UI
  }, []);

  // ── Play Entire Queue from Index ───────────────────────────────────────────

  const playFromQueue = useCallback((index) => {
    const s = stateRef.current;
    if (index >= 0 && index < s.queue.length) {
      loadAndPlay(s.queue[index], s.queue, index);
    }
  }, [loadAndPlay]);

  const removeFromQueue = useCallback((index) => {
    const s = stateRef.current;
    const newQueue = [...s.queue];
    newQueue.splice(index, 1);
    dispatch({ type: 'SET_QUEUE', payload: newQueue });
  }, []);

  const addToQueue = useCallback((track) => {
    if (!track) return;
    const s = stateRef.current;
    if (!s.currentTrack) {
      loadAndPlay(track, [track], 0);
      return;
    }
    const trackTokens = getTrackDedupeTokens(track);
    const exists = s.queue.some(
      (t) => String(t.id) === String(track.id) || getTrackDedupeTokens(t).some((tk) => trackTokens.includes(tk))
    );
    if (!exists) {
      dispatch({ type: 'SET_QUEUE', payload: [...s.queue, track] });
    }
  }, [loadAndPlay]);

  const addMultipleToQueue = useCallback((tracks) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return 0;
    const s = stateRef.current;
    const currentTokens = new Set();
    const currentIds = new Set();
    s.queue.forEach((t) => {
      if (t?.id) currentIds.add(String(t.id));
      getTrackDedupeTokens(t).forEach((tok) => currentTokens.add(tok));
    });

    const toAdd = [];
    for (const t of tracks) {
      if (!t || !t.id || currentIds.has(String(t.id))) continue;
      const tokens = getTrackDedupeTokens(t);
      const isDup = tokens.some((tok) => currentTokens.has(tok));
      if (isDup) continue;
      tokens.forEach((tok) => currentTokens.add(tok));
      currentIds.add(String(t.id));
      toAdd.push(t);
    }

    if (toAdd.length > 0) {
      dispatch({ type: 'SET_QUEUE', payload: [...s.queue, ...toAdd] });
    }
    return toAdd.length;
  }, []);

  const addNextInQueue = useCallback((track) => {
    if (!track?.id) return false;

    const s = stateRef.current;
    const tokens = getTrackDedupeTokens(track);
    const isDuplicate = s.queue.some((queuedTrack) =>
      String(queuedTrack.id) === String(track.id) ||
      getTrackDedupeTokens(queuedTrack).some((token) => tokens.includes(token))
    );
    if (isDuplicate) return false;

    const nextQueue = [...s.queue];
    const insertIndex = s.currentTrack
      ? Math.min(s.currentIndex + 1, nextQueue.length)
      : nextQueue.length;
    nextQueue.splice(insertIndex, 0, track);
    dispatch({ type: 'SET_QUEUE', payload: nextQueue });
    return true;
  }, []);

  const playerContextValue = useMemo(() => ({
    ...state,
    loadAndPlay,
    togglePlayPause,
    seekTo,
    setVolume,
    skipNext,
    skipPrevious,
    toggleShuffle,
    cycleRepeat,
    showPlayer,
    hidePlayer,
    closePlayer,
    setSleepTimer,
    setEqPreset,
    playFromQueue,
    removeFromQueue,
    addToQueue,
    addMultipleToQueue,
    addNextInQueue,
  }), [
    state,
    loadAndPlay,
    togglePlayPause,
    seekTo,
    setVolume,
    skipNext,
    skipPrevious,
    toggleShuffle,
    cycleRepeat,
    showPlayer,
    hidePlayer,
    closePlayer,
    setSleepTimer,
    setEqPreset,
    playFromQueue,
    removeFromQueue,
    addToQueue,
    addMultipleToQueue,
    addNextInQueue,
  ]);

  return (
    <PlayerContext.Provider value={playerContextValue}>
      <PlayerProgressContext.Provider value={progress}>
        {children}
      </PlayerProgressContext.Provider>
    </PlayerContext.Provider>
  );
}

function getRandomQueueIndex(length) {
  return Math.floor(Math.random() * length);
}

export const usePlayer = () => {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
};

export const usePlayerProgress = () => {
  const ctx = useContext(PlayerProgressContext);
  return ctx || { position: 0, duration: 0 };
};
