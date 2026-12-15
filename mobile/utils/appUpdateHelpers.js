export const GITHUB_REPO = 'Sarathy013/music-app';
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_LATEST_RELEASE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const GITHUB_LATEST_APK_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/VibeStream.apk`;

export function parseSemverParts(version) {
  if (!version || typeof version !== 'string') return null;
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0];
  if (!/^\d+(\.\d+){0,2}$/.test(cleaned)) return null;
  const parts = cleaned.split('.').map((n) => Number.parseInt(n, 10));
  while (parts.length < 3) parts.push(0);
  return parts;
}

export function compareSemver(remoteVersion, currentVersion) {
  const remote = parseSemverParts(remoteVersion);
  const current = parseSemverParts(currentVersion);
  if (!remote || !current) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (remote[i] > current[i]) return 1;
    if (remote[i] < current[i]) return -1;
  }
  return 0;
}

export function parseReleaseTag(tagName) {
  if (!tagName || typeof tagName !== 'string') {
    return { version: null, buildNumber: null };
  }
  const match = tagName.trim().match(/v?(\d+\.\d+\.\d+)(?:-[a-z]*-?(\d+))?/i);
  if (!match) return { version: null, buildNumber: null };
  return {
    version: match[1] || null,
    buildNumber: match[2] ? Number.parseInt(match[2], 10) : null,
  };
}

export function extractReleaseNotes(body) {
  if (!body || typeof body !== 'string') return [];
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).replace(/\*\*/g, '').trim())
    .filter(Boolean)
    .slice(0, 6);
}

export function parseGitHubRelease(data) {
  if (!data || typeof data !== 'object') return null;
  const { version, buildNumber } = parseReleaseTag(data.tag_name || data.name || '');
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const apkAsset = assets.find(
    (asset) =>
      (typeof asset?.name === 'string' && asset.name.toLowerCase().endsWith('.apk')) ||
      asset?.content_type === 'application/vnd.android.package-archive'
  );

  return {
    latestVersion: version,
    buildNumber,
    tagName: data.tag_name || null,
    releaseName: data.name || (version ? `VibeStream v${version}` : 'VibeStream Latest Release'),
    releaseUrl: data.html_url || GITHUB_LATEST_RELEASE_URL,
    downloadUrl: apkAsset?.browser_download_url || GITHUB_LATEST_APK_URL,
    assetName: apkAsset?.name || 'VibeStream.apk',
    sizeBytes: Number(apkAsset?.size || 0),
    publishedAt: data.published_at || data.created_at || null,
    releaseNotes: extractReleaseNotes(data.body),
  };
}

export function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num < 1024 * 1024) {
    return `${Math.max(1, Math.round(num / 1024))} KB`;
  }
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}
