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
import { Colors, Radius, Spacing, Typography } from '../../constants/theme';
import { REPEAT_MODES, SLEEP_TIMER_OPTIONS } from '../../constants/config';
import { favoritesAPI, musicAPI, playlistAPI } from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { usePlayer } from '../../store/PlayerContext';
import { extractAssistantWakeCommand, parseAssistantIntent } from '../../utils/assistantIntents';
import { downloadSong } from '../../utils/downloader';

const QUICK_PROMPTS = [
  'Play Tamil love songs',
  'Find chill music',
  'What is playing?',
  'Pause the music',
];

const HELP_TEXT = 'Try “Hey bro, play Tamil love songs”, “pause”, “next song”, “volume 50%”, “shuffle on”, “download this song”, “like this track”, “open downloads”, or “stop listening”. I can also create a playlist and add the current song to one.';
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
    setVolume,
    setSleepTimer,
    addMultipleToQueue,
  } = usePlayer();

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
    setVoiceNotice('Listening for “Hey bro”…');
  });

  useSpeechRecognitionEvent('end', () => {
    recognitionRequestedRef.current = false;
    isListeningRef.current = false;
    setIsListening(false);
    if (handsFreeEnabledRef.current && isFocusedRef.current) {
      setVoiceNotice('Reconnecting hands-free listening…');
      scheduleListeningRestart();
    }
  });

  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results?.[0]?.transcript?.trim();
    if (!transcript || !handsFreeEnabledRef.current) return;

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
    if (!handsFreeEnabledRef.current || !isFocusedRef.current || restartTimerRef.current) return;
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

  async function searchForIntent(intent) {
    if (intent.useMoodRecommendations) {
      const response = await musicAPI.getMoodRecommendations(intent.mood, intent.language, 12);
      return getTrackList(response);
    }

    const generic = /^(something|anything|music|some songs?|some tracks?)$/i.test(intent.query);
    if (generic) {
      const response = await musicAPI.getTrending(12, intent.language);
      return getTrackList(response);
    }

    let query = intent.query;
    if (/\b(?:like|similar to)\s+(?:this|the current song|it)\b/i.test(query) && currentTrack) {
      query = `${currentTrack.title} ${currentTrack.artist}`;
    }
    const response = await musicAPI.search(query, 'tracks', 12, 1, intent.language, 'all');
    return getTrackList(response);
  }

  async function executeIntent(rawText) {
    const intent = parseAssistantIntent(rawText);

    switch (intent.type) {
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
        return { text: 'Paused. Say “resume” whenever you are ready.' };
      case 'resume':
        if (!currentTrack) return { text: 'Tell me a song, artist, or mood to start playing.' };
        if (!isPlaying) await togglePlayPause();
        return { text: isPlaying ? 'Your music is already playing.' : 'Resuming your music.' };
      case 'next':
        if (!queue.length) return { text: 'Your queue is empty. Ask me to play a song first.' };
        skipNext();
        return { text: 'Skipping to the next song.' };
      case 'previous':
        if (!queue.length) return { text: 'Your queue is empty, so there is no previous song.' };
        skipPrevious();
        return { text: 'Going back to the previous song.' };
      case 'volume':
        await setVolume(intent.value);
        return { text: `Volume set to ${Math.round(intent.value * 100)}%.` };
      case 'volume_step': {
        const nextVolume = Math.max(0, Math.min(1, volume + intent.step));
        await setVolume(nextVolume);
        return { text: `Volume set to ${Math.round(nextVolume * 100)}%.` };
      }
      case 'shuffle':
        if (intent.enabled !== null && intent.enabled !== isShuffle) toggleShuffle();
        else if (intent.enabled === null) toggleShuffle();
        return { text: `Shuffle ${intent.enabled === null ? (isShuffle ? 'turned off' : 'turned on') : intent.enabled ? 'turned on' : 'turned off'}.` };
      case 'repeat':
        {
          const modes = [REPEAT_MODES.OFF, REPEAT_MODES.ALL, REPEAT_MODES.ONE];
          const nextMode = modes[(modes.indexOf(repeatMode) + 1) % modes.length];
          cycleRepeat();
          return { text: `Repeat ${nextMode === REPEAT_MODES.OFF ? 'off' : nextMode === REPEAT_MODES.ALL ? 'all songs' : 'one song'}.` };
        }
      case 'sleep_timer':
        if (!SLEEP_TIMER_OPTIONS.includes(intent.minutes) || intent.minutes === 0) {
          return { text: `Choose a sleep timer of ${SLEEP_TIMER_OPTIONS.filter((minutes) => minutes > 0).join(', ')} minutes.` };
        }
        setSleepTimer(intent.minutes);
        return { text: `I’ll stop playback in ${intent.minutes} minutes.` };
      case 'sleep_timer_help':
        return { text: `Say “sleep timer 15 minutes”. Available timers: ${SLEEP_TIMER_OPTIONS.filter((minutes) => minutes > 0).join(', ')} minutes.` };
      case 'navigate': {
        if (intent.destination === 'queue') {
          router.push({ pathname: '/player', params: { showQueue: '1' } });
          return { text: 'Opening your playback queue.' };
        }
        if (intent.destination === 'library' && intent.libraryTab && intent.libraryTab !== 'library') {
          router.push({ pathname: '/(tabs)/library', params: { tab: intent.libraryTab } });
          return { text: `Opening ${intent.libraryTab} in your library.` };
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
        router.push(paths[intent.destination] || '/(tabs)');
        return { text: `Opening ${intent.destination}.` };
      }
      case 'download_current': {
        if (!currentTrack) return { text: 'Play a song first, then ask me to download it for offline listening.' };
        const saved = await downloadSong(currentTrack);
        return { text: saved ? `Saved “${currentTrack.title}” for offline listening.` : 'The download did not complete. Check the connection and try again.' };
      }
      case 'favorite_current': {
        if (!currentTrack) return { text: 'Play a song first, then I can update your favorites.' };
        if (!isAuthenticated) return { text: 'Sign in from Settings before saving or removing favorites.' };
        if (intent.remove) {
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
        return {
          text: addMultipleToQueue([currentTrack])
            ? 'Added the current song to your queue.'
            : 'The current song is already in your queue.',
        };
      case 'create_playlist':
        if (!isAuthenticated) return { text: 'Sign in from Settings before creating a playlist.' };
        if (!intent.name) return { text: 'Tell me the playlist name, like “create playlist Road Trip”.' };
        await playlistAPI.create({ name: intent.name });
        return { text: `Created the “${intent.name}” playlist.` };
      case 'add_current_to_playlist': {
        if (!currentTrack) return { text: 'Play a song first, then I can add it to a playlist.' };
        if (!isAuthenticated) return { text: 'Sign in from Settings before editing playlists.' };
        const response = await playlistAPI.getAll();
        const playlists = response?.playlists || [];
        const playlist = playlists.find((item) => item.name?.trim().toLowerCase() === intent.name.toLowerCase());
        if (!playlist) return { text: `I could not find a playlist named “${intent.name}”. You can create it by saying “create playlist ${intent.name}”.` };
        await playlistAPI.addTrack(playlist._id, currentTrack);
        return { text: `Added “${currentTrack.title}” to “${playlist.name}”.` };
      }
      case 'music': {
        const tracks = await searchForIntent(intent);
        if (!tracks.length) return { text: 'I could not find a match. Try a song title, artist, language, or mood.' };
        if (intent.action === 'queue') {
          const added = addMultipleToQueue(tracks);
          return { text: added ? `Added ${added} songs to your queue.` : 'Those songs are already in your queue.', tracks: tracks.slice(0, 5) };
        }
        if (intent.action === 'play') {
          loadAndPlay(tracks[0], tracks, 0);
          return { text: `Starting “${tracks[0].title}” by ${tracks[0].artist || 'Unknown artist'}. Tap another result if you meant a different song.`, tracks: tracks.slice(0, 5) };
        }
        return { text: `I found ${tracks.length} matches. Tap a song to play it.`, tracks: tracks.slice(0, 5) };
      }
      default:
        return { text: `I didn’t understand that yet. ${HELP_TEXT}` };
    }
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
      const response = await executeIntent(text);
      setMessages((items) => [...items, createMessage('assistant', response.text, response.tracks || [])]);
    } catch (error) {
      setMessages((items) => [...items, createMessage('assistant', error?.message || 'I could not complete that request. Please try again.')]);
    } finally {
      requestInProgressRef.current = false;
      setIsBusy(false);
    }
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
