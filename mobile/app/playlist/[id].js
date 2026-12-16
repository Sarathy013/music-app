import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, StyleSheet, TouchableOpacity, ActivityIndicator, Modal, TextInput, ScrollView,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Colors, Typography, Spacing, Radius, MINI_PLAYER_HEIGHT } from '../../constants/theme';
import { useAuth } from '../../store/AuthContext';
import { playlistAPI, musicAPI, getCachedUserPlaylists, cacheUserPlaylists } from '../../services/api';
import TrackCard from '../../components/TrackCard';
import EmptyState from '../../components/EmptyState';
import { usePlayer } from '../../store/PlayerContext';
import { showAlert } from '../../utils/alert';
import { getTrackDedupeTokens } from '../../utils/helpers';
import { downloadMultipleSongs } from '../../utils/downloader';

const QUICK_ADD_QUERIES = [
  'Sid Sriram Tamil Telugu Hits',
  'Anirudh Ravichander Hits',
  'AR Rahman Tamil Telugu',
  'Devi Sri Prasad Telugu Hits',
  'Thaman S Telugu Hits',
  'Top Tamil Songs',
  'Top Telugu Songs',
];

export default function PlaylistScreen() {
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const { loadAndPlay, currentTrack } = usePlayer();
  const { isAuthenticated, user } = useAuth();
  const userId = user?.id || user?._id || null;

  const [playlist, setPlaylist] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [newName, setNewName] = useState('');
  const [showAddSongs, setShowAddSongs] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [searchingAdd, setSearchingAdd] = useState(false);
  const [addResults, setAddResults] = useState([]);
  const [addingTrackId, setAddingTrackId] = useState(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [dlProgress, setDlProgress] = useState(null);
  const autoSyncedRef = useRef(false);
  const playlistRef = useRef(null);

  useEffect(() => {
    playlistRef.current = playlist;
  }, [playlist]);

  const persistCachedPlaylist = useCallback(async (updatedPl) => {
    if (!userId || !updatedPl?._id) return;
    const cached = await getCachedUserPlaylists(userId);
    const next = [updatedPl, ...cached.filter((p) => p._id !== updatedPl._id)];
    await cacheUserPlaylists(userId, next);
  }, [userId]);

  const fetchPlaylist = useCallback(async () => {
    if (!isAuthenticated) {
      router.replace('/auth/login');
      return;
    }
    try {
      const res = await playlistAPI.getOne(id);
      if (res?.playlist) {
        setPlaylist(res.playlist);
        setNewName(res.playlist.name || '');
        persistCachedPlaylist(res.playlist);
      }
    } catch {
      if (userId) {
        const cached = await getCachedUserPlaylists(userId);
        const found = cached.find((p) => p._id === id);
        if (found) {
          setPlaylist(found);
          setNewName(found.name || '');
        }
      }
    } finally {
      setLoading(false);
    }
  }, [id, isAuthenticated, router, userId, persistCachedPlaylist]);

  const handleSyncLatest = useCallback(async (silent = false) => {
    if (syncing) return;
    setSyncing(true);
    try {
      let res = null;
      try {
        res = await playlistAPI.sync(id);
      } catch (syncErr) {
        // Recover if backend JSON store restarted while playlist stayed cached locally
        const currentPl = playlistRef.current;
        const query = currentPl?.sourceQuery || currentPl?.name;
        if (syncErr?.status === 404 && query) {
          const importedRes = await musicAPI.importPlaylist({ queryOrUrl: query, limit: 40 });
          const incoming = importedRes?.playlist?.tracks || [];
          const baseTracks = Array.isArray(currentPl?.tracks) ? currentPl.tracks : [];
          const existingIds = new Set(baseTracks.map((t) => String(t.trackId || t.id)));
          const newOnes = incoming.filter((t) => t && !existingIds.has(String(t.trackId || t.id)));
          const mergedTracks = [...baseTracks, ...newOnes];
          const recreated = await playlistAPI.saveImported({
            name: currentPl?.name || importedRes?.playlist?.title || query,
            description: currentPl?.description || importedRes?.playlist?.description || '',
            sourceType: currentPl?.sourceType || importedRes?.playlist?.source || 'query',
            sourceQuery: query,
            autoUpdate: Boolean(currentPl?.autoUpdate),
            coverImage: currentPl?.coverImage || mergedTracks[0]?.artworkUrl || null,
            tracks: mergedTracks,
          }).catch(() => null);
          res = recreated?.playlist
            ? { playlist: recreated.playlist, addedCount: newOnes.length }
            : { playlist: { ...currentPl, tracks: mergedTracks, lastSyncedAt: new Date().toISOString() }, addedCount: newOnes.length };
        } else {
          throw syncErr;
        }
      }
      if (res?.playlist) {
        setPlaylist(res.playlist);
        persistCachedPlaylist(res.playlist);
      }
      if (!silent) {
        showAlert(
          'Playlist Synced',
          res?.addedCount > 0
            ? `Added ${res.addedCount} fresh trending songs!`
            : 'Already up to date with the latest songs.'
        );
      }
    } catch (e) {
      if (!silent) showAlert('Sync Error', e?.message || 'Unable to sync right now.');
    } finally {
      setSyncing(false);
    }
  }, [id, syncing, persistCachedPlaylist]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the selected playlist asynchronously.
    fetchPlaylist();
  }, [fetchPlaylist]);

  useEffect(() => {
    if (!playlist || autoSyncedRef.current || !playlist.autoUpdate) return;
    const ageMs = Date.now() - new Date(playlist.lastSyncedAt || 0).getTime();
    if (ageMs > 15 * 60 * 1000) {
      autoSyncedRef.current = true;
      const timer = setTimeout(() => {
        handleSyncLatest(true);
      }, 0);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [playlist, handleSyncLatest]);

  const handleSearchOrImportAdd = async (overrideQuery) => {
    const q = (overrideQuery || addQuery || '').trim();
    if (!q) return;
    setSearchingAdd(true);
    try {
      const isUrl = /youtube\.com|youtu\.be|spotify\.com|jiosaavn\.com|saavn\.com/i.test(q);
      if (isUrl || QUICK_ADD_QUERIES.includes(q)) {
        const res = await musicAPI.importPlaylist({ queryOrUrl: q, limit: 35 });
        setAddResults(res?.playlist?.tracks || []);
      } else {
        const res = await musicAPI.search(q, 'tracks', 30, 1, 'all', 'all');
        setAddResults(res?.results || []);
      }
    } catch (e) {
      showAlert('Error', e?.message || 'Could not load songs.');
    } finally {
      setSearchingAdd(false);
    }
  };

  const handleAddSingleResult = async (track) => {
    if (!track) return;
    const tid = track.id || track.trackId;
    setAddingTrackId(tid);
    try {
      const res = await playlistAPI.addTrack(id, { ...track, trackId: tid });
      if (res?.playlist) {
        setPlaylist(res.playlist);
        persistCachedPlaylist(res.playlist);
      }
    } catch (e) {
      showAlert('Notice', e?.message || 'Could not add song');
    } finally {
      setAddingTrackId(null);
    }
  };

  const handleAddAllResults = async () => {
    if (!addResults.length) return;
    setSearchingAdd(true);
    try {
      const res = await playlistAPI.addTracks(id, addResults);
      if (res?.playlist) {
        setPlaylist(res.playlist);
        persistCachedPlaylist(res.playlist);
      }
      setShowAddSongs(false);
      showAlert('Added', `Merged songs into "${playlist?.name}"!`);
    } catch (e) {
      showAlert('Error', e?.message || 'Failed to add songs');
    } finally {
      setSearchingAdd(false);
    }
  };

  const handleDownloadPlaylistAll = async () => {
    const tr = playlist?.tracks || [];
    if (!tr.length || downloadingAll) return;
    setDownloadingAll(true);
    setDlProgress({ completed: 0, total: tr.length });
    try {
      await downloadMultipleSongs(
        tr,
        (prog) => setDlProgress(prog),
        { label: playlist?.name || 'Playlist' }
      );
    } finally {
      setDownloadingAll(false);
      setDlProgress(null);
    }
  };

  const handleRename = async () => {
    if (!isAuthenticated) {
      router.replace('/auth/login');
      return;
    }
    if (!newName.trim()) return;
    try {
      await playlistAPI.update(id, { name: newName.trim() });
      setShowRename(false);
      fetchPlaylist();
    } catch (e) {
      showAlert('Error', e?.message || 'Failed to rename playlist');
    }
  };

  const handleRemoveTrack = (trackId, trackIndex = -1) => {
    if (!isAuthenticated) {
      router.replace('/auth/login');
      return;
    }
    showAlert('Remove Track', 'Remove this track from the playlist?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          try {
            await playlistAPI.removeTrack(id, trackId, { index: trackIndex });
            fetchPlaylist();
          } catch (e) {
            showAlert('Error', e?.message || 'Failed to remove track');
          }
        },
      },
    ]);
  };

  const handleRemoveDuplicates = async () => {
    if (!isAuthenticated) {
      router.replace('/auth/login');
      return;
    }
    const currentTracks = playlist?.tracks || [];
    const seenIds = new Set();
    const seenTokens = new Set();
    let duplicateCount = 0;

    for (const t of currentTracks) {
      const tId = t.trackId || t.id || t._id;
      const tokens = getTrackDedupeTokens(t);
      const isDuplicateId = tId && seenIds.has(String(tId));
      const isDuplicateToken = tokens.some((tk) => seenTokens.has(tk));

      if (isDuplicateId || isDuplicateToken) {
        duplicateCount += 1;
      } else {
        if (tId) seenIds.add(String(tId));
        tokens.forEach((tk) => seenTokens.add(tk));
      }
    }

    if (duplicateCount === 0) {
      showAlert('Clean Playlist', 'No duplicate songs found in this playlist!');
      return;
    }

    showAlert(
      'Remove Duplicates',
      `Found ${duplicateCount} duplicate song(s). Remove them now while keeping each original song?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove All Duplicates',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await playlistAPI.deduplicate(id);
              if (res?.playlist) {
                setPlaylist(res.playlist);
                await persistCachedPlaylist(res.playlist);
              } else {
                await fetchPlaylist();
              }
              const removedCount = typeof res?.removedCount === 'number' ? res.removedCount : duplicateCount;
              showAlert('Done', `Removed ${removedCount} duplicate song(s).`);
            } catch (e) {
              showAlert('Error', e?.message || 'Could not remove duplicates right now.');
            }
          },
        },
      ]
    );
  };

  if (loading) {
    return <View style={[styles.screen, styles.center]}><ActivityIndicator size="large" color={Colors.primary} /></View>;
  }

  if (!playlist) {
    return (
      <EmptyState
        icon="musical-notes"
        title="Playlist not found"
        subtitle="This playlist could not be loaded."
        actionLabel="Go Back"
        onAction={() => router.back()}
      />
    );
  }

  const tracks = playlist.tracks || [];
  const totalSeconds = tracks.reduce((acc, t) => acc + (Number(t.duration) || 0), 0);
  const totalHours = Math.floor(totalSeconds / 3600);
  const totalMins = Math.floor((totalSeconds % 3600) / 60);
  const durationLabel = totalHours > 0 ? `${totalHours} hr ${totalMins} min` : `${totalMins} min`;

  return (
    <View style={styles.screen}>
      <FlatList
        data={tracks}
        keyExtractor={(item, index) => String(item.trackId || item.id || item._id || index)}
        renderItem={({ item, index }) => (
          <View style={styles.trackRow}>
            <TrackCard
              track={{ ...item, id: item.trackId }}
              queue={tracks.map((t) => ({ ...t, id: t.trackId }))}
              index={index}
              style={{ flex: 1 }}
            />
            <TouchableOpacity onPress={() => handleRemoveTrack(item.trackId || item.id || item._id, index)} style={styles.removeBtn}>
              <Ionicons name="remove-circle-outline" size={20} color={Colors.textMuted} />
            </TouchableOpacity>
          </View>
        )}
        contentContainerStyle={{ paddingBottom: currentTrack ? MINI_PLAYER_HEIGHT + 24 : 24 }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <LinearGradient colors={[Colors.primaryDark, Colors.bg]} style={styles.hero}>
            <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
              <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
            </TouchableOpacity>
            <View style={styles.playlistIcon}>
              <Ionicons name="musical-notes" size={50} color={Colors.primaryLight} />
            </View>
            <View style={styles.nameRow}>
              <Text style={styles.playlistName}>{playlist.name}</Text>
              <TouchableOpacity onPress={() => setShowRename(true)}>
                <Ionicons name="pencil" size={18} color={Colors.textMuted} />
              </TouchableOpacity>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.trackCount}>{tracks.length} tracks</Text>
              <Text style={styles.metaDot}>•</Text>
              <Text style={styles.durationBadge}>⏱️ {durationLabel}</Text>
              {tracks.length > 1 && (
                <>
                  <Text style={styles.metaDot}>•</Text>
                  <TouchableOpacity onPress={handleRemoveDuplicates} style={styles.dedupBtn}>
                    <Ionicons name="sparkles" size={12} color={Colors.primaryLight} />
                    <Text style={styles.dedupBtnText}>Remove Duplicates</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
              {tracks.length > 0 ? (
                <View style={styles.actionRow}>
                  <TouchableOpacity style={styles.shuffleBtn} onPress={() => {
                    const i = Math.floor(Math.random() * tracks.length);
                    loadAndPlay({ ...tracks[i], id: tracks[i].trackId }, tracks.map(t => ({ ...t, id: t.trackId })), i);
                  }}>
                    <Ionicons name="shuffle" size={18} color={Colors.primary} />
                    <Text style={styles.shuffleText}>Shuffle</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.playAllBtn} onPress={() =>
                    loadAndPlay({ ...tracks[0], id: tracks[0].trackId }, tracks.map(t => ({ ...t, id: t.trackId })), 0)
                  }>
                    <LinearGradient colors={[Colors.primary, Colors.accentGlow]} style={styles.playAllGrad}>
                      <Ionicons name="play" size={20} color={Colors.textInverse} />
                      <Text style={styles.playAllText}>Play All</Text>
                    </LinearGradient>
                  </TouchableOpacity>
                </View>
              ) : null}

              <View style={styles.utilityRow}>
                <TouchableOpacity
                  style={styles.utilityBtn}
                  onPress={handleDownloadPlaylistAll}
                  disabled={downloadingAll || !(playlist?.tracks?.length)}
                >
                  <Ionicons
                    name={downloadingAll ? 'hourglass-outline' : 'cloud-download-outline'}
                    size={16}
                    color={Colors.primaryLight}
                  />
                  <Text style={styles.utilityBtnText}>
                    {downloadingAll && dlProgress?.total
                      ? `Downloading ${dlProgress.completed}/${dlProgress.total}`
                      : `Download All (${playlist?.tracks?.length || 0})`}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.utilityBtn} onPress={() => setShowAddSongs(true)}>
                  <Ionicons name="add-circle-outline" size={16} color={Colors.primaryLight} />
                  <Text style={styles.utilityBtnText}>+ Add Songs / YouTube</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.utilityBtn}
                  onPress={() => handleSyncLatest(false)}
                  disabled={syncing}
                >
                  {syncing ? (
                    <ActivityIndicator size="small" color={Colors.primaryLight} />
                  ) : (
                    <>
                      <Ionicons name="refresh-circle-outline" size={16} color={Colors.success} />
                      <Text style={[styles.utilityBtnText, { color: Colors.success }]}>Sync Trending</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </LinearGradient>
        }
        ListEmptyComponent={
          <EmptyState
            icon="musical-notes"
            title="Playlist is empty"
            subtitle="Add songs from YouTube, Spotify, Sid Sriram, or search any Tamil/Telugu song."
            actionLabel="Add Songs Now"
            onAction={() => setShowAddSongs(true)}
          />
        }
      />

      {/* Rename Modal */}
      <Modal
        visible={showRename}
        transparent
        animationType="slide"
        onRequestClose={() => setShowRename(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Rename Playlist</Text>
            <TextInput
              style={styles.modalInput}
              value={newName}
              onChangeText={setNewName}
              placeholder="Playlist name"
              placeholderTextColor={Colors.textMuted}
              autoFocus
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setShowRename(false)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleRename}>
                <Text style={styles.saveText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Add Songs / YouTube / Query Modal */}
      <Modal
        visible={showAddSongs}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAddSongs(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: '85%' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={styles.modalTitle}>Add Songs to Playlist</Text>
              <TouchableOpacity onPress={() => setShowAddSongs(false)}>
                <Ionicons name="close-circle" size={24} color={Colors.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', gap: Spacing.xs }}>
              <TextInput
                style={[styles.modalInput, { flex: 1 }]}
                value={addQuery}
                onChangeText={setAddQuery}
                placeholder="Song, artist, YouTube or Spotify URL..."
                placeholderTextColor={Colors.textMuted}
                autoCapitalize="none"
                onSubmitEditing={() => handleSearchOrImportAdd()}
              />
              <TouchableOpacity style={styles.searchGoBtn} onPress={() => handleSearchOrImportAdd()}>
                <Ionicons name="search" size={18} color={Colors.textInverse} />
              </TouchableOpacity>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {QUICK_ADD_QUERIES.map((q) => (
                <TouchableOpacity
                  key={q}
                  style={styles.quickAddChip}
                  onPress={() => {
                    setAddQuery(q);
                    handleSearchOrImportAdd(q);
                  }}
                >
                  <Text style={styles.quickAddChipText}>{q}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {searchingAdd ? (
              <View style={{ paddingVertical: Spacing.xl, alignItems: 'center' }}>
                <ActivityIndicator size="large" color={Colors.primary} />
              </View>
            ) : (
              <>
                {addResults.length > 0 && (
                  <TouchableOpacity style={styles.addAllResultsBtn} onPress={handleAddAllResults}>
                    <Ionicons name="checkmark-done" size={16} color={Colors.textInverse} />
                    <Text style={styles.addAllResultsText}>Add All ({addResults.length} songs)</Text>
                  </TouchableOpacity>
                )}
                <ScrollView style={{ maxHeight: 300 }}>
                  {addResults.map((item, idx) => {
                    const tid = item.id || item.trackId;
                    const busy = addingTrackId === tid;
                    return (
                      <View key={`${tid}-${idx}`} style={styles.addResultRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.addResultTitle} numberOfLines={1}>{item.title}</Text>
                          <Text style={styles.addResultArtist} numberOfLines={1}>{item.artist || 'Unknown Artist'}</Text>
                        </View>
                        <TouchableOpacity
                          style={styles.addSingleBtn}
                          onPress={() => handleAddSingleResult(item)}
                          disabled={busy}
                        >
                          {busy ? (
                            <ActivityIndicator size="small" color={Colors.primaryLight} />
                          ) : (
                            <Ionicons name="add" size={18} color={Colors.primaryLight} />
                          )}
                        </TouchableOpacity>
                      </View>
                    );
                  })}
                </ScrollView>
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
  hero: {
    paddingTop: 54, paddingBottom: Spacing.xl,
    alignItems: 'center', gap: Spacing.sm,
    paddingHorizontal: Spacing.base,
  },
  backBtn: {
    position: 'absolute', top: 54, left: Spacing.base,
    width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
  },
  playlistIcon: {
    width: 120, height: 120, borderRadius: Radius.xl,
    backgroundColor: Colors.bgElevated, borderWidth: 2, borderColor: Colors.border,
    alignItems: 'center', justifyContent: 'center', marginTop: 40,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  playlistName: { fontFamily: Typography.fontFamily.bold, fontSize: Typography.fontSize.xl, color: Colors.textPrimary },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' },
  trackCount: { fontFamily: Typography.fontFamily.medium, fontSize: Typography.fontSize.xs, color: Colors.textMuted },
  metaDot: { color: Colors.textMuted, fontSize: 10 },
  durationBadge: { fontFamily: Typography.fontFamily.semibold, fontSize: Typography.fontSize.xs, color: Colors.primaryLight },
  dedupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgGlassStrong,
    borderWidth: 1,
    borderColor: Colors.borderGlow,
  },
  dedupBtnText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 10,
    color: Colors.primaryLight,
  },
  actionRow: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  shuffleBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingVertical: 10, paddingHorizontal: 20,
    borderRadius: Radius.full, backgroundColor: Colors.bgElevated,
    borderWidth: 1, borderColor: Colors.primary,
  },
  shuffleText: { fontFamily: Typography.fontFamily.semibold, fontSize: Typography.fontSize.sm, color: Colors.primary },
  playAllBtn: { borderRadius: Radius.full, overflow: 'hidden' },
  playAllGrad: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 10, paddingHorizontal: 24 },
  playAllText: { fontFamily: Typography.fontFamily.semibold, fontSize: Typography.fontSize.sm, color: Colors.textInverse },
  trackRow: { flexDirection: 'row', alignItems: 'center' },
  removeBtn: { paddingRight: Spacing.base, paddingLeft: Spacing.sm },
  modalOverlay: { flex: 1, backgroundColor: Colors.overlay, justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: Colors.bgCard, borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl, padding: Spacing.xl, gap: Spacing.base,
  },
  modalTitle: { fontFamily: Typography.fontFamily.bold, fontSize: Typography.fontSize.lg, color: Colors.textPrimary },
  modalInput: {
    backgroundColor: Colors.bgInput, borderRadius: Radius.md,
    paddingHorizontal: Spacing.base, paddingVertical: 14,
    fontFamily: Typography.fontFamily.regular, fontSize: Typography.fontSize.base,
    color: Colors.textPrimary, borderWidth: 1, borderColor: Colors.border,
  },
  modalBtns: { flexDirection: 'row', gap: Spacing.md },
  cancelBtn: { flex: 1, paddingVertical: 14, borderRadius: Radius.full, backgroundColor: Colors.bgElevated, alignItems: 'center' },
  cancelText: { fontFamily: Typography.fontFamily.semibold, color: Colors.textSecondary },
  saveBtn: { flex: 1, paddingVertical: 14, borderRadius: Radius.full, backgroundColor: Colors.primary, alignItems: 'center' },
  saveText: { fontFamily: Typography.fontFamily.semibold, color: Colors.textInverse },
  utilityRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginTop: Spacing.xs,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  utilityBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  utilityBtnText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: 12,
    color: Colors.primaryLight,
  },
  searchGoBtn: {
    backgroundColor: Colors.primary,
    borderRadius: Radius.md,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  quickAddChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.primary + '55',
  },
  quickAddChipText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: 11,
    color: Colors.primaryLight,
  },
  addAllResultsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Colors.primary,
    paddingVertical: 10,
    borderRadius: Radius.full,
  },
  addAllResultsText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 12,
    color: Colors.textInverse,
  },
  addResultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  addResultTitle: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: 13,
    color: Colors.textPrimary,
  },
  addResultArtist: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: 11,
    color: Colors.textMuted,
  },
  addSingleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Colors.primary + '22',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
