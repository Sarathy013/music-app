import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { showAlert } from '../utils/alert';
import {
  canRequestPackageInstalls,
  checkForAppUpdate,
  cleanupCachedUpdateApks,
  consumePendingUpdatePromptFlag,
  createApkDownloadController,
  notifyIfNewVersionAvailable,
  openAppDetailsSettings,
  openInstallPermissionSettings,
  retryInstallApkFile,
} from '../utils/appUpdater';

const RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const AppUpdateContext = createContext(null);

export function AppUpdateProvider({ children }) {
  const [installedVersion, setInstalledVersion] = useState('2.2.10');
  const [updateInfo, setUpdateInfo] = useState(null);
  const [checking, setChecking] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [reinstallMode, setReinstallMode] = useState(false);
  const [canInstallPackages, setCanInstallPackages] = useState(true);
  const [installStage, setInstallStage] = useState('idle'); // idle | downloading | permission_required | ready | installing | error
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  const lastCheckedAtRef = useRef(0);
  const dismissedVersionRef = useRef(null);
  const pendingApkUriRef = useRef(null);
  const awaitingPermissionRef = useRef(false);
  const activeResumableRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    canRequestPackageInstalls().then((allowed) => {
      if (isMountedRef.current) setCanInstallPackages(allowed);
    });
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !NativeModules?.AppUpdateModule) return undefined;
    const emitter = new NativeEventEmitter(NativeModules.AppUpdateModule);
    const sub = emitter.addListener('appInstallStatus', (payload) => {
      if (!isMountedRef.current || !payload) return;
      if (payload.status === 'pending_user_action') {
        setInstallStage('installing');
        setErrorMessage('');
      } else if (payload.status === 'success') {
        setInstallStage('idle');
        setModalVisible(false);
      } else if (payload.status === 'cancelled') {
        setInstallStage('ready');
        setErrorMessage(payload.message || 'Installation cancelled. Tap Install Update Now to retry.');
      } else if (payload.status === 'failed') {
        setInstallStage('error');
        setErrorMessage(payload.message || 'Android blocked direct install. Tap Open App Info or Browser Download.');
      }
    });
    return () => sub?.remove?.();
  }, []);

  const checkNow = useCallback(async ({ manual = false, force = false, openModalIfAvailable = false } = {}) => {
    if (checking) return null;
    setChecking(true);
    try {
      const [result, permAllowed] = await Promise.all([
        checkForAppUpdate({ force: force || manual }),
        canRequestPackageInstalls(),
      ]);
      if (!isMountedRef.current || !result) return null;

      setCanInstallPackages(permAllowed);
      lastCheckedAtRef.current = Date.now();
      if (result.installedVersion) {
        setInstalledVersion(result.installedVersion);
      }
      setUpdateInfo(result);

      if (result.updateAvailable) {
        setReinstallMode(false);
        await notifyIfNewVersionAvailable(result);
        const shouldOpen = manual || openModalIfAvailable || dismissedVersionRef.current !== result.latestVersion;
        if (shouldOpen) {
          setModalVisible(true);
        }
      } else {
        await cleanupCachedUpdateApks();
        if (manual) {
          if (result.checkFailed) {
            showAlert('Update Check Failed', 'Unable to reach update servers right now. Please try again in a moment.');
          } else {
            showAlert(
              'Up to Date',
              `You are running VibeStream v${result.installedVersion}.`,
              [
                { text: 'OK', style: 'cancel' },
                {
                  text: `Reinstall v${result.latestVersion || result.installedVersion}`,
                  onPress: () => {
                    setReinstallMode(true);
                    setInstallStage('idle');
                    setErrorMessage('');
                    setModalVisible(true);
                  },
                },
              ]
            );
          }
        }
      }
      return result;
    } finally {
      if (isMountedRef.current) {
        setChecking(false);
      }
    }
  }, [checking]);

  useEffect(() => {
    let active = true;
    const startupTimer = setTimeout(async () => {
      if (!active) return;
      const fromNotification = await consumePendingUpdatePromptFlag();
      await checkNow({ force: fromNotification, openModalIfAvailable: fromNotification });
    }, 2600);

    return () => {
      active = false;
      clearTimeout(startupTimer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handleIncomingUrl = ({ url }) => {
      if (typeof url === 'string' && url.includes('openUpdate=1')) {
        checkNow({ force: true, openModalIfAvailable: true });
      }
    };
    const urlSub = Linking.addEventListener('url', handleIncomingUrl);
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (typeof initialUrl === 'string' && initialUrl.includes('openUpdate=1')) {
          checkNow({ force: true, openModalIfAvailable: true });
        }
      })
      .catch(() => {});

    const appStateSub = AppState.addEventListener('change', async (nextState) => {
      if (nextState !== 'active') return;

      const permAllowed = await canRequestPackageInstalls();
      if (isMountedRef.current) setCanInstallPackages(permAllowed);

      if (awaitingPermissionRef.current && pendingApkUriRef.current) {
        awaitingPermissionRef.current = false;
        const installResult = await retryInstallApkFile(pendingApkUriRef.current);
        if (!isMountedRef.current) return;
        if (installResult?.status === 'launched') {
          setInstallStage('installing');
          setErrorMessage('');
          return;
        }
        if (installResult?.status === 'permission_required') {
          setInstallStage('permission_required');
          return;
        }
      }

      if (Date.now() - lastCheckedAtRef.current >= RECHECK_INTERVAL_MS) {
        checkNow();
      }
    });

    return () => {
      urlSub.remove();
      appStateSub.remove();
    };
  }, [checkNow]);

  const openUpdateModal = useCallback(() => {
    if (updateInfo?.updateAvailable) {
      setReinstallMode(false);
      setModalVisible(true);
    } else {
      checkNow({ manual: true, openModalIfAvailable: true });
    }
  }, [checkNow, updateInfo]);

  const dismissUpdateModal = useCallback(() => {
    if (installStage === 'downloading') {
      try {
        activeResumableRef.current?.cancelAsync?.();
      } catch {}
      activeResumableRef.current = null;
      setInstallStage('idle');
      setDownloadProgress(0);
    }
    if (updateInfo?.latestVersion) {
      dismissedVersionRef.current = updateInfo.latestVersion;
    }
    setReinstallMode(false);
    setModalVisible(false);
  }, [installStage, updateInfo]);

  const startUpdate = useCallback(async () => {
    if (!updateInfo) return;
    if (installStage === 'downloading') return;

    if (installStage === 'permission_required' && pendingApkUriRef.current) {
      const retryRes = await retryInstallApkFile(pendingApkUriRef.current);
      if (retryRes?.status === 'launched') {
        setInstallStage('installing');
        setErrorMessage('');
        return;
      }
      if (retryRes?.status === 'permission_required') {
        awaitingPermissionRef.current = true;
        await openInstallPermissionSettings().catch(() => {});
        return;
      }
    }

    setErrorMessage('');
    setDownloadProgress(0);
    setDownloadedBytes(0);
    setTotalBytes(Number(updateInfo.sizeBytes || 0));
    setInstallStage('downloading');

    try {
      const runDownload = createApkDownloadController(updateInfo, {
        onProgress: ({ progress, downloadedBytes: dBytes, totalBytes: tBytes }) => {
          if (!isMountedRef.current) return;
          setDownloadProgress(progress);
          setDownloadedBytes(dBytes);
          if (tBytes > 0) setTotalBytes(tBytes);
        },
        onResumableCreated: (resumable) => {
          activeResumableRef.current = resumable;
        },
      });

      const outcome = await runDownload();
      if (!isMountedRef.current) return;
      activeResumableRef.current = null;

      if (outcome?.fileUri) {
        pendingApkUriRef.current = outcome.fileUri;
      }

      if (outcome?.status === 'launched') {
        setDownloadProgress(1);
        setInstallStage('installing');
      } else if (outcome?.status === 'permission_required') {
        setDownloadProgress(1);
        setInstallStage('permission_required');
        awaitingPermissionRef.current = true;
        await openInstallPermissionSettings().catch(() => {});
      } else if (outcome?.status === 'browser_opened') {
        setInstallStage('idle');
        setModalVisible(false);
      } else if (outcome?.status === 'invalid_file') {
        setInstallStage('error');
        setErrorMessage(outcome?.message || 'Downloaded APK could not be verified.');
      } else {
        setDownloadProgress(1);
        setInstallStage('ready');
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      activeResumableRef.current = null;
      const msg = err?.message || 'Failed to download update package.';
      if (/cancel/i.test(msg)) {
        setInstallStage('idle');
      } else {
        setInstallStage('error');
        setErrorMessage(msg);
      }
    }
  }, [installStage, updateInfo]);

  const requestInstallPermission = useCallback(async () => {
    awaitingPermissionRef.current = true;
    try {
      await openInstallPermissionSettings();
    } catch (err) {
      awaitingPermissionRef.current = false;
      setErrorMessage(err?.message || 'Open Settings and enable "Allow from this source" for VibeStream.');
    }
  }, []);

  const openAppInfoSettings = useCallback(async () => {
    awaitingPermissionRef.current = Boolean(pendingApkUriRef.current);
    await openAppDetailsSettings();
  }, []);

  const openBrowserDownload = useCallback(async () => {
    const targetUrl = updateInfo?.downloadUrl || updateInfo?.releaseUrl;
    if (!targetUrl) return;
    await Linking.openURL(targetUrl).catch(() => {});
  }, [updateInfo]);

  const triggerManualInstallRetry = useCallback(async () => {
    if (!pendingApkUriRef.current) {
      return startUpdate();
    }
    const res = await retryInstallApkFile(pendingApkUriRef.current);
    if (res?.status === 'launched') {
      setInstallStage('installing');
      setErrorMessage('');
    } else if (res?.status === 'permission_required') {
      await requestInstallPermission();
    } else if (Platform.OS === 'android') {
      await openBrowserDownload();
    }
  }, [openBrowserDownload, requestInstallPermission, startUpdate]);

  return (
    <AppUpdateContext.Provider
      value={{
        installedVersion,
        updateInfo,
        checking,
        modalVisible,
        reinstallMode,
        canInstallPackages,
        installStage,
        downloadProgress,
        downloadedBytes,
        totalBytes,
        errorMessage,
        checkNow,
        openUpdateModal,
        dismissUpdateModal,
        startUpdate,
        requestInstallPermission,
        openAppInfoSettings,
        openBrowserDownload,
        triggerManualInstallRetry,
      }}
    >
      {children}
    </AppUpdateContext.Provider>
  );
}

export function useAppUpdate() {
  return useContext(AppUpdateContext);
}
