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
    const downloads = await getDownloadedTracks();
    return downloads.some((t) => t.id === trackId);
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
    const sanitizedTitle = (track.title || 'track').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `${track.id || 'track'}_${sanitizedTitle}.mp3`;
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
    const downloadedTrack = {
      ...track,
      isDownloaded: true,
      localUri: result.uri,
      downloadedAt: new Date().toISOString(),
    };

    const currentDownloads = await getDownloadedTracks();
    const updated = [downloadedTrack, ...currentDownloads.filter((t) => t.id !== track.id)];
    await AsyncStorage.setItem(DOWNLOADS_KEY, JSON.stringify(updated));

    notifyDownloadsChanged({ type: 'added', trackId: downloadedTrack?.id || track?.id, track: downloadedTrack });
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

let cachedIdSetPromise = null;

subscribeDownloadsChanged(() => {
  cachedIdSetPromise = null;
});

export async function getDownloadedTrackIdSet() {
  if (!cachedIdSetPromise) {
    cachedIdSetPromise = getDownloadedTracks()
      .then((list) => new Set((Array.isArray(list) ? list : []).map((t) => String(t.id))))
      .catch(() => {
        cachedIdSetPromise = null;
        return new Set();
      });
  }
  return cachedIdSetPromise;
}
