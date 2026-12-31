import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, RefreshControl, StyleSheet, TouchableOpacity, ActivityIndicator,
  Animated, Modal, AppState,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Colors, Typography, Spacing, Radius, Shadow } from '../../constants/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { musicAPI, playlistAPI, warmUpServer, setCustomApiUrl } from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { usePlayer } from '../../store/PlayerContext';
import TrackCard from '../../components/TrackCard';
import AlbumCard from '../../components/AlbumCard';
import SectionHeader from '../../components/SectionHeader';
import { TrackSkeleton, AlbumCardSkeleton } from '../../components/SkeletonLoader';
import TasteOnboardingModal, { getUserPreferences, MOODS } from '../../components/TasteOnboardingModal';
import { deduplicateTracks, getTrackDedupeTokens } from '../../utils/helpers';
import { showAlert } from '../../utils/alert';
import { downloadMultipleSongs } from '../../utils/downloader';

const CURRENT_YEAR = new Date().getFullYear();
const HOME_STALE_MS = 60 * 60 * 1000;

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 5) return 'Late night 🌙';
  if (hour < 12) return 'Good morning ☀️';
  if (hour < 17) return 'Good afternoon 🌤️';
  if (hour < 21) return 'Good evening 🌆';
  return 'Good night 🌙';
}

const HOME_LANGUAGES = [
  { id: 'all', label: '🌐 All Music', color: Colors.primary },
  { id: 'tamil', label: '🦁 Tamil Hits', color: '#F97316' },
  { id: 'telugu', label: '⚡ Telugu Hits', color: '#10B981' },
  { id: 'hindi', label: '🇮🇳 Hindi Hits', color: '#EAB308' },
  { id: 'english', label: '🌍 Global English', color: '#38BDF8' },
  { id: 'malayalam', label: '🌴 Malayalam Hits', color: '#06B6D4' },
  { id: 'punjabi', label: '🔥 Punjabi Hits', color: '#EC4899' },
  { id: 'kannada', label: '👑 Kannada Hits', color: '#8B5CF6' },
];

const ArtistChip = React.memo(function ArtistChip({ artist, onPress }) {
  const artwork = artist.artworkUrl || artist.imageUrl;
  return (
    <TouchableOpacity style={styles.artistCard} onPress={() => onPress(artist)} activeOpacity={0.8}>
      <LinearGradient
        colors={[Colors.primaryDark + '80', Colors.bgElevated]}
        style={styles.artistAvatar}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      >
        {artwork ? (
          <Image source={{ uri: artwork }} style={[StyleSheet.absoluteFill, { borderRadius: 36 }]} cachePolicy="memory-disk" transition={220} />
        ) : (
          <Text style={styles.artistInitial}>{artist.name?.[0] || 'A'}</Text>
        )}
      </LinearGradient>
      <Text style={styles.artistName} numberOfLines={2}>{artist.name}</Text>
      {artist.role && <Text style={styles.artistEra}>{artist.role}</Text>}
    </TouchableOpacity>
  );
});

// In-memory cache for instant tab/language switching with zero lag
const homeDataCache = {};

