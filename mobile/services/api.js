import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { API_BASE_URL, DEFAULT_PRODUCTION_API_URL, STORAGE_KEYS } from '../constants/config';

// ─── Token helpers ────────────────────────────────────────────────────────────

const isWeb = Platform.OS === 'web';

const getPrivateValue = async (key) => {
  if (isWeb) return AsyncStorage.getItem(key);

  try {
    const secureValue = await SecureStore.getItemAsync(key);
    if (secureValue !== null) {
      // Keep AsyncStorage mirrored so cold-boot Keystore glitches never lose session state
      AsyncStorage.setItem(key, secureValue).catch(() => {});
      return secureValue;
    }
  } catch {
    // Do NOT delete SecureStore key on transient read failures; fall back to AsyncStorage cleanly
  }

  try {
    const fallbackValue = await AsyncStorage.getItem(key);
    if (fallbackValue !== null) {
      SecureStore.setItemAsync(key, fallbackValue).catch(() => {});
    }
    return fallbackValue;
  } catch {
    return null;
  }
};

const setPrivateValue = async (key, value) => {
  if (isWeb) {
    await AsyncStorage.setItem(key, value);
    return;
  }

  await Promise.all([
    AsyncStorage.setItem(key, value).catch(() => {}),
    SecureStore.setItemAsync(key, value).catch(() => {}),
  ]);
};

const removePrivateValue = async (key) => {
  if (isWeb) {
    await AsyncStorage.removeItem(key);
    return;
  }

  await Promise.all([
    SecureStore.deleteItemAsync(key).catch(() => {}),
    AsyncStorage.removeItem(key).catch(() => {}),
  ]);
};

export const getToken = () => getPrivateValue(STORAGE_KEYS.AUTH_TOKEN);

export const setToken = (token) => setPrivateValue(STORAGE_KEYS.AUTH_TOKEN, token);

export const getStoredUser = async () => {
  const value = await getPrivateValue(STORAGE_KEYS.USER);
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

export const setStoredUser = (user) =>
  setPrivateValue(STORAGE_KEYS.USER, JSON.stringify(user));

export const saveLastAccount = async (user) => {
  if (!user) return;
  const summary = {
    id: user.id || user._id,
    username: user.username,
    email: user.email || null,
    phoneNumber: user.phoneNumber || null,
    authProvider: user.authProvider || 'local',
    profilePicture: user.profilePicture || null,
    savedAt: Date.now(),
  };
  await AsyncStorage.setItem(STORAGE_KEYS.LAST_ACCOUNT, JSON.stringify(summary)).catch(() => {});
};

export const getLastAccount = async () => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.LAST_ACCOUNT);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const removeToken = async () => {
  await Promise.all([
    removePrivateValue(STORAGE_KEYS.AUTH_TOKEN),
    removePrivateValue(STORAGE_KEYS.USER),
  ]);
};

export const clearRecentLoginEmails = () =>
  removePrivateValue(STORAGE_KEYS.RECENT_LOGIN_EMAILS);

// ─── Custom Server URL helpers ────────────────────────────────────────────────

const CUSTOM_URL_KEY = 'vibestream_custom_api_url';

const isUnusableCustomUrl = (url) => {
  if (!url) return true;
  if (url.includes('loca.lt')) return true;
  const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
  if (!isDev && /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(url)) {
    return true;
  }
  return false;
};

export const getCustomApiUrl = async () => {
  try {
    const saved = await AsyncStorage.getItem(CUSTOM_URL_KEY);
    if (!saved) return null;
    if (isUnusableCustomUrl(saved)) {
      await AsyncStorage.removeItem(CUSTOM_URL_KEY).catch(() => {});
      return null;
    }
    return saved;
  } catch {
    return null;
  }
};

export const setCustomApiUrl = async (url) => {
  if (!url || !url.trim()) {
    await AsyncStorage.removeItem(CUSTOM_URL_KEY);
  } else {
    let clean = url.trim();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = `http://${clean}`;
    }
    if (!clean.endsWith('/api')) {
      clean = clean.replace(/\/+$/, '') + '/api';
    }
    await AsyncStorage.setItem(CUSTOM_URL_KEY, clean);
  }
};

// ─── Fetch wrapper with Cold-Start Wakeup & Retry ─────────────────────────────

let activeWarmUpPromise = null;

