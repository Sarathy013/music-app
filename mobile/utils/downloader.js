import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { showAlert } from './alert';

const DOWNLOADS_KEY = '@vibestream_downloads';

// Optional safe loader for MediaLibrary (Expo Go doesn't include it by default)
let MediaLibrary = null;
try {
  MediaLibrary = require('expo-media-library');
} catch {
  MediaLibrary = null;
}

export async function getDownloadedTracks() {
  try {
    const raw = await AsyncStorage.getItem(DOWNLOADS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function isTrackDownloaded(trackId) {
  if (!trackId) return false;
  try {
    const tid = String(trackId);
    const downloads = await getDownloadedTracks();
    return downloads.some((t) => String(t.id || t.trackId) === tid);
  } catch {
    return false;
  }
}

const downloadListeners = new Set();

export function subscribeDownloadsChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  downloadListeners.add(listener);
  return () => {
    downloadListeners.delete(listener);
  };
}

export function notifyDownloadsChanged(payload) {
  downloadListeners.forEach((listener) => {
    try {
      listener(payload);
    } catch {}
  });
}

async function resolveDownloadableTrack(inputTrack) {
  if (!inputTrack) return null;
  if (inputTrack.streamUrl) return inputTrack;
  if (!inputTrack.id) return inputTrack;
  try {
    const { musicAPI } = require('../services/api');
    const res = await musicAPI.getTrack(inputTrack.id);
    if (res?.track?.streamUrl) {
      return { ...inputTrack, ...res.track };
    }
  } catch {}
  return inputTrack;
}

export async function downloadSong(inputTrack, onProgress = null, options = {}) {
  const silent = Boolean(options?.silent);
  const track = await resolveDownloadableTrack(inputTrack);
  if (!track || !track.streamUrl) {
    if (!silent) {
      showAlert('Error', 'No stream URL available to download this track.');
    }
    return null;
  }

  // Web fallback: Trigger standard browser download
  if (Platform.OS === 'web') {
    try {
      const a = document.createElement('a');
      a.href = track.streamUrl;
      a.download = `${track.artist || 'Unknown'} - ${track.title || 'Track'}.mp3`;
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (!silent) {
        showAlert('Downloading', `Downloading "${track.title}" in your browser.`);
      }
      return true;
    } catch (e) {
      if (!silent) {
        showAlert('Download Failed', e?.message || 'Unable to download track');
      }
      return null;
    }
  }

  // Native: expo-file-system/legacy (safe, recommended by Expo docs, no deprecation warning)
  try {
    const sanitizedId = String(track.id || track.trackId || 'track').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    const sanitizedTitle = String(track.title || 'track').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    const filename = `${sanitizedId}_${sanitizedTitle}.mp3`;
    const targetDir = `${FileSystem.documentDirectory}downloads/`;

    try {
      const dirInfo = await FileSystem.getInfoAsync(targetDir);
      if (!dirInfo.exists) {
        await FileSystem.makeDirectoryAsync(targetDir, { intermediates: true });
      }
    } catch {
      await FileSystem.makeDirectoryAsync(targetDir, { intermediates: true }).catch(() => {});
    }

    const fileUri = `${targetDir}${filename}`;

    const downloadResumable = FileSystem.createDownloadResumable(
      track.streamUrl,
      fileUri,
      {},
      (downloadProgress) => {
        const progress =
          downloadProgress.totalBytesWritten /
          downloadProgress.totalBytesExpectedToWrite;
        if (onProgress && !isNaN(progress)) {
          onProgress(progress);
        }
      }
    );

    const result = await downloadResumable.downloadAsync();
    if (!result || !result.uri) {
      throw new Error('Download failed to complete');
    }
    if (typeof result.status === 'number' && result.status >= 400) {
      await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
      throw new Error(`Audio stream unavailable (HTTP ${result.status})`);
    }
    const fileInfo = await FileSystem.getInfoAsync(result.uri);
    if (!fileInfo?.exists || (typeof fileInfo.size === 'number' && fileInfo.size < 4096)) {
      await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
      throw new Error('Downloaded audio file was incomplete or invalid.');
    }

    // Try to export to device media library if available & permitted
    if (MediaLibrary && typeof MediaLibrary.requestPermissionsAsync === 'function') {
      try {
        const { status } = await MediaLibrary.requestPermissionsAsync();
        if (status === 'granted') {
          const asset = await MediaLibrary.createAssetAsync(result.uri);
          await MediaLibrary.createAlbumAsync('VibeStream', asset, false);
        }
      } catch (permErr) {
        console.log('MediaLibrary export optional skip:', permErr.message);
      }
    }

    // Save download metadata in storage so user can view/play in library offline
    const normalizedId = String(track.id || track.trackId);
    const downloadedTrack = {
      ...track,
      id: normalizedId,
      isDownloaded: true,
      localUri: result.uri,
      downloadedAt: new Date().toISOString(),
    };

    const currentDownloads = await getDownloadedTracks();
    const updated = [
      downloadedTrack,
      ...currentDownloads.filter((t) => String(t.id || t.trackId) !== normalizedId),
    ];
    await AsyncStorage.setItem(DOWNLOADS_KEY, JSON.stringify(updated));

    notifyDownloadsChanged({ type: 'added', trackId: downloadedTrack.id, track: downloadedTrack });
    if (!silent) {
      showAlert('Downloaded!', `"${track.title}" is saved for offline listening.`);
    }
    return downloadedTrack;
  } catch (err) {
    console.warn('Download error:', err.message);
    if (!silent) {
      showAlert('Download Failed', err.message || 'Could not download audio file.');
    }
    return null;
  }
}


export async function downloadMultipleSongs(tracks = [], onProgress = null, options = {}) {
  const silent = Boolean(options?.silent);
  const label = options?.label || 'Playlist';
  const uniqueTracks = [];
  const seen = new Set();

  for (const item of tracks || []) {
    if (!item?.id || seen.has(String(item.id))) continue;
    seen.add(String(item.id));
    uniqueTracks.push(item);
  }

  const total = uniqueTracks.length;
  if (total === 0) {
    if (!silent) {
      showAlert('Nothing to Download', 'No playable songs found to download.');
    }
    return { downloadedCount: 0, skippedCount: 0, failedCount: 0, total: 0 };
  }

  let completed = 0;
  let downloadedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  const pending = [];
  for (const item of uniqueTracks) {
    const alreadySaved = await isTrackDownloaded(item.id);
    if (alreadySaved) {
      skippedCount += 1;
      completed += 1;
      onProgress?.({ completed, total, downloadedCount, skippedCount, failedCount });
    } else {
      pending.push(item);
    }
  }

  const BATCH_SIZE = 2;
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        try {
          const saved = await downloadSong(item, null, { silent: true });
          if (saved) {
            downloadedCount += 1;
          } else {
            failedCount += 1;
          }
        } catch {
          failedCount += 1;
        } finally {
          completed += 1;
          onProgress?.({ completed, total, downloadedCount, skippedCount, failedCount });
        }
      })
    );
  }

  notifyDownloadsChanged({ type: 'batch', downloadedCount, skippedCount, failedCount, total });

  if (!silent) {
    if (downloadedCount > 0) {
      showAlert(
        'Offline Download Complete',
        `Saved ${downloadedCount} new song${downloadedCount === 1 ? '' : 's'} from ${label}` +
          (skippedCount > 0 ? ` (${skippedCount} already offline)` : '') +
          (failedCount > 0 ? `. ${failedCount} unavailable.` : '.')
      );
    } else if (skippedCount > 0 && failedCount === 0) {
      showAlert('Already Downloaded', `All ${skippedCount} songs in ${label} are already saved offline.`);
    } else {
      showAlert('Download Unavailable', `Could not download songs from ${label} right now.`);
    }
  }

  return { downloadedCount, skippedCount, failedCount, total };
}

