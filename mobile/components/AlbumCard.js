import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Animated } from 'react-native';
import { Image } from 'expo-image';
import FadeIn from './FadeIn';
import { Ionicons } from '@expo/vector-icons';
import AddToPlaylistModal from './AddToPlaylistModal';
import { downloadSong, getDownloadedTrackIdSet, subscribeDownloadsChanged } from '../utils/downloader';
import { LinearGradient } from 'expo-linear-gradient';
import { Colors, Typography, Spacing, Radius, Shadow } from '../constants/theme';
import { usePlayer } from '../store/PlayerContext';
import { useRouter } from 'expo-router';

const CARD_QUICK_ACTIONS_STYLE = {
  position: 'absolute',
  bottom: 8,
  right: 8,
  flexDirection: 'row',
  alignItems: 'center',
  gap: 6,
  zIndex: 4,
};

const CARD_QUICK_BTN_STYLE = {
  width: 30,
  height: 30,
  borderRadius: 15,
  backgroundColor: 'rgba(10, 10, 18, 0.82)',
  borderWidth: 1,
  borderColor: 'rgba(255, 255, 255, 0.16)',
  alignItems: 'center',
  justifyContent: 'center',
};

function AlbumCardComponent({ item, onPress, style, size = 'md' }) {
  const { loadAndPlay, currentTrack } = usePlayer();
  const [showPlaylistModal, setShowPlaylistModal] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [isDownloaded, setIsDownloaded] = React.useState(false);

  const isSongItem = Boolean(
    item &&
      item.id &&
      (item.streamUrl ||
        (!String(item.id).includes('-album-') &&
          !String(item.id).includes('-artist-') &&
          item.type !== 'album' &&
          item.type !== 'artist' &&
          item.type !== 'playlist'))
  );

  React.useEffect(() => {
    let mounted = true;
    if (!isSongItem || !item?.id) return undefined;
    const syncStatus = async () => {
      const idSet = await getDownloadedTrackIdSet();
      if (mounted) setIsDownloaded(idSet.has(String(item.id)));
    };
    syncStatus();
    const unsubscribe = subscribeDownloadsChanged(syncStatus);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [isSongItem, item?.id]);

  const handleDirectDownload = async (e) => {
    e?.stopPropagation?.();
    if (downloading || !item) return;
    setDownloading(true);
    try {
      const saved = await downloadSong(item);
      if (saved) setIsDownloaded(true);
    } finally {
      setDownloading(false);
    }
  };
  const router = useRouter();
  const isLarge = size === 'lg';
  const cardSize = isLarge ? 170 : 148;
  const [scaleAnim] = useState(() => new Animated.Value(1));

  const isActive = currentTrack?.album === (item?.name || item?.title);

  const handlePress = () => {
    if (onPress) {
      onPress(item);
    } else if (item?.streamUrl) {
      loadAndPlay(item, [item], 0);
    } else if (item?.id) {
      router.push(`/album/${item.id}`);
    }
  };

  const handlePressIn = () =>
    Animated.spring(scaleAnim, { toValue: 0.95, useNativeDriver: true }).start();
  const handlePressOut = () =>
    Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true }).start();

  return (
    <FadeIn>
    <Animated.View style={{ transform: [{ scale: scaleAnim }] }}>
      <TouchableOpacity
        style={[styles.card, { width: cardSize }, style]}
        onPress={handlePress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        activeOpacity={0.95}
      >
        <View style={[styles.artworkWrap, { width: cardSize, height: cardSize }, isActive && styles.activeArtwork]}>
          {item.artworkUrl || item.coverImage ? (
            <Image
              source={{ uri: item.artworkUrl || item.coverImage }}
              style={styles.artwork}
              cachePolicy="memory-disk"
              transition={220}
            />
          ) : (
            <LinearGradient
              colors={[Colors.primary, Colors.accent]}
              style={styles.artwork}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
            >
              <Ionicons name="musical-notes" size={isLarge ? 40 : 32} color={Colors.textInverse} />
            </LinearGradient>
          )}
          <LinearGradient
            colors={['transparent', 'rgba(10,10,18,0.8)']}
            style={styles.gradientOverlay}
          />
          {item.source && (
            <View style={[styles.sourceBadge, { backgroundColor: item.source === 'jamendo' ? Colors.teal + 'DD' : Colors.primaryDark + 'DD' }]}>
              <Text style={styles.sourceText}>
                {item.source === 'jamendo' ? (item.license === 'Creative Commons' ? 'CC' : 'Jamendo') : item.source === 'musopen' ? 'Classical' : item.source}
              </Text>
            </View>
          )}
          {isSongItem && (
            <View style={CARD_QUICK_ACTIONS_STYLE}>
              <TouchableOpacity
                onPress={handleDirectDownload}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={CARD_QUICK_BTN_STYLE}
                activeOpacity={0.75}
              >
                <Ionicons
                  name={downloading ? 'hourglass-outline' : isDownloaded ? 'checkmark-circle' : 'cloud-download-outline'}
                  size={15}
                  color={downloading ? '#C4B5FD' : isDownloaded ? '#10B981' : '#FFFFFF'}
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={(e) => {
                  e?.stopPropagation?.();
                  setShowPlaylistModal(true);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={CARD_QUICK_BTN_STYLE}
                activeOpacity={0.75}
              >
                <Ionicons name="bookmark-outline" size={14} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          )}
        </View>
        <Text style={styles.name} numberOfLines={2}>
          {item.name || item.title}
        </Text>
        {item.artist && (
          <Text style={styles.artist} numberOfLines={1}>
            {item.artist}
          </Text>
        )}
      </TouchableOpacity>
      {isSongItem && showPlaylistModal && (
        <AddToPlaylistModal
          visible={showPlaylistModal}
          track={item}
          onClose={() => setShowPlaylistModal(false)}
        />
      )}
    </Animated.View>
    </FadeIn>
  );
}

const AlbumCard = React.memo(AlbumCardComponent);
export default AlbumCard;

const styles = StyleSheet.create({
  card: {
    marginRight: Spacing.md,
  },
  artworkWrap: {
    borderRadius: Radius.xl,
    overflow: 'hidden',
    marginBottom: Spacing.sm,
    ...Shadow.md,
  },
  activeArtwork: {
    borderWidth: 2,
    borderColor: Colors.primary,
  },
  artwork: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradientOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: Radius.xl,
  },
  sourceBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: Radius.sm,
  },
  sourceText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 9,
    color: Colors.white,
    letterSpacing: 0.5,
  },
  name: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
    lineHeight: 18,
  },
  artist: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textSecondary,
    marginTop: 2,
  },
});
