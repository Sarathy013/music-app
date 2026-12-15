import * as FileSystem from 'expo-file-system/legacy';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking, NativeModules, Platform } from 'react-native';
import { appAPI } from '../services/api';
import {
  GITHUB_LATEST_APK_URL,
  GITHUB_LATEST_RELEASE_API,
  GITHUB_LATEST_RELEASE_URL,
  compareSemver,
  parseGitHubRelease,
} from './appUpdateHelpers';

const NOTIFIED_UPDATE_VERSION_KEY = '@vibestream_notified_update_version';
const UPDATE_APK_FILENAME = 'VibeStream-update.apk';
const MIN_VALID_APK_BYTES = 10 * 1024 * 1024;

function getNativeAppUpdateModule() {
  if (Platform.OS !== 'android') return null;
  return NativeModules?.AppUpdateModule || null;
}

export async function getInstalledVersionInfo() {
  const fallbackVersion = Constants.expoConfig?.version || '2.2.9';
  const mod = getNativeAppUpdateModule();
  if (mod?.getInstalledAppVersion) {
    try {
      const info = await mod.getInstalledAppVersion();
      if (info?.versionName) {
        return {
          versionName: String(info.versionName),
          versionCode: Number(info.versionCode || 0),
          packageName: info.packageName || 'com.vibestream.app',
          isNativeAndroid: true,
        };
      }
    } catch {}
  }
  return {
    versionName: fallbackVersion,
    versionCode: 0,
    packageName: 'com.vibestream.app',
    isNativeAndroid: Platform.OS === 'android' && Boolean(mod),
  };
}

async function fetchReleaseDirectlyFromGitHub() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VibeStream-App',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return parseGitHubRelease(data);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkForAppUpdate({ force = false } = {}) {
  const installed = await getInstalledVersionInfo();

  let release = null;
  try {
    const res = await appAPI.getLatestVersion(installed.versionName, { force });
    if (res?.success && res?.latestVersion) {
      release = res;
    }
  } catch {}

  if (!release || !release.latestVersion) {
    release = await fetchReleaseDirectlyFromGitHub();
  }

  if (!release || !release.latestVersion) {
    return {
      installedVersion: installed.versionName,
      installedVersionCode: installed.versionCode,
      isNativeAndroid: installed.isNativeAndroid,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: GITHUB_LATEST_RELEASE_URL,
      downloadUrl: GITHUB_LATEST_APK_URL,
      releaseNotes: [],
      sizeBytes: 0,
      checkFailed: true,
    };
  }

  const updateAvailable = compareSemver(release.latestVersion, installed.versionName) > 0;
  return {
    installedVersion: installed.versionName,
    installedVersionCode: installed.versionCode,
    isNativeAndroid: installed.isNativeAndroid,
    latestVersion: release.latestVersion,
    buildNumber: release.buildNumber || null,
    tagName: release.tagName || null,
    releaseName: release.releaseName || `VibeStream v${release.latestVersion}`,
    releaseUrl: release.releaseUrl || GITHUB_LATEST_RELEASE_URL,
    downloadUrl: release.downloadUrl || GITHUB_LATEST_APK_URL,
    assetName: release.assetName || 'VibeStream.apk',
    sizeBytes: Number(release.sizeBytes || 0),
    publishedAt: release.publishedAt || null,
    releaseNotes: Array.isArray(release.releaseNotes) ? release.releaseNotes : [],
    updateAvailable,
    checkFailed: false,
  };
}

export async function notifyIfNewVersionAvailable(updateInfo) {
  if (Platform.OS !== 'android') return false;
  if (!updateInfo?.updateAvailable || !updateInfo?.latestVersion) return false;
  const mod = getNativeAppUpdateModule();
  if (!mod?.showUpdateNotification) return false;

  try {
    const lastNotified = await AsyncStorage.getItem(NOTIFIED_UPDATE_VERSION_KEY);
    if (lastNotified === updateInfo.latestVersion) {
      return false;
    }
    const summary = Array.isArray(updateInfo.releaseNotes) && updateInfo.releaseNotes.length > 0
      ? updateInfo.releaseNotes[0]
      : `Tap to download and install VibeStream v${updateInfo.latestVersion}.`;
    const shown = await mod.showUpdateNotification(String(updateInfo.latestVersion), summary);
    if (shown) {
      await AsyncStorage.setItem(NOTIFIED_UPDATE_VERSION_KEY, String(updateInfo.latestVersion));
    }
    return Boolean(shown);
  } catch {
    return false;
  }
}

