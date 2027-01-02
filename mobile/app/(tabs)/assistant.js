import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  KeyboardAvoidingView,
  NativeModules,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect, useRouter } from 'expo-router';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Colors, Radius, Spacing, Typography } from '../../constants/theme';
import { REPEAT_MODES, SLEEP_TIMER_OPTIONS } from '../../constants/config';
import { assistantAPI, compactPlaylistTracks, favoritesAPI, historyAPI, musicAPI, playlistAPI } from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { usePlayer, usePlayerProgress } from '../../store/PlayerContext';
import {
  DEFAULT_PLAYLIST_SIZE,
  extractAssistantWakeCommand,
  isSimpleCommand,
  parseAssistantCommand,
} from '../../utils/assistantIntents';
import { downloadMultipleSongs, downloadSong, getDownloadedTracks } from '../../utils/downloader';

const QUICK_PROMPTS = [
  'Play new Tamil songs',
  'Create a Tamil love songs playlist and play it',
  'Download all songs',
  'Skip forward 30 seconds',
];

const HELP_TEXT = 'Tap the mic and talk in English or Tamil, or type. Try “play Anirudh songs”, “create a playlist called Road Trip with tamil kuthu songs and play it”, “download all songs”, “play my favorites”, “add this song to Gym playlist”, “skip forward 30 seconds”, “shuffle on and volume 60”, “sleep timer 30”, or “open downloads”.';
const MAX_DOWNLOAD_BATCH = 200;
const VOICE_LANGUAGE_KEY = '@vibestream_voice_language';

function speechHints(track) {
  return ['Hey bro', 'playlist', 'download', 'shuffle', 'next song', 'previous song', 'Tamil songs', 'Anirudh', 'Ilaiyaraaja', 'A R Rahman', track?.title, track?.artist].filter(Boolean);
}
const LISTENING_RESTART_DELAY_MS = 900;
const WAKE_COMMAND_TIMEOUT_MS = 8000;
const NativeVoiceAssistantService = NativeModules.RNVoiceAssistantService;

function stopAndroidVoiceService(startedRef) {
  if (Platform.OS !== 'android' || !startedRef.current) return;
  startedRef.current = false;
  if (!NativeVoiceAssistantService) {
    console.warn('Android voice assistant foreground service is unavailable.');
    return;
  }
  NativeVoiceAssistantService.stopListeningService().catch((error) => {
    console.warn('Could not stop the Android voice assistant service:', error?.message || error);
  });
}

function createMessage(role, text, tracks = []) {
  return {
    id: `${Date.now()}-${Math.random()}`,
    role,
    text,
    tracks,
  };
}

function getTrackList(response) {
  const tracks = response?.tracks || response?.results || [];
  return Array.isArray(tracks) ? tracks.filter((track) => track?.id) : [];
}