export const warmUpServer = async (timeoutMs = 35000) => {
  if (activeWarmUpPromise) return activeWarmUpPromise;
  activeWarmUpPromise = (async () => {
    try {
      const customUrl = await getCustomApiUrl();
      const targetBase = customUrl || API_BASE_URL || DEFAULT_PRODUCTION_API_URL;
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${targetBase}/health`, {
        method: 'GET',
        headers: { 'Bypass-Tunnel-Reminder': 'true' },
        signal: controller.signal,
      });
      clearTimeout(id);
      return res.ok;
    } catch {
      return false;
    } finally {
      activeWarmUpPromise = null;
    }
  })();
  return activeWarmUpPromise;
};

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const executeSingleFetch = async (baseUrl, endpoint, options = {}, defaultTimeoutMs = 60000) => {
  const { timeout: optionTimeout, headers: optionHeaders, ...fetchOptions } = options || {};
  const timeoutMs = Number.isFinite(optionTimeout) && optionTimeout > 0 ? optionTimeout : defaultTimeoutMs;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const token = await getToken();
    const headers = {
      'Content-Type': 'application/json',
      'Bypass-Tunnel-Reminder': 'true',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...optionHeaders,
    };

    const response = await fetch(`${baseUrl}${endpoint}`, {
      ...fetchOptions,
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const contentType = response.headers.get('content-type') || '';
    let data;
    if (contentType.includes('application/json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      try {
        data = JSON.parse(text);
      } catch {
        if (!response.ok) {
          const err = new Error(`Server returned status ${response.status}. Please check backend.`);
          err.status = response.status;
          throw err;
        }
        data = { message: text };
      }
    }

    if (!response.ok) {
      const error = new Error(data.message || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }

    return data;
  } catch (error) {
    clearTimeout(timeoutId);
    const msg = error?.message || '';
    if (
      error.name === 'AbortError' ||
      msg.includes('canceled') ||
      msg.includes('cancelled') ||
      msg.includes('timed out') ||
      msg.includes('timeout')
    ) {
      const timeoutErr = new Error(`Connection timed out. The server at ${baseUrl} may be waking up. Please try again in a few seconds.`);
      timeoutErr.isTimeout = true;
      timeoutErr.isTransient = true;
      throw timeoutErr;
    }
    if (msg.includes('Network request failed') || msg.includes('Failed to connect') || error.name === 'TypeError') {
      const netErr = new Error(`Cannot connect to server at ${baseUrl}.`);
      netErr.isNetworkError = true;
      netErr.isTransient = true;
      throw netErr;
    }
    if (error.status === 502 || error.status === 503 || error.status === 504) {
      error.isTransient = true;
    }
    throw error;
  }
};

const apiFetch = async (endpoint, options = {}) => {
  const method = String(options.method || 'GET').toUpperCase();
  const maxRetries = method === 'GET' || endpoint === '/music/import-playlist' ? 2 : 1;
  const customUrl = await getCustomApiUrl();
  const primaryUrl = customUrl || API_BASE_URL || DEFAULT_PRODUCTION_API_URL;
  const fallbackUrl = API_BASE_URL || DEFAULT_PRODUCTION_API_URL;

  let currentUrl = primaryUrl;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await executeSingleFetch(currentUrl, endpoint, options, 60000);
    } catch (error) {
      lastError = error;
      if (!error?.isTransient || attempt === maxRetries) {
        throw error;
      }

      // If custom URL failed network/timeout, fall back directly to official cloud server
      if (customUrl && currentUrl === customUrl && currentUrl !== fallbackUrl) {
        currentUrl = fallbackUrl;
        await AsyncStorage.removeItem(CUSTOM_URL_KEY).catch(() => {});
      }

      await warmUpServer(15000);
      await sleepMs((attempt + 1) * 1500);
    }
  }

  throw lastError;
};

// ─── Auth API ─────────────────────────────────────────────────────────────────

export const authAPI = {
  register: (body) => apiFetch('/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  login: (body) => apiFetch('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  getPhoneConfig: () => apiFetch('/auth/phone/config'),
  registerPhone: ({ phoneNumber, password, username }) =>
    apiFetch('/auth/phone/register', {
      method: 'POST',
      body: JSON.stringify({
        phoneNumber,
        password,
        ...(username && username.trim() ? { username: username.trim() } : {}),
      }),
    }),
  loginPhone: ({ phoneNumber, password }) =>
    apiFetch('/auth/phone/login', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber, password }),
    }),
  sendPhoneOtp: (phoneNumber) =>
    apiFetch('/auth/phone/send-otp', { method: 'POST', body: JSON.stringify({ phoneNumber }) }),
  verifyPhoneOtp: (phoneNumber, code, username) =>
    apiFetch('/auth/phone/verify-otp', {
      method: 'POST',
      body: JSON.stringify({
        phoneNumber,
        code,
        ...(username && username.trim() ? { username: username.trim() } : {}),
      }),
    }),
  getMe: () => apiFetch('/auth/me'),
  updateProfile: (body) => apiFetch('/auth/profile', { method: 'PUT', body: JSON.stringify(body) }),
  changePassword: (body) => apiFetch('/auth/change-password', { method: 'PUT', body: JSON.stringify(body) }),
};

// ─── Music API ────────────────────────────────────────────────────────────────

export const musicAPI = {
  search: (q, type = 'tracks', limit = 20, page = 1, language = 'all', source = 'all') =>
    apiFetch(`/music/search?q=${encodeURIComponent(q)}&type=${type}&limit=${limit}&page=${page}&language=${encodeURIComponent(language)}&source=${encodeURIComponent(source)}`),
  getTrending: (limit = 20, language = 'all') =>
    apiFetch(`/music/trending?limit=${limit}&language=${encodeURIComponent(language)}`),
  getNewReleases: (limit = 20, language = 'all') =>
    apiFetch(`/music/new-releases?limit=${limit}&language=${encodeURIComponent(language)}`),
  getCharts: (language = 'all') =>
    apiFetch(`/music/charts?language=${encodeURIComponent(language)}`),
  getMoodRecommendations: (mood = 'love', language = 'all', limit = 30) =>
    apiFetch(`/music/mood-recommendations?mood=${encodeURIComponent(mood)}&language=${encodeURIComponent(language)}&limit=${limit}`),
  getAllLanguages: (era = 'all') =>
    apiFetch(`/music/languages?era=${encodeURIComponent(era)}`),
  resolveLink: (url) =>
    apiFetch(`/music/resolve-link?url=${encodeURIComponent(url)}`),
  getGenres: () => apiFetch('/music/genres'),
  getGenreTracks: (genreId, limit = 20) => apiFetch(`/music/genres/${genreId}/tracks?limit=${limit}`),
  getPopularArtists: (limit = 12) => apiFetch(`/music/artists?limit=${limit}`),
  getPopularAlbums: (limit = 12, language = 'all') => apiFetch(`/music/popular-albums?limit=${limit}&language=${encodeURIComponent(language)}`),
  getTrack: (id) => apiFetch(`/music/tracks/${id}`),
  getAlbum: (id) => apiFetch(`/music/albums/${id}`),
  getArtist: (id) => apiFetch(`/music/artists/${id}`),
  importPlaylist: ({ queryOrUrl, title, language = 'all', limit = 40 }) =>
    apiFetch('/music/import-playlist', {
      method: 'POST',
      body: JSON.stringify({ queryOrUrl, title, language, limit }),
    }),
  getLivePlaylists: (language = 'all', refresh = false) =>
    apiFetch(`/music/live-playlists?language=${encodeURIComponent(language)}&refresh=${refresh ? '1' : '0'}`),
  getCuratedArtists: () => apiFetch('/music/curated-artists'),
  getLyrics: ({ title, artist, album, duration }) => {
    const params = new URLSearchParams();
    if (title) params.append('title', title);
    if (artist) params.append('artist', artist);
    if (album) params.append('album', album);
    if (duration) params.append('duration', Math.round(duration / 1000));
    return apiFetch(`/music/lyrics?${params.toString()}`);
  },
};


// ─── Assistant API ────────────────────────────────────────────────────────────
export const assistantAPI = {
  ask: (body) => apiFetch('/assistant', { method: 'POST', body: JSON.stringify(body) }),
};

// ─── Playlists API ────────────────────────────────────────────────────────────

export const compactPlaylistTracks = (tracks = []) =>
  (Array.isArray(tracks) ? tracks : [])
    .filter((t) => t && (t.id || t.trackId))
    .map((t) => ({
      trackId: String(t.trackId || t.id),
      id: String(t.id || t.trackId),
      title: t.title || 'Unknown Title',
      artist: t.artist || '',
      album: t.album || '',
      duration: Number(t.duration) || 0,
      artworkUrl: t.artworkUrl || '',
      streamUrl: t.streamUrl || '',
    }));

export const playlistAPI = {
  getAll: () => apiFetch('/playlists'),
  create: (body) => apiFetch('/playlists', { method: 'POST', body: JSON.stringify(body) }),
  getOne: (id) => apiFetch(`/playlists/${id}`),
  update: (id, body) => apiFetch(`/playlists/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/playlists/${id}`, { method: 'DELETE' }),
  addTrack: (id, track) => apiFetch(`/playlists/${id}/tracks`, { method: 'POST', body: JSON.stringify(track) }),
  addTracks: async (id, tracks) => {
    const clean = compactPlaylistTracks(tracks);
    if (!clean.length) return { success: true, playlist: null };
    const CHUNK_SIZE = 20;
    let latestRes = null;
    for (let i = 0; i < clean.length; i += CHUNK_SIZE) {
      const slice = clean.slice(i, i + CHUNK_SIZE);
      latestRes = await apiFetch(`/playlists/${id}/tracks`, {
        method: 'POST',
        body: JSON.stringify({ tracks: slice }),
      });
    }
    return latestRes;
  },
  saveImported: async ({ name, description = '', sourceType = 'query', sourceQuery = null, autoUpdate = true, coverImage = null, tracks = [] }) => {
    const cleanTracks = compactPlaylistTracks(tracks).slice(0, 60);
    const created = await apiFetch('/playlists', {
      method: 'POST',
      body: JSON.stringify({
        name,
        description,
        sourceType,
        sourceQuery,
        autoUpdate,
        coverImage,
        tracks: cleanTracks,
      }),
    });
    const createdPl = created?.playlist;
    if (!createdPl?._id) return created;

    // Fallback for backwards compatibility if an older backend ignored initial tracks
    if ((!createdPl.tracks || createdPl.tracks.length === 0) && cleanTracks.length > 0) {
      const updated = await playlistAPI.addTracks(createdPl._id, cleanTracks);
      return updated?.playlist ? updated : { ...created, playlist: { ...createdPl, tracks: cleanTracks } };
    }
    return created;
  },
  sync: (id, queryOrUrl) => apiFetch(`/playlists/${id}/sync`, {
    method: 'POST',
    body: JSON.stringify(queryOrUrl ? { queryOrUrl } : {}),
  }),
  deduplicate: (id) => apiFetch(`/playlists/${id}/deduplicate`, { method: 'POST' }),
  removeTrack: (id, trackId, options = {}) => {
    const params = new URLSearchParams();
    if (Number.isInteger(options.index) && options.index >= 0) params.set('index', String(options.index));
    if (options.entryId) params.set('entryId', String(options.entryId));
    const qs = params.toString();
    return apiFetch(`/playlists/${id}/tracks/${trackId}${qs ? `?${qs}` : ''}`, { method: 'DELETE' });
  },
};

export const cacheUserPlaylists = async (userId, playlists) => {
  if (!userId || !Array.isArray(playlists)) return;
  await AsyncStorage.setItem(`@vibestream_user_playlists_${userId}`, JSON.stringify(playlists)).catch(() => {});
};

export const getCachedUserPlaylists = async (userId) => {
  if (!userId) return [];
  try {
    const raw = await AsyncStorage.getItem(`@vibestream_user_playlists_${userId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

// ─── Favorites API ────────────────────────────────────────────────────────────

export const favoritesAPI = {
  getAll: () => apiFetch('/favorites'),
  add: (track) => apiFetch('/favorites', {
    method: 'POST',
    body: JSON.stringify({ ...track, trackId: track?.trackId || track?.id }),
  }),
  remove: (trackId) => apiFetch(`/favorites/${trackId}`, { method: 'DELETE' }),
  check: (trackId) => apiFetch(`/favorites/${trackId}/check`),
};

// ─── History API ──────────────────────────────────────────────────────────────

export const historyAPI = {
  getAll: (limit = 50) => apiFetch(`/history?limit=${limit}`),
  add: (track) => apiFetch('/history', {
    method: 'POST',
    body: JSON.stringify({ ...track, trackId: track?.trackId || track?.id }),
  }),
  clear: () => apiFetch('/history', { method: 'DELETE' }),
};

// ─── App Version / In-App Update API ─────────────────────────────────────────

export const appAPI = {
  getLatestVersion: (currentVersion, { force = false } = {}) => {
    const params = new URLSearchParams();
    if (currentVersion) params.set('currentVersion', String(currentVersion));
    if (force) params.set('force', '1');
    const qs = params.toString();
    return apiFetch(`/app/version${qs ? `?${qs}` : ''}`, { timeout: 10000 });
  },
};