export async function cancelUpdateNotification() {
  try {
    await getNativeAppUpdateModule()?.cancelUpdateNotification?.();
  } catch {}
}

export async function consumePendingUpdatePromptFlag() {
  try {
    const mod = getNativeAppUpdateModule();
    if (!mod?.consumeOpenUpdateFlag) return false;
    return Boolean(await mod.consumeOpenUpdateFlag());
  } catch {
    return false;
  }
}

export async function cleanupCachedUpdateApks() {
  if (Platform.OS === 'web' || !FileSystem.cacheDirectory) return;
  try {
    const destUri = `${FileSystem.cacheDirectory}${UPDATE_APK_FILENAME}`;
    const info = await FileSystem.getInfoAsync(destUri);
    if (info.exists) {
      await FileSystem.deleteAsync(destUri, { idempotent: true });
    }
  } catch {}
}

export async function openInstallPermissionSettings() {
  const mod = getNativeAppUpdateModule();
  if (!mod?.openInstallPermissionSettings) {
    return false;
  }
  return Boolean(await mod.openInstallPermissionSettings());
}

export async function retryInstallApkFile(fileUri) {
  const mod = getNativeAppUpdateModule();
  if (!mod?.installApk || !fileUri) {
    return { status: 'fallback' };
  }
  try {
    const res = await mod.installApk(fileUri);
    if (res?.status === 'launched') {
      await cancelUpdateNotification();
    }
    return res || { status: 'fallback' };
  } catch (err) {
    return { status: 'error', message: err?.message || 'Unable to launch package installer' };
  }
}

export function createApkDownloadController(updateInfo, { onProgress, onResumableCreated } = {}) {
  return async () => {
    const downloadUrl = updateInfo?.downloadUrl || GITHUB_LATEST_APK_URL;
    if (Platform.OS === 'web' || !FileSystem.cacheDirectory) {
      await Linking.openURL(downloadUrl);
      return { status: 'browser_opened' };
    }

    const destUri = `${FileSystem.cacheDirectory}${UPDATE_APK_FILENAME}`;
    try {
      const existing = await FileSystem.getInfoAsync(destUri);
      if (existing.exists) {
        await FileSystem.deleteAsync(destUri, { idempotent: true });
      }
    } catch {}

    const resumable = FileSystem.createDownloadResumable(
      downloadUrl,
      destUri,
      {},
      (progressEvent) => {
        const written = Number(progressEvent?.totalBytesWritten || 0);
        const expected = Number(
          progressEvent?.totalBytesExpectedToWrite > 0
            ? progressEvent.totalBytesExpectedToWrite
            : updateInfo?.sizeBytes || 0
        );
        const pct = expected > 0 ? Math.min(1, Math.max(0, written / expected)) : 0;
        onProgress?.({ progress: pct, downloadedBytes: written, totalBytes: expected });
      }
    );

    onResumableCreated?.(resumable);
    const result = await resumable.downloadAsync();
    if (!result?.uri) {
      throw new Error('Download was cancelled or did not complete.');
    }

    const fileInfo = await FileSystem.getInfoAsync(result.uri, { size: true });
    if (!fileInfo.exists || (typeof fileInfo.size === 'number' && fileInfo.size < MIN_VALID_APK_BYTES)) {
      await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
      throw new Error('Downloaded update file is incomplete. Please try again or download from GitHub Releases.');
    }

    const mod = getNativeAppUpdateModule();
    if (!mod?.installApk) {
      return { status: 'fallback', fileUri: result.uri };
    }

    const installResult = await mod.installApk(result.uri);
    if (installResult?.status === 'launched') {
      await cancelUpdateNotification();
    }
    return {
      ...(installResult || {}),
      fileUri: result.uri,
    };
  };
}
