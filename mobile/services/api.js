import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { API_BASE_URL, STORAGE_KEYS } from '../constants/config';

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

export const getCustomApiUrl = async () => {
  try {
    return await AsyncStorage.getItem('vibestream_custom_api_url');
  } catch {
    return null;
  }
};

export const setCustomApiUrl = async (url) => {
  if (!url || !url.trim()) {
    await AsyncStorage.removeItem('vibestream_custom_api_url');
  } else {
    let clean = url.trim();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = `http://${clean}`;
    }
    if (!clean.endsWith('/api')) {
      clean = clean.replace(/\/+$/, '') + '/api';
    }
    await AsyncStorage.setItem('vibestream_custom_api_url', clean);
  }
};

// ─── Fetch wrapper ────────────────────────────────────────────────────────────

const apiFetch = async (endpoint, options = {}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 50000);

  try {
    const customUrl = await getCustomApiUrl();
    const activeBaseUrl = customUrl || API_BASE_URL;
    const token = await getToken();
    const headers = {
      'Content-Type': 'application/json',
      'Bypass-Tunnel-Reminder': 'true',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    };

    const response = await fetch(`${activeBaseUrl}${endpoint}`, {
      ...options,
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
          throw new Error(`Server returned status ${response.status}. Please check backend.`);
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
    const failedUrl = (await getCustomApiUrl()) || API_BASE_URL;
    if (
      error.name === 'AbortError' ||
      msg.includes('canceled') ||
      msg.includes('cancelled') ||
      msg.includes('timed out') ||
      msg.includes('timeout')
    ) {
      throw new Error(`Connection timed out. The server at ${failedUrl} may be waking up. Please try again in a few seconds.`);
    }
    if (msg.includes('Network request failed') || msg.includes('Failed to connect') || error.name === 'TypeError') {
      throw new Error(`Cannot connect to server at ${failedUrl}.`);
    }
    throw error;
  }
};

export const warmUpServer = async () => {
  try {
    const customUrl = await getCustomApiUrl();
    const activeBaseUrl = customUrl || API_BASE_URL;
    await fetch(`${activeBaseUrl}/health`, {
      method: 'GET',
      headers: { 'Bypass-Tunnel-Reminder': 'true' },
    });
  } catch {
    // Non-blocking warm-up ping
  }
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


// ─── Playlists API ────────────────────────────────────────────────────────────

export const playlistAPI = {
  getAll: () => apiFetch('/playlists'),
  create: (body) => apiFetch('/playlists', { method: 'POST', body: JSON.stringify(body) }),
  getOne: (id) => apiFetch(`/playlists/${id}`),
  update: (id, body) => apiFetch(`/playlists/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  delete: (id) => apiFetch(`/playlists/${id}`, { method: 'DELETE' }),
  addTrack: (id, track) => apiFetch(`/playlists/${id}/tracks`, { method: 'POST', body: JSON.stringify(track) }),
  addTracks: (id, tracks) => apiFetch(`/playlists/${id}/tracks`, { method: 'POST', body: JSON.stringify({ tracks }) }),
  sync: (id, queryOrUrl) => apiFetch(`/playlists/${id}/sync`, {
    method: 'POST',
    body: JSON.stringify(queryOrUrl ? { queryOrUrl } : {}),
  }),
  removeTrack: (id, trackId) => apiFetch(`/playlists/${id}/tracks/${trackId}`, { method: 'DELETE' }),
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
