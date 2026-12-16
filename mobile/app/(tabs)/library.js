import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, RefreshControl, Modal, TextInput, ScrollView, Image,
  ActivityIndicator, Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Colors, Typography, Spacing, Radius } from '../../constants/theme';
import { useAuth } from '../../store/AuthContext';
import {
  playlistAPI,
  favoritesAPI,
  historyAPI,
  musicAPI,
  cacheUserPlaylists,
  getCachedUserPlaylists,
} from '../../services/api';
import TrackCard from '../../components/TrackCard';
import EmptyState from '../../components/EmptyState';
import { usePlayer } from '../../store/PlayerContext';
import {
  getDownloadedTracks,
  downloadMultipleSongs,
  removeDownloadedTrack,
  subscribeDownloadsChanged,
} from '../../utils/downloader';
import { showAlert } from '../../utils/alert';
import { deduplicateTracks } from '../../utils/helpers';

const TABS = ['playlists', 'favorites', 'artists', 'albums', 'downloads', 'history'];

const QUICK_IMPORT_PRESETS = [
  { label: '🎙️ Sid Sriram Mix', title: 'Sid Sriram Tamil & Telugu Hits', query: 'Sid Sriram Tamil Telugu Hits', color: '#8B5CF6' },
  { label: '🦁 Sid Sriram Tamil', title: 'Sid Sriram Tamil Melodies', query: 'Sid Sriram Tamil Hits', color: '#F97316' },
  { label: '⚡ Sid Sriram Telugu', title: 'Sid Sriram Telugu Hits', query: 'Sid Sriram Telugu Melodies', color: '#10B981' },
  { label: '🔥 Anirudh Hits', title: 'Anirudh Ravichander Hits', query: 'Anirudh Ravichander Hits', color: '#EF4444' },
  { label: '🎶 A.R. Rahman', title: 'A.R. Rahman Tamil & Telugu', query: 'AR Rahman Tamil Telugu Superhits', color: '#EAB308' },
  { label: '🥁 Devi Sri Prasad', title: 'DSP Telugu & Tamil Hits', query: 'Devi Sri Prasad Telugu Tamil Hits', color: '#22C55E' },
  { label: '💥 Thaman S', title: 'Thaman S Tollywood Hits', query: 'Thaman S Telugu Hits', color: '#06B6D4' },
  { label: '🌟 Ilaiyaraaja', title: 'Ilaiyaraaja Evergreen Classics', query: 'Ilaiyaraaja Tamil Telugu Classics', color: '#F59E0B' },
  { label: '💜 Yuvan Shankar', title: 'Yuvan Shankar Raja Hits', query: 'Yuvan Shankar Raja Hits', color: '#EC4899' },
  { label: '🎧 Harris Jayaraj', title: 'Harris Jayaraj Melodies', query: 'Harris Jayaraj Tamil Telugu Hits', color: '#14B8A6' },
  { label: '👑 SPB Classics', title: 'S.P. Balasubrahmanyam Hits', query: 'SP Balasubrahmanyam Tamil Telugu', color: '#D97706' },
  { label: '▶ YouTube Trending', title: 'YouTube Music Trending', query: 'https://www.youtube.com/playlist?list=PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM', color: '#DC2626' },
  { label: '🟢 Spotify India Top 50', title: 'Spotify Top 50 - India', query: 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg', color: '#16A34A' },
];

export default function LibraryScreen() {
  const { tab: requestedTab } = useLocalSearchParams();
  const [activeTab, setActiveTab] = useState(() => (
    typeof requestedTab === 'string' && TABS.includes(requestedTab) ? requestedTab : 'playlists'
  ));
  const [playlists, setPlaylists] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [artists, setArtists] = useState([]);
  const [albums, setAlbums] = useState([]);
  const [downloads, setDownloads] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showNewPlaylist, setShowNewPlaylist] = useState(false);
  const [newName, setNewName] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [importQueryOrUrl, setImportQueryOrUrl] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importAutoUpdate, setImportAutoUpdate] = useState(true);
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [downloadingPlaylistId, setDownloadingPlaylistId] = useState(null);
  const [playlistDlProgress, setPlaylistDlProgress] = useState(null);
  const { loadAndPlay } = usePlayer();
  const router = useRouter();
  const { isAuthenticated, user } = useAuth();
  const userId = user?.id || user?._id || null;

  useEffect(() => {
    if (typeof requestedTab === 'string' && TABS.includes(requestedTab)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Apply library section requested by the assistant.
      setActiveTab(requestedTab);
    }
  }, [requestedTab]);

  const fetchAll = useCallback(async () => {
    try {
      const [pl, fav, hist, down, art, alb] = await Promise.allSettled([
        isAuthenticated ? playlistAPI.getAll() : Promise.resolve({ playlists: [] }),
        isAuthenticated ? favoritesAPI.getAll() : Promise.resolve({ favorites: [] }),
        isAuthenticated ? historyAPI.getAll(30) : Promise.resolve({ history: [] }),
        getDownloadedTracks(),
        musicAPI.getPopularArtists(20),
        musicAPI.getPopularAlbums(20),
      ]);
      if (pl.status === 'fulfilled') {
        const remotePlaylists = pl.value?.playlists || [];
        if (remotePlaylists.length > 0) {
          setPlaylists(remotePlaylists);
          if (userId) await cacheUserPlaylists(userId, remotePlaylists);
        } else if (isAuthenticated && userId) {
          const cached = await getCachedUserPlaylists(userId);
          setPlaylists(cached);
        } else {
          setPlaylists([]);
        }
      } else if (isAuthenticated && userId) {
        const cached = await getCachedUserPlaylists(userId);
        setPlaylists(cached);
      }
      if (fav.status === 'fulfilled') {
        const rawFav = (fav.value?.favorites || []).map((f) => ({ ...f, id: f.trackId || f.id }));
        setFavorites(deduplicateTracks(rawFav));
      }
      if (hist.status === 'fulfilled') {
        const rawHist = (hist.value?.history || []).map((h) => ({ ...h, id: h.trackId || h.id }));
        setHistory(deduplicateTracks(rawHist));
      }
      if (down.status === 'fulfilled') setDownloads(down.value || []);
      if (art.status === 'fulfilled') setArtists(art.value?.artists || []);
      if (alb.status === 'fulfilled') setAlbums(alb.value?.albums || []);
    } catch {}
    finally { setLoading(false); setRefreshing(false); }
  }, [isAuthenticated, userId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load library sections asynchronously on mount.
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    return subscribeDownloadsChanged(() => {
      getDownloadedTracks().then(setDownloads).catch(() => {});
    });
  }, []);

  const createPlaylist = async () => {
    if (!isAuthenticated) {
      router.push('/auth/login');
      return;
    }
    if (!newName.trim()) return;
    try {
      const created = await playlistAPI.create({ name: newName.trim() });
      setNewName('');
      setShowNewPlaylist(false);
      if (created?.playlist && userId) {
        const nextList = [created.playlist, ...playlists];
        await cacheUserPlaylists(userId, nextList);
      }
      fetchAll();
    } catch (e) {
      showAlert('Error', e.message);
    }
  };

  const handleImportPlaylist = async (overrideQuery, overrideTitle) => {
    if (!isAuthenticated) {
      setShowImportModal(false);
      router.push('/auth/login');
      return;
    }
    const q = (overrideQuery || importQueryOrUrl || '').trim();
    if (!q) {
      showAlert('Enter Query or URL', 'Paste a YouTube, Spotify, or JioSaavn playlist URL, or type an artist/song query (like Sid Sriram Tamil Telugu).');
      return;
    }
    setImportingPlaylist(true);
    try {
      const res = await musicAPI.importPlaylist({
        queryOrUrl: q,
        title: (overrideTitle || importTitle || '').trim() || undefined,
        limit: 40,
      });
      const imported = res?.playlist;
      if (!imported || !imported.tracks?.length) {
        showAlert('No Songs Found', 'Could not find tracks for that link or query. Try another search or playlist URL.');
        return;
      }

      const finalName = (overrideTitle || importTitle || imported.title || q).trim().slice(0, 100);
      const savedRes = await playlistAPI.saveImported({
        name: finalName,
        description: imported.description || '',
        sourceType: imported.source || 'query',
        sourceQuery: imported.sourceQuery || q,
        autoUpdate: importAutoUpdate,
        coverImage: imported.coverImage || imported.tracks[0]?.artworkUrl || null,
        tracks: imported.tracks,
      });
      const savedPlaylist = savedRes?.playlist;
      if (savedPlaylist?._id) {
        const nextList = [savedPlaylist, ...playlists.filter((p) => p._id !== savedPlaylist._id)];
        setPlaylists(nextList);
        if (userId) await cacheUserPlaylists(userId, nextList);
        setShowImportModal(false);
        setImportQueryOrUrl('');
        setImportTitle('');
        showAlert('Playlist Imported', `Added ${savedPlaylist.tracks?.length || imported.tracks.length} songs to "${finalName}"!`);
      }
    } catch (e) {
      showAlert('Import Failed', e?.message || 'Unable to import playlist right now.');
    } finally {
      setImportingPlaylist(false);
    }
  };

  const handleDownloadPlaylist = async (item, e) => {
    e?.stopPropagation?.();
    if (!item?._id || downloadingPlaylistId) return;
    setDownloadingPlaylistId(item._id);
    setPlaylistDlProgress({ completed: 0, total: item.tracks?.length || item.trackCount || 0 });
    try {
      let tracksToDownload = Array.isArray(item.tracks) ? item.tracks : [];
      if (tracksToDownload.length === 0) {
        const res = await playlistAPI.getOne(item._id);
        tracksToDownload = res?.playlist?.tracks || [];
      }
      await downloadMultipleSongs(
        tracksToDownload,
        (prog) => setPlaylistDlProgress(prog),
        { label: item.name || 'Playlist' }
      );
      const refreshedDownloads = await getDownloadedTracks();
      setDownloads(refreshedDownloads);
    } finally {
      setDownloadingPlaylistId(null);
      setPlaylistDlProgress(null);
    }
  };

  const deletePlaylist = (id) => {
    showAlert('Delete Playlist', 'Are you sure you want to delete this playlist?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          try {
            try {
              await playlistAPI.delete(id);
            } catch (apiErr) {
              if (apiErr?.status !== 404) throw apiErr;
            }
            const filtered = playlists.filter((p) => p._id !== id);
            setPlaylists(filtered);
            if (userId) await cacheUserPlaylists(userId, filtered);
            fetchAll();
          } catch (e) {
            showAlert('Error', e?.message || 'Failed to delete playlist');
          }
        },
      },
    ]);
  };

  const renderPlaylist = ({ item }) => {
    const thumb = item.coverImage || item.tracks?.[0]?.artworkUrl;
    return (
      <TouchableOpacity
        style={styles.listRow}
        onPress={() => router.push(`/playlist/${item._id}`)}
      >
        {thumb ? (
          <Image source={{ uri: thumb }} style={styles.albumImg} />
        ) : (
          <View style={styles.playlistIcon}>
            <Ionicons name="musical-notes" size={24} color={Colors.primaryLight} />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text>
            {item.autoUpdate && (
              <View style={styles.liveSyncBadge}>
                <Text style={styles.liveSyncText}>AUTO-SYNC</Text>
              </View>
            )}
          </View>
          <Text style={styles.rowSub}>{item.tracks?.length || 0} tracks{item.sourceType && item.sourceType !== 'manual' ? ` · ${item.sourceType.toUpperCase()}` : ''}</Text>
        </View>
        <TouchableOpacity
          onPress={(e) => handleDownloadPlaylist(item, e)}
          disabled={downloadingPlaylistId === item._id}
          hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.full,
            backgroundColor: Colors.primary + '1F',
            borderWidth: 1,
            borderColor: Colors.primary + '44',
            marginRight: 6,
          }}
          activeOpacity={0.75}
        >
          <Ionicons
            name={downloadingPlaylistId === item._id ? 'hourglass-outline' : 'cloud-download-outline'}
            size={15}
            color={Colors.primaryLight}
          />
          <Text style={{ fontFamily: Typography.fontFamily.semibold, fontSize: 11, color: Colors.primaryLight }}>
            {downloadingPlaylistId === item._id && playlistDlProgress?.total
              ? `${playlistDlProgress.completed}/${playlistDlProgress.total}`
              : 'Download'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={(e) => {
            e?.stopPropagation?.();
            deletePlaylist(item._id);
          }}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="trash-outline" size={18} color={Colors.textMuted} />
        </TouchableOpacity>
      </TouchableOpacity>
    );
  };

  const renderFavorite = ({ item, index }) => {
    const formatted = { ...item, id: item.trackId || item.id };
    const queue = favorites.map((f) => ({ ...f, id: f.trackId || f.id }));
    return <TrackCard track={formatted} queue={queue} index={index} />;
  };

  const renderArtist = ({ item }) => (
    <TouchableOpacity
      style={styles.listRow}
      onPress={() => router.push(`/artist/${item.id}`)}
      activeOpacity={0.75}
    >
      {item.artworkUrl || item.imageUrl ? (
        <Image source={{ uri: item.artworkUrl || item.imageUrl }} style={styles.avatarImg} />
      ) : (
        <View style={styles.avatarFallback}>
          <Text style={styles.avatarFallbackText}>{item.name?.[0] || 'A'}</Text>
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{item.name}</Text>
        <Text style={styles.rowSub}>{item.role || 'Artist'}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={Colors.textMuted} />
    </TouchableOpacity>
  );

  const renderAlbum = ({ item }) => (
    <TouchableOpacity
      style={styles.listRow}
      onPress={() => router.push(`/album/${item.id}`)}
      activeOpacity={0.75}
    >
      {item.artworkUrl ? (
        <Image source={{ uri: item.artworkUrl }} style={styles.albumImg} />
      ) : (
        <View style={styles.albumFallback}>
          <Ionicons name="albums" size={22} color={Colors.primaryLight} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{item.name || item.title}</Text>
        <Text style={styles.rowSub}>{item.artist || 'Various Artists'}{item.year ? ` · ${item.year}` : ''}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={Colors.textMuted} />
    </TouchableOpacity>
  );

  const downloadsQueue = downloads.map((d) => ({
    ...d,
    id: d.id || d.trackId,
    streamUrl: d.localUri || d.streamUrl,
  }));

  const handleRemoveDownload = (item, e) => {
    e?.stopPropagation?.();
    const tid = item?.id || item?.trackId;
    if (!tid) return;
    showAlert('Remove Download', `Remove "${item.title || 'this song'}" from offline downloads?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await removeDownloadedTrack(tid);
        },
      },
    ]);
  };

  const renderDownload = ({ item, index }) => {
    const formatted = downloadsQueue[index] || { ...item, id: item.id || item.trackId, streamUrl: item.localUri || item.streamUrl };
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: Spacing.md }}>
        <View style={{ flex: 1 }}>
          <TrackCard
            track={formatted}
            queue={downloadsQueue}
            index={index}
            onPress={() => loadAndPlay(formatted, downloadsQueue, index)}
          />
        </View>
        <TouchableOpacity
          onPress={(e) => handleRemoveDownload(item, e)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          style={{ padding: 6 }}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${item.title || 'song'} from downloads`}
        >
          <Ionicons name="trash-outline" size={18} color={Colors.textMuted} />
        </TouchableOpacity>
      </View>
    );
  };

  const renderHistory = ({ item }) => {
    const formatted = { ...item, id: item.trackId || item.id };
    return (
      <TrackCard
        track={formatted}
        onPress={(t) => loadAndPlay(t, [t], 0)}
      />
    );
  };

  const data =
    activeTab === 'playlists'
      ? playlists
      : activeTab === 'favorites'
      ? favorites
      : activeTab === 'artists'
      ? artists
      : activeTab === 'albums'
      ? albums
      : activeTab === 'downloads'
      ? downloads
      : history;

  const renderItem =
    activeTab === 'playlists'
      ? renderPlaylist
      : activeTab === 'favorites'
      ? renderFavorite
      : activeTab === 'artists'
      ? renderArtist
      : activeTab === 'albums'
      ? renderAlbum
      : activeTab === 'downloads'
      ? renderDownload
      : renderHistory;

  const requiresSignIn =
    !isAuthenticated &&
    (activeTab === 'playlists' || activeTab === 'favorites' || activeTab === 'history');

  return (
    <View style={styles.screen}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>My Library</Text>
        {activeTab === 'playlists' && (
          <View style={styles.headerActions}>
            <TouchableOpacity
              style={styles.importBtnPill}
              onPress={() => {
                if (!isAuthenticated) {
                  router.push('/auth/login');
                  return;
                }
                setShowImportModal(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="cloud-download-outline" size={16} color={Colors.primaryLight} />
              <Text style={styles.importBtnText}>Import</Text>
            </TouchableOpacity>
            {isAuthenticated && (
              <TouchableOpacity onPress={() => setShowNewPlaylist(true)}>
                <Ionicons name="add-circle" size={30} color={Colors.primary} />
              </TouchableOpacity>
            )}
          </View>
        )}
        {activeTab === 'history' && isAuthenticated && history.length > 0 && (
          <TouchableOpacity onPress={async () => {
            try {
              await historyAPI.clear();
              fetchAll();
            } catch (e) {
              showAlert('Error', e?.message || 'Failed to clear history');
            }
          }}>
            <Ionicons name="trash-outline" size={22} color={Colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      {/* Tabs */}
      <View style={styles.tabsContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabs}
        >
          {TABS.map((tab) => (
            <TouchableOpacity
              key={tab}
              style={[styles.tab, activeTab === tab && styles.tabActive]}
              onPress={() => setActiveTab(tab)}
            >
              <Text style={[styles.tabLabel, activeTab === tab && styles.tabLabelActive]}>
                {tab === 'playlists'
                  ? 'Playlists'
                  : tab === 'favorites'
                  ? '❤️ Liked'
                  : tab === 'artists'
                  ? '🎤 Artists'
                  : tab === 'albums'
                  ? '💿 Albums'
                  : tab === 'downloads'
                  ? '⬇️ Offline'
                  : '🕓 History'}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {/* List */}
      <FlatList
        data={data}
        keyExtractor={(item) => String(item._id || item.id || item.trackId)}
        renderItem={renderItem}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchAll(); }} tintColor={Colors.primary} />}
        contentContainerStyle={{ paddingBottom: 16, flexGrow: 1 }}
        ListHeaderComponent={
          activeTab === 'playlists' ? (
            <View style={styles.importBannerWrap}>
              <View style={styles.importBannerHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.importBannerTitle}>Import Artists, YouTube & Live Charts</Text>
                  <Text style={styles.importBannerSub}>
                    Tap to import Sid Sriram, Tamil, Telugu, YouTube or Spotify playlists
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.customImportMiniBtn}
                  onPress={() => {
                    if (!isAuthenticated) {
                      router.push('/auth/login');
                      return;
                    }
                    setShowImportModal(true);
                  }}
                >
                  <Ionicons name="link" size={14} color={Colors.textInverse} />
                  <Text style={styles.customImportMiniText}>URL / Query</Text>
                </TouchableOpacity>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetsScroll}>
                {QUICK_IMPORT_PRESETS.map((preset) => (
                  <TouchableOpacity
                    key={preset.title}
                    style={[styles.presetChip, { borderColor: preset.color + '66' }]}
                    onPress={() => {
                      if (!isAuthenticated) {
                        router.push('/auth/login');
                        return;
                      }
                      setImportQueryOrUrl(preset.query);
                      setImportTitle(preset.title);
                      setImportAutoUpdate(true);
                      setShowImportModal(true);
                    }}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.presetChipText, { color: preset.color }]}>{preset.label}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          ) : null
        }
        ListEmptyComponent={
          !loading && (
            <EmptyState
              icon={
                activeTab === 'playlists'
                  ? 'musical-notes'
                  : activeTab === 'favorites'
                  ? 'heart'
                  : activeTab === 'artists'
                  ? 'people'
                  : activeTab === 'albums'
                  ? 'albums'
                  : activeTab === 'downloads'
                  ? 'cloud-download-outline'
                  : 'time'
              }
              title={
                requiresSignIn
                  ? 'Sign in to sync your library'
                  : activeTab === 'playlists'
                  ? 'No playlists yet'
                  : activeTab === 'favorites'
                  ? 'No liked tracks'
                  : activeTab === 'artists'
                  ? 'No artists found'
                  : activeTab === 'albums'
                  ? 'No albums found'
                  : activeTab === 'downloads'
                  ? 'No downloaded tracks'
                  : 'No history yet'
              }
              subtitle={
                requiresSignIn
                  ? 'Sign in to access your playlists, liked songs, and listening history.'
                  : activeTab === 'playlists'
                  ? 'Tap + to create your first playlist.'
                  : activeTab === 'downloads'
                  ? 'Tap the download button on any song to save it for offline listening.'
                  : 'Explore music to build your collection.'
              }
              actionLabel={
                requiresSignIn
                  ? 'Sign In'
                  : activeTab === 'playlists'
                  ? 'Create Playlist'
                  : undefined
              }
              onAction={
                requiresSignIn
                  ? () => router.push('/auth/login')
                  : activeTab === 'playlists'
                  ? () => setShowNewPlaylist(true)
                  : undefined
              }
            />
          )
        }
        showsVerticalScrollIndicator={false}
      />

      {/* New Playlist Modal */}
      <Modal
        visible={showNewPlaylist}
        transparent
        animationType="slide"
        onRequestClose={() => setShowNewPlaylist(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>New Playlist</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Playlist name"
              placeholderTextColor={Colors.textMuted}
              value={newName}
              onChangeText={setNewName}
              autoFocus
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setShowNewPlaylist(false)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={createPlaylist}>
                <Text style={styles.confirmText}>Create</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Import Playlist Modal (YouTube, Spotify, Saavn, or Query) */}
      <Modal
        visible={showImportModal}
        transparent
        animationType="slide"
        onRequestClose={() => !importingPlaylist && setShowImportModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { maxHeight: '88%' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: Spacing.sm }}>
              <Text style={[styles.modalTitle, { marginBottom: 0 }]}>Import Playlist</Text>
              <TouchableOpacity onPress={() => !importingPlaylist && setShowImportModal(false)}>
                <Ionicons name="close-circle" size={24} color={Colors.textMuted} />
              </TouchableOpacity>
            </View>

            <Text style={styles.importHint}>
              Paste a YouTube playlist/video link, Spotify playlist link, JioSaavn URL, or type any artist/playlist query (Sid Sriram, Anirudh, Tamil Hits, Telugu Melodies).
            </Text>

            <TextInput
              style={[styles.modalInput, { marginBottom: Spacing.sm }]}
              placeholder="YouTube / Spotify URL or Playlist Query..."
              placeholderTextColor={Colors.textMuted}
              value={importQueryOrUrl}
              onChangeText={setImportQueryOrUrl}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <TextInput
              style={[styles.modalInput, { marginBottom: Spacing.md }]}
              placeholder="Playlist name (optional)"
              placeholderTextColor={Colors.textMuted}
              value={importTitle}
              onChangeText={setImportTitle}
            />

            <View style={styles.autoSyncRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.autoSyncLabel}>Auto-Update with Trending Songs</Text>
                <Text style={styles.autoSyncSub}>Automatically sync new hits when opened</Text>
              </View>
              <Switch
                value={importAutoUpdate}
                onValueChange={setImportAutoUpdate}
                trackColor={{ false: Colors.border, true: Colors.primary }}
                thumbColor={Colors.white}
              />
            </View>

            <Text style={styles.quickPresetsLabel}>Quick Tamil, Telugu & Live Picks</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.modalPresetsRow}>
              {QUICK_IMPORT_PRESETS.map((preset) => (
                <TouchableOpacity
                  key={`m-${preset.title}`}
                  style={[styles.presetChip, { borderColor: preset.color + '77' }]}
                  onPress={() => {
                    setImportQueryOrUrl(preset.query);
                    setImportTitle(preset.title);
                  }}
                >
                  <Text style={[styles.presetChipText, { color: preset.color }]}>{preset.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <View style={[styles.modalActions, { marginTop: Spacing.md }]}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => !importingPlaylist && setShowImportModal(false)}
                disabled={importingPlaylist}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmBtn, importingPlaylist && { opacity: 0.7 }]}
                onPress={() => handleImportPlaylist()}
                disabled={importingPlaylist}
              >
                {importingPlaylist ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <ActivityIndicator size="small" color={Colors.textInverse} />
                    <Text style={styles.confirmText}>Importing...</Text>
                  </View>
                ) : (
                  <Text style={styles.confirmText}>Import & Save</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.base,
    paddingTop: 56,
    paddingBottom: Spacing.sm,
  },
  headerTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize['2xl'],
    color: Colors.textPrimary,
  },
  tabsContainer: {
    marginBottom: Spacing.md,
  },
  tabs: {
    flexDirection: 'row',
    paddingHorizontal: Spacing.base,
    gap: Spacing.xs,
  },
  tab: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgCard,
  },
  tabActive: {
    backgroundColor: Colors.primary,
  },
  tabLabel: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.textSecondary,
  },
  tabLabelActive: {
    color: Colors.textInverse,
    fontFamily: Typography.fontFamily.semibold,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    gap: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  avatarImg: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.bgElevated,
  },
  avatarFallback: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.bgElevated,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  avatarFallbackText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.base,
    color: Colors.primaryLight,
  },
  albumImg: {
    width: 48,
    height: 48,
    borderRadius: Radius.md,
    backgroundColor: Colors.bgElevated,
  },
  albumFallback: {
    width: 48,
    height: 48,
    borderRadius: Radius.md,
    backgroundColor: Colors.bgElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playlistIcon: {
    width: 48,
    height: 48,
    borderRadius: Radius.md,
    backgroundColor: Colors.bgElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.base,
    color: Colors.textPrimary,
  },
  rowSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xl,
  },
  modalBox: {
    width: '100%',
    backgroundColor: Colors.bgElevated,
    borderRadius: Radius.xl,
    padding: Spacing.xl,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  modalTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.textPrimary,
    marginBottom: Spacing.md,
  },
  modalInput: {
    backgroundColor: Colors.bgCard,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: 12,
    color: Colors.textPrimary,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.base,
    borderWidth: 1,
    borderColor: Colors.border,
    marginBottom: Spacing.lg,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.md,
  },
  cancelBtn: { paddingVertical: 10, paddingHorizontal: 16 },
  cancelText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },
  confirmBtn: {
    backgroundColor: Colors.primary,
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: Radius.full,
  },
  confirmText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textInverse,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  importBtnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: Colors.primary + '22',
    borderWidth: 1,
    borderColor: Colors.primary + '66',
  },
  importBtnText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
    color: Colors.primaryLight,
  },
  importBannerWrap: {
    marginHorizontal: Spacing.base,
    marginBottom: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    backgroundColor: Colors.bgCard,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: Spacing.sm,
  },
  importBannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  importBannerTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
  },
  importBannerSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 11,
    color: Colors.textMuted,
    marginTop: 2,
  },
  customImportMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: Radius.full,
    backgroundColor: Colors.primary,
  },
  customImportMiniText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 11,
    color: Colors.textInverse,
  },
  presetsScroll: {
    gap: Spacing.xs,
    paddingVertical: 2,
  },
  presetChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
  },
  presetChipText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: 11,
  },
  liveSyncBadge: {
    backgroundColor: Colors.primary + '28',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.sm,
  },
  liveSyncText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 9,
    color: Colors.primaryLight,
  },
  importHint: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textSecondary,
    lineHeight: 18,
    marginBottom: Spacing.md,
  },
  autoSyncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.bgCard,
    padding: Spacing.md,
    borderRadius: Radius.md,
    marginBottom: Spacing.md,
  },
  autoSyncLabel: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
    color: Colors.textPrimary,
  },
  autoSyncSub: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 11,
    color: Colors.textMuted,
  },
  quickPresetsLabel: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.xs,
    color: Colors.textSecondary,
    marginBottom: Spacing.xs,
  },
  modalPresetsRow: {
    gap: Spacing.xs,
    paddingBottom: Spacing.xs,
  },
});
