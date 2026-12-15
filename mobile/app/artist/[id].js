import React, { useState, useEffect } from 'react';
import { View, Text, FlatList, StyleSheet, TouchableOpacity, Image } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Colors, Typography, Spacing, Radius, MINI_PLAYER_HEIGHT } from '../../constants/theme';
import { musicAPI } from '../../services/api';
import TrackCard from '../../components/TrackCard';
import EmptyState from '../../components/EmptyState';
import { usePlayer } from '../../store/PlayerContext';
import { deduplicateTracks } from '../../utils/helpers';
import { downloadMultipleSongs } from '../../utils/downloader';
import { TrackSkeleton, SkeletonBox } from '../../components/SkeletonLoader';

export default function ArtistScreen() {
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const { loadAndPlay, addMultipleToQueue, currentTrack } = usePlayer();

  const [artist, setArtist] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(Boolean(id));
  const [addedQueue, setAddedQueue] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [dlProgress, setDlProgress] = useState(null);

  useEffect(() => {
    if (!id) return;
    musicAPI.getArtist(id).then((res) => {
      if (res?.artist) setArtist(res.artist);
      if (res?.tracks) setTracks(deduplicateTracks(res.tracks));
    }).catch(() => {}).finally(() => setLoading(false));
  }, [id]);

  if (loading) {
    return (
      <View style={styles.screen}>
        <View style={styles.heroSkeleton}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
          </TouchableOpacity>
          <SkeletonBox width={110} height={110} borderRadius={55} style={{ marginTop: 40 }} />
          <SkeletonBox width={180} height={22} borderRadius={4} style={{ marginTop: 14 }} />
          <SkeletonBox width={100} height={14} borderRadius={4} style={{ marginTop: 8 }} />
        </View>
        <View style={{ marginTop: 24 }}>
          {Array.from({ length: 8 }).map((_, i) => (
            <TrackSkeleton key={i} />
          ))}
        </View>
      </View>
    );
  }

  if (!artist) {
    return (
      <EmptyState
        icon="person"
        title="Artist not found"
        subtitle="This artist could not be loaded."
        actionLabel="Go Back"
        onAction={() => router.back()}
      />
    );
  }

  const handleDownloadAll = async () => {
    if (!tracks.length || downloadingAll) return;
    setDownloadingAll(true);
    setDlProgress({ completed: 0, total: tracks.length });
    try {
      await downloadMultipleSongs(
        tracks,
        (prog) => setDlProgress(prog),
        { label: artist?.name || 'Artist Songs' }
      );
    } finally {
      setDownloadingAll(false);
      setDlProgress(null);
    }
  };

  const handleQueueAll = () => {
    if (tracks.length && addMultipleToQueue) {
      addMultipleToQueue(tracks);
      setAddedQueue(true);
      setTimeout(() => setAddedQueue(false), 1500);
    }
  };

  return (
    <View style={styles.screen}>
      <FlatList
        data={tracks}
        keyExtractor={(item, index) => String(item.id || item.trackId || item._id || index)}
        renderItem={({ item, index }) => (
          <TrackCard track={item} queue={tracks} index={index} />
        )}
        contentContainerStyle={{ paddingBottom: currentTrack ? MINI_PLAYER_HEIGHT + 24 : 24 }}
        showsVerticalScrollIndicator={false}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={5}
        removeClippedSubviews={true}
        ListHeaderComponent={
          <>
            <LinearGradient
              colors={[Colors.primaryDark, Colors.bg]}
              style={styles.hero}
            >
              <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
                <Ionicons name="arrow-back" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
              <View style={styles.avatar}>
                {artist.artworkUrl || artist.imageUrl ? (
                  <Image source={{ uri: artist.artworkUrl || artist.imageUrl }} style={StyleSheet.absoluteFill} borderRadius={50} />
                ) : (
                  <Text style={styles.avatarText}>{artist.name?.[0] || 'A'}</Text>
                )}
              </View>
              <Text style={styles.artistName}>{artist.name}</Text>
              {artist.era && <Text style={styles.artistEra}>{artist.era}</Text>}
              {artist.bio ? (
                <Text style={styles.bio} numberOfLines={4}>{artist.bio}</Text>
              ) : null}
              {tracks.length > 0 && (
                <View style={styles.heroActionsRow}>
                  <TouchableOpacity
                    style={styles.playAllBtn}
                    onPress={() => loadAndPlay(tracks[0], tracks, 0)}
                  >
                    <LinearGradient colors={[Colors.primary, Colors.accentGlow]} style={styles.playAllGrad}>
                      <Ionicons name="play" size={20} color={Colors.textInverse} />
                      <Text style={styles.playAllText}>Play All</Text>
                    </LinearGradient>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.queueAllBtn, addedQueue && styles.queueBtnSuccess]}
                    onPress={handleQueueAll}
                    activeOpacity={0.8}
                  >
                    <Ionicons
                      name={addedQueue ? "checkmark-circle" : "add-circle-outline"}
                      size={18}
                      color={addedQueue ? Colors.success : Colors.primaryLight}
                    />
                    <Text style={[styles.queueBtnText, addedQueue && { color: Colors.success }]}>
                      {addedQueue ? "Queued!" : "+ Queue All"}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.queueAllBtn}
                    onPress={handleDownloadAll}
                    disabled={downloadingAll}
                    activeOpacity={0.8}
                  >
                    <Ionicons
                      name={downloadingAll ? 'hourglass-outline' : 'cloud-download-outline'}
                      size={18}
                      color={Colors.primaryLight}
                    />
                    <Text style={styles.queueBtnText}>
                      {downloadingAll && dlProgress?.total
                        ? `${dlProgress.completed}/${dlProgress.total}`
                        : 'Download All'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </LinearGradient>

            <View style={styles.tracksHeader}>
              <Text style={styles.tracksTitle}>Popular Tracks</Text>
              <Text style={styles.trackCount}>{tracks.length} tracks</Text>
            </View>
          </>
        }
        ListEmptyComponent={
          <EmptyState icon="musical-notes" title="No tracks found" subtitle="No tracks available for this composer." />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
  heroSkeleton: {
    paddingTop: 54,
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.base,
  },
  hero: {
    paddingTop: 54,
    paddingBottom: Spacing['2xl'],
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.base,
  },
  backBtn: {
    position: 'absolute',
    top: 54,
    left: Spacing.base,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 110,
    height: 110,
    borderRadius: 55,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 40,
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius: 20,
    elevation: 15,
  },
  avatarText: { fontFamily: Typography.fontFamily.bold, fontSize: 44, color: Colors.textInverse },
  artistName: { fontFamily: Typography.fontFamily.bold, fontSize: Typography.fontSize['2xl'], color: Colors.textPrimary, textAlign: 'center' },
  artistEra: { fontFamily: Typography.fontFamily.regular, fontSize: Typography.fontSize.sm, color: Colors.primaryLight },
  bio: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: Spacing.lg,
    marginTop: Spacing.sm,
  },
  heroActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    marginTop: Spacing.base,
  },
  playAllBtn: { borderRadius: Radius.full, overflow: 'hidden' },
  playAllGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  playAllText: { fontFamily: Typography.fontFamily.semibold, fontSize: Typography.fontSize.base, color: Colors.textInverse },
  queueAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  queueBtnSuccess: {
    borderColor: Colors.success,
    backgroundColor: Colors.success + '18',
  },
  queueBtnText: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.primaryLight,
  },
  tracksHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.base,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  tracksTitle: { fontFamily: Typography.fontFamily.bold, fontSize: Typography.fontSize.lg, color: Colors.textPrimary },
  trackCount: { fontFamily: Typography.fontFamily.regular, fontSize: Typography.fontSize.sm, color: Colors.textMuted },
});
