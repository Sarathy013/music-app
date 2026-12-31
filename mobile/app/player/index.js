import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Dimensions, Animated,
  StatusBar, ScrollView, Share, ActivityIndicator, Easing,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Slider from '@react-native-community/slider';
import { Colors, Typography, Spacing, Radius, Shadow } from '../../constants/theme';
import { useAuth } from '../../store/AuthContext';
import { usePlayer, usePlayerProgress } from '../../store/PlayerContext';
import { favoritesAPI, musicAPI } from '../../services/api';
import { REPEAT_MODES } from '../../constants/config';
import SleepTimerModal from '../../components/SleepTimerModal';
import QueueSheet from '../../components/QueueSheet';
import AddToPlaylistModal from '../../components/AddToPlaylistModal';
import SpotifyLyricsView from '../../components/SpotifyLyricsView';
import { downloadSong, isTrackDownloaded } from '../../utils/downloader';
import { showAlert } from '../../utils/alert';
import MusicBackdrop from '../../components/MusicBackdrop';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');
const ARTWORK_SIZE = Math.min(SCREEN_WIDTH - 72, SCREEN_HEIGHT * 0.34);

const WAVE_BAR_CONFIG = [
  { duration: 310, max: 1.0, min: 0.25 },
  { duration: 420, max: 0.85, min: 0.2 },
  { duration: 270, max: 1.0, min: 0.3 },
  { duration: 380, max: 0.9, min: 0.2 },
  { duration: 295, max: 1.0, min: 0.28 },
  { duration: 450, max: 0.82, min: 0.18 },
  { duration: 330, max: 1.0, min: 0.25 },
  { duration: 390, max: 0.88, min: 0.22 },
  { duration: 285, max: 0.96, min: 0.26 },
];