export default function HomeScreen() {
  const { user, isAuthenticated } = useAuth();
  const { loadAndPlay } = usePlayer();
  const router = useRouter();

  const [selectedLang, setSelectedLang] = useState('all');
  const [trending, setTrending] = useState([]);
  const [livePlaylists, setLivePlaylists] = useState([]);
  const [activeLivePlaylist, setActiveLivePlaylist] = useState(null);
  const [savingLivePlaylist, setSavingLivePlaylist] = useState(false);
  const [downloadingBulkKey, setDownloadingBulkKey] = useState(null);
  const [bulkDlProgress, setBulkDlProgress] = useState(null);
  const [popularAlbums, setPopularAlbums] = useState([]);
  const [tamilHits, setTamilHits] = useState([]);
  const [tamilClassics, setTamilClassics] = useState([]);
  const [teluguHits, setTeluguHits] = useState([]);
  const [teluguClassics, setTeluguClassics] = useState([]);
  const [hindiHits, setHindiHits] = useState([]);
  const [hindiClassics, setHindiClassics] = useState([]);
  const [englishHits, setEnglishHits] = useState([]);
  const [malayalamHits, setMalayalamHits] = useState([]);
  const [punjabiHits, setPunjabiHits] = useState([]);
  const [kannadaHits, setKannadaHits] = useState([]);
  const [artists, setArtists] = useState([]);
  
  // Personalized Recommendations based on User's Taste Questionnaire
  const [, setRecommendedTracks] = useState([]);
  const [showTasteModal, setShowTasteModal] = useState(false);

  // Interactive Mood Recommendations (Sad, Love, Happy, Chill, Party, Workout, Rain, Devotional, Mix)
  const [activeMood, setActiveMood] = useState('romantic');
  const [moodTracks, setMoodTracks] = useState([]);
  const [moodLoading, setMoodLoading] = useState(false);
  const moodRequestIdRef = useRef(0);

  // Restore saved active mood on mount
  useEffect(() => {
    AsyncStorage.getItem('@vibestream_user_active_mood').then((saved) => {
      if (saved) setActiveMood(saved);
    });
  }, []);

  const fetchMoodRecommendations = useCallback(async (moodId, langId) => {
    const requestId = ++moodRequestIdRef.current;
    const language = (langId || 'all').toLowerCase();
    setMoodLoading(true);
    setMoodTracks([]);

    let list = [];
    try {
      try {
        const res = await musicAPI.getMoodRecommendations(moodId, language, 30);
        if (Array.isArray(res?.tracks)) list = res.tracks;
      } catch (error) {
        console.warn('Mood recommendations request failed; trying search fallback:', error?.message || error);
      }

      if (!list.length) {
        const moodObj = MOODS.find((m) => m.id === moodId) || MOODS[0];
        const langPrefix = language !== 'all' ? `${language} ` : '';
        try {
          const searchRes = await musicAPI.search(
            `${langPrefix}${moodObj.query}`,
            'tracks',
            30,
            1,
            language,
            'saavn'
          );
          list = Array.isArray(searchRes?.results) ? searchRes.results : [];
        } catch (error) {
          console.warn('Mood search fallback failed:', error?.message || error);
        }
      }

      if (!list.length && language !== 'all') {
        try {
          const trending = await musicAPI.getTrending(30, language);
          list = Array.isArray(trending?.tracks) ? trending.tracks : [];
        } catch (error) {
          console.warn('Language-specific mood fallback failed:', error?.message || error);
        }
      }

      if (requestId !== moodRequestIdRef.current) return;
      const matchingTracks = language === 'all'
        ? list
        : list.filter((track) => track?.language?.toLowerCase() === language);
      setMoodTracks(deduplicateTracks(matchingTracks));
    } catch (error) {
      if (requestId === moodRequestIdRef.current) {
        setMoodTracks([]);
        console.warn('Could not load mood recommendations:', error?.message || error);
      }
    } finally {
      if (requestId === moodRequestIdRef.current) setMoodLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Start async recommendations for this mood.
    fetchMoodRecommendations(activeMood, selectedLang);
    return () => {
      moodRequestIdRef.current += 1;
    };
  }, [activeMood, selectedLang, fetchMoodRecommendations]);

  const handleMoodSelect = (moodId) => {
    setActiveMood(moodId);
    AsyncStorage.setItem('@vibestream_user_active_mood', moodId).catch(() => {});
  };

  const fetchPersonalizedRecommendations = useCallback(async (pref) => {
    if (!pref) return;
    try {
      const langs = pref.languages || ['all'];
      const moods = pref.moods || ['happy'];
      const primaryLang = langs[0] === 'all' ? 'hindi' : langs[0];
      const moodObj = MOODS.find((m) => moods.includes(m.id)) || MOODS[0];
      const query = `${primaryLang} ${moodObj.query}`;

      const res = await musicAPI.search(query, 'tracks', 40, 1, primaryLang, 'saavn');
      const list = res?.results || [];
      const trendKeys = new Set();
      const trendIds = new Set();
      trending.forEach((t) => {
        if (t?.id) trendIds.add(t.id);
        getTrackDedupeTokens(t).forEach((tok) => trendKeys.add(tok));
      });
      setRecommendedTracks(deduplicateTracks(list, trendKeys, trendIds));
    } catch {}
  }, [trending]);

  useEffect(() => {
    getUserPreferences().then((pref) => {
      if (pref) {
        fetchPersonalizedRecommendations(pref);
      } else {
        setShowTasteModal(true);
      }
    });
  }, [user, fetchPersonalizedRecommendations]);

  // Extended Songs Feed with Windowing for Silk-Smooth Scrolling
  const [feedTracks, setFeedTracks] = useState([]);
  const [feedPage, setFeedPage] = useState(1);
  const [visibleFeedCount, setVisibleFeedCount] = useState(25);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);

  const [loading, setLoading] = useState(!homeDataCache[selectedLang]);
  const [wakingServer, setWakingServer] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const fetchGenerationRef = useRef(0);

  // Restore cache on launch for 0ms instant display
  useEffect(() => {
    AsyncStorage.getItem('@vibestream_home_cache').then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          Object.assign(homeDataCache, parsed);
          if (parsed[selectedLang] && !trending.length) {
            const c = parsed[selectedLang];
            setTrending(c.trending || []);
            setLivePlaylists(c.livePlaylists || []);
            setPopularAlbums(c.popularAlbums || []);
            setArtists(c.artists || []);
            setTamilHits(c.tamilHits || []);
            setTamilClassics(c.tamilClassics || []);
            setTeluguHits(c.teluguHits || []);
            setTeluguClassics(c.teluguClassics || []);
            setHindiHits(c.hindiHits || []);
            setHindiClassics(c.hindiClassics || []);
            setEnglishHits(c.englishHits || []);
            setMalayalamHits(c.malayalamHits || []);
            setPunjabiHits(c.punjabiHits || []);
            setKannadaHits(c.kannadaHits || []);
            setFeedTracks(c.feedTracks || []);
            setLoading(false);
          }
        } catch {}
      }
    });
  }, [selectedLang, trending.length]);

  const currentMoodObj = MOODS.find((m) => m.id === activeMood) || MOODS[0];

  const [scrollY] = useState(() => new Animated.Value(0));
  const [headerEntrance] = useState(() => new Animated.Value(0));
  const headerOpacity = scrollY.interpolate({
    inputRange: [0, 80],
    outputRange: [1, 0.95],
    extrapolate: 'clamp',
  });

  useEffect(() => {
    Animated.spring(headerEntrance, {
      toValue: 1,
      tension: 55,
      friction: 9,
      useNativeDriver: true,
    }).start();
  }, [headerEntrance]);

  const getFeedQuery = (lang) => {
    if (lang === 'tamil') return 'All Tamil Songs Anirudh Rahman Ilaiyaraaja';
    if (lang === 'telugu') return 'All Telugu Songs Tollywood DSP Thaman';
    if (lang === 'hindi') return 'All Hindi Songs Bollywood Arijit Kishore';
    if (lang === 'english') return 'All English Pop Rock Billboard Hits';
    if (lang === 'malayalam') return 'All Malayalam Songs Sushin Hesham Jakes';
    if (lang === 'punjabi') return 'All Punjabi Songs Diljit Karan Aujla';
    if (lang === 'kannada') return 'All Kannada Songs Ravi Basrur KGF';
    return 'Trending Songs Hits Worldwide';
  };

  const fetchHomeData = useCallback(async (lang = selectedLang, forceRefresh = false) => {
    const fetchGeneration = ++fetchGenerationRef.current;
    try {
      setFeedPage(1);
      setVisibleFeedCount(25);
      setHasMore(true);

      // Instant hydration from cache if available (0ms loading lag!)
      if (homeDataCache[lang] && !forceRefresh) {
        const c = homeDataCache[lang];
        setTrending(c.trending || []);
        setLivePlaylists(c.livePlaylists || []);
        setPopularAlbums(c.popularAlbums || []);
        setArtists(c.artists || []);
        setTamilHits(c.tamilHits || []);
        setTamilClassics(c.tamilClassics || []);
        setTeluguHits(c.teluguHits || []);
        setTeluguClassics(c.teluguClassics || []);
        setHindiHits(c.hindiHits || []);
        setHindiClassics(c.hindiClassics || []);
        setEnglishHits(c.englishHits || []);
        setMalayalamHits(c.malayalamHits || []);
        setPunjabiHits(c.punjabiHits || []);
        setKannadaHits(c.kannadaHits || []);
        setFeedTracks(c.feedTracks || []);
        setLoading(false);
      } else {
        // Wake cloud container before sending parallel requests so cold starts never fail
        const wakeNoticeTimer = setTimeout(() => {
          if (fetchGeneration === fetchGenerationRef.current) {
            setWakingServer(true);
          }
        }, 2500);
        warmUpServer(25000).finally(() => {
          clearTimeout(wakeNoticeTimer);
          if (fetchGeneration === fetchGenerationRef.current) setWakingServer(false);
        });
      }

      if (fetchGeneration !== fetchGenerationRef.current) return;

      // Wave 1: Load core Homepage sections first (prevents thundering-herd overload on cold start)
      // Draw trending songs as soon as they arrive; slower sections fill in afterwards
      const trendingRequest = musicAPI.getTrending(40, lang);
      trendingRequest.then((res) => {
        if (fetchGeneration !== fetchGenerationRef.current || !res?.tracks?.length) return;
        setTrending(deduplicateTracks(res.tracks));
        setLoading(false);
      }).catch(() => {});

      const wave1Results = await Promise.allSettled([
        trendingRequest,
        musicAPI.getLivePlaylists(lang, forceRefresh),
        musicAPI.getPopularAlbums(12, lang),
        musicAPI.getPopularArtists(18),
        musicAPI.search(getFeedQuery(lang), 'tracks', 80, 1, lang, 'saavn'),
      ]);

      if (fetchGeneration !== fetchGenerationRef.current) return;

      const [trendingRes, livePlaylistsRes, albumsRes, artistsRes, feedRes] = wave1Results;

      const globalSeenKeys = new Set();
      const globalSeenIds = new Set();
      const dedupeSection = (items) => deduplicateTracks(items, globalSeenKeys, globalSeenIds);

      let cleanTrending = dedupeSection(trendingRes.status === 'fulfilled' ? trendingRes.value?.tracks || [] : []);
      const cleanLivePlaylists = livePlaylistsRes?.status === 'fulfilled' ? livePlaylistsRes.value?.playlists || [] : [];
      const cleanAlbums = albumsRes.status === 'fulfilled' ? albumsRes.value?.albums || [] : [];
      const cleanArtists = artistsRes.status === 'fulfilled' ? artistsRes.value?.artists || [] : [];
      const cleanFeed = dedupeSection(feedRes.status === 'fulfilled' ? feedRes.value?.results || [] : []);

      // If primary trending endpoint returned empty while search feed succeeded, keep trending populated
      if (cleanTrending.length === 0 && cleanFeed.length > 0) {
        cleanTrending = cleanFeed.slice(0, 20);
      }

      if (cleanTrending.length > 0) setTrending(cleanTrending);
      if (cleanLivePlaylists.length > 0) setLivePlaylists(cleanLivePlaylists);
      if (cleanAlbums.length > 0) setPopularAlbums(cleanAlbums);
      if (cleanArtists.length > 0) setArtists(cleanArtists);
      if (cleanFeed.length > 0) setFeedTracks(cleanFeed);

      // Show the first sections now instead of waiting for every language carousel
      if (cleanTrending.length > 0 || cleanFeed.length > 0) setLoading(false);

      // Wave 2: Load only the carousels the selected language needs
      const forLang = (id, request) => (lang === 'all' || lang === id ? request() : Promise.resolve({ results: [] }));
      const wave2Results = await Promise.allSettled([
        forLang('tamil', () => musicAPI.getNewReleases(40, 'tamil').then((r) => ({ results: r?.tracks || [] }))),
        forLang('tamil', () => musicAPI.search('Classic Tamil Old 80s 90s Ilaiyaraaja SPB', 'tracks', 40, 1, 'tamil', 'saavn')),
        forLang('telugu', () => musicAPI.search(`Latest Telugu Songs ${CURRENT_YEAR} Pushpa 2 Devara Tollywood`, 'tracks', 40, 1, 'telugu', 'saavn')),
        forLang('telugu', () => musicAPI.search('Classic Telugu Songs SPB Ilaiyaraaja Old', 'tracks', 40, 1, 'telugu', 'saavn')),
        forLang('hindi', () => musicAPI.search(`Latest Bollywood Hits ${CURRENT_YEAR} Stree 2 Tauba Tauba Arijit`, 'tracks', 40, 1, 'hindi', 'saavn')),
        forLang('hindi', () => musicAPI.search('Old Hindi Songs Kishore Kumar RD Burman', 'tracks', 40, 1, 'hindi', 'saavn')),
        forLang('english', () => musicAPI.search(`Global Pop English Hits ${CURRENT_YEAR} Sabrina Billie Bruno`, 'tracks', 40, 1, 'english', 'saavn')),
        forLang('malayalam', () => musicAPI.search(`Latest Malayalam Songs ${CURRENT_YEAR} Aavesham Premalu Sushin`, 'tracks', 40, 1, 'malayalam', 'saavn')),
        forLang('punjabi', () => musicAPI.search(`Latest Punjabi Hits ${CURRENT_YEAR} Karan Aujla Diljit Dosanjh`, 'tracks', 40, 1, 'punjabi', 'saavn')),
        forLang('kannada', () => musicAPI.search(`Latest Kannada Songs ${CURRENT_YEAR} KGF Kantara Ravi Basrur`, 'tracks', 40, 1, 'kannada', 'saavn')),
      ]);

      if (fetchGeneration !== fetchGenerationRef.current) return;

      const [
        tamilRes, tamilClassicsRes,
        teluguRes, teluguClassicsRes,
        hindiRes, hindiClassicsRes,
        englishRes,
        malayalamRes,
        punjabiRes,
        kannadaRes,
      ] = wave2Results;

      const cleanTamilHits = dedupeSection(tamilRes.status === 'fulfilled' ? tamilRes.value?.results || [] : []);
      const cleanTamilClassics = dedupeSection(tamilClassicsRes.status === 'fulfilled' ? tamilClassicsRes.value?.results || [] : []);
      const cleanTeluguHits = dedupeSection(teluguRes.status === 'fulfilled' ? teluguRes.value?.results || [] : []);
      const cleanTeluguClassics = dedupeSection(teluguClassicsRes.status === 'fulfilled' ? teluguClassicsRes.value?.results || [] : []);
      const cleanHindiHits = dedupeSection(hindiRes.status === 'fulfilled' ? hindiRes.value?.results || [] : []);
      const cleanHindiClassics = dedupeSection(hindiClassicsRes.status === 'fulfilled' ? hindiClassicsRes.value?.results || [] : []);
      const cleanEnglishHits = dedupeSection(englishRes.status === 'fulfilled' ? englishRes.value?.results || [] : []);
      const cleanMalayalamHits = dedupeSection(malayalamRes.status === 'fulfilled' ? malayalamRes.value?.results || [] : []);
      const cleanPunjabiHits = dedupeSection(punjabiRes.status === 'fulfilled' ? punjabiRes.value?.results || [] : []);
      const cleanKannadaHits = dedupeSection(kannadaRes.status === 'fulfilled' ? kannadaRes.value?.results || [] : []);

      // Ultimate trending fallback from Wave 2 if Wave 1 trending returned 0
      if (cleanTrending.length === 0) {
        const fallbackPool = [
          ...cleanTamilHits,
          ...cleanTeluguHits,
          ...cleanHindiHits,
          ...cleanEnglishHits,
        ];
        if (fallbackPool.length > 0) {
          cleanTrending = fallbackPool.slice(0, 20);
        }
      }

      if (cleanTrending.length > 0) setTrending(cleanTrending);
      if (cleanLivePlaylists.length > 0) setLivePlaylists(cleanLivePlaylists);
      setPopularAlbums(cleanAlbums);
      setArtists(cleanArtists);
      setTamilHits(cleanTamilHits);
      setTamilClassics(cleanTamilClassics);
      setTeluguHits(cleanTeluguHits);
      setTeluguClassics(cleanTeluguClassics);
      setHindiHits(cleanHindiHits);
      setHindiClassics(cleanHindiClassics);
      setEnglishHits(cleanEnglishHits);
      setMalayalamHits(cleanMalayalamHits);
      setPunjabiHits(cleanPunjabiHits);
      setKannadaHits(cleanKannadaHits);
      setFeedTracks(cleanFeed);
      setLoading(false);

      if (cleanTrending.length > 0 || cleanFeed.length > 0) {
        homeDataCache[lang] = {
          trending: cleanTrending,
          livePlaylists: cleanLivePlaylists.length > 0 ? cleanLivePlaylists : (homeDataCache[lang]?.livePlaylists || []),
          popularAlbums: cleanAlbums,
          artists: cleanArtists,
          tamilHits: cleanTamilHits,
          tamilClassics: cleanTamilClassics,
          teluguHits: cleanTeluguHits,
          teluguClassics: cleanTeluguClassics,
          hindiHits: cleanHindiHits,
          hindiClassics: cleanHindiClassics,
          englishHits: cleanEnglishHits,
          malayalamHits: cleanMalayalamHits,
          punjabiHits: cleanPunjabiHits,
          kannadaHits: cleanKannadaHits,
          feedTracks: cleanFeed,
          cachedAt: Date.now(),
        };
        AsyncStorage.setItem('@vibestream_home_cache', JSON.stringify(homeDataCache)).catch(() => {});
      }
    } catch (e) {
      if (fetchGeneration === fetchGenerationRef.current) {
        console.warn('Home fetch error:', e.message);
      }
    } finally {
      if (fetchGeneration === fetchGenerationRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [selectedLang]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Hydrate cached data before the network refresh.
    fetchHomeData(selectedLang);
  }, [fetchHomeData, selectedLang]);

  // Auto update: when the app comes back to the screen, reload songs older than one hour
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const cachedAt = homeDataCache[selectedLang]?.cachedAt || 0;
      if (next === 'active' && Date.now() - cachedAt > HOME_STALE_MS) fetchHomeData(selectedLang);
    });
    return () => sub.remove();
  }, [fetchHomeData, selectedLang]);

  const handleBulkDownload = useCallback(async (key, tracksList, label) => {
    const clean = Array.isArray(tracksList) ? tracksList : [];
    if (!clean.length || downloadingBulkKey) return;
    setDownloadingBulkKey(key);
    setBulkDlProgress({ completed: 0, total: clean.length });
    try {
      await downloadMultipleSongs(clean, (prog) => setBulkDlProgress(prog), { label });
    } finally {
      setDownloadingBulkKey(null);
      setBulkDlProgress(null);
    }
  }, [downloadingBulkKey]);

  const renderBulkDownloadBtn = useCallback((key, tracksList, label) => {
    const clean = Array.isArray(tracksList) ? tracksList : [];
    if (!clean.length) return null;
    const isBusy = downloadingBulkKey === key;
    return (
      <TouchableOpacity
        onPress={() => handleBulkDownload(key, clean, label)}
        disabled={Boolean(downloadingBulkKey)}
        hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          paddingHorizontal: 9,
          paddingVertical: 4,
          borderRadius: Radius.full,
          backgroundColor: Colors.primary + '1F',
          borderWidth: 1,
          borderColor: Colors.primary + '44',
        }}
        activeOpacity={0.75}
      >
        <Ionicons
          name={isBusy ? 'hourglass-outline' : 'cloud-download-outline'}
          size={13}
          color={Colors.primaryLight}
        />
        <Text style={{ fontFamily: Typography.fontFamily.semibold, fontSize: 11, color: Colors.primaryLight }}>
          {isBusy && bulkDlProgress?.total ? `${bulkDlProgress.completed}/${bulkDlProgress.total}` : 'Download All'}
        </Text>
      </TouchableOpacity>
    );
  }, [downloadingBulkKey, bulkDlProgress, handleBulkDownload]);

  const saveLivePlaylistToLibrary = async (livePl) => {
    if (!livePl) return;
    if (!isAuthenticated) {
      setActiveLivePlaylist(null);
      router.push('/auth/login');
      return;
    }
    setSavingLivePlaylist(true);
    try {
      await playlistAPI.saveImported({
        name: livePl.title,
        description: livePl.subtitle || 'Auto-updating live trending playlist',
        sourceType: livePl.source || 'live',
        sourceQuery: livePl.sourceQuery || livePl.title,
        autoUpdate: true,
        coverImage: livePl.coverImage || livePl.tracks?.[0]?.artworkUrl || null,
        tracks: livePl.tracks || [],
      });
      setActiveLivePlaylist(null);
      showAlert('Saved Playlist', `"${livePl.title}" added to My Library with Auto-Update enabled!`);
    } catch (e) {
      showAlert('Error', e?.message || 'Could not save playlist');
    } finally {
      setSavingLivePlaylist(false);
    }
  };

  const onRefresh = () => {
    setRefreshing(true);
    fetchHomeData(selectedLang, true);
  };

  const handleLanguageSelect = (langId) => {
    setSelectedLang(langId);
    setLoading(true);
  };

  const loadMoreFeedTracks = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const nextPage = feedPage + 1;
      const res = await musicAPI.search(getFeedQuery(selectedLang), 'tracks', 100, nextPage, selectedLang, 'saavn');
      const newItems = res?.results || [];
      if (newItems.length === 0) {
        setHasMore(false);
      } else {
        setFeedTracks((prev) => {
          const currentKeys = new Set();
          const currentIds = new Set();
          [
            ...trending,
            ...tamilHits, ...tamilClassics,
            ...teluguHits, ...teluguClassics,
            ...hindiHits, ...hindiClassics,
            ...englishHits,
            ...malayalamHits, ...punjabiHits, ...kannadaHits,
            ...prev,
          ].forEach((t) => {
            if (t?.id) currentIds.add(t.id);
            getTrackDedupeTokens(t).forEach((tok) => currentKeys.add(tok));
          });
          const additions = deduplicateTracks(newItems, currentKeys, currentIds);
          return [...prev, ...additions];
        });
        setFeedPage(nextPage);
        setVisibleFeedCount((prev) => prev + 30);
      }
    } catch (err) {
      console.warn('Load more error:', err.message);
    } finally {
      setLoadingMore(false);
    }
  };

  const [boostingFeed, setBoostingFeed] = useState(false);

  const boostFeedTracks = async () => {
    if (boostingFeed) return;
    setBoostingFeed(true);
    try {
      const qSeeds = {
        tamil: [
          'Amaran Tamil Songs Sai Abhyankaar GV Prakash',
          'Vettaiyan Manasilaayo Rajinikanth Anirudh',
          'GOAT Greatest Of All Time Thalapathy Vijay Yuvan',
          'Aasa Kooda Sai Abhyankaar',
          'Devara Tamil Chuttamalle Anirudh',
          'Pushpa 2 The Rule Tamil Devi Sri Prasad',
          'Raayan Dhanush AR Rahman',
          'Tamil Superhits Anirudh Rahman',
          'Ilaiyaraaja 80s 90s Melodies SPB',
        ],
        telugu: [
          'Pushpa 2 The Rule Telugu DSP Allu Arjun',
          'Devara Chuttamalle Fear Song Anirudh Jr NTR',
          'Saripodhaa Sanivaaram Nani Jakes Bejoy',
          'Kalki 2898 AD Santhosh Narayanan Prabhas',
          'Guntur Kaaram Kurchi Madathapetti Thaman',
          'HanuMan GowraHari',
          'Tillu Square Radhika Ram Miriyala',
          'Telugu Tollywood Hits DSP',
          'SPB Telugu Golden Classics',
        ],
        hindi: [
          'Stree 2 Aaj Ki Raat Aayi Nai Sachin Jigar',
          'Tauba Tauba Bad Newz Karan Aujla',
          'Bhool Bhulaiyaa 3 Pitbull Diljit Dosanjh',
          'Animal Arjan Vailly Satranga Ranbir Kapoor',
          'Fighter Hrithik Roshan Vishal Shekhar',
          'Dunki O Maahi Pritam Arijit',
          `Bollywood Hits ${CURRENT_YEAR} Arijit`,
          'Kishore Kumar Lata 70s 80s',
          '90s Evergreen Bollywood Hits',
        ],
        english: [
          'Espresso Sabrina Carpenter',
          'Birds of a Feather Billie Eilish',
          'Die With A Smile Lady Gaga Bruno Mars',
          'Apt ROSE Bruno Mars',
          'Beautiful Things Benson Boone',
          'Good Luck Babe Chappell Roan',
          'Lose Control Teddy Swims',
          'Billboard Hot 100 Hits',
          'Today Top Hits Global Pop',
          'Taylor Swift The Weeknd Hits',
        ],
        malayalam: [
          'Latest Malayalam Songs Aavesham Premalu',
          'Sushin Shyam Malayalam Hits',
          'Manjummel Boys Malayalam Hits',
          'Hesham Abdul Wahab Hits',
          'Top Mollywood Superhits',
          'Malayalam Melody Hits Jakes Bejoy',
        ],
        punjabi: [
          `Latest Punjabi Hits ${CURRENT_YEAR} Karan Aujla`,
          'Diljit Dosanjh Punjabi Superhits',
          'AP Dhillon Shubh Punjabi Hits',
          'Sidhu Moose Wala Hits',
          'Punjabi Party Hits B Praak',
        ],
        kannada: [
          `Latest Kannada Songs Sandalwood ${CURRENT_YEAR}`,
          'KGF Kantara Kannada Hits',
          'Ravi Basrur Kannada Superhits',
          'Sanjith Hegde Kannada Melodies',
          'Arjun Janya Kannada Hits',
        ],
        all: [
          'Amaran Vettaiyan Tamil Hits',
          'Pushpa 2 Devara Telugu Hits',
          'Stree 2 Tauba Tauba Bollywood Hits',
          'Espresso Birds of a Feather Global Pop Hits',
          'Aavesham Manjummel Boys Malayalam Hits',
          'Diljit Karan Aujla Punjabi Hits',
          'KGF Kantara Kannada Hits',
        ],
      };
      const seeds = qSeeds[selectedLang] || qSeeds.all;
      const promises = seeds.map((s) => musicAPI.search(s, 'tracks', 60, 1, selectedLang, 'saavn'));
      const resList = await Promise.allSettled(promises);
      const newItems = resList
        .filter((r) => r.status === 'fulfilled')
        .flatMap((r) => r.value?.results || []);

      if (newItems.length > 0) {
        setFeedTracks((prev) => {
          const currentKeys = new Set();
          const currentIds = new Set();
          [
            ...trending,
            ...tamilHits, ...tamilClassics,
            ...teluguHits, ...teluguClassics,
            ...hindiHits, ...hindiClassics,
            ...englishHits,
            ...malayalamHits, ...punjabiHits, ...kannadaHits,
            ...prev,
          ].forEach((t) => {
            if (t?.id) currentIds.add(t.id);
            getTrackDedupeTokens(t).forEach((tok) => currentKeys.add(tok));
          });
          const additions = deduplicateTracks(newItems, currentKeys, currentIds);
          return [...prev, ...additions];
        });
        setVisibleFeedCount((prev) => prev + 50);
      }
    } catch (e) {
      console.warn('Boost feed error:', e.message);
    } finally {
      setBoostingFeed(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.primary} />
        }
      >
        {/* Header */}
        <Animated.View style={[styles.headerGradientWrap, { opacity: headerOpacity }]}>
          <LinearGradient
            colors={[Colors.primaryDark + 'DD', Colors.primaryDark + '80', Colors.bg + '00']}
            style={styles.headerGradient}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
          >
            <View style={styles.header}>
              <Animated.View
                style={[
                  styles.headerBrandRow,
                  {
                    opacity: headerEntrance,
                    transform: [
                      { translateY: headerEntrance.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) },
                    ],
                  },
                ]}
              >
                <Image
                  source={require('../../assets/icon.png')}
                  style={styles.headerLogoImg}
                  contentFit="contain"
                />
                <View>
                  <Text style={styles.greeting}>{getGreeting()}</Text>
                  <Text style={styles.username}>{user?.username || 'Music Lover'}</Text>
                </View>
              </Animated.View>
              <TouchableOpacity
                style={styles.avatarBtn}
                onPress={() => router.push('/(tabs)/profile')}
              >
                <LinearGradient
                  colors={[Colors.primary, Colors.accent]}
                  style={styles.avatar}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                >
                  <Text style={styles.avatarText}>
                    {(user?.username?.[0] || 'V').toUpperCase()}
                  </Text>
                </LinearGradient>
              </TouchableOpacity>
            </View>

            {/* Catalog Info Bar */}
            <View style={styles.statsBar}>
              <View style={styles.statItem}>
                <Ionicons name="musical-notes" size={12} color={Colors.primaryLight} />
                <Text style={styles.statText}>Tamil · Telugu · Hindi · English · All Songs</Text>
              </View>
              <View style={styles.statDot} />
              <View style={styles.statItem}>
                <Ionicons name="sparkles" size={12} color={Colors.warning} />
                <Text style={styles.statText}>All Eras (Old & New)</Text>
              </View>
            </View>

            {/* Language filter selector pills */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.langPillsRow}
            >
              {HOME_LANGUAGES.map((lang) => {
                const isActive = selectedLang === lang.id;
                return (
                  <TouchableOpacity
                    key={lang.id}
                    style={[
                      styles.langPill,
                      isActive && styles.langPillActive,
                      isActive && { borderColor: lang.color },
                    ]}
                    onPress={() => handleLanguageSelect(lang.id)}
                    activeOpacity={0.8}
                  >
                    {isActive && (
                      <LinearGradient
                        colors={[lang.color, Colors.primaryDark]}
                        style={StyleSheet.absoluteFill}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 0 }}
                        borderRadius={Radius.full}
                      />
                    )}
                    <Text style={[styles.langPillText, isActive && styles.langPillTextActive]}>
                      {lang.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </LinearGradient>
        </Animated.View>

        {/* Explore All Music & Languages Banner */}
        <TouchableOpacity
          style={styles.exploreBanner}
          onPress={() => router.push('/see-more')}
          activeOpacity={0.88}
        >
          <LinearGradient
            colors={[Colors.primaryDark, Colors.bgElevated]}
            style={styles.exploreBannerGrad}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          >
            <View style={styles.exploreBannerLeft}>
              <View style={styles.exploreBannerBadge}>
                <Ionicons name="sparkles" size={12} color={Colors.primaryLight} />
                <Text style={styles.exploreBannerBadgeText}>ALL-IN-ONE MUSIC HUB</Text>
              </View>
              <Text style={styles.exploreBannerTitle}>Explore All Songs & Languages</Text>
              <Text style={styles.exploreBannerSub}>
                Tamil · English · Hindi · Telugu (Old Classics & New Hits)
              </Text>
              <View style={styles.exploreLanguagesRow}>
                <View style={[styles.langChip, { borderColor: '#F97316' }]}>
                  <Text style={[styles.langChipText, { color: '#F97316' }]}>🦁 Tamil</Text>
                </View>
                <View style={[styles.langChip, { borderColor: '#38BDF8' }]}>
                  <Text style={[styles.langChipText, { color: '#38BDF8' }]}>🌍 English</Text>
                </View>
                <View style={[styles.langChip, { borderColor: '#EAB308' }]}>
                  <Text style={[styles.langChipText, { color: '#EAB308' }]}>🇮🇳 Hindi</Text>
                </View>
                <View style={[styles.langChip, { borderColor: '#10B981' }]}>
                  <Text style={[styles.langChipText, { color: '#10B981' }]}>⚡ Telugu</Text>
                </View>
              </View>
            </View>
            <View style={styles.exploreBannerRight}>
              <View style={styles.exploreActionBtn}>
                <Text style={styles.exploreActionText}>See More</Text>
                <Ionicons name="arrow-forward" size={14} color={Colors.white} />
              </View>
            </View>
          </LinearGradient>
        </TouchableOpacity>

        {/* Live Auto-Updating Playlists (YouTube, Spotify, Charts & Sid Sriram) */}
        {livePlaylists.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title="🔴 Live Auto-Updating Playlists"
              subtitle="Syncs automatically from YouTube, Spotify & Charts"
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {livePlaylists.map((pl) => (
                <TouchableOpacity
                  key={pl.id}
                  style={styles.liveCard}
                  onPress={() => setActiveLivePlaylist(pl)}
                  activeOpacity={0.85}
                >
                  <LinearGradient
                    colors={[(pl.color || Colors.primary) + '44', Colors.bgCard]}
                    style={styles.liveCardGrad}
                  >
                    <View style={styles.liveCardTopRow}>
                      <View style={[styles.liveBadge, { backgroundColor: (pl.color || Colors.primary) + '30' }]}>
                        <Text style={[styles.liveBadgeText, { color: pl.color || Colors.primaryLight }]}>{pl.badge || 'LIVE'}</Text>
                      </View>
                      <Ionicons name="sync-circle" size={16} color={pl.color || Colors.primaryLight} />
                    </View>
                    {pl.coverImage ? (
                      <Image source={{ uri: pl.coverImage }} style={styles.liveCover} cachePolicy="memory-disk" transition={220} />
                    ) : (
                      <View style={[styles.liveCover, styles.liveCoverFallback]}>
                        <Ionicons name="flame" size={28} color={pl.color || Colors.primaryLight} />
                      </View>
                    )}
                    <Text style={styles.liveTitle} numberOfLines={2}>{pl.title}</Text>
                    <Text style={styles.liveSub} numberOfLines={1}>{pl.tracks?.length || 0} songs · Auto-updating</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
                      <TouchableOpacity
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          handleBulkDownload(`live-card-${pl.id}`, pl.tracks || [], pl.title);
                        }}
                        disabled={Boolean(downloadingBulkKey) || !(pl.tracks?.length)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: Radius.full,
                          backgroundColor: Colors.primary + '22',
                          borderWidth: 1,
                          borderColor: Colors.primary + '55',
                        }}
                        activeOpacity={0.75}
                      >
                        <Ionicons
                          name={downloadingBulkKey === `live-card-${pl.id}` ? 'hourglass-outline' : 'cloud-download-outline'}
                          size={12}
                          color={Colors.primaryLight}
                        />
                        <Text style={{ fontFamily: Typography.fontFamily.semibold, fontSize: 10, color: Colors.primaryLight }}>
                          {downloadingBulkKey === `live-card-${pl.id}` && bulkDlProgress?.total
                            ? `${bulkDlProgress.completed}/${bulkDlProgress.total}`
                            : 'Download'}
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          saveLivePlaylistToLibrary(pl);
                        }}
                        disabled={savingLivePlaylist}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: Radius.full,
                          backgroundColor: Colors.bgElevated,
                          borderWidth: 1,
                          borderColor: Colors.border,
                        }}
                        activeOpacity={0.75}
                      >
                        <Ionicons name="bookmark-outline" size={12} color={Colors.textPrimary} />
                        <Text style={{ fontFamily: Typography.fontFamily.semibold, fontSize: 10, color: Colors.textPrimary }}>
                          Save
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </LinearGradient>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Interactive Mood Recommendations Section */}
        <View style={styles.section}>
          <View style={styles.recHeaderRow}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <View style={[styles.recBadge, { backgroundColor: (currentMoodObj?.color || Colors.primary) + '22' }]}>
                <Ionicons name="sparkles" size={12} color={currentMoodObj?.color || Colors.primaryLight} />
                <Text style={[styles.recBadgeText, { color: currentMoodObj?.color || Colors.primaryLight }]}>
                  CLICK A MOOD FOR INSTANT SONGS
                </Text>
              </View>
              <Text style={styles.recTitle}>{currentMoodObj?.label || '💖 Love & Romantic'}</Text>
              <Text style={styles.recSubtitle}>
                Recommended {selectedLang === 'all' ? 'Worldwide' : selectedLang.toUpperCase()} songs in this mood
              </Text>
            </View>
            {moodTracks.length > 0 && (
              <TouchableOpacity
                style={[styles.playMoodBtn, { backgroundColor: currentMoodObj?.color || Colors.primary }]}
                onPress={() => loadAndPlay(moodTracks[0], moodTracks, 0)}
                activeOpacity={0.8}
              >
                <Ionicons
                  name="play"
                  size={14}
                  color={currentMoodObj?.color === Colors.primary ? Colors.textInverse : Colors.white}
                />
                <Text
                  style={[
                    styles.playMoodBtnText,
                    currentMoodObj?.color === Colors.primary && { color: Colors.textInverse },
                  ]}
                >
                  Play Mix
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Interactive Clickable Mood Chips */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.moodPillsRow}>
            {MOODS.map((m) => {
              const isSelected = activeMood === m.id;
              return (
                <TouchableOpacity
                  key={`mood-pill-${m.id}`}
                  style={[
                    styles.moodPill,
                    isSelected && [styles.moodPillActive, { borderColor: m.color, backgroundColor: m.color + '26' }],
                  ]}
                  onPress={() => handleMoodSelect(m.id)}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.moodPillText, isSelected && { color: m.color, fontFamily: Typography.fontFamily.semibold }]}>
                    {m.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Mood Songs Cards */}
          {moodLoading ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {Array.from({ length: 4 }).map((_, i) => (
                <AlbumCardSkeleton key={`mood-skel-${i}`} />
              ))}
            </ScrollView>
          ) : moodTracks.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {moodTracks.map((track) => (
                <AlbumCard
                  key={`mood-${track.id}`}
                  item={track}
                  onPress={(t) => loadAndPlay(t, moodTracks, moodTracks.indexOf(t))}
                />
              ))}
            </ScrollView>
          ) : (
            <Text style={styles.noMoodText}>No recommendations found for this language and mood.</Text>
          )}
        </View>

        {/* Trending Now */}
        <View style={styles.section}>
          <SectionHeader
            title={selectedLang === 'tamil' ? '🦁 Trending Tamil' : selectedLang === 'telugu' ? '⚡ Trending Telugu' : selectedLang === 'hindi' ? '🇮🇳 Trending Hindi' : selectedLang === 'english' ? '🌍 Trending English' : '🔥 Trending Worldwide'}
            rightElement={renderBulkDownloadBtn('trending', trending, 'Trending Hits')}
            onSeeAll={() => router.push({ pathname: '/see-more', params: { language: selectedLang } })}
          />
          {loading ? (
            <>
              {wakingServer && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: Spacing.base, marginBottom: Spacing.sm, paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.lg, backgroundColor: Colors.primary + '18', borderWidth: 1, borderColor: Colors.primary + '33' }}>
                  <ActivityIndicator size="small" color={Colors.primaryLight} />
                  <Text style={{ flex: 1, fontFamily: Typography.fontFamily.medium, fontSize: Typography.fontSize.xs, color: Colors.primaryLight }}>
                    Connecting to VibeStream cloud server (first load may take ~20s)...
                  </Text>
                </View>
              )}
              {Array.from({ length: 5 }).map((_, i) => <TrackSkeleton key={i} />)}
            </>
          ) : trending.length > 0 ? (
            trending.slice(0, 15).map((track, i) => (
              <TrackCard key={`${track.id}-${i}`} track={track} queue={trending} index={i} />
            ))
          ) : (
            <View style={styles.emptyCard}>
              <Ionicons name="cloud-offline-outline" size={36} color={Colors.textMuted} />
              <Text style={styles.emptyTitle}>Unable to connect to server</Text>
              <Text style={styles.emptySubtitle}>
                Could not reach the VibeStream cloud server right now. Check your mobile data or Wi-Fi and tap Retry.
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
                <TouchableOpacity style={styles.retryBtn} onPress={() => fetchHomeData(selectedLang, true)} activeOpacity={0.8}>
                  <Text style={styles.retryBtnText}>🔄 Tap to Retry</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.retryBtn, { backgroundColor: Colors.bgElevated, borderWidth: 1, borderColor: Colors.border }]}
                  onPress={async () => {
                    await setCustomApiUrl(null);
                    fetchHomeData(selectedLang, true);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={styles.retryBtnText}>🌐 Official Cloud Server</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        {/* Blockbuster & Trending Albums Section */}
        {(loading || popularAlbums.length > 0) && (
          <View style={styles.section}>
            <SectionHeader
              title={
                selectedLang === 'tamil'
                  ? '💿 Kollywood & Tamil Blockbuster Albums'
                  : selectedLang === 'telugu'
                  ? '💿 Tollywood & Telugu Blockbuster Albums'
                  : selectedLang === 'hindi'
                  ? '💿 Bollywood & Hindi Blockbuster Albums'
                  : selectedLang === 'english'
                  ? '💿 Global Billboard & Pop Albums'
                  : '💿 Blockbuster & Trending Albums'
              }
              subtitle="Full original soundtrack albums · Tap to open album songs"
              onSeeAll={() => router.push({ pathname: '/(tabs)/search', params: { tab: 'albums' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {loading
                ? Array.from({ length: 4 }).map((_, i) => <AlbumCardSkeleton key={i} />)
                : popularAlbums.map((album) => (
                    <AlbumCard
                      key={album.id}
                      item={album}
                      onPress={(a) => router.push(`/album/${a.id}`)}
                    />
                  ))}
            </ScrollView>
          </View>
        )}

        {/* Top Indian & Global Artists */}
        {artists.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title="🎤 Top Indian & Global Artists"
              subtitle="Explore composers, music directors and singers"
              onSeeAll={() => router.push({ pathname: '/(tabs)/search', params: { tab: 'artists' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {artists.map((artist) => (
                <ArtistChip
                  key={artist.id}
                  artist={artist}
                  onPress={() => router.push(`/artist/${artist.id}`)}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 1. Tamil Latest Superhits Horizontal Section */}
        {tamilHits.length > 0 && selectedLang !== 'hindi' && selectedLang !== 'english' && selectedLang !== 'telugu' && (
          <View style={styles.section}>
            <SectionHeader
              title="🦁 Kollywood & Tamil Latest Hits"
              subtitle="Anirudh · AR Rahman · Harris Jayaraj · Latest Releases"
              rightElement={renderBulkDownloadBtn('tamil-hits', tamilHits, 'Tamil Latest Hits')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'tamil' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {tamilHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, tamilHits, tamilHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 2. Tamil Golden Classics Horizontal Section (Old & Evergreen) */}
        {tamilClassics.length > 0 && selectedLang !== 'hindi' && selectedLang !== 'english' && selectedLang !== 'telugu' && (
          <View style={styles.section}>
            <SectionHeader
              title="📻 Golden Tamil Classics (80s & 90s)"
              subtitle="Ilaiyaraaja · SP Balasubrahmanyam · MSV · K.J. Yesudas"
              rightElement={renderBulkDownloadBtn('tamil-classics', tamilClassics, 'Tamil Classics')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'tamil' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {tamilClassics.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, tamilClassics, tamilClassics.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 3. Telugu Latest Superhits Section */}
        {teluguHits.length > 0 && selectedLang !== 'tamil' && selectedLang !== 'hindi' && selectedLang !== 'english' && (
          <View style={styles.section}>
            <SectionHeader
              title="⚡ Tollywood & Telugu Blockbusters"
              subtitle="Devi Sri Prasad · Thaman S · Pushpa · Devara · Latest"
              rightElement={renderBulkDownloadBtn('telugu-hits', teluguHits, 'Telugu Blockbusters')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'telugu' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {teluguHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, teluguHits, teluguHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 4. Telugu Golden Classics Section */}
        {teluguClassics.length > 0 && selectedLang !== 'tamil' && selectedLang !== 'hindi' && selectedLang !== 'english' && (
          <View style={styles.section}>
            <SectionHeader
              title="🎻 Golden Telugu Classics (SPB & Ilaiyaraaja)"
              subtitle="Timeless Tollywood Evergreens"
              rightElement={renderBulkDownloadBtn('telugu-classics', teluguClassics, 'Telugu Classics')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'telugu' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {teluguClassics.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, teluguClassics, teluguClassics.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 5. Hindi & Bollywood Latest Superhits Section */}
        {hindiHits.length > 0 && selectedLang !== 'tamil' && selectedLang !== 'english' && selectedLang !== 'telugu' && (
          <View style={styles.section}>
            <SectionHeader
              title="🇮🇳 Bollywood & Hindi Blockbusters"
              subtitle="Arijit Singh · Pritam · Badshah · Latest Hits"
              rightElement={renderBulkDownloadBtn('hindi-hits', hindiHits, 'Hindi Blockbusters')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'hindi' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {hindiHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, hindiHits, hindiHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 6. Hindi Golden Retro Classics Section */}
        {hindiClassics.length > 0 && selectedLang !== 'tamil' && selectedLang !== 'english' && selectedLang !== 'telugu' && (
          <View style={styles.section}>
            <SectionHeader
              title="📻 Golden Hindi Retro & 90s Romance"
              subtitle="Kishore Kumar · Lata Mangeshkar · RD Burman · Rafi"
              rightElement={renderBulkDownloadBtn('hindi-classics', hindiClassics, 'Hindi Classics')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'hindi' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {hindiClassics.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, hindiClassics, hindiClassics.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 7. Global English Hits Section */}
        {englishHits.length > 0 && selectedLang !== 'tamil' && selectedLang !== 'hindi' && selectedLang !== 'telugu' && selectedLang !== 'malayalam' && selectedLang !== 'punjabi' && selectedLang !== 'kannada' && (
          <View style={styles.section}>
            <SectionHeader
              title="🌍 Global English Pop & Hits"
              subtitle="Taylor Swift · The Weeknd · Billboard Hot 100"
              rightElement={renderBulkDownloadBtn('english-hits', englishHits, 'English Pop Hits')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'english' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {englishHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, englishHits, englishHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 8. Mollywood & Malayalam Hits Section */}
        {malayalamHits.length > 0 && (selectedLang === 'all' || selectedLang === 'malayalam') && (
          <View style={styles.section}>
            <SectionHeader
              title="🌴 Mollywood & Malayalam Hits"
              subtitle="Aavesham · Premalu · Manjummel Boys · Sushin Shyam · Hesham"
              rightElement={renderBulkDownloadBtn('malayalam-hits', malayalamHits, 'Malayalam Hits')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'malayalam' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {malayalamHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, malayalamHits, malayalamHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 9. Punjabi Hits Section */}
        {punjabiHits.length > 0 && (selectedLang === 'all' || selectedLang === 'punjabi') && (
          <View style={styles.section}>
            <SectionHeader
              title="🔥 Punjabi Beats & Blockbusters"
              subtitle="Diljit Dosanjh · Karan Aujla · AP Dhillon · Sidhu Moose Wala"
              rightElement={renderBulkDownloadBtn('punjabi-hits', punjabiHits, 'Punjabi Hits')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'punjabi' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {punjabiHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, punjabiHits, punjabiHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* 10. Sandalwood & Kannada Superhits Section */}
        {kannadaHits.length > 0 && (selectedLang === 'all' || selectedLang === 'kannada') && (
          <View style={styles.section}>
            <SectionHeader
              title="👑 Sandalwood & Kannada Hits"
              subtitle="KGF · Kantara · Ravi Basrur · Sanjith Hegde · Arjun Janya"
              rightElement={renderBulkDownloadBtn('kannada-hits', kannadaHits, 'Kannada Hits')}
              onSeeAll={() => router.push({ pathname: '/see-more', params: { language: 'kannada' } })}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hScroll}>
              {kannadaHits.map((track) => (
                <AlbumCard
                  key={track.id}
                  item={track}
                  onPress={(t) => loadAndPlay(t, kannadaHits, kannadaHits.indexOf(t))}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* EXTENDED SONGS FEED (Smooth Windowed Rendering) */}
        {feedTracks.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title={
                selectedLang === 'tamil'
                  ? '🦁 All Tamil Songs Stream (Old & New)'
                  : selectedLang === 'telugu'
                  ? '⚡ All Telugu Songs Stream (Tollywood)'
                  : selectedLang === 'hindi'
                  ? '🇮🇳 All Hindi Songs Stream (Bollywood & Retro)'
                  : selectedLang === 'english'
                  ? '🌍 All Global English Songs Stream'
                  : selectedLang === 'malayalam'
                  ? '🌴 All Malayalam Songs Stream (Mollywood)'
                  : selectedLang === 'punjabi'
                  ? '🔥 All Punjabi Songs Stream (Bhangra & Pop)'
                  : selectedLang === 'kannada'
                  ? '👑 All Kannada Songs Stream (Sandalwood)'
                  : '🎵 All Music & Songs Stream'
              }
              subtitle={`Showing ${Math.min(visibleFeedCount, feedTracks.length)} of ${feedTracks.length} songs · Tap any track to play`}
              rightElement={renderBulkDownloadBtn('feed', feedTracks, 'Unlimited Music Feed')}
            />

            {feedTracks.slice(0, visibleFeedCount).map((track, i) => (
              <TrackCard
                key={`${track.id}-${i}`}
                track={track}
                queue={feedTracks}
                index={i}
              />
            ))}

            {visibleFeedCount < feedTracks.length && (
              <TouchableOpacity
                style={styles.showMoreInlineBtn}
                onPress={() => setVisibleFeedCount((prev) => Math.min(prev + 30, feedTracks.length))}
                activeOpacity={0.8}
              >
                <LinearGradient
                  colors={[Colors.primaryDark, Colors.bgElevated]}
                  style={styles.showMoreInlineGrad}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                >
                  <Ionicons name="chevron-down-circle" size={18} color={Colors.primaryLight} />
                  <Text style={styles.showMoreInlineText}>
                    Show More Songs (+30) · {feedTracks.length - visibleFeedCount} remaining
                  </Text>
                </LinearGradient>
              </TouchableOpacity>
            )}

            {/* Load More Songs Dual Buttons */}
            {hasMore ? (
              <View style={styles.feedBtnRow}>
                <TouchableOpacity
                  style={[styles.loadMoreButton, { flex: 1 }]}
                  onPress={loadMoreFeedTracks}
                  disabled={loadingMore}
                  activeOpacity={0.8}
                >
                  <LinearGradient
                    colors={[Colors.primaryDark, Colors.bgElevated]}
                    style={styles.loadMoreGrad}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                  >
                    {loadingMore ? (
                      <ActivityIndicator size="small" color={Colors.primaryLight} />
                    ) : (
                      <>
                        <Ionicons name="arrow-down-circle" size={16} color={Colors.primaryLight} />
                        <Text style={styles.loadMoreText}>+100 Songs</Text>
                      </>
                    )}
                  </LinearGradient>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.loadMoreButton, { flex: 1.3 }]}
                  onPress={boostFeedTracks}
                  disabled={boostingFeed}
                  activeOpacity={0.8}
                >
                  <LinearGradient
                    colors={['#7C3AED', '#9333EA']}
                    style={styles.loadMoreGrad}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                  >
                    {boostingFeed ? (
                      <ActivityIndicator size="small" color={Colors.white} />
                    ) : (
                      <>
                        <Ionicons name="flash" size={16} color={Colors.white} />
                        <Text style={[styles.loadMoreText, { color: Colors.white }]}>
                          ⚡ Boost 500+ Songs
                        </Text>
                      </>
                    )}
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.allLoadedContainer}>
                <Ionicons name="checkmark-circle" size={16} color={Colors.primaryLight} />
                <Text style={styles.allLoadedText}>All {feedTracks.length} songs loaded</Text>
              </View>
            )}
          </View>
        )}

        {/* Worldwide Music Features Card */}
        <View style={styles.sourcesCard}>
          <View style={styles.sourcesHeader}>
            <Ionicons name="globe" size={18} color={Colors.primaryLight} />
            <Text style={styles.sourcesTitle}>All The Music in the World</Text>
          </View>
          <Text style={styles.sourcesBody}>
            Stream every Tamil, Hindi, English, and worldwide track with crystal-clear 320kbps audio.
            Search songs across YouTube, Spotify, and JioSaavn, and save any track directly to your playlists and favorites!
          </Text>
          <View style={styles.sourcesList}>
            <View style={[styles.sourceBadge, { borderColor: '#F97316' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#F97316' }]}>🦁 Tamil (தமிழ்)</Text>
            </View>
            <View style={[styles.sourceBadge, { borderColor: '#10B981' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#10B981' }]}>⚡ Telugu (తెలుగు)</Text>
            </View>
            <View style={[styles.sourceBadge, { borderColor: '#EAB308' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#EAB308' }]}>🇮🇳 Hindi (हिंदी)</Text>
            </View>
            <View style={[styles.sourceBadge, { borderColor: '#38BDF8' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#38BDF8' }]}>🌍 English Pop</Text>
            </View>
            <View style={[styles.sourceBadge, { borderColor: '#EF4444' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#EF4444' }]}>▶ YouTube</Text>
            </View>
            <View style={[styles.sourceBadge, { borderColor: '#10B981' }]}>
              <Text style={[styles.sourceBadgeText, { color: '#10B981' }]}>🟢 Spotify</Text>
            </View>
          </View>
        </View>

        <View style={{ height: 40 }} />
      </Animated.ScrollView>

      {/* Onboarding Taste Questionnaire Modal */}
      <TasteOnboardingModal
        visible={showTasteModal}
        onClose={() => setShowTasteModal(false)}
        onComplete={(pref) => {
          setShowTasteModal(false);
          fetchPersonalizedRecommendations(pref);
        }}
      />

      {/* Live Auto-Updating Playlist Sheet */}
      <Modal
        visible={Boolean(activeLivePlaylist)}
        transparent
        animationType="slide"
        onRequestClose={() => setActiveLivePlaylist(null)}
      >
        <View style={styles.liveModalOverlay}>
          <View style={styles.liveModalCard}>
            <View style={styles.liveModalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.liveModalBadge}>{activeLivePlaylist?.badge || 'AUTO-UPDATING LIVE'}</Text>
                <Text style={styles.liveModalTitle} numberOfLines={2}>{activeLivePlaylist?.title}</Text>
                <Text style={styles.liveModalSub}>{activeLivePlaylist?.subtitle}</Text>
              </View>
              <TouchableOpacity onPress={() => setActiveLivePlaylist(null)}>
                <Ionicons name="close-circle" size={26} color={Colors.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={styles.liveModalActions}>
              <TouchableOpacity
                style={styles.livePlayAllBtn}
                onPress={() => {
                  const tr = activeLivePlaylist?.tracks || [];
                  if (tr.length) {
                    loadAndPlay(tr[0], tr, 0);
                    setActiveLivePlaylist(null);
                  }
                }}
              >
                <Ionicons name="play" size={16} color={Colors.textInverse} />
                <Text style={styles.livePlayAllText}>Play All</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.liveSaveBtn}
                onPress={() => saveLivePlaylistToLibrary(activeLivePlaylist)}
                disabled={savingLivePlaylist}
              >
                {savingLivePlaylist ? (
                  <ActivityIndicator size="small" color={Colors.primaryLight} />
                ) : (
                  <>
                    <Ionicons name="bookmark-outline" size={16} color={Colors.primaryLight} />
                    <Text style={styles.liveSaveText}>Save & Auto-Sync</Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.liveSaveBtn}
                onPress={() =>
                  handleBulkDownload(
                    `live-${activeLivePlaylist?.id || 'modal'}`,
                    activeLivePlaylist?.tracks || [],
                    activeLivePlaylist?.title || 'Live Playlist'
                  )
                }
                disabled={Boolean(downloadingBulkKey) || !(activeLivePlaylist?.tracks?.length)}
              >
                <Ionicons
                  name={downloadingBulkKey === `live-${activeLivePlaylist?.id || 'modal'}` ? 'hourglass-outline' : 'cloud-download-outline'}
                  size={16}
                  color={Colors.primaryLight}
                />
                <Text style={styles.liveSaveText}>
                  {downloadingBulkKey === `live-${activeLivePlaylist?.id || 'modal'}` && bulkDlProgress?.total
                    ? `${bulkDlProgress.completed}/${bulkDlProgress.total}`
                    : 'Download'}
                </Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false}>
              {(activeLivePlaylist?.tracks || []).map((track, idx) => (
                <TrackCard
                  key={`live-tr-${track.id}-${idx}`}
                  track={track}
                  queue={activeLivePlaylist?.tracks || []}
                  index={idx}
                />
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg },
  scroll: { flex: 1 },
  content: { paddingBottom: 12 },

  headerGradientWrap: { marginBottom: Spacing.sm },
  headerGradient: {
    paddingTop: 52,
    paddingBottom: 20,
    paddingHorizontal: Spacing.base,
    gap: Spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerBrandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerLogoImg: {
    width: 44,
    height: 44,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  greeting: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.base,
    color: Colors.textSecondary,
  },
  username: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize['2xl'],
    color: Colors.textPrimary,
    marginTop: 2,
  },
  avatarBtn: {},
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.textInverse,
  },

  statsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.bgCard,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.border,
    alignSelf: 'flex-start',
    gap: 8,
  },
  statItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  statText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: 11,
    color: Colors.textSecondary,
  },
  statDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: Colors.border,
  },

  langPillsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 4,
  },
  langPill: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.border,
    overflow: 'hidden',
  },
  langPillActive: {
    borderColor: Colors.primary,
  },
  langPillText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },
  langPillTextActive: {
    color: Colors.textInverse,
    fontFamily: Typography.fontFamily.semibold,
  },

  recHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: Spacing.sm,
  },
  recBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgGlassStrong,
    borderWidth: 1,
    borderColor: Colors.borderGlow,
    alignSelf: 'flex-start',
    marginBottom: 4,
  },
  recBadgeText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 9,
    letterSpacing: 1,
    color: Colors.primaryLight,
  },
  recTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.textPrimary,
  },
  recSubtitle: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
    marginTop: 2,
  },
  retakeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  retakeBtnText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.primaryLight,
  },

  exploreBanner: {
    marginHorizontal: Spacing.base,
    marginBottom: Spacing.lg,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  exploreBannerGrad: {
    padding: Spacing.base,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  exploreBannerLeft: {
    flex: 1,
    gap: 4,
  },
  exploreBannerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    backgroundColor: Colors.primaryDark,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.full,
    marginBottom: 2,
  },
  exploreBannerBadgeText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: 9,
    color: Colors.primaryLight,
    letterSpacing: 0.5,
  },
  exploreBannerTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.md,
    color: Colors.textPrimary,
  },
  exploreBannerSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 11,
    color: Colors.textSecondary,
    marginBottom: 6,
  },
  exploreLanguagesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  langChip: {
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingVertical: 2,
    paddingHorizontal: 8,
    backgroundColor: Colors.bgCard,
  },
  langChipText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: 10,
  },
  exploreBannerRight: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  exploreActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Radius.full,
  },
  exploreActionText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.xs,
    color: Colors.textInverse,
  },

  section: {
    marginBottom: Spacing.xl,
    paddingHorizontal: Spacing.base,
  },
  hScroll: {
    gap: Spacing.md,
    paddingRight: Spacing.base,
    paddingTop: Spacing.xs,
  },

  artistCard: {
    alignItems: 'center',
    width: 80,
    gap: 6,
  },
  artistAvatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  artistInitial: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize['2xl'],
    color: Colors.primaryLight,
  },
  artistName: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  artistEra: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 10,
    color: Colors.textMuted,
    textAlign: 'center',
  },

  sourcesCard: {
    marginHorizontal: Spacing.base,
    marginTop: Spacing.sm,
    marginBottom: Spacing.base,
    backgroundColor: Colors.bgCard,
    borderRadius: Radius.xl,
    padding: Spacing.base,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: Spacing.sm,
  },
  sourcesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sourcesTitle: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.base,
    color: Colors.textPrimary,
  },
  sourcesBody: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
    lineHeight: 20,
  },
  sourcesList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  sourceBadge: {
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingVertical: 3,
    paddingHorizontal: 9,
    backgroundColor: Colors.bgElevated,
  },
  feedBtnRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginHorizontal: Spacing.base,
    marginTop: Spacing.md,
  },
  loadMoreButton: {
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  loadMoreGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    paddingHorizontal: Spacing.base,
    gap: 8,
  },
  loadMoreText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
  },
  allLoadedContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: Spacing.md,
  },
  allLoadedText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xl,
    marginHorizontal: Spacing.base,
    backgroundColor: Colors.bgElevated,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: 8,
  },
  emptyTitle: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.base,
    color: Colors.textPrimary,
  },
  emptySubtitle: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
    textAlign: 'center',
    lineHeight: 18,
  },
  retryBtn: {
    marginTop: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 8,
    paddingHorizontal: 20,
    borderRadius: Radius.full,
  },
  retryBtnText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textInverse,
  },
  playMoodBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: Radius.full,
    ...Shadow.sm,
  },
  playMoodBtnText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
    color: Colors.white,
  },
  moodPillsRow: {
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.sm,
    gap: Spacing.sm,
  },
  moodPill: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgCard,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  moodPillActive: {
    borderWidth: 1.5,
  },
  moodPillText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },
  noMoodText: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textMuted,
    marginHorizontal: Spacing.base,
    marginVertical: Spacing.md,
  },
  showMoreInlineBtn: {
    marginHorizontal: Spacing.base,
    marginVertical: Spacing.md,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  showMoreInlineGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: Radius.lg,
  },
  showMoreInlineText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.primaryLight,
  },
  liveCard: {
    width: 158,
    marginRight: Spacing.md,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  liveCardGrad: {
    padding: Spacing.md,
    gap: 8,
  },
  liveCardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  liveBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.sm,
  },
  liveBadgeText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 9,
  },
  liveCover: {
    width: '100%',
    height: 108,
    borderRadius: Radius.lg,
    backgroundColor: Colors.bgElevated,
  },
  liveCoverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
    minHeight: 36,
  },
  liveSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 11,
    color: Colors.textMuted,
  },
  liveModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'flex-end',
  },
  liveModalCard: {
    backgroundColor: Colors.bgCard,
    borderTopLeftRadius: Radius['2xl'],
    borderTopRightRadius: Radius['2xl'],
    padding: Spacing.xl,
    gap: Spacing.md,
    maxHeight: '85%',
  },
  liveModalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  liveModalBadge: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 10,
    color: Colors.primaryLight,
    letterSpacing: 0.8,
  },
  liveModalTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.textPrimary,
    marginTop: 2,
  },
  liveModalSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
    marginTop: 2,
  },
  liveModalActions: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  livePlayAllBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Colors.primary,
    paddingVertical: 11,
    borderRadius: Radius.full,
  },
  livePlayAllText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textInverse,
  },
  liveSaveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.primary + '66',
    paddingVertical: 11,
    borderRadius: Radius.full,
  },
  liveSaveText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.primaryLight,
  },
});