export default function AssistantScreen() {
  const router = useRouter();
  const listRef = useRef(null);
  const requestInProgressRef = useRef(false);
  const isListeningRef = useRef(false);
  const isFocusedRef = useRef(false);
  const handsFreeEnabledRef = useRef(false);
  const recognitionRequestedRef = useRef(false);
  const recognitionStartingRef = useRef(false);
  const wakeCommandExpiresAtRef = useRef(0);
  const restartTimerRef = useRef(null);
  const resumeAfterBackgroundRef = useRef(false);
  const pushToTalkRef = useRef('idle');
  const aiUnavailableRef = useRef(false);
  const downloadingRef = useRef(false);
  const startContinuousRecognitionRef = useRef(null);
  const androidServiceStartedRef = useRef(false);
  const { isAuthenticated } = useAuth();
  const {
    currentTrack,
    queue,
    isPlaying,
    isShuffle,
    repeatMode,
    volume,
    loadAndPlay,
    togglePlayPause,
    skipNext,
    skipPrevious,
    toggleShuffle,
    cycleRepeat,
    seekTo,
    setVolume,
    setSleepTimer,
    addMultipleToQueue,
  } = usePlayer();
  const progress = usePlayerProgress();
  const [isTalking, setIsTalking] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState('en-IN');

  useEffect(() => {
    AsyncStorage.getItem(VOICE_LANGUAGE_KEY)
      .then((saved) => { if (saved === 'ta-IN') setVoiceLanguage(saved); })
      .catch(() => {});
  }, []);

  const [messages, setMessages] = useState([
    createMessage('assistant', 'Hey bro! I start listening automatically when you open Assistant. On Android, I can keep listening with the screen locked; say “Hey bro” followed by a supported music command.'),
  ]);
  const [input, setInput] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [handsFreeEnabled, setHandsFreeEnabled] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState('');

  const stopHandsFree = useCallback((notice = 'Hands-free listening is off.') => {
    handsFreeEnabledRef.current = false;
    setHandsFreeEnabled(false);
    wakeCommandExpiresAtRef.current = 0;
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    pushToTalkRef.current = 'idle';
    setIsTalking(false);
    const shouldStop = recognitionRequestedRef.current || isListeningRef.current;
    recognitionRequestedRef.current = false;
    isListeningRef.current = false;
    setIsListening(false);
    if (shouldStop) {
      try {
        ExpoSpeechRecognitionModule.stop();
      } catch (error) {
        console.warn('Could not stop voice recognition:', error?.message || error);
      }
    }
    stopAndroidVoiceService(androidServiceStartedRef);
    setVoiceNotice(notice);
  }, []);

  useSpeechRecognitionEvent('start', () => {
    recognitionRequestedRef.current = true;
    isListeningRef.current = true;
    setIsListening(true);
    if (pushToTalkRef.current === 'starting') pushToTalkRef.current = 'active';
    setVoiceNotice(pushToTalkRef.current === 'active' ? 'Listening… speak now.' : 'Listening for “Hey bro”…');
  });

  useSpeechRecognitionEvent('end', () => {
    recognitionRequestedRef.current = false;
    isListeningRef.current = false;
    setIsListening(false);
    // "starting" means this is the aborted hands-free session ending.
    if (pushToTalkRef.current === 'starting') return;
    if (pushToTalkRef.current === 'active') {
      finishPushToTalk();
      return;
    }
    if (handsFreeEnabledRef.current && isFocusedRef.current) {
      setVoiceNotice('Reconnecting hands-free listening…');
      scheduleListeningRestart();
    }
  });

  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results?.[0]?.transcript?.trim();
    if (!transcript) return;
    if (pushToTalkRef.current === 'active') {
      if (!event.isFinal) {
        setInput(transcript);
        return;
      }
      // Prefer the alternative that matches a command we know.
      const best = event.results
        .map((item) => item.transcript?.trim())
        .find((item) => item && parseAssistantCommand(item)[0].type !== 'unknown') || transcript;
      setInput('');
      sendCommand(best);
      return;
    }
    if (pushToTalkRef.current !== 'idle' || !handsFreeEnabledRef.current) return;

    if (!event.isFinal) {
      if (extractAssistantWakeCommand(transcript) !== null || Date.now() < wakeCommandExpiresAtRef.current) {
        setInput(transcript);
      }
      return;
    }

    const wakeCommand = extractAssistantWakeCommand(transcript);
    if (wakeCommand !== null) {
      if (wakeCommand) {
        wakeCommandExpiresAtRef.current = 0;
        setInput('');
        sendCommand(wakeCommand);
      } else {
        wakeCommandExpiresAtRef.current = Date.now() + WAKE_COMMAND_TIMEOUT_MS;
        setVoiceNotice('Wake phrase heard. Say your command now.');
      }
      return;
    }

    if (Date.now() < wakeCommandExpiresAtRef.current) {
      wakeCommandExpiresAtRef.current = 0;
      setInput('');
      sendCommand(transcript);
      return;
    }

    setInput('');
    setVoiceNotice('Listening for “Hey bro”…');
  });

  useSpeechRecognitionEvent('error', (event) => {
    recognitionRequestedRef.current = false;
    isListeningRef.current = false;
    setIsListening(false);
    if (pushToTalkRef.current !== 'idle') {
      if (event.error === 'aborted' && pushToTalkRef.current === 'starting') return;
      finishPushToTalk();
      setVoiceNotice(event.error === 'no-speech' ? 'I did not hear anything. Tap the mic and try again.' : (event.message || 'Voice input failed. Try again.'));
      return;
    }
    if (event.error === 'aborted' && !handsFreeEnabledRef.current) return;
    if (event.error === 'no-speech') {
      setVoiceNotice('Still listening for “Hey bro”…');
      scheduleListeningRestart();
      return;
    }
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      stopHandsFree('Microphone or speech-recognition permission is off. Enable it in system settings.');
      return;
    }
    if (handsFreeEnabledRef.current) {
      setVoiceNotice(event.message || 'Listening will resume shortly.');
      scheduleListeningRestart();
    }
  });

  useEffect(() => () => {
    handsFreeEnabledRef.current = false;
    if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
    if (recognitionRequestedRef.current || isListeningRef.current) {
      recognitionRequestedRef.current = false;
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch (error) {
        console.warn('Could not stop voice recognition:', error?.message || error);
      }
    }
    stopAndroidVoiceService(androidServiceStartedRef);
  }, []);

  useFocusEffect(useCallback(() => {
    isFocusedRef.current = true;
    resumeAfterBackgroundRef.current = false;
    handsFreeEnabledRef.current = true;
    setHandsFreeEnabled(true);
    setVoiceNotice('Starting private, on-device listening…');
    startContinuousRecognitionRef.current?.();
    return () => {
      isFocusedRef.current = false;
      stopHandsFree('Hands-free listening stopped because you left the Assistant screen.');
    };
  }, [stopHandsFree]));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' && handsFreeEnabledRef.current && Platform.OS === 'ios') {
        stopHandsFree('iPhone stops voice listening while VibeStream is in the background.');
        resumeAfterBackgroundRef.current = true;
      } else if (state === 'active' && resumeAfterBackgroundRef.current) {
        resumeAfterBackgroundRef.current = false;
        if (!isFocusedRef.current) return;
        handsFreeEnabledRef.current = true;
        setHandsFreeEnabled(true);
        setVoiceNotice('Resuming private, on-device listening…');
        startContinuousRecognitionRef.current?.();
      }
    });
    return () => subscription.remove();
  }, [stopHandsFree]);

  useEffect(() => {
    listRef.current?.scrollToEnd({ animated: true });
  }, [messages, isBusy]);

  function scheduleListeningRestart() {
    if (pushToTalkRef.current !== 'idle' || !handsFreeEnabledRef.current || !isFocusedRef.current || restartTimerRef.current) return;
    restartTimerRef.current = setTimeout(() => {
      restartTimerRef.current = null;
      startContinuousRecognitionRef.current?.();
    }, LISTENING_RESTART_DELAY_MS);
  }

  async function startContinuousRecognition() {
    if (
      !handsFreeEnabledRef.current
      || !isFocusedRef.current
      || (Platform.OS === 'ios' && AppState.currentState === 'background')
      || recognitionStartingRef.current
      || recognitionRequestedRef.current
      || pushToTalkRef.current !== 'idle'
    ) return;

    recognitionStartingRef.current = true;
    try {
      if (Platform.OS === 'web' || !ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        stopHandsFree('Voice recognition is unavailable on this device. You can type commands instead.');
        return;
      }
      if (!ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()) {
        stopHandsFree('On-device speech recognition is unavailable. You can type commands instead.');
        return;
      }

      let permission = await ExpoSpeechRecognitionModule.getPermissionsAsync();
      if (!permission.granted && permission.canAskAgain) {
        permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      }
      if (!permission.granted) {
        stopHandsFree(
          permission.canAskAgain
            ? 'Microphone permission is required for voice commands.'
            : 'Microphone access is blocked. Enable it in your device settings to use voice commands.',
        );
        return;
      }
      if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
        let notificationPermission = await Notifications.getPermissionsAsync();
        if (!notificationPermission.granted && notificationPermission.canAskAgain) {
          notificationPermission = await Notifications.requestPermissionsAsync();
        }
        if (!notificationPermission.granted) {
          stopHandsFree(
            notificationPermission.canAskAgain
              ? 'Allow notifications so Android can show that the microphone is active while your screen is locked.'
              : 'Notification access is blocked. Enable it in system settings for screen-off voice listening.',
          );
          return;
        }
      }
      if (
        !handsFreeEnabledRef.current
        || !isFocusedRef.current
        || (Platform.OS === 'ios' && AppState.currentState === 'background')
      ) return;

      if (Platform.OS === 'android') {
        if (!NativeVoiceAssistantService) {
          throw new Error('Android background voice service is unavailable. Install the latest VibeStream build.');
        }
        if (!androidServiceStartedRef.current) {
          await NativeVoiceAssistantService.startListeningService();
          androidServiceStartedRef.current = true;
        }
      }

      if (
        !handsFreeEnabledRef.current
        || !isFocusedRef.current
        || (Platform.OS === 'ios' && AppState.currentState === 'background')
      ) {
        stopAndroidVoiceService(androidServiceStartedRef);
        return;
      }

      recognitionRequestedRef.current = true;
      ExpoSpeechRecognitionModule.start({
        lang: 'en-IN',
        interimResults: true,
        continuous: true,
        maxAlternatives: 1,
        requiresOnDeviceRecognition: true,
        contextualStrings: speechHints(currentTrack),
        androidAudioFocus: false,
        iosCategory: {
          category: 'playAndRecord',
          categoryOptions: ['defaultToSpeaker', 'allowBluetooth', 'mixWithOthers'],
          mode: 'measurement',
        },
      });
    } catch (error) {
      recognitionRequestedRef.current = false;
      stopHandsFree(error?.message || 'Hands-free listening could not start. Type your request instead.');
    } finally {
      recognitionStartingRef.current = false;
    }
  }

  startContinuousRecognitionRef.current = startContinuousRecognition;

  function toTrack(item) {
    const id = item?.trackId || item?.id;
    return id ? { ...item, id: String(id) } : null;
  }

  const toTracks = (items) => (Array.isArray(items) ? items : []).map(toTrack).filter(Boolean);

  async function findTracks(action, limit = 20) {
    const language = action.language || 'all';
    let query = String(action.query || '').trim();
    const likeCurrent = /\b(?:like|similar to)\s+(?:this|the current song|it)\b/i.test(query);
    if (likeCurrent && currentTrack) query = `${currentTrack.artist} ${currentTrack.title}`;

    let response;
    if (action.mood && (action.useMoodRecommendations ?? !query)) {
      response = await musicAPI.getMoodRecommendations(action.mood, language, limit);
    } else if (action.latest) {
      response = await musicAPI.getNewReleases(limit, language);
    } else if (!query || action.generic) {
      response = await musicAPI.getTrending(limit, language);
    } else {
      response = await musicAPI.search(query, 'tracks', limit, 1, language, 'all');
    }
    return getTrackList(response).slice(0, limit);
  }

  async function findPlaylist(name) {
    const response = await playlistAPI.getAll();
    const playlists = response?.playlists || [];
    const wanted = String(name || '').trim().toLowerCase();
    const playlist = playlists.find((item) => item.name?.trim().toLowerCase() === wanted)
      || playlists.find((item) => wanted && item.name?.trim().toLowerCase().includes(wanted));
    return { playlist, playlists };
  }

  async function getLibraryTracks(source) {
    if (source === 'downloads') return toTracks(await getDownloadedTracks());
    if (source === 'history') return toTracks((await historyAPI.getAll(50))?.history);
    return toTracks((await favoritesAPI.getAll())?.favorites);
  }

  function startPlaying(tracks, shuffle = false) {
    const list = [...tracks];
    if (shuffle) {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }
    loadAndPlay(list[0], list, 0);
    return list;
  }

  // Downloads run in the background so the assistant stays usable meanwhile.
  function startBatchDownload(tracks, label) {
    const unique = [...new Map(tracks.map((track) => [String(track.id), track])).values()];
    if (!unique.length) return { text: `There are no songs in ${label} to download.` };
    if (downloadingRef.current) return { text: 'A download is already running. Try again when it finishes.' };
    const batch = unique.slice(0, MAX_DOWNLOAD_BATCH);
    const progressMessage = createMessage('assistant', `Downloading 0/${batch.length} songs from ${label}…`);
    const update = (text) => setMessages((items) => items.map((item) => (
      item.id === progressMessage.id ? { ...item, text } : item
    )));
    downloadingRef.current = true;
    setTimeout(() => {
      setMessages((items) => [...items, progressMessage]);
      downloadMultipleSongs(batch, ({ completed, total }) => update(`Downloading ${completed}/${total} songs from ${label}…`), { silent: true, label })
        .then(({ downloadedCount, skippedCount, failedCount }) => update(
          `Download finished: ${downloadedCount} saved, ${skippedCount} already offline, ${failedCount} failed (${label}).`,
        ))
        .catch(() => update(`The download from ${label} stopped. Check your connection and try again.`))
        .finally(() => { downloadingRef.current = false; });
    }, 0);
    const limited = unique.length > batch.length ? ` (the first ${batch.length} of ${unique.length})` : '';
    return { text: `Starting the download of ${batch.length} songs${limited}.` };
  }

  async function runDownload(action) {
    if (action.source === 'current') {
      if (!currentTrack) return { text: 'Play a song first, then ask me to download it.' };
      const saved = await downloadSong(currentTrack, null, { silent: true });
      return { text: saved ? `Saved “${currentTrack.title}” for offline listening.` : 'The download did not complete. Check the connection and try again.' };
    }
    if (action.source === 'queue') return startBatchDownload(queue, 'your queue');
    if (action.source === 'search') {
      const tracks = await findTracks(action, action.count || DEFAULT_PLAYLIST_SIZE);
      return startBatchDownload(tracks, action.query || 'your search');
    }
    if (!isAuthenticated) {
      if (action.source === 'all') return startBatchDownload(queue, 'your queue (sign in to include playlists and favorites)');
      return { text: 'Sign in from Settings to download your playlists and favorites.' };
    }
    if (action.source === 'favorites') return startBatchDownload(await getLibraryTracks('favorites'), 'your favorites');
    if (action.source === 'playlist') {
      const { playlist } = await findPlaylist(action.name);
      if (!playlist) return { text: `I could not find a playlist named “${action.name}”.` };
      return startBatchDownload(toTracks(playlist.tracks), `“${playlist.name}”`);
    }
    const { playlists } = await findPlaylist('');
    const fromPlaylists = playlists.flatMap((playlist) => toTracks(playlist.tracks));
    if (action.source === 'all_playlists') return startBatchDownload(fromPlaylists, 'your playlists');
    const favorites = await getLibraryTracks('favorites');
    return startBatchDownload([...queue, ...favorites, ...fromPlaylists], 'your queue, favorites and playlists');
  }

  async function executeAction(action) {
    switch (action.type) {
      case 'empty':
        return { text: 'Type or say what you want to do.' };
      case 'help':
        return { text: HELP_TEXT };
      case 'stop_listening':
        stopHandsFree('I stopped listening. Reopen the Assistant screen to use voice commands again.');
        return { text: 'I stopped listening. Reopen the Assistant screen to start voice commands again.' };
      case 'now_playing':
        return {
          text: currentTrack
            ? `${isPlaying ? 'Playing' : 'Paused'}: “${currentTrack.title}” by ${currentTrack.artist || 'Unknown artist'}.`
            : 'Nothing is playing yet. Ask me to play a song, artist, mood, or language.',
        };
      case 'pause':
        if (!currentTrack || !isPlaying) return { text: currentTrack ? 'The music is already paused.' : 'There is no song to pause.' };
        await togglePlayPause();
        return { text: 'Paused.' };
      case 'resume':
        if (!currentTrack) return { text: 'Tell me a song, artist, or mood to start playing.' };
        if (isPlaying) return { text: 'Your music is already playing.' };
        await togglePlayPause();
        return { text: 'Resuming your music.' };
      case 'next':
        if (!queue.length) return { text: 'Your queue is empty. Ask me to play a song first.' };
        skipNext();
        return { text: 'Skipping to the next song.' };
      case 'previous':
        if (!queue.length) return { text: 'Your queue is empty, so there is no previous song.' };
        skipPrevious();
        return { text: 'Going back to the previous song.' };
      case 'seek': {
        if (!currentTrack) return { text: 'Play a song first, then I can move through it.' };
        const wanted = (action.relative ? progress.position : 0) + Number(action.seconds || 0) * 1000;
        const end = progress.duration > 0 ? Math.max(0, progress.duration - 1000) : wanted;
        const target = Math.max(0, Math.min(wanted, end));
        await seekTo(target);
        const seconds = Math.floor(target / 1000);
        return { text: `Moved to ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.` };
      }
      case 'volume': {
        const level = Math.max(0, Math.min(100, Number(action.level) || 0));
        await setVolume(level / 100);
        return { text: `Volume set to ${Math.round(level)}%.` };
      }
      case 'volume_step': {
        const nextVolume = Math.max(0, Math.min(1, volume + (Number(action.delta) || 0) / 100));
        await setVolume(nextVolume);
        return { text: `Volume set to ${Math.round(nextVolume * 100)}%.` };
      }
      case 'shuffle': {
        const enabled = typeof action.enabled === 'boolean' ? action.enabled : !isShuffle;
        if (enabled !== isShuffle) toggleShuffle();
        return { text: `Shuffle ${enabled ? 'on' : 'off'}.` };
      }
      case 'repeat': {
        const modes = [REPEAT_MODES.OFF, REPEAT_MODES.ALL, REPEAT_MODES.ONE];
        const from = modes.indexOf(repeatMode);
        const wanted = { off: REPEAT_MODES.OFF, all: REPEAT_MODES.ALL, one: REPEAT_MODES.ONE }[action.mode]
          ?? modes[(from + 1) % modes.length];
        const steps = (modes.indexOf(wanted) - from + modes.length) % modes.length;
        for (let i = 0; i < steps; i += 1) cycleRepeat();
        return { text: `Repeat ${wanted === REPEAT_MODES.OFF ? 'off' : wanted === REPEAT_MODES.ALL ? 'all songs' : 'one song'}.` };
      }
      case 'sleep_timer': {
        const options = SLEEP_TIMER_OPTIONS.filter((minutes) => minutes > 0);
        if (!options.includes(action.minutes)) return { text: `Choose a sleep timer of ${options.join(', ')} minutes.` };
        setSleepTimer(action.minutes);
        return { text: `I’ll stop playback in ${action.minutes} minutes.` };
      }
      case 'navigate': {
        if (action.destination === 'queue') {
          router.push({ pathname: '/player', params: { showQueue: '1' } });
          return { text: 'Opening your playback queue.' };
        }
        if (action.destination === 'library' && action.libraryTab) {
          router.push({ pathname: '/(tabs)/library', params: { tab: action.libraryTab } });
          return { text: `Opening ${action.libraryTab} in your library.` };
        }
        const paths = {
          home: '/(tabs)',
          search: '/(tabs)/search',
          library: '/(tabs)/library',
          profile: '/(tabs)/profile',
          settings: '/(tabs)/profile',
          player: '/player',
          assistant: '/(tabs)/assistant',
        };
        router.push(paths[action.destination] || '/(tabs)');
        return { text: `Opening ${action.destination}.` };
      }
      case 'download':
        return runDownload(action);
      case 'favorite': {
        if (!currentTrack) return { text: 'Play a song first, then I can update your favorites.' };
        if (!isAuthenticated) return { text: 'Sign in from Settings before saving or removing favorites.' };
        if (action.remove) {
          await favoritesAPI.remove(currentTrack.id);
          return { text: `Removed “${currentTrack.title}” from your favorites.` };
        }
        const status = await favoritesAPI.check(currentTrack.id);
        if (status?.isFavorite) return { text: 'That song is already in your favorites.' };
        await favoritesAPI.add(currentTrack);
        return { text: `Added “${currentTrack.title}” to your favorites.` };
      }
      case 'queue_current':
        if (!currentTrack) return { text: 'Play a song first, then ask me to queue it.' };
        return { text: addMultipleToQueue([currentTrack]) ? 'Added the current song to your queue.' : 'The current song is already in your queue.' };
      case 'queue_add': {
        const tracks = await findTracks(action, 12);
        if (!tracks.length) return { text: 'I could not find songs to add.' };
        const added = addMultipleToQueue(tracks);
        return { text: added ? `Added ${added} songs to your queue.` : 'Those songs are already in your queue.', tracks: tracks.slice(0, 5) };
      }
      case 'create_playlist': {
        if (!action.name) return { text: 'Tell me the playlist name, like “create playlist Road Trip”.' };
        const tracks = action.query || action.mood ? await findTracks(action, action.count || DEFAULT_PLAYLIST_SIZE) : [];
        if ((action.query || action.mood) && !tracks.length) return { text: 'I could not find songs for that playlist. Try an artist, movie or mood.' };
        if (!isAuthenticated) {
          if (!tracks.length) return { text: 'Sign in from Settings before creating a playlist.' };
          startPlaying(tracks);
          return { text: `Playlists need sign-in, so I put these ${tracks.length} songs in your queue and started playing.`, tracks: tracks.slice(0, 5) };
        }
        await playlistAPI.create({ name: action.name, tracks: compactPlaylistTracks(tracks) });
        if (action.play && tracks.length) startPlaying(tracks);
        return {
          text: tracks.length ? `Created “${action.name}” with ${tracks.length} songs${action.play ? ' and started playing it' : ''}.` : `Created the empty “${action.name}” playlist.`,
          tracks: tracks.slice(0, 5),
        };
      }
      case 'add_to_playlist': {
        if (!isAuthenticated) return { text: 'Sign in from Settings before editing playlists.' };
        if (!action.query && !currentTrack) return { text: 'Play a song first, then I can add it to a playlist.' };
        const { playlist } = await findPlaylist(action.name);
        if (!playlist) return { text: `I could not find a playlist named “${action.name}”. Say “create playlist ${action.name}” to make it.` };
        const tracks = action.query ? await findTracks(action, action.count || 10) : [currentTrack];
        if (!tracks.length) return { text: 'I could not find songs to add.' };
        await playlistAPI.addTracks(playlist._id, tracks);
        return { text: tracks.length === 1 ? `Added “${tracks[0].title}” to “${playlist.name}”.` : `Added ${tracks.length} songs to “${playlist.name}”.` };
      }
      case 'play_playlist': {
        if (!isAuthenticated) return { text: 'Sign in from Settings to play your playlists.' };
        const { playlist } = await findPlaylist(action.name);
        const tracks = toTracks(playlist?.tracks);
        if (!tracks.length) return { text: playlist ? `“${playlist.name}” has no songs yet.` : `I could not find a playlist named “${action.name}”.` };
        startPlaying(tracks, action.shuffle);
        return { text: `Playing “${playlist.name}”${action.shuffle ? ' shuffled' : ''}.` };
      }
      case 'play_library': {
        if (action.source !== 'downloads' && !isAuthenticated) return { text: 'Sign in from Settings to use your favorites and history.' };
        const label = action.source === 'history' ? 'recently played songs' : action.source;
        const tracks = await getLibraryTracks(action.source);
        if (!tracks.length) return { text: `There are no songs in your ${label} yet.` };
        startPlaying(tracks, action.shuffle);
        return { text: `Playing your ${label}.` };
      }
      case 'play':
      case 'search': {
        const tracks = await findTracks(action, 20);
        if (!tracks.length) return { text: 'I could not find a match. Try a song title, artist, language, or mood.' };
        if (action.type === 'search') return { text: `I found ${tracks.length} matches. Tap a song to play it.`, tracks: tracks.slice(0, 5) };
        startPlaying(tracks);
        return { text: `Starting “${tracks[0].title}” by ${tracks[0].artist || 'Unknown artist'}.`, tracks: tracks.slice(0, 5) };
      }
      default:
        return { text: `I didn’t understand that yet. ${HELP_TEXT}` };
    }
  }

  // Simple controls run instantly on the phone. Anything richer goes to the
  // server AI when the owner has configured it, else the on-device parser.
  async function understand(text) {
    const local = parseAssistantCommand(text);
    if (isSimpleCommand(local) || aiUnavailableRef.current) return { actions: local };
    try {
      let playlists = [];
      if (isAuthenticated && /playlist/i.test(text)) {
        playlists = ((await playlistAPI.getAll())?.playlists || []).map((item) => item.name);
      }
      const response = await assistantAPI.ask({
        message: text,
        history: messages.slice(1).slice(-6).map(({ role, text: body }) => ({ role, text: body })),
        context: {
          nowPlaying: currentTrack ? `${currentTrack.title} by ${currentTrack.artist}` : null,
          isPlaying,
          playlists,
        },
      });
      if (response?.configured === false) {
        aiUnavailableRef.current = true;
      } else if (response?.actions?.length || response?.reply) {
        return { actions: response.actions || [], reply: response.reply };
      }
    } catch (error) {
      console.warn('AI assistant unavailable, using on-device commands:', error?.message || error);
    }
    return { actions: local };
  }

  async function sendCommand(command = input) {
    const text = command.trim();
    if (!text || requestInProgressRef.current) return;

    requestInProgressRef.current = true;
    setIsBusy(true);
    setInput('');
    setVoiceNotice('');
    setMessages((items) => [...items, createMessage('user', text)]);

    try {
      const { actions, reply } = await understand(text);
      if (!actions.length) {
        setMessages((items) => [...items, createMessage('assistant', reply)]);
      }
      for (const action of actions) {
        const response = await executeAction(action);
        setMessages((items) => [...items, createMessage('assistant', response.text, response.tracks || [])]);
      }
    } catch (error) {
      setMessages((items) => [...items, createMessage('assistant', error?.message || 'I could not complete that request. Please try again.')]);
    } finally {
      requestInProgressRef.current = false;
      setIsBusy(false);
    }
  }

  function finishPushToTalk() {
    pushToTalkRef.current = 'idle';
    setIsTalking(false);
    recognitionRequestedRef.current = false;
    scheduleListeningRestart();
  }

  // Tap the mic and speak: uses the phone's full (online) recognizer, which is
  // far more accurate than the always-on wake-word listener.
  async function startPushToTalk() {
    if (pushToTalkRef.current !== 'idle') {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    try {
      if (Platform.OS === 'web' || !ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        setVoiceNotice('Voice recognition is unavailable on this device. Type your request instead.');
        return;
      }
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        setVoiceNotice('Microphone permission is required for voice commands.');
        return;
      }
      pushToTalkRef.current = 'starting';
      setIsTalking(true);
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (recognitionRequestedRef.current || isListeningRef.current) ExpoSpeechRecognitionModule.abort();
      setTimeout(() => {
        if (pushToTalkRef.current !== 'starting' || !isFocusedRef.current) return;
        try {
          recognitionRequestedRef.current = true;
          ExpoSpeechRecognitionModule.start({
            lang: voiceLanguage,
            interimResults: true,
            continuous: false,
            maxAlternatives: 5,
            requiresOnDeviceRecognition: false,
            contextualStrings: speechHints(currentTrack),
          });
        } catch (error) {
          setVoiceNotice(error?.message || 'Could not start the microphone.');
          finishPushToTalk();
        }
      }, 350);
    } catch (error) {
      setVoiceNotice(error?.message || 'Could not start the microphone.');
      finishPushToTalk();
    }
  }

  function toggleVoiceLanguage() {
    const next = voiceLanguage === 'en-IN' ? 'ta-IN' : 'en-IN';
    setVoiceLanguage(next);
    AsyncStorage.setItem(VOICE_LANGUAGE_KEY, next).catch(() => {});
  }

  function playResult(track, tracks, index) {
    loadAndPlay(track, tracks, index);
    setMessages((items) => [...items, createMessage('assistant', `Starting “${track.title}”.`)]);
  }

  function renderMessage({ item }) {
    const isUser = item.role === 'user';
    return (
      <View style={[styles.messageRow, isUser && styles.userMessageRow]}>
        <View style={[styles.messageBubble, isUser ? styles.userBubble : styles.assistantBubble]}>
          <Text style={[styles.messageText, isUser && styles.userMessageText]}>{item.text}</Text>
          {!!item.tracks?.length && (
            <View style={styles.results}>
              {item.tracks.map((track, index) => (
                <TouchableOpacity
                  key={`${track.id}-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Play ${track.title} by ${track.artist || 'Unknown artist'}`}
                  style={styles.resultRow}
                  onPress={() => playResult(track, item.tracks, index)}
                  activeOpacity={0.75}
                >
                  {track.artworkUrl ? (
                    <Image source={{ uri: track.artworkUrl }} style={styles.resultArtwork} />
                  ) : (
                    <View style={styles.resultArtworkFallback}>
                      <Ionicons name="musical-notes" size={16} color={Colors.primary} />
                    </View>
                  )}
                  <View style={styles.resultCopy}>
                    <Text numberOfLines={1} style={styles.resultTitle}>{track.title || 'Unknown track'}</Text>
                    <Text numberOfLines={1} style={styles.resultArtist}>{track.artist || 'Unknown artist'}</Text>
                  </View>
                  <Ionicons name="play-circle" size={25} color={Colors.primary} />
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.header}>
          <LinearGradient colors={Colors.gradientPrimary} style={styles.assistantIcon}>
            <Ionicons name="sparkles" size={22} color={Colors.textInverse} />
          </LinearGradient>
          <View style={styles.headerCopy}>
            <Text style={styles.title}>Vibe Assistant</Text>
            <Text numberOfLines={1} style={styles.subtitle}>
              {handsFreeEnabled
                ? (isListening ? 'Hands-free on · say “Hey bro”' : 'Hands-free reconnecting…')
                : (currentTrack ? `Music keeps playing · ${currentTrack.title}` : 'Your private music companion')}
            </Text>
          </View>
          {handsFreeEnabled && (
            <View style={[styles.voiceStatus, isListening && styles.voiceStatusActive]}>
              <Ionicons name={isListening ? 'mic' : 'mic-off'} size={19} color={isListening ? Colors.primary : Colors.textMuted} />
            </View>
          )}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Show assistant commands"
            style={styles.helpButton}
            onPress={() => sendCommand('help')}
          >
            <Ionicons name="help-circle-outline" size={23} color={Colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {messages.length === 1 && (
          <View style={styles.quickPromptWrap}>
            {QUICK_PROMPTS.map((prompt) => (
              <TouchableOpacity
                key={prompt}
                accessibilityRole="button"
                style={styles.promptChip}
                onPress={() => sendCommand(prompt)}
              >
                <Text style={styles.promptText}>{prompt}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.messageList}
          keyboardShouldPersistTaps="handled"
        />

        <View style={styles.composer}>
          {!!voiceNotice && <Text style={styles.voiceNotice}>{voiceNotice}</Text>}
          <View style={styles.composerRow}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Voice language ${voiceLanguage === 'ta-IN' ? 'Tamil' : 'English'}. Tap to change.`}
              style={styles.languageButton}
              onPress={toggleVoiceLanguage}
            >
              <Text style={styles.languageText}>{voiceLanguage === 'ta-IN' ? 'த' : 'EN'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Tap to talk"
              style={[styles.micButton, isTalking && styles.micButtonActive]}
              onPress={startPushToTalk}
              disabled={isBusy}
              activeOpacity={0.8}
            >
              <Ionicons name="mic" size={21} color={isTalking ? Colors.textInverse : Colors.primary} />
            </TouchableOpacity>
            <TextInput
              accessibilityLabel="Ask Vibe Assistant"
              style={styles.input}
              placeholder="Ask me to play, search, or control music…"
              placeholderTextColor={Colors.textMuted}
              value={input}
              onChangeText={setInput}
              maxLength={240}
              editable={!isBusy}
              returnKeyType="send"
              onSubmitEditing={() => sendCommand()}
            />
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Send command"
              style={[styles.sendButton, (!input.trim() || isBusy) && styles.sendButtonDisabled]}
              onPress={() => sendCommand()}
              disabled={!input.trim() || isBusy}
              activeOpacity={0.8}
            >
              {isBusy
                ? <ActivityIndicator size="small" color={Colors.textInverse} />
                : <Ionicons name="arrow-up" size={21} color={Colors.textInverse} />}
            </TouchableOpacity>
          </View>
          <Text style={styles.privacyNote}>
            The mic button uses your phone’s online speech service; typed or spoken requests may be processed by VibeStream’s AI server.{'\n'}
            {handsFreeEnabled
              ? (Platform.OS === 'android'
                ? 'Android keeps listening during screen lock with a persistent notification and may use extra battery. Say “Hey bro, stop listening” or leave Assistant to stop.'
                : 'Listening while Assistant is open. Say “Hey bro, stop listening”; listening pauses if the iPhone app goes to the background.')
              : 'Voice listening could not start. Check the message above or use text commands.'}
          </Text>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.bg,
  },
  screen: {
    flex: 1,
    backgroundColor: Colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  assistantIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCopy: {
    flex: 1,
    marginLeft: Spacing.md,
  },
  title: {
    color: Colors.textPrimary,
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
  },
  subtitle: {
    color: Colors.textMuted,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    marginTop: 2,
  },
  helpButton: {
    width: 42,
    height: 42,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.bgCard,
  },
  quickPromptWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: Spacing.base,
    paddingTop: Spacing.md,
    gap: Spacing.sm,
  },
  promptChip: {
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.bgCard,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.full,
  },
  promptText: {
    color: Colors.textSecondary,
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
  },
  messageList: {
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    flexGrow: 1,
  },
  messageRow: {
    alignItems: 'flex-start',
    marginBottom: Spacing.md,
  },
  userMessageRow: {
    alignItems: 'flex-end',
  },
  messageBubble: {
    maxWidth: '90%',
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
  },
  assistantBubble: {
    backgroundColor: Colors.bgCard,
    borderBottomLeftRadius: Radius.sm,
  },
  userBubble: {
    backgroundColor: Colors.accent,
    borderBottomRightRadius: Radius.sm,
  },
  messageText: {
    color: Colors.textPrimary,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    lineHeight: 20,
  },
  userMessageText: {
    color: Colors.textInverse,
  },
  results: {
    marginTop: Spacing.sm,
    gap: Spacing.xs,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: Spacing.xs,
    backgroundColor: Colors.bgElevated,
    borderRadius: Radius.md,
  },
  resultArtwork: {
    width: 42,
    height: 42,
    borderRadius: Radius.sm,
    backgroundColor: Colors.bgModal,
  },
  resultArtworkFallback: {
    width: 42,
    height: 42,
    borderRadius: Radius.sm,
    backgroundColor: Colors.bgModal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultCopy: {
    flex: 1,
    marginHorizontal: Spacing.sm,
  },
  resultTitle: {
    color: Colors.textPrimary,
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
  },
  resultArtist: {
    color: Colors.textMuted,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    marginTop: 2,
  },
  composer: {
    paddingHorizontal: Spacing.base,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.border,
    backgroundColor: Colors.bg,
  },
  voiceNotice: {
    color: Colors.textMuted,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    marginBottom: Spacing.xs,
  },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.sm,
  },
  voiceStatus: {
    width: 34,
    height: 34,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.bgCard,
    marginRight: Spacing.xs,
  },
  voiceStatusActive: {
    backgroundColor: Colors.primary + '20',
  },
  input: {
    flex: 1,
    minHeight: 46,
    maxHeight: 112,
    borderRadius: Radius.xl,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    backgroundColor: Colors.bgInput,
    color: Colors.textPrimary,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
  },
  languageButton: {
    width: 34,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  languageText: {
    color: Colors.textSecondary,
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.sm,
  },
  micButton: {
    width: 46,
    height: 46,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.bgCard,
  },
  micButtonActive: {
    backgroundColor: Colors.accent,
  },
  sendButton: {
    width: 46,
    height: 46,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primary,
  },
  sendButtonDisabled: {
    opacity: 0.5,
  },
  privacyNote: {
    color: Colors.textMuted,
    fontFamily: Typography.fontFamily.regular,
    fontSize: 9,
    textAlign: 'center',
    marginTop: Spacing.xs,
  },
});
