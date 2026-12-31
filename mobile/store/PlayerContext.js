import React, { createContext, useContext, useReducer, useRef, useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, AppState, NativeEventEmitter, NativeModules, PermissionsAndroid } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { getToken, historyAPI, musicAPI } from '../services/api';
import { REPEAT_MODES, SLEEP_TIMER_OPTIONS } from '../constants/config';
import { deduplicateTracks, getTrackDedupeTokens } from '../utils/helpers';
import { getVerifiedLocalUri } from '../utils/downloader';

function buildNativeQueuePayload(tracks = []) {
  return (Array.isArray(tracks) ? tracks : []).map((t) => ({
    uri: typeof t?.localUri === 'string' && t.localUri.startsWith('file://')
      ? t.localUri
      : (typeof t?.streamUrl === 'string' ? t.streamUrl : ''),
    title: String(t?.title || 'Unknown Track'),
    artist: String(t?.artist || 'Unknown Artist'),
    albumTitle: t?.album ? String(t.album) : null,
    artworkUrl: typeof t?.artworkUrl === 'string' && t.artworkUrl.startsWith('http') ? t.artworkUrl : null,
  }));
}

const PLAYBACK_STATE_KEY = '@vibestream_last_playback_state';
const PHONE_PERM_ASKED_KEY = '@vibestream_phone_state_perm_asked';

const { AudioFocusResumeModule } = NativeModules;

