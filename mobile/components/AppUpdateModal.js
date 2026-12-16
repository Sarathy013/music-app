import React from 'react';
import {
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { Colors, Radius, Shadow, Spacing, Typography } from '../constants/theme';
import { useAppUpdate } from '../store/AppUpdateContext';
import { formatBytes } from '../utils/appUpdateHelpers';

export default function AppUpdateModal() {
  const ctx = useAppUpdate();
  if (!ctx) return null;

  const {
    installedVersion,
    updateInfo,
    modalVisible,
    reinstallMode,
    installStage,
    downloadProgress,
    downloadedBytes,
    totalBytes,
    errorMessage,
    dismissUpdateModal,
    startUpdate,
    requestInstallPermission,
    openAppInfoSettings,
    openBrowserDownload,
    triggerManualInstallRetry,
  } = ctx;

  if (!modalVisible || (!updateInfo?.updateAvailable && !reinstallMode)) return null;

  const isDownloading = installStage === 'downloading';
  const needsPermission = installStage === 'permission_required';
  const isInstalling = installStage === 'installing';
  const isReady = installStage === 'ready';
  const isError = installStage === 'error';

  const percent = Math.round(Math.min(1, Math.max(0, downloadProgress)) * 100);
  const sizeLabel = formatBytes(totalBytes || updateInfo.sizeBytes);
  const downloadedLabel = formatBytes(downloadedBytes);
  const notes = Array.isArray(updateInfo.releaseNotes) ? updateInfo.releaseNotes : [];

  const renderPrimaryLabel = () => {
    if (isDownloading) return `Downloading ${percent}%...`;
    if (needsPermission) return 'Allow Install Permission';
    if (isInstalling || isReady) return 'Install Update Now';
    if (isError) return 'Retry Update';
    return 'Update Now';
  };

  const handlePrimaryPress = () => {
    if (isDownloading) return;
    if (needsPermission) {
      requestInstallPermission();
      return;
    }
    if (isInstalling || isReady) {
      triggerManualInstallRetry();
      return;
    }
    startUpdate();
  };

  return (
    <Modal
      visible={modalVisible}
      transparent
      animationType="fade"
      onRequestClose={dismissUpdateModal}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.storePill}>
            <Ionicons name="cloud-download" size={13} color="#22C55E" />
            <Text style={styles.storePillText}>
              {reinstallMode && !updateInfo?.updateAvailable ? 'REINSTALL / REPAIR APK' : 'APP UPDATE AVAILABLE'}
            </Text>
          </View>

          <View style={styles.headerRow}>
            <Image
              source={require('../assets/icon.png')}
              style={styles.appIcon}
              resizeMode="cover"
            />
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Update VibeStream</Text>
              <View style={styles.versionRow}>
                <Text style={styles.versionMuted}>v{installedVersion}</Text>
                <Ionicons name="arrow-forward" size={12} color={Colors.textMuted} />
                <View style={styles.newVersionBadge}>
                  <Text style={styles.newVersionText}>v{updateInfo.latestVersion}</Text>
                </View>
                {sizeLabel ? <Text style={styles.sizeText}>· {sizeLabel}</Text> : null}
              </View>
            </View>
          </View>

          <Text style={styles.subtitle}>
            Your playlists, login account, and downloaded songs stay saved when you update.
          </Text>

          {notes.length > 0 && (
            <View style={styles.notesBox}>
              <Text style={styles.notesHeading}>What&apos;s New</Text>
              <ScrollView style={styles.notesScroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
                {notes.map((note, idx) => (
                  <View key={`${idx}-${note.slice(0, 12)}`} style={styles.noteRow}>
                    <Ionicons name="checkmark-circle" size={14} color={Colors.success} style={{ marginTop: 2 }} />
                    <Text style={styles.noteText}>{note}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}

          {isDownloading && (
            <View style={styles.progressWrap}>
              <View style={styles.progressTrack}>
                <LinearGradient
                  colors={['#22C55E', '#10B981']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={[styles.progressFill, { width: `${Math.max(4, percent)}%` }]}
                />
              </View>
              <View style={styles.progressMeta}>
                <Text style={styles.progressPct}>{percent}% downloaded</Text>
                <Text style={styles.progressBytes}>
                  {downloadedLabel}{sizeLabel ? ` / ${sizeLabel}` : ''}
                </Text>
              </View>
            </View>
          )}

          {needsPermission && (
            <View style={styles.infoBanner}>
              <Ionicons name="shield-checkmark-outline" size={16} color={Colors.primary} />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={styles.infoBannerText}>
                  Enable &quot;Allow from this source&quot; for VibeStream. On Android 13–15, if grayed out: tap Open App Info → top-right menu (⋮) → Allow restricted settings.
                </Text>
                <TouchableOpacity onPress={openAppInfoSettings} style={{ alignSelf: 'flex-start' }}>
                  <Text style={styles.browserLinkText}>Open App Info →</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {isInstalling && (
            <View style={styles.infoBanner}>
              <Ionicons name="phone-portrait-outline" size={16} color={Colors.success} />
              <Text style={styles.infoBannerText}>
                Update package ready! Confirm &quot;Update&quot; in the Android installer dialog.
              </Text>
            </View>
          )}

          {isError && Boolean(errorMessage) && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle-outline" size={16} color={Colors.error} />
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          )}

          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handlePrimaryPress}
            disabled={isDownloading}
            style={[styles.primaryBtnWrap, isDownloading && styles.primaryBtnDisabled]}
          >
            <LinearGradient
              colors={isDownloading ? ['#34313A', '#34313A'] : ['#22C55E', '#16A34A']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.primaryBtn}
            >
              <Ionicons
                name={needsPermission ? 'settings-outline' : isDownloading ? 'hourglass-outline' : 'download-outline'}
                size={18}
                color={isDownloading ? Colors.textSecondary : '#081C0E'}
              />
              <Text style={[styles.primaryBtnText, isDownloading && { color: Colors.textSecondary }]}>
                {renderPrimaryLabel()}
              </Text>
            </LinearGradient>
          </TouchableOpacity>

          <View style={styles.secondaryRow}>
            <TouchableOpacity onPress={dismissUpdateModal} style={styles.secondaryBtn}>
              <Text style={styles.secondaryBtnText}>{isDownloading ? 'Cancel Download' : 'Later'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={openBrowserDownload} style={styles.secondaryBtn}>
              <Text style={styles.browserLinkText}>Browser Download</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: Colors.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: Colors.bgModal,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: Spacing.lg,
    ...Shadow.md,
  },
  storePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    backgroundColor: 'rgba(34, 197, 94, 0.14)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.full,
    marginBottom: Spacing.md,
  },
  storePillText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.xs,
    color: Colors.success,
    letterSpacing: 0.6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    marginBottom: Spacing.sm,
  },
  appIcon: {
    width: 56,
    height: 56,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  title: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.textPrimary,
  },
  versionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
    flexWrap: 'wrap',
  },
  versionMuted: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textMuted,
  },
  newVersionBadge: {
    backgroundColor: 'rgba(34, 197, 94, 0.18)',
    borderRadius: Radius.sm,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  newVersionText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.sm,
    color: Colors.success,
  },
  sizeText: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },
  subtitle: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
    lineHeight: 19,
    marginBottom: Spacing.md,
  },
  notesBox: {
    backgroundColor: Colors.bgCard,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  notesHeading: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
    marginBottom: 6,
  },
  notesScroll: {
    maxHeight: 130,
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginBottom: 5,
  },
  noteText: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
    lineHeight: 18,
  },
  progressWrap: {
    marginBottom: Spacing.md,
  },
  progressTrack: {
    height: 8,
    borderRadius: Radius.full,
    backgroundColor: Colors.bgElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: Radius.full,
  },
  progressMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  progressPct: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.sm,
    color: Colors.success,
  },
  progressBytes: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textSecondary,
  },
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: 'rgba(255, 242, 26, 0.08)',
    borderRadius: Radius.md,
    padding: Spacing.sm,
    marginBottom: Spacing.md,
  },
  infoBannerText: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: Colors.textPrimary,
    lineHeight: 18,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderRadius: Radius.md,
    padding: Spacing.sm,
    marginBottom: Spacing.md,
  },
  errorText: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.sm,
    color: '#FCA5A5',
    lineHeight: 18,
  },
  primaryBtnWrap: {
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  primaryBtnDisabled: {
    opacity: 0.9,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: Spacing.base,
  },
  primaryBtnText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.base,
    color: '#081C0E',
  },
  secondaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: Spacing.sm,
    paddingHorizontal: 4,
  },
  secondaryBtn: {
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  secondaryBtnText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.textMuted,
  },
  browserLinkText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: Colors.info,
  },
});