function PlayerVisualizer({ isPlaying }) {
  const [bars] = useState(() => WAVE_BAR_CONFIG.map(() => new Animated.Value(0.24)));

  useEffect(() => {
    if (!isPlaying) {
      bars.forEach((bar) => {
        Animated.timing(bar, {
          toValue: 0.22,
          duration: 240,
          useNativeDriver: true,
        }).start();
      });
      return undefined;
    }

    const loops = bars.map((bar, idx) => {
      const cfg = WAVE_BAR_CONFIG[idx];
      return Animated.loop(
        Animated.sequence([
          Animated.delay(idx * 45),
          Animated.timing(bar, {
            toValue: cfg.max,
            duration: cfg.duration,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(bar, {
            toValue: cfg.min,
            duration: cfg.duration,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );
    });

    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [isPlaying, bars]);

  return (
    <View style={styles.visualizerRow}>
      {bars.map((bar, idx) => (
        <Animated.View
          key={idx}
          style={[
            styles.visualizerBar,
            {
              backgroundColor: idx % 2 === 0 ? Colors.primary : Colors.accent,
              transform: [{ scaleY: bar }],
              opacity: isPlaying ? 0.95 : 0.45,
            },
          ]}
        />
      ))}
    </View>
  );
}

function formatTime(ms) {
  if (!ms || isNaN(ms)) return '0:00';
  const s = Math.floor(ms / 1000);
  const min = Math.floor(s / 60);
  const sec = s % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

const SOURCE_LABELS = {
  saavn: { label: '320kbps High Quality', color: Colors.accent },
  youtube: { label: 'YouTube Music Stream', color: '#EF4444' },
  spotify: { label: 'Spotify Track Match', color: '#10B981' },
  jamendo: { label: 'Creative Commons', color: Colors.teal },
  musopen: { label: 'Classical catalog', color: Colors.primaryLight },
  fma: { label: 'Free Music Archive', color: Colors.warning },
};

export default function PlayerScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { showQueue: showQueueParam } = useLocalSearchParams();
  const {
    currentTrack, isPlaying, isLoading, error,
    volume, isShuffle, repeatMode, sleepTimerMinutes,
    togglePlayPause, seekTo, setVolume,
    skipNext, skipPrevious, toggleShuffle, cycleRepeat,
  } = usePlayer();
  const { position, duration } = usePlayerProgress();
  const { isAuthenticated } = useAuth();

  const [isFavorite, setIsFavorite] = useState(false);
  const [showSleepTimer, setShowSleepTimer] = useState(false);
  const [showQueue, setShowQueue] = useState(showQueueParam === '1');
  const [showAddToPlaylist, setShowAddToPlaylist] = useState(false);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekValue, setSeekValue] = useState(0);

  // Tabs: 'artwork' or 'lyrics' (Spotify style toggle)
  const [activeTab, setActiveTab] = useState('artwork');
  const [lyricsData, setLyricsData] = useState(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);

  // Download state
  const [isDownloaded, setIsDownloaded] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [, setDownloadProgress] = useState(0);

  // Attractive playback & controller animations
  const [artworkScale] = useState(() => new Animated.Value(isPlaying ? 1 : 0.93));
  const [artworkFloat] = useState(() => new Animated.Value(0));
  const [artworkTilt] = useState(() => new Animated.Value(0));
  const [artworkEntry] = useState(() => new Animated.Value(1));
  const [vinylSpin] = useState(() => new Animated.Value(0));
  const [favScaleAnim] = useState(() => new Animated.Value(1));
  const [playBtnScale] = useState(() => new Animated.Value(1));
  const [glowPulse] = useState(() => new Animated.Value(0.35));
  const [pulseRing1] = useState(() => new Animated.Value(0));
  const [pulseRing2] = useState(() => new Animated.Value(0));
  const [prevNudge] = useState(() => new Animated.Value(0));
  const [nextNudge] = useState(() => new Animated.Value(0));
  const [shuffleScale] = useState(() => new Animated.Value(1));
  const [repeatScale] = useState(() => new Animated.Value(1));
  const [tabFadeAnim] = useState(() => new Animated.Value(1));

  // Glow halo & floating artwork motion when playing
  useEffect(() => {
    let glowLoop;
    let floatLoop;
    if (isPlaying) {
      glowLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(glowPulse, { toValue: 0.92, duration: 1500, useNativeDriver: true }),
          Animated.timing(glowPulse, { toValue: 0.35, duration: 1500, useNativeDriver: true }),
        ])
      );
      floatLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(artworkFloat, {
            toValue: -5,
            duration: 2100,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(artworkFloat, {
            toValue: 3,
            duration: 2100,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ])
      );
      glowLoop.start();
      floatLoop.start();
    } else {
      Animated.timing(glowPulse, { toValue: 0.2, duration: 300, useNativeDriver: true }).start();
      Animated.spring(artworkFloat, { toValue: 0, tension: 60, friction: 8, useNativeDriver: true }).start();
    }
    return () => {
      glowLoop?.stop();
      floatLoop?.stop();
    };
  }, [isPlaying, glowPulse, artworkFloat]);

  // Dual expanding ripple rings around the central Play/Pause controller
  useEffect(() => {
    if (!isPlaying) {
      pulseRing1.setValue(0);
      pulseRing2.setValue(0);
      return undefined;
    }

    const createRipple = (anim, delayMs) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delayMs),
          Animated.timing(anim, {
            toValue: 1,
            duration: 1800,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(anim, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ])
      );

    const r1 = createRipple(pulseRing1, 0);
    const r2 = createRipple(pulseRing2, 900);
    r1.start();
    r2.start();

    return () => {
      r1.stop();
      r2.stop();
    };
  }, [isPlaying, pulseRing1, pulseRing2]);

  // Spinning vinyl disc badge while playing
  useEffect(() => {
    if (!isPlaying) return undefined;
    vinylSpin.setValue(0);
    const loop = Animated.loop(
      Animated.timing(vinylSpin, {
        toValue: 1,
        duration: 5000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [isPlaying, vinylSpin]);

  // Scale artwork on play/pause
  useEffect(() => {
    Animated.spring(artworkScale, {
      toValue: isPlaying ? 1 : 0.93,
      tension: 55,
      friction: 8,
      useNativeDriver: true,
    }).start();
  }, [isPlaying, artworkScale]);

  // Entrance pop & tilt when track changes
  useEffect(() => {
    artworkEntry.setValue(0.9);
    Animated.parallel([
      Animated.spring(artworkEntry, { toValue: 1, tension: 70, friction: 7, useNativeDriver: true }),
      Animated.sequence([
        Animated.timing(artworkTilt, { toValue: 1, duration: 160, useNativeDriver: true }),
        Animated.spring(artworkTilt, { toValue: 0, speed: 16, bounciness: 8, useNativeDriver: true }),
      ]),
    ]).start();
  }, [currentTrack?.id, artworkTilt, artworkEntry]);

  const loadLyrics = useCallback(async () => {
    if (!currentTrack) return;
    setLyricsLoading(true);
    try {
      const res = await musicAPI.getLyrics({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        duration: currentTrack.duration,
      });
      if (res?.found && res?.lyrics) {
        setLyricsData(res.lyrics);
      } else {
        setLyricsData(null);
      }
    } catch {
      setLyricsData(null);
    } finally {
      setLyricsLoading(false);
    }
  }, [currentTrack]);

  useEffect(() => {
    if (!currentTrack?.id) return;

    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setIsDownloaded(false);
      setLyricsData(null);

      if (isAuthenticated) {
        favoritesAPI.check(currentTrack.id)
          .then((r) => { if (!cancelled) setIsFavorite(r?.isFavorite || false); })
          .catch(() => { if (!cancelled) setIsFavorite(false); });
      } else {
        setIsFavorite(false);
      }

      isTrackDownloaded(currentTrack.id)
        .then((res) => { if (!cancelled) setIsDownloaded(res); })
        .catch(() => { if (!cancelled) setIsDownloaded(false); });

      loadLyrics();
    });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, isAuthenticated, loadLyrics]);

  const handleDownload = async () => {
    if (!currentTrack || isDownloading) return;
    if (isDownloaded) {
      showAlert('Already Downloaded', `"${currentTrack.title}" is already stored on your device.`);
      return;
    }

    setIsDownloading(true);
    setDownloadProgress(0);
    try {
      const saved = await downloadSong(currentTrack, (prog) => {
        setDownloadProgress(prog);
      });
      if (saved) {
        setIsDownloaded(true);
      }
    } finally {
      setIsDownloading(false);
    }
  };

  const toggleFavorite = async () => {
    if (!currentTrack) return;
    if (!isAuthenticated) {
      showAlert('Sign In Required', 'Log in to save favorites to your profile.');
      return;
    }
    Animated.sequence([
      Animated.timing(favScaleAnim, { toValue: 1.4, duration: 100, useNativeDriver: true }),
      Animated.spring(favScaleAnim, { toValue: 1, tension: 120, friction: 5, useNativeDriver: true }),
    ]).start();
    try {
      if (isFavorite) {
        await favoritesAPI.remove(currentTrack.id);
        setIsFavorite(false);
      } else {
        await favoritesAPI.add(currentTrack);
        setIsFavorite(true);
      }
    } catch (err) {
      showAlert('Notice', err?.message || 'Could not update favorites. Please try again.');
    }
  };

  const handleTogglePlay = () => {
    Animated.sequence([
      Animated.timing(playBtnScale, { toValue: 0.86, duration: 70, useNativeDriver: true }),
      Animated.spring(playBtnScale, { toValue: 1, tension: 120, friction: 5, useNativeDriver: true }),
    ]).start();
    togglePlayPause();
  };

  const handleSkipPrev = () => {
    Animated.sequence([
      Animated.timing(prevNudge, { toValue: -7, duration: 75, useNativeDriver: true }),
      Animated.spring(prevNudge, { toValue: 0, tension: 140, friction: 6, useNativeDriver: true }),
    ]).start();
    skipPrevious();
  };

  const handleSkipNext = () => {
    Animated.sequence([
      Animated.timing(nextNudge, { toValue: 7, duration: 75, useNativeDriver: true }),
      Animated.spring(nextNudge, { toValue: 0, tension: 140, friction: 6, useNativeDriver: true }),
    ]).start();
    skipNext();
  };

  const handleToggleShuffle = () => {
    Animated.sequence([
      Animated.timing(shuffleScale, { toValue: 1.32, duration: 90, useNativeDriver: true }),
      Animated.spring(shuffleScale, { toValue: 1, tension: 130, friction: 5, useNativeDriver: true }),
    ]).start();
    toggleShuffle();
  };

  const handleCycleRepeat = () => {
    Animated.sequence([
      Animated.timing(repeatScale, { toValue: 1.32, duration: 90, useNativeDriver: true }),
      Animated.spring(repeatScale, { toValue: 1, tension: 130, friction: 5, useNativeDriver: true }),
    ]).start();
    cycleRepeat();
  };

  const handleTabSwitch = () => {
    tabFadeAnim.setValue(0.35);
    setActiveTab((prev) => (prev === 'lyrics' ? 'artwork' : 'lyrics'));
    Animated.timing(tabFadeAnim, {
      toValue: 1,
      duration: 240,
      useNativeDriver: true,
    }).start();
  };

  const handleShare = async () => {
    if (!currentTrack) return;
    try {
      await Share.share({
        message: `Listening to "${currentTrack.title}" by ${currentTrack.artist} on VibeStream!`,
        title: currentTrack.title,
      });
    } catch {}
  };

  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const safePosition = Number.isFinite(position) && position > 0 ? position : 0;
  const progress = safeDuration > 0 ? safePosition / safeDuration : 0;
  const rawProgress = isSeeking ? seekValue : progress;
  const displayProgress = Number.isFinite(rawProgress) ? Math.min(Math.max(rawProgress, 0), 1) : 0;
  const seekBy = (offsetMs) => {
    if (safeDuration <= 0) return;
    const currentPosition = isSeeking ? displayProgress * safeDuration : safePosition;
    seekTo(Math.min(safeDuration, Math.max(0, currentPosition + offsetMs)));
  };

  const repeatColor = repeatMode === REPEAT_MODES.OFF ? Colors.textMuted : Colors.primary;
  const sourceInfo = currentTrack?.source ? (SOURCE_LABELS[currentTrack.source] || SOURCE_LABELS.saavn) : null;
  const vinylSpinDeg = vinylSpin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  if (!currentTrack) {
    return (
      <View style={[styles.screen, styles.center]}>
        <LinearGradient
          colors={[Colors.primaryDark + '60', Colors.bg]}
          style={StyleSheet.absoluteFill}
        />
        <Ionicons name="musical-notes" size={64} color={Colors.textMuted} />
        <Text style={styles.noTrack}>No track playing</Text>
        <TouchableOpacity style={styles.backBtn} onPress={() => setShowQueue(true)}>
          <Text style={styles.backBtnText}>View queue</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Text style={styles.backBtnText}>Go back</Text>
        </TouchableOpacity>
        <QueueSheet visible={showQueue} onClose={() => setShowQueue(false)} />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="light-content" />

      <MusicBackdrop isPlaying={isPlaying} />

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(insets.top + 6, 36),
            paddingBottom: Math.max(insets.bottom, 10),
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn}>
            <Ionicons name="chevron-down" size={26} color={Colors.textPrimary} />
          </TouchableOpacity>

          <View style={styles.headerCenter}>
            <View style={styles.nowPlayingRow}>
              {isPlaying && (
                <Animated.View style={{ transform: [{ rotate: vinylSpinDeg }] }}>
                  <Ionicons name="disc" size={13} color={Colors.primary} />
                </Animated.View>
              )}
              <Text style={styles.nowPlayingLabel}>NOW PLAYING</Text>
            </View>
            <Text style={styles.albumName} numberOfLines={1}>
              {currentTrack.album || currentTrack.genre || 'Song'}
            </Text>
          </View>

          {/* Toggle between Song view & Full-Screen Lyrics view */}
          <TouchableOpacity
            style={[styles.lyricsToggleBtn, activeTab === 'lyrics' && styles.lyricsToggleActive]}
            onPress={handleTabSwitch}
            activeOpacity={0.7}
          >
            <Ionicons
              name={activeTab === 'lyrics' ? 'musical-notes' : 'text'}
              size={18}
              color={activeTab === 'lyrics' ? Colors.textInverse : Colors.primaryLight}
            />
            <Text style={[styles.lyricsToggleText, activeTab === 'lyrics' && styles.lyricsToggleTextActive]}>
              {activeTab === 'lyrics' ? 'Cover' : 'Lyrics'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Error Notification Banner if any */}
        {error && (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle" size={16} color={Colors.error} />
            <Text style={styles.errorText} numberOfLines={2}>{error}</Text>
          </View>
        )}

        {/* Main Content: Lyrics View or Album Artwork View */}
        <Animated.View style={{ opacity: tabFadeAnim }}>
          {activeTab === 'lyrics' ? (
            <View style={styles.lyricsContainer}>
              <SpotifyLyricsView
                lyricsData={lyricsData}
                currentTimeMs={safePosition}
                isLoading={lyricsLoading}
                onSeekTo={(ms) => seekTo(ms)}
                onRetry={loadLyrics}
              />
            </View>
          ) : (
            <View>
              {/* Artwork with Glow & Floating Animation */}
              <View style={styles.artworkWrap}>
                <Animated.View
                  style={[
                    styles.glowHalo,
                    {
                      opacity: isPlaying ? glowPulse : 0.2,
                      transform: [{ scale: artworkScale }, { translateY: artworkFloat }],
                    },
                  ]}
                />
                <Animated.View
                  style={[
                    styles.artworkContainer,
                    {
                      transform: [
                        { scale: Animated.multiply(artworkScale, artworkEntry) },
                        { translateY: artworkFloat },
                        { rotate: artworkTilt.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '1.8deg'] }) },
                      ],
                    },
                  ]}
                >
                  {currentTrack.artworkUrl ? (
                    <Image source={{ uri: currentTrack.artworkUrl }} style={styles.artwork} cachePolicy="memory-disk" transition={300} />
                  ) : (
                    <LinearGradient
                      colors={[Colors.primary, Colors.accent]}
                      style={[styles.artwork, styles.artworkFallback]}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                    >
                      <Ionicons name="musical-notes" size={80} color={Colors.textInverse} />
                    </LinearGradient>
                  )}
                </Animated.View>
              </View>

              {/* Track Title, Artist, & Favorite */}
              <View style={styles.trackInfo}>
                <View style={styles.trackInfoRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.trackTitle} numberOfLines={2}>
                      {currentTrack.title}
                    </Text>
                    <Text style={styles.trackArtist} numberOfLines={1}>
                      {currentTrack.artist || 'Unknown Artist'}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={toggleFavorite} style={styles.favBtn} activeOpacity={0.8}>
                    <Animated.View style={{ transform: [{ scale: favScaleAnim }] }}>
                      <Ionicons
                        name={isFavorite ? 'heart' : 'heart-outline'}
                        size={28}
                        color={isFavorite ? Colors.accent : Colors.textMuted}
                      />
                    </Animated.View>
                  </TouchableOpacity>
                </View>

                {/* Source Badge + Live Animated Equalizer Strip */}
                <View style={styles.badgeVisualizerRow}>
                  {sourceInfo ? (
                    <View style={[styles.sourceBadge, { borderColor: sourceInfo.color + '60' }]}>
                      <Ionicons name="sparkles" size={12} color={sourceInfo.color} />
                      <Text style={[styles.sourceText, { color: sourceInfo.color }]}>
                        {sourceInfo.label}
                      </Text>
                    </View>
                  ) : <View />}
                  <PlayerVisualizer isPlaying={isPlaying} />
                </View>
              </View>
            </View>
          )}
        </Animated.View>

        {/* Playback Slider */}
        <View style={styles.progressSection}>
          <Slider
            style={styles.slider}
            minimumValue={0}
            maximumValue={1}
            value={displayProgress}
            onSlidingStart={() => setIsSeeking(true)}
            onValueChange={(val) => setSeekValue(Number.isFinite(val) ? val : 0)}
            onSlidingComplete={(val) => {
              setIsSeeking(false);
              const validVal = Number.isFinite(val) ? val : 0;
              seekTo(validVal * safeDuration);
            }}
            minimumTrackTintColor={Colors.primary}
            maximumTrackTintColor="rgba(255,255,255,0.15)"
            thumbTintColor={Colors.white}
          />
          <View style={styles.timeRow}>
            <Text style={styles.time}>
              {formatTime(isSeeking ? seekValue * safeDuration : safePosition)}
            </Text>
            <View style={styles.seekQuickControls}>
              <TouchableOpacity
                style={styles.seekQuickButton}
                onPress={() => seekBy(-10000)}
                disabled={safeDuration <= 0}
                accessibilityRole="button"
                accessibilityLabel="Rewind 10 seconds"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.seekQuickText}>-10</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.seekQuickButton}
                onPress={() => seekBy(10000)}
                disabled={safeDuration <= 0}
                accessibilityRole="button"
                accessibilityLabel="Forward 10 seconds"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.seekQuickText}>+10</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.time}>{formatTime(safeDuration)}</Text>
          </View>
        </View>

        {/* Animated Controls */}
        <View style={styles.controls}>
          <TouchableOpacity
            onPress={handleToggleShuffle}
            style={styles.sideBtn}
            accessibilityRole="button"
            accessibilityLabel={isShuffle ? 'Disable shuffle' : 'Enable shuffle'}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            activeOpacity={0.65}
          >
            <Animated.View style={{ transform: [{ scale: shuffleScale }] }}>
              <Ionicons
                name="shuffle"
                size={22}
                color={isShuffle ? Colors.primary : Colors.textMuted}
              />
            </Animated.View>
            {isShuffle && <View style={styles.activeDot} />}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={handleSkipPrev}
            style={styles.skipBtn}
            accessibilityRole="button"
            accessibilityLabel="Previous track or restart current track"
            hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
            activeOpacity={0.65}
          >
            <Animated.View style={{ transform: [{ translateX: prevNudge }] }}>
              <Ionicons name="play-skip-back" size={28} color={Colors.textPrimary} />
            </Animated.View>
          </TouchableOpacity>

          <View style={styles.playBtnCenterWrap}>
            {isPlaying && (
              <>
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.playPulseRing,
                    {
                      opacity: pulseRing1.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.45, 0.25, 0] }),
                      transform: [{ scale: pulseRing1.interpolate({ inputRange: [0, 1], outputRange: [1, 1.48] }) }],
                    },
                  ]}
                />
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.playPulseRing,
                    styles.playPulseRingAccent,
                    {
                      opacity: pulseRing2.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.4, 0.2, 0] }),
                      transform: [{ scale: pulseRing2.interpolate({ inputRange: [0, 1], outputRange: [1, 1.48] }) }],
                    },
                  ]}
                />
              </>
            )}

            <Animated.View style={{ transform: [{ scale: playBtnScale }] }}>
              <TouchableOpacity
                onPress={handleTogglePlay}
                style={styles.playBtn}
                accessibilityRole="button"
                accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
                activeOpacity={0.75}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <LinearGradient
                  colors={[Colors.primary, Colors.accent]}
                  style={styles.playBtnGradient}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                >
                  {isLoading ? (
                    <ActivityIndicator size="small" color={Colors.textInverse} />
                  ) : (
                    <Ionicons
                      name={isPlaying ? 'pause' : 'play'}
                      size={30}
                      color={Colors.textInverse}
                    />
                  )}
                </LinearGradient>
              </TouchableOpacity>
            </Animated.View>
          </View>

          <TouchableOpacity
            onPress={handleSkipNext}
            style={styles.skipBtn}
            accessibilityRole="button"
            accessibilityLabel="Next track"
            hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
            activeOpacity={0.65}
          >
            <Animated.View style={{ transform: [{ translateX: nextNudge }] }}>
              <Ionicons name="play-skip-forward" size={28} color={Colors.textPrimary} />
            </Animated.View>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={handleCycleRepeat}
            style={styles.sideBtn}
            accessibilityRole="button"
            accessibilityLabel={`Repeat ${repeatMode === REPEAT_MODES.OFF ? 'off' : repeatMode === REPEAT_MODES.ONE ? 'one track' : 'all tracks'}`}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            activeOpacity={0.65}
          >
            <Animated.View style={{ transform: [{ scale: repeatScale }] }}>
              <Ionicons name="repeat" size={22} color={repeatColor} />
            </Animated.View>
            {repeatMode === REPEAT_MODES.ONE && (
              <Text style={styles.repeatOneLabel}>1</Text>
            )}
            {repeatMode !== REPEAT_MODES.OFF && <View style={styles.activeDot} />}
          </TouchableOpacity>
        </View>

        {/* Volume */}
        <View style={styles.volumeRow}>
          <Ionicons name="volume-low" size={16} color={Colors.textMuted} />
          <Slider
            style={styles.volumeSlider}
            minimumValue={0}
            maximumValue={1}
            value={Number.isFinite(volume) ? volume : 1}
            onValueChange={(val) => setVolume(Number.isFinite(val) ? val : 1)}
            minimumTrackTintColor={Colors.primary}
            maximumTrackTintColor="rgba(255,255,255,0.15)"
            thumbTintColor={Colors.primary}
          />
          <Ionicons name="volume-high" size={16} color={Colors.textMuted} />
        </View>

        {/* Compact Bottom Actions Bar */}
        <View style={styles.bottomActions}>
          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => setShowSleepTimer(true)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.65}
          >
            <Ionicons
              name="moon-outline"
              size={20}
              color={sleepTimerMinutes > 0 ? Colors.primary : Colors.textMuted}
            />
            {sleepTimerMinutes > 0 && (
              <View style={styles.timerBadge}>
                <Text style={styles.timerBadgeText}>{sleepTimerMinutes}m</Text>
              </View>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.actionBtn, isDownloaded && styles.actionBtnActive]}
            onPress={handleDownload}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.65}
            disabled={isDownloading}
          >
            {isDownloading ? (
              <ActivityIndicator size="small" color={Colors.primaryLight} />
            ) : (
              <Ionicons
                name={isDownloaded ? 'checkmark-circle' : 'cloud-download-outline'}
                size={21}
                color={isDownloaded ? Colors.success : Colors.textMuted}
              />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => setShowAddToPlaylist(true)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.65}
          >
            <Ionicons name="add-circle-outline" size={21} color={Colors.textMuted} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionBtn}
            onPress={handleShare}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.65}
          >
            <Ionicons name="share-outline" size={20} color={Colors.textMuted} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionBtn}
            onPress={() => setShowQueue(true)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            activeOpacity={0.65}
          >
            <Ionicons name="list" size={21} color={Colors.textMuted} />
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Modals */}
      <SleepTimerModal visible={showSleepTimer} onClose={() => setShowSleepTimer(false)} />
      <QueueSheet visible={showQueue} onClose={() => setShowQueue(false)} />
      <AddToPlaylistModal
        visible={showAddToPlaylist}
        track={currentTrack}
        onClose={() => setShowAddToPlaylist(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  center: { alignItems: 'center', justifyContent: 'center', gap: Spacing.lg },
  noTrack: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.lg,
    color: Colors.textSecondary,
  },
  backBtn: {
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  backBtnText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.base,
    color: Colors.primaryLight,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.base,
    paddingBottom: Spacing.xs,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  lyricsToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 13,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgGlass,
    borderWidth: 1,
    borderColor: Colors.borderGlow,
  },
  lyricsToggleActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  lyricsToggleText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: 12,
    color: Colors.primaryLight,
  },
  lyricsToggleTextActive: {
    color: Colors.textInverse,
  },
  headerCenter: { alignItems: 'center', flex: 1, paddingHorizontal: 8 },
  nowPlayingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  nowPlayingLabel: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: 10,
    color: Colors.textMuted,
    letterSpacing: 2,
  },
  albumName: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },

  lyricsContainer: {
    height: ARTWORK_SIZE + 90,
    marginVertical: Spacing.sm,
  },

  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: Spacing.xl,
    marginTop: Spacing.xs,
    padding: Spacing.sm,
    backgroundColor: 'rgba(239,68,68,0.15)',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.3)',
  },
  errorText: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.error,
    flex: 1,
  },

  glowHalo: {
    position: 'absolute',
    width: ARTWORK_SIZE + 22,
    height: ARTWORK_SIZE + 22,
    borderRadius: Radius.xl + 11,
    backgroundColor: Colors.borderGlow,
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 28,
  },
  artworkWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.sm,
  },
  artworkContainer: {
    width: ARTWORK_SIZE,
    height: ARTWORK_SIZE,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    ...Shadow.lg,
  },
  artwork: { width: '100%', height: '100%' },
  artworkFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  trackInfo: {
    paddingHorizontal: Spacing.xl,
    marginTop: Spacing.xs,
    gap: Spacing.xs,
  },
  trackInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  trackTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.xl,
    color: Colors.textPrimary,
  },
  trackArtist: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.base,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  favBtn: {
    padding: Spacing.xs,
    marginLeft: Spacing.sm,
  },
  badgeVisualizerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  sourceBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: Radius.full,
    borderWidth: 1,
  },
  sourceText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: 10,
    letterSpacing: 0.3,
  },
  visualizerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 18,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  visualizerBar: {
    width: 3,
    height: 14,
    borderRadius: 2,
  },

  progressSection: {
    paddingHorizontal: Spacing.xl,
    marginTop: Spacing.sm,
  },
  slider: {
    width: '100%',
    height: 30,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: -2,
  },
  seekQuickControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  seekQuickButton: {
    minWidth: 40,
    height: 28,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.bgElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seekQuickText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
    color: Colors.primary,
  },
  time: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
  },

  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.xl,
    marginTop: Spacing.xs,
  },
  sideBtn: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  skipBtn: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtnCenterWrap: {
    width: 82,
    height: 82,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playPulseRing: {
    position: 'absolute',
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 2,
    borderColor: Colors.primary,
  },
  playPulseRingAccent: {
    borderColor: Colors.accent,
  },
  playBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    overflow: 'hidden',
    ...Shadow.lg,
  },
  playBtnGradient: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeDot: {
    position: 'absolute',
    bottom: 3,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: Colors.primary,
  },
  repeatOneLabel: {
    position: 'absolute',
    top: 4,
    right: 4,
    fontSize: 9,
    fontFamily: Typography.fontFamily.bold,
    color: Colors.primary,
  },

  volumeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.xl,
    marginTop: Spacing.xs,
    gap: Spacing.sm,
  },
  volumeSlider: { flex: 1, height: 26 },

  bottomActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: Spacing.xl,
    marginTop: Spacing.xs,
    paddingTop: Spacing.sm,
    paddingBottom: 2,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
  },
  actionBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.04)',
    position: 'relative',
  },
  actionBtnActive: {
    backgroundColor: 'rgba(34, 197, 94, 0.15)',
    borderWidth: 1,
    borderColor: Colors.success,
  },
  timerBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    backgroundColor: Colors.primary,
    borderRadius: 6,
    paddingHorizontal: 3,
    paddingVertical: 1,
  },
  timerBadgeText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 7,
    color: Colors.textInverse,
  },
});
