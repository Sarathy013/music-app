const axios = require('axios');

const GITHUB_REPO = process.env.GITHUB_REPO || 'Sarathy013/music-app';
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const RELEASES_ATOM_URL = `https://github.com/${GITHUB_REPO}/releases.atom`;
const FALLBACK_RELEASE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
const FALLBACK_DOWNLOAD_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/VibeStream.apk`;
const CACHE_TTL_MS = 3 * 60 * 1000;
const FORCE_COOLDOWN_MS = 15 * 1000;

let cachedRelease = null;
let cacheTimestamp = 0;
let lastForceFetchAt = 0;

function decodeHtmlEntities(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

function parseSemverParts(version) {
  if (!version || typeof version !== 'string') return null;
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0];
  if (!/^\d+(\.\d+){0,2}$/.test(cleaned)) return null;
  const parts = cleaned.split('.').map((n) => Number.parseInt(n, 10));
  while (parts.length < 3) parts.push(0);
  return parts;
}

function compareSemver(remoteVersion, currentVersion) {
  const remote = parseSemverParts(remoteVersion);
  const current = parseSemverParts(currentVersion);
  if (!remote || !current) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (remote[i] > current[i]) return 1;
    if (remote[i] < current[i]) return -1;
  }
  return 0;
}

function parseReleaseTag(tagName) {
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

function extractReleaseNotes(body) {
  if (!body || typeof body !== 'string') return [];
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).replace(/\*\*|`/g, '').trim())
    .filter(Boolean)
    .slice(0, 6);
}

function extractAtomReleaseNotes(htmlContent) {
  if (!htmlContent || typeof htmlContent !== 'string') return [];
  const decoded = decodeHtmlEntities(htmlContent);
  const notes = [];
  const liRegex = /<li>([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = liRegex.exec(decoded)) !== null && notes.length < 6) {
    const clean = match[1]
      .replace(/<[^>]+>/g, ' ')
      .replace(/`/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) notes.push(clean);
  }
  return notes;
}

function parseReleasePayload(data) {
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
    releaseUrl: data.html_url || FALLBACK_RELEASE_URL,
    downloadUrl: apkAsset?.browser_download_url || FALLBACK_DOWNLOAD_URL,
    assetName: apkAsset?.name || 'VibeStream.apk',
    sizeBytes: Number(apkAsset?.size || 0),
    publishedAt: data.published_at || data.created_at || null,
    releaseNotes: extractReleaseNotes(data.body),
  };
}

function parseAtomReleaseXml(xml, repo = GITHUB_REPO) {
  if (!xml || typeof xml !== 'string') return null;
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
  if (!entryMatch) return null;
  const entry = entryMatch[1];

  const linkMatch = entry.match(/<link[^>]*href="([^"]*\/releases\/tag\/([^"]+))"/i);
  const idMatch = entry.match(/<id>[^<]*\/([^/<]+)<\/id>/i);
  const tagName = decodeHtmlEntities((linkMatch?.[2] || idMatch?.[1] || '').trim());
  const { version, buildNumber } = parseReleaseTag(tagName);
  if (!version) return null;

  const titleMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const updatedMatch = entry.match(/<updated>([\s\S]*?)<\/updated>/i);
  const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i);

  const releaseUrl = linkMatch?.[1] || `https://github.com/${repo}/releases/tag/${tagName}`;
  const downloadUrl = `https://github.com/${repo}/releases/download/${tagName}/VibeStream.apk`;

  return {
    latestVersion: version,
    buildNumber,
    tagName,
    releaseName: decodeHtmlEntities(titleMatch?.[1] || '').trim() || `VibeStream v${version}`,
    releaseUrl,
    downloadUrl,
    assetName: 'VibeStream.apk',
    sizeBytes: 0,
    publishedAt: updatedMatch?.[1]?.trim() || null,
    releaseNotes: extractAtomReleaseNotes(contentMatch?.[1] || ''),
  };
}

function __resetCache() {
  cachedRelease = null;
  cacheTimestamp = 0;
  lastForceFetchAt = 0;
}

async function resolveApkSizeBytes(downloadUrl) {
  if (!downloadUrl) return 0;
  try {
    const headRes = await axios.head(downloadUrl, {
      timeout: 4000,
      maxRedirects: 5,
      headers: { 'User-Agent': 'VibeStream-Server' },
    });
    const contentLength = Number(headRes?.headers?.['content-length'] || 0);
    return Number.isFinite(contentLength) ? contentLength : 0;
  } catch {
    return 0;
  }
}

async function fetchLatestRelease(force = false) {
  const now = Date.now();
  const cacheFresh = cachedRelease && now - cacheTimestamp < CACHE_TTL_MS;
  const allowForce = force && now - lastForceFetchAt >= FORCE_COOLDOWN_MS;
  if (cacheFresh && !allowForce) {
    return cachedRelease;
  }
  if (force) lastForceFetchAt = now;

  let parsed = null;
  try {
    const response = await axios.get(LATEST_RELEASE_API_URL, {
      timeout: 3500,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'VibeStream-Server',
      },
    });
    parsed = parseReleasePayload(response.data);
  } catch {
    parsed = null;
  }

  if (!parsed || !parsed.latestVersion) {
    const atomRes = await axios.get(RELEASES_ATOM_URL, {
      timeout: 5000,
      headers: { 'User-Agent': 'VibeStream-Server' },
    });
    parsed = parseAtomReleaseXml(atomRes.data);
    if (parsed?.latestVersion && !parsed.sizeBytes) {
      parsed.sizeBytes = await resolveApkSizeBytes(parsed.downloadUrl);
    }
  }

  if (parsed && parsed.latestVersion) {
    cachedRelease = parsed;
    cacheTimestamp = Date.now();
  }
  return parsed;
}

async function getLatestAppVersion(req, res) {
  const currentVersion = String(req.query.currentVersion || '').trim();
  const force = req.query.force === '1' || req.query.force === 'true';

  try {
    const release = await fetchLatestRelease(force);
    if (!release || !release.latestVersion) {
      return res.json({
        success: true,
        fallback: true,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: FALLBACK_RELEASE_URL,
        downloadUrl: FALLBACK_DOWNLOAD_URL,
      });
    }

    const updateAvailable = currentVersion
      ? compareSemver(release.latestVersion, currentVersion) > 0
      : false;

    return res.json({
      success: true,
      fallback: false,
      currentVersion: currentVersion || null,
      updateAvailable,
      ...release,
    });
  } catch {
    if (cachedRelease && cachedRelease.latestVersion) {
      const updateAvailable = currentVersion
        ? compareSemver(cachedRelease.latestVersion, currentVersion) > 0
        : false;
      return res.json({
        success: true,
        staleCache: true,
        currentVersion: currentVersion || null,
        updateAvailable,
        ...cachedRelease,
      });
    }
    return res.json({
      success: true,
      fallback: true,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: FALLBACK_RELEASE_URL,
      downloadUrl: FALLBACK_DOWNLOAD_URL,
    });
  }
}

module.exports = {
  getLatestAppVersion,
  compareSemver,
  parseReleaseTag,
  extractReleaseNotes,
  parseReleasePayload,
  parseAtomReleaseXml,
  __resetCache,
};