let cachedDownloadsPromise = null;

subscribeDownloadsChanged(() => {
  cachedDownloadsPromise = null;
});

async function getDownloadsByIdMap() {
  if (!cachedDownloadsPromise) {
    cachedDownloadsPromise = getDownloadedTracks()
      .then((list) => {
        const map = new Map();
        for (const item of Array.isArray(list) ? list : []) {
          const id = item?.id || item?.trackId;
          if (id) map.set(String(id), item);
        }
        return map;
      })
      .catch(() => {
        cachedDownloadsPromise = null;
        return new Map();
      });
  }
  return cachedDownloadsPromise;
}

export async function getDownloadedTrackIdSet() {
  const map = await getDownloadsByIdMap();
  return new Set(map.keys());
}

export async function removeDownloadedTrack(trackId) {
  if (!trackId) return false;
  const targetId = String(trackId);
  try {
    const currentDownloads = await getDownloadedTracks();
    const removed = currentDownloads.find((t) => String(t.id || t.trackId) === targetId);
    const remaining = currentDownloads.filter((t) => String(t.id || t.trackId) !== targetId);
    if (Platform.OS !== 'web' && removed?.localUri) {
      await FileSystem.deleteAsync(removed.localUri, { idempotent: true }).catch(() => {});
    }
    await AsyncStorage.setItem(DOWNLOADS_KEY, JSON.stringify(remaining));
    notifyDownloadsChanged({ type: 'removed', trackId: targetId });
    return true;
  } catch {
    return false;
  }
}

export async function getVerifiedLocalUri(track) {
  if (Platform.OS === 'web' || !track) return null;
  const tid = track.id || track.trackId;
  const directUri = typeof track.localUri === 'string' && track.localUri.startsWith('file://')
    ? track.localUri
    : null;

  let candidateUri = directUri;
  if (!candidateUri && tid) {
    const map = await getDownloadsByIdMap();
    const entry = map.get(String(tid));
    candidateUri = entry?.localUri || null;
  }
  if (!candidateUri) return null;

  try {
    const info = await FileSystem.getInfoAsync(candidateUri);
    if (info?.exists && (info.size === undefined || info.size >= 4096)) {
      return candidateUri;
    }
  } catch {}

  if (tid) {
    await removeDownloadedTrack(tid);
  }
  return null;
}