async function ensureOptionalPhoneStatePermission() {
  if (Platform.OS !== 'android') return;
  try {
    const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE);
    if (already) {
      AudioFocusResumeModule?.registerCallStateMonitor?.();
      return;
    }
    const asked = await AsyncStorage.getItem(PHONE_PERM_ASKED_KEY);
    if (asked === '1') return;
    await AsyncStorage.setItem(PHONE_PERM_ASKED_KEY, '1');
    const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE, {
      title: 'Pause Music During Calls',
      message: 'Allow VibeStream to detect incoming cellular calls even in Silent or Vibrate mode so music pauses automatically and resumes after the call.',
      buttonPositive: 'Allow',
      buttonNegative: 'Skip',
    });
    if (res === PermissionsAndroid.RESULTS.GRANTED) {
      AudioFocusResumeModule?.registerCallStateMonitor?.();
    }
  } catch {}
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
    case 'REMOVE_FROM_QUEUE': {
      const idx = action.payload;
      if (idx < 0 || idx >= state.queue.length) return state;
      const nextQueue = [...state.queue];
      nextQueue.splice(idx, 1);
      const nextIndex = idx < state.currentIndex ? state.currentIndex - 1 : state.currentIndex;
      return {
        ...state,
        queue: nextQueue,
        currentIndex: Math.max(0, Math.min(nextIndex, Math.max(0, nextQueue.length - 1))),
      };
    }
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
  const interruptedPlaybackRef = useRef(false);
  const skipNextRef = useRef(null);
  const skipPreviousRef = useRef(null);
  const playCurrentSoundRef = useRef(null);
  const pauseCurrentSoundRef = useRef(null);
  const togglePlayPauseRef = useRef(null);
  const handleAutoAdvanceRef = useRef(null);
  const handleNativeTrackChangedRef = useRef(null);
  const playGenerationRef = useRef(0);
  const endedHandledGenRef = useRef(-1);
  const nativePlayerRef = useRef(null);
  const nativePlayerSubRef = useRef(null);
  const nativeLockScreenActiveRef = useRef(false);
  const queuedNextRef = useRef(null);
  const upcomingShuffleIndexRef = useRef(null);
  const extendingQueueRef = useRef(false);
  const htmlPreloadAudioRef = useRef(null);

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

  // ── Clear Old Non-Media Notifications on Launch ────────────────────────────
  useEffect(() => {
    setupAudio();
    if (Platform.OS !== 'web') {
      try {
        const Notif = require('expo-notifications');
        Notif?.cancelAllScheduledNotificationsAsync?.().catch(() => {});
        Notif?.dismissAllNotificationsAsync?.().catch(() => {});
      } catch {}
    }

    return () => {
      if (nativePlayerSubRef.current) {
        try { nativePlayerSubRef.current.remove?.(); } catch {}
      }
      if (nativePlayerRef.current) {
        try { nativePlayerRef.current.clearLockScreenControls?.(); } catch {}
        try { nativePlayerRef.current.pause?.(); } catch {}
        try { nativePlayerRef.current.remove?.(); } catch {}
      } else if (soundRef.current) {
        try { soundRef.current.unloadAsync?.(); } catch {}
      }
      if (sleepTimerRef.current) {
        clearTimeout(sleepTimerRef.current);
      }
      AudioFocusResumeModule?.clearInterruption?.();
    };
  }, []);

  const resolvePlayableTrack = useCallback(async (inputTrack) => {
    if (!inputTrack) return null;
    const offlineUri = await getVerifiedLocalUri(inputTrack);
    if (offlineUri) {
      return {
        ...inputTrack,
        localUri: offlineUri,
        streamUrl: offlineUri,
      };
    }
    if (inputTrack.streamUrl) return inputTrack;
    let resolved = { ...inputTrack };
    try {
      if (resolved.id) {
        const res = await musicAPI.getTrack(resolved.id);
        if (res?.track?.streamUrl) {
          resolved = { ...resolved, ...res.track };
        }
      }
      if (!resolved.streamUrl && resolved.title) {
        const searchFallback = await musicAPI.search(`${resolved.title} ${resolved.artist || ''}`.trim(), 'tracks', 3);
        const found = (searchFallback?.results || []).find((t) => t.streamUrl);
        if (found) {
          resolved = { ...resolved, streamUrl: found.streamUrl, duration: found.duration || resolved.duration };
        }
      }
    } catch (resolutionError) {
      console.warn('Track stream resolution failed:', resolutionError?.message || resolutionError);
    }
    return resolved;
  }, []);

  const ensureRadioQueueExtension = useCallback(async (baseTrack, queue, currentIndex, gen) => {
    if (extendingQueueRef.current || !baseTrack) return;
    if (queue && queue.length > 2 && currentIndex < queue.length - 2) return;
    extendingQueueRef.current = true;
    try {
      const lang = baseTrack.language || 'all';
      const q = `${baseTrack.artist || baseTrack.title || 'trending'} ${lang === 'all' ? '' : lang}`.trim();
      let candidates = [];
      try {
        const res = await musicAPI.search(q, 'tracks', 18, 1, lang);
        candidates = res?.results || [];
      } catch {}
      if (candidates.length < 3) {
        try {
          const trendRes = await musicAPI.getTrending(20, lang);
          candidates = [...candidates, ...(trendRes?.tracks || [])];
        } catch {}
      }
      if (playGenerationRef.current !== gen || !candidates.length) return;

      const s = stateRef.current;
      const existingIds = new Set();
      const existingTokens = new Set();
      (s.queue || []).forEach((t) => {
        if (t?.id) existingIds.add(String(t.id));
        getTrackDedupeTokens(t).forEach((tk) => existingTokens.add(tk));
      });

      const toAppend = [];
      for (const item of candidates) {
        if (!item?.id || existingIds.has(String(item.id))) continue;
        const tokens = getTrackDedupeTokens(item);
        if (tokens.some((tk) => existingTokens.has(tk))) continue;
        existingIds.add(String(item.id));
        tokens.forEach((tk) => existingTokens.add(tk));
        toAppend.push(item);
        if (toAppend.length >= 12) break;
      }

      if (toAppend.length > 0 && playGenerationRef.current === gen) {
        const nextQueue = [...s.queue, ...toAppend];
        dispatch({ type: 'SET_QUEUE', payload: nextQueue });
        if (Platform.OS === 'android' && nativePlayerRef.current?.setNativeQueue) {
          try {
            nativePlayerRef.current.setNativeQueue(
              buildNativeQueuePayload(nextQueue),
              stateRef.current.currentIndex || 0
            );
          } catch {}
        }
      }
    } finally {
      extendingQueueRef.current = false;
    }
  }, []);

  const getNextQueueIndex = useCallback((s) => {
    if (!s?.queue?.length) return -1;
    if (s.repeatMode === REPEAT_MODES.ONE) return s.currentIndex;
    if (s.queue.length === 1) return 0;
    if (s.isShuffle) {
      const candidate = upcomingShuffleIndexRef.current;
      if (
        Number.isInteger(candidate) &&
        candidate >= 0 &&
        candidate < s.queue.length &&
        candidate !== s.currentIndex
      ) {
        return candidate;
      }
      let randomIdx = getRandomQueueIndex(s.queue.length);
      if (randomIdx === s.currentIndex) {
        randomIdx = (s.currentIndex + 1) % s.queue.length;
      }
      upcomingShuffleIndexRef.current = randomIdx;
      return randomIdx;
    }
    return (s.currentIndex + 1) % s.queue.length;
  }, []);

  const prepareNextTrack = useCallback(async (gen) => {
    const s = stateRef.current;
    if (playGenerationRef.current !== gen || !s.currentTrack) return;

    if (s.repeatMode === REPEAT_MODES.ONE) {
      queuedNextRef.current = null;
      if (nativePlayerRef.current) {
        try { nativePlayerRef.current.loop = true; } catch {}
        try { nativePlayerRef.current.clearQueuedNext?.(); } catch {}
      }
      return;
    }

    if (nativePlayerRef.current) {
      try { nativePlayerRef.current.loop = false; } catch {}
    }

    if (s.queue.length <= 2 || s.currentIndex >= s.queue.length - 2) {
      await ensureRadioQueueExtension(s.currentTrack, s.queue, s.currentIndex, gen);
    }

    if (playGenerationRef.current !== gen) return;
    const latest = stateRef.current;
    if (!latest.queue?.length) return;
    if (latest.queue.length === 1 && latest.repeatMode !== REPEAT_MODES.ALL) return;

    const nextIdx = getNextQueueIndex(latest);
    if (nextIdx < 0 || nextIdx >= latest.queue.length) return;

    const rawNext = latest.queue[nextIdx];
    const resolvedNext = await resolvePlayableTrack(rawNext);
    if (playGenerationRef.current !== gen || !resolvedNext?.streamUrl) return;

    if (!rawNext?.streamUrl && resolvedNext.streamUrl) {
      const updatedQueue = [...stateRef.current.queue];
      if (updatedQueue[nextIdx] && String(updatedQueue[nextIdx].id) === String(resolvedNext.id)) {
        updatedQueue[nextIdx] = resolvedNext;
        dispatch({ type: 'SET_QUEUE', payload: updatedQueue });
      }
    }

    queuedNextRef.current = { index: nextIdx, track: resolvedNext, generation: gen };

    if (Platform.OS !== 'web' && nativePlayerRef.current) {
      if (Platform.OS === 'android' && nativePlayerRef.current.setNativeQueue) {
        try {
          nativePlayerRef.current.setNativeQueue(
            buildNativeQueuePayload(stateRef.current.queue || []),
            stateRef.current.currentIndex || 0
          );
        } catch {}
      }
      try {
        nativePlayerRef.current.queueNext?.({ uri: resolvedNext.streamUrl });
      } catch {}
    } else if (Platform.OS === 'web' && typeof window !== 'undefined' && window.Audio) {
      try {
        if (!htmlPreloadAudioRef.current || htmlPreloadAudioRef.current.src !== resolvedNext.streamUrl) {
          const preAudio = new window.Audio();
          preAudio.preload = 'auto';
          preAudio.src = resolvedNext.streamUrl;
          htmlPreloadAudioRef.current = preAudio;
        }
      } catch {}
    }
  }, [ensureRadioQueueExtension, getNextQueueIndex, resolvePlayableTrack]);

  // ── Core Player Methods ────────────────────────────────────────────────────

  const loadAndPlay = useCallback(async (track, queue = [], index = 0, initialSeekMs = 0) => {
    if (!track) return;
    const currentGen = ++playGenerationRef.current;
    queuedNextRef.current = null;
    upcomingShuffleIndexRef.current = null;
    endedHandledGenRef.current = -1;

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

      // Unload previous HTML web audio if active
      if (Platform.OS === 'web' && soundRef.current && !nativePlayerRef.current) {
        const prevWebSound = soundRef.current;
        soundRef.current = null;
        try { await prevWebSound.pauseAsync?.(); } catch {}
        try { await prevWebSound.unloadAsync?.(); } catch {}
      }

      // Prefer verified offline local file when available so downloaded songs work offline everywhere
      const verifiedOfflineUri = await getVerifiedLocalUri(playableTrack);
      if (playGenerationRef.current !== currentGen) return;
      if (verifiedOfflineUri) {
        playableTrack = {
          ...playableTrack,
          localUri: verifiedOfflineUri,
          streamUrl: verifiedOfflineUri,
        };
        dispatch({ type: 'SET_TRACK', payload: { track: playableTrack, index: cleanIndex } });
      } else if (!playableTrack?.streamUrl) {
        // If streamUrl is missing (e.g. raw YouTube or unresolved track), resolve on the fly
        dispatch({ type: 'SET_LOADING', payload: true });
        playableTrack = await resolvePlayableTrack(playableTrack);
        if (playGenerationRef.current !== currentGen) return;
        if (playableTrack?.streamUrl) {
          dispatch({ type: 'SET_TRACK', payload: { track: playableTrack, index: cleanIndex } });
        }
      }

      if (!playableTrack?.streamUrl) {
        dispatch({ type: 'SET_ERROR', payload: 'This track is currently unavailable. Try another track.' });
        return;
      }

      let loadedSound = null;
      try {
        if (typeof createAudioPlayer === 'function') {
          let player = nativePlayerRef.current;
          const lockMeta = {
            title: playableTrack.title || 'Unknown Track',
            artist: playableTrack.artist || 'Unknown Artist',
            albumTitle: playableTrack.album || undefined,
            artworkUrl: playableTrack.artworkUrl || undefined,
          };

          if (player && typeof player.replace === 'function') {
            try { player.clearQueuedNext?.(); } catch {}
            player.replace({ uri: playableTrack.streamUrl });
            player.volume = stateRef.current.volume;
            player.loop = stateRef.current.repeatMode === REPEAT_MODES.ONE;
            await player.play();

            if (initialPosition > 0) {
              try {
                await player.seekTo(initialPosition / 1000);
                progressRef.current = { ...progressRef.current, position: initialPosition };
                setProgress(progressRef.current);
              } catch (seekError) {
                console.warn('Failed to restore playback position:', seekError?.message || seekError);
              }
            }

            if (Platform.OS !== 'web') {
              try {
                if (!nativeLockScreenActiveRef.current) {
                  player.setActiveForLockScreen(true, lockMeta);
                  nativeLockScreenActiveRef.current = true;
                } else {
                  player.updateLockScreenMetadata?.(lockMeta);
                }
                if (Platform.OS === 'android' && player.setNativeQueue) {
                  player.setNativeQueue(
                    buildNativeQueuePayload(cleanQueue),
                    cleanIndex
                  );
                }
              } catch {}
            }
          } else {
            player = createAudioPlayer(
              { uri: playableTrack.streamUrl },
              { updateInterval: 350 }
            );
            nativePlayerRef.current = player;
            player.volume = stateRef.current.volume;
            player.loop = stateRef.current.repeatMode === REPEAT_MODES.ONE;

            nativePlayerSubRef.current?.remove?.();
            nativePlayerSubRef.current = player.addListener('playbackStatusUpdate', (status) => {
              if (!status) return;

              if (status.didAdvanceToNext) {
                handleAutoAdvanceRef.current?.();
                return;
              }

              const activeGen = playGenerationRef.current;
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
              if (Math.abs(posMs - lastSavedPosRef.current) > 3000 && stateRef.current.currentTrack) {
                lastSavedPosRef.current = posMs;
                persistState({
                  ...stateRef.current,
                  position: posMs,
                  duration: durMs,
                });
              }

              if (
                (status.didJustFinish || status.playbackState === 'ended') &&
                endedHandledGenRef.current !== activeGen
              ) {
                endedHandledGenRef.current = activeGen;
                handleTrackEndRef.current?.();
              }
            });

            await player.play();

            if (initialPosition > 0) {
              try {
                await player.seekTo(initialPosition / 1000);
                progressRef.current = { ...progressRef.current, position: initialPosition };
                setProgress(progressRef.current);
              } catch (seekError) {
                console.warn('Failed to restore playback position:', seekError?.message || seekError);
              }
            }

            if (Platform.OS !== 'web') {
              try {
                player.setActiveForLockScreen(true, lockMeta);
                nativeLockScreenActiveRef.current = true;
                if (Platform.OS === 'android' && player.setNativeQueue) {
                  player.setNativeQueue(
                    buildNativeQueuePayload(cleanQueue),
                    cleanIndex
                  );
                }
              } catch {}
            }
          }

          loadedSound = {
            unloadAsync: async () => {
              try { player.clearQueuedNext?.(); } catch {}
              try { player.pause(); } catch {}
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
          let htmlAudio = htmlPreloadAudioRef.current;
          if (!htmlAudio || htmlAudio.src !== playableTrack.streamUrl) {
            htmlAudio = new window.Audio();
            htmlAudio.preload = 'auto';
            htmlAudio.src = playableTrack.streamUrl;
          } else {
            htmlPreloadAudioRef.current = null;
          }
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

      if (playGenerationRef.current !== currentGen) return;

      soundRef.current = loadedSound;
      dispatch({ type: 'SET_LOADING', payload: false });
      dispatch({ type: 'SET_PLAYING', payload: true });
      interruptedPlaybackRef.current = false;
      AudioFocusResumeModule?.setPlaybackIntent?.(true);
      ensureOptionalPhoneStatePermission();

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

      // Pre-resolve & pre-buffer the upcoming song into ExoPlayer immediately for 0ms gapless autoplay
      prepareNextTrack(currentGen);
    } catch (err) {
      console.error('loadAndPlay error:', err);
      dispatch({ type: 'SET_ERROR', payload: 'Failed to load track. Please try again.' });
    }
  }, [persistState, prepareNextTrack, resolvePlayableTrack]);

  // Restore previous playback state when app starts, then auto-play the last song
  useEffect(() => {
    const restorePlaybackState = async () => {
      try {
        const raw = await AsyncStorage.getItem(PLAYBACK_STATE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved && saved.track) {
            dispatch({ type: 'RESTORE_STATE', payload: saved });
            progressRef.current = {
              position: Number.isFinite(saved.position) ? Math.max(0, saved.position) : 0,
              duration: Number.isFinite(saved.duration) ? Math.max(0, saved.duration) : 0,
            };
            setProgress(progressRef.current);
            if (Platform.OS === 'web') return;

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

  // Resume playback when a Bluetooth audio device connects.
  useEffect(() => {
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;

    let btSubscription = null;

    const handleBluetoothConnected = async () => {
      if (btPlayedRef.current) return;
      btPlayedRef.current = true;
      setTimeout(() => { btPlayedRef.current = false; }, 5000);

      try {
        const s = stateRef.current;
        if (s.currentTrack && soundRef.current) {
          if (!s.isPlaying) {
            await soundRef.current.playAsync();
            dispatch({ type: 'SET_PLAYING', payload: true });
            persistState({
              ...s,
              position: progressRef.current.position,
              duration: progressRef.current.duration,
              isPlaying: true,
            });
          }
        } else {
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

    if (Platform.OS === 'android') {
      try {
        const { RNBluetoothStateModule } = NativeModules;
        if (RNBluetoothStateModule) {
          const emitter = new NativeEventEmitter(RNBluetoothStateModule);
          btSubscription = emitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        } else {
          const { DeviceEventEmitter } = require('react-native');
          btSubscription = DeviceEventEmitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        }
      } catch {
        // Native Bluetooth events are unavailable in some environments.
      }
    }

    if (Platform.OS === 'ios') {
      try {
        const { AudioSessionModule } = NativeModules;
        if (AudioSessionModule) {
          const emitter = new NativeEventEmitter(AudioSessionModule);
          btSubscription = emitter.addListener('bluetoothAudioConnected', handleBluetoothConnected);
        }
      } catch {
        // Native Bluetooth events are unavailable in some environments.
      }
    }

    return () => {
      btSubscription?.remove?.();
    };
  }, [loadAndPlay, persistState]);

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
        interruptedPlaybackRef.current = false;
        AudioFocusResumeModule?.clearInterruption?.();
        await soundRef.current.pauseAsync();
        dispatch({ type: 'SET_PLAYING', payload: false });
        persistState({
          ...stateRef.current,
          position: progressRef.current.position,
          duration: progressRef.current.duration,
          isPlaying: false,
        });
      } else {
        interruptedPlaybackRef.current = false;
        await soundRef.current.playAsync();
        AudioFocusResumeModule?.setPlaybackIntent?.(true);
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
        AudioFocusResumeModule?.setPlaybackIntent?.(true);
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

  const pauseCurrentSound = useCallback(async () => {
    interruptedPlaybackRef.current = false;
    AudioFocusResumeModule?.clearInterruption?.();
    if (soundRef.current) {
      try {
        await soundRef.current.pauseAsync();
      } catch {}
    }
    dispatch({ type: 'SET_PLAYING', payload: false });
    persistState({
      ...stateRef.current,
      position: progressRef.current.position,
      duration: progressRef.current.duration,
      isPlaying: false,
    });
  }, [persistState]);

  const skipNext = useCallback(() => {
    const s = stateRef.current;
    if (!s.queue.length) return;
    const nextIndex = getNextQueueIndex(s);
    upcomingShuffleIndexRef.current = null;
    if (nextIndex >= 0 && nextIndex < s.queue.length) {
      const preQueued = queuedNextRef.current;
      if (
        Platform.OS !== 'web' &&
        nativePlayerRef.current &&
        preQueued &&
        preQueued.index === nextIndex &&
        typeof nativePlayerRef.current.skipToNextQueued === 'function'
      ) {
        try {
          if (nativePlayerRef.current.skipToNextQueued()) {
            handleAutoAdvanceRef.current?.();
            return;
          }
        } catch {}
      }
      loadAndPlay(s.queue[nextIndex], s.queue, nextIndex);
    }
  }, [getNextQueueIndex, loadAndPlay]);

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

  const handleTrackEnd = useCallback(async () => {
    const s = stateRef.current;
    if (s.repeatMode === REPEAT_MODES.ONE) {
      endedHandledGenRef.current = -1;
      await seekTo(0);
      await playCurrentSound();
      return;
    }
    if (!s.queue.length) {
      dispatch({ type: 'SET_PLAYING', payload: false });
      return;
    }
    if (s.queue.length <= 1) {
      await ensureRadioQueueExtension(s.currentTrack, s.queue, s.currentIndex, playGenerationRef.current);
    }
    const latest = stateRef.current;
    if (latest.queue.length > 1 || latest.repeatMode === REPEAT_MODES.ALL) {
      const nextIdx = getNextQueueIndex(latest);
      upcomingShuffleIndexRef.current = null;
      if (nextIdx >= 0 && nextIdx < latest.queue.length) {
        loadAndPlay(latest.queue[nextIdx], latest.queue, nextIdx);
        return;
      }
    }
    dispatch({ type: 'SET_PLAYING', payload: false });
  }, [ensureRadioQueueExtension, getNextQueueIndex, loadAndPlay, playCurrentSound, seekTo]);

  const handleAutoAdvanceToNext = useCallback(() => {
    const nextInfo = queuedNextRef.current;
    if (!nextInfo?.track) {
      handleTrackEndRef.current?.();
      return;
    }
    queuedNextRef.current = null;
    upcomingShuffleIndexRef.current = null;
    const newGen = ++playGenerationRef.current;
    lastSavedPosRef.current = 0;
    endedHandledGenRef.current = -1;

    progressRef.current = { position: 0, duration: nextInfo.track.duration || 0 };
    setProgress(progressRef.current);

    dispatch({ type: 'SET_TRACK', payload: { track: nextInfo.track, index: nextInfo.index } });
    // Update the ref now: prepareNextTrack below reads it before React re-renders
    stateRef.current = { ...stateRef.current, currentTrack: nextInfo.track, currentIndex: nextInfo.index };
    dispatch({ type: 'SET_LOADING', payload: false });
    dispatch({ type: 'SET_PLAYING', payload: true });
    interruptedPlaybackRef.current = false;
    AudioFocusResumeModule?.setPlaybackIntent?.(true);

    if (Platform.OS !== 'web' && nativePlayerRef.current) {
      try {
        nativePlayerRef.current.updateLockScreenMetadata?.({
          title: nextInfo.track.title || 'Unknown Track',
          artist: nextInfo.track.artist || 'Unknown Artist',
          albumTitle: nextInfo.track.album || undefined,
          artworkUrl: nextInfo.track.artworkUrl || undefined,
        });
      } catch {}
    }

    persistState({
      ...stateRef.current,
      currentTrack: nextInfo.track,
      currentIndex: nextInfo.index,
      position: 0,
      duration: nextInfo.track.duration || 0,
      isPlaying: true,
    });

    getToken()
      .then((token) => token ? historyAPI.add(nextInfo.track) : null)
      .catch(() => {});

    prepareNextTrack(newGen);
  }, [persistState, prepareNextTrack]);

  const handleNativeTrackChanged = useCallback((newIndex) => {
    const s = stateRef.current;
    const idx = Number.isInteger(newIndex) ? newIndex : -1;
    const targetTrack = idx >= 0 && idx < (s.queue?.length || 0) ? s.queue[idx] : null;
    if (!targetTrack) return;

    queuedNextRef.current = null;
    upcomingShuffleIndexRef.current = null;
    const newGen = ++playGenerationRef.current;
    lastSavedPosRef.current = 0;
    endedHandledGenRef.current = -1;

    progressRef.current = { position: 0, duration: targetTrack.duration || 0 };
    setProgress(progressRef.current);

    dispatch({ type: 'SET_TRACK', payload: { track: targetTrack, index: idx } });
    stateRef.current = { ...stateRef.current, currentTrack: targetTrack, currentIndex: idx };
    dispatch({ type: 'SET_LOADING', payload: false });
    dispatch({ type: 'SET_PLAYING', payload: true });
    interruptedPlaybackRef.current = false;
    AudioFocusResumeModule?.setPlaybackIntent?.(true);

    persistState({
      ...stateRef.current,
      currentTrack: targetTrack,
      currentIndex: idx,
      position: 0,
      duration: targetTrack.duration || 0,
      isPlaying: true,
    });

    getToken()
      .then((token) => token ? historyAPI.add(targetTrack) : null)
      .catch(() => {});

    prepareNextTrack(newGen);
  }, [persistState, prepareNextTrack]);

  useEffect(() => {
    handleTrackEndRef.current = handleTrackEnd;
    handleAutoAdvanceRef.current = handleAutoAdvanceToNext;
    handleNativeTrackChangedRef.current = handleNativeTrackChanged;
    skipNextRef.current = skipNext;
    skipPreviousRef.current = skipPrevious;
    playCurrentSoundRef.current = playCurrentSound;
    pauseCurrentSoundRef.current = pauseCurrentSound;
    togglePlayPauseRef.current = togglePlayPause;
    return () => {
      handleTrackEndRef.current = null;
      handleAutoAdvanceRef.current = null;
      handleNativeTrackChangedRef.current = null;
    };
  }, [handleTrackEnd, handleAutoAdvanceToNext, handleNativeTrackChanged, skipNext, skipPrevious, playCurrentSound, pauseCurrentSound, togglePlayPause]);

  // Auto-pause on incoming phone call or external audio and auto-resume once finished + Play Bar Next/Prev
  useEffect(() => {
    if (Platform.OS !== 'android' || !AudioFocusResumeModule) return undefined;

    const emitter = new NativeEventEmitter(AudioFocusResumeModule);

    const onInterrupted = emitter.addListener('audioInterrupted', async () => {
      try {
        if (stateRef.current.isPlaying || soundRef.current) {
          interruptedPlaybackRef.current = true;
          // Native code has already paused. A JS pause() here would cancel the auto-resume.
          dispatch({ type: 'SET_PLAYING', payload: false });
        }
      } catch {}
    });

    const onInterruptionEnded = emitter.addListener('audioInterruptionEnded', async () => {
      try {
        if (!interruptedPlaybackRef.current && stateRef.current.isPlaying) return;
        interruptedPlaybackRef.current = false;
        if (stateRef.current.currentTrack) {
          await playCurrentSoundRef.current?.();
        }
      } catch {}
    });

    const onRemoteControl = emitter.addListener('remoteMediaControl', (payload) => {
      const cmd = payload?.command;
      if (cmd === 'next_advanced') {
        handleAutoAdvanceRef.current?.();
      } else if (cmd === 'native_track_changed') {
        handleNativeTrackChangedRef.current?.(payload?.index);
      } else if (cmd === 'sync_playing') {
        interruptedPlaybackRef.current = false;
        dispatch({ type: 'SET_LOADING', payload: false });
        dispatch({ type: 'SET_PLAYING', payload: true });
      } else if (cmd === 'sync_paused') {
        if (!interruptedPlaybackRef.current) {
          dispatch({ type: 'SET_PLAYING', payload: false });
        }
      } else if (cmd === 'next') {
        skipNextRef.current?.();
      } else if (cmd === 'previous') {
        skipPreviousRef.current?.();
      } else if (cmd === 'play') {
        playCurrentSoundRef.current?.();
      } else if (cmd === 'pause') {
        pauseCurrentSoundRef.current?.();
      } else if (cmd === 'toggle') {
        togglePlayPauseRef.current?.();
      }
    });

    return () => {
      onInterrupted?.remove?.();
      onInterruptionEnded?.remove?.();
      onRemoteControl?.remove?.();
    };
  }, []);

  const toggleShuffle = useCallback(() => {
    dispatch({ type: 'TOGGLE_SHUFFLE' });
    upcomingShuffleIndexRef.current = null;
    setTimeout(() => prepareNextTrack(playGenerationRef.current), 50);
  }, [prepareNextTrack]);

  const cycleRepeat = useCallback(() => {
    const modes = [REPEAT_MODES.OFF, REPEAT_MODES.ALL, REPEAT_MODES.ONE];
    const current = modes.indexOf(stateRef.current.repeatMode);
    dispatch({ type: 'SET_REPEAT', payload: modes[(current + 1) % modes.length] });
    setTimeout(() => prepareNextTrack(playGenerationRef.current), 50);
  }, [prepareNextTrack]);

  const showPlayer = useCallback(() => dispatch({ type: 'SHOW_PLAYER' }), []);
  const hidePlayer = useCallback(() => dispatch({ type: 'HIDE_PLAYER' }), []);

  const closePlayer = useCallback(async () => {
    playGenerationRef.current += 1;
    queuedNextRef.current = null;
    upcomingShuffleIndexRef.current = null;
    interruptedPlaybackRef.current = false;
    AudioFocusResumeModule?.clearInterruption?.();
    if (nativePlayerRef.current) {
      try { nativePlayerRef.current.clearQueuedNext?.(); } catch {}
      try { nativePlayerRef.current.pause(); } catch {}
      try { nativePlayerRef.current.clearLockScreenControls?.(); } catch {}
      nativeLockScreenActiveRef.current = false;
      soundRef.current = null;
    } else if (soundRef.current) {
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

  const syncQueueChanges = useCallback((nextQueue, nextIndex, { resetPrebufferedNext = false } = {}) => {
    if (resetPrebufferedNext) {
      queuedNextRef.current = null;
      upcomingShuffleIndexRef.current = null;
      try { nativePlayerRef.current?.clearQueuedNext?.(); } catch {}
    }
    if (Platform.OS === 'android' && nativePlayerRef.current?.setNativeQueue) {
      try {
        nativePlayerRef.current.setNativeQueue(buildNativeQueuePayload(nextQueue), nextIndex);
      } catch {}
    }
    setTimeout(() => prepareNextTrack(playGenerationRef.current), 50);
  }, [prepareNextTrack]);

  const removeFromQueue = useCallback((index) => {
    const s = stateRef.current;
    if (index < 0 || index >= s.queue.length) return;
    const nextQueue = [...s.queue];
    nextQueue.splice(index, 1);
    const shifted = index < s.currentIndex ? s.currentIndex - 1 : s.currentIndex;
    const nextIndex = Math.max(0, Math.min(shifted, Math.max(0, nextQueue.length - 1)));
    dispatch({ type: 'REMOVE_FROM_QUEUE', payload: index });
    syncQueueChanges(nextQueue, nextIndex, { resetPrebufferedNext: true });
  }, [syncQueueChanges]);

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
      const nextQueue = [...s.queue, track];
      dispatch({ type: 'SET_QUEUE', payload: nextQueue });
      syncQueueChanges(nextQueue, s.currentIndex);
    }
  }, [loadAndPlay, syncQueueChanges]);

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
      const nextQueue = [...s.queue, ...toAdd];
      dispatch({ type: 'SET_QUEUE', payload: nextQueue });
      syncQueueChanges(nextQueue, s.currentIndex);
    }
    return toAdd.length;
  }, [syncQueueChanges]);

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
    syncQueueChanges(nextQueue, s.currentIndex, { resetPrebufferedNext: true });
    return true;
  }, [syncQueueChanges]);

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
