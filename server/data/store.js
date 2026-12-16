const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname);
const DB_FILE = path.join(DATA_DIR, 'db.json');

const defaultData = {
  users: [],
  favorites: [],
  history: [],
  playlists: [],
};

function readDB() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      fs.writeFileSync(DB_FILE, JSON.stringify(defaultData, null, 2), 'utf-8');
      return defaultData;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading local db:', err.message);
    throw err;
  }
}

function writeDB(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing local db:', err.message);
    throw err;
  }
}

const store = {
  // ─── Users ─────────────────────────────────────────────────────────
  async createUser({ username, email, password }) {
    const db = readDB();
    const existing = db.users.find(
      (u) => u.email.toLowerCase() === email.toLowerCase() || u.username.toLowerCase() === username.toLowerCase()
    );
    if (existing) {
      const err = new Error(existing.email.toLowerCase() === email.toLowerCase() ? 'Email already registered' : 'Username already taken');
      err.status = 400;
      throw err;
    }
    const hashedPassword = await bcrypt.hash(password, 12);
    const user = {
      _id: 'user_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      username,
      email: email.toLowerCase(),
      password: hashedPassword,
      profilePicture: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.users.push(user);
    writeDB(db);
    return user;
  },

  async findUserByEmail(email) {
    const db = readDB();
    return db.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) || null;
  },

  async findUserByPhone(phoneNumber) {
    const db = readDB();
    return db.users.find((u) => u.phoneNumber === phoneNumber) || null;
  },

  async isUsernameTaken(username) {
    const db = readDB();
    return db.users.some((u) => u.username.toLowerCase() === username.toLowerCase());
  },

  async createPhoneUser({ phoneNumber, password, username: preferredUsername }) {
    const db = readDB();
    const existingPhone = db.users.find((entry) => entry.phoneNumber === phoneNumber);
    if (existingPhone) {
      const err = new Error('This mobile number is already registered. Please log in.');
      err.status = 409;
      throw err;
    }

    let username = typeof preferredUsername === 'string' ? preferredUsername.trim() : '';
    if (username) {
      if (db.users.some((entry) => entry.username.toLowerCase() === username.toLowerCase())) {
        const err = new Error('Username is already taken. Please choose another one.');
        err.status = 409;
        throw err;
      }
    } else {
      const createUsername = () => `listener_${crypto.randomBytes(4).toString('hex')}`;
      username = createUsername();
      while (db.users.some((entry) => entry.username.toLowerCase() === username.toLowerCase())) {
        username = createUsername();
      }
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const user = {
      _id: 'user_phone_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      username,
      email: `phone_${crypto.randomBytes(16).toString('hex')}@phone.vibestream.invalid`,
      phoneNumber,
      authProvider: 'phone',
      password: hashedPassword,
      profilePicture: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.users.push(user);
    writeDB(db);
    return user;
  },

  async findOrCreatePhoneUser(phoneNumber, preferredUsername) {
    const db = readDB();
    let user = db.users.find((entry) => entry.phoneNumber === phoneNumber);
    if (user) return user;

    let username = typeof preferredUsername === 'string' ? preferredUsername.trim() : '';
    if (username) {
      if (db.users.some((entry) => entry.username.toLowerCase() === username.toLowerCase())) {
        const error = new Error('Username is already taken. Please choose another one.');
        error.statusCode = 409;
        throw error;
      }
    } else {
      const createUsername = () => `listener_${crypto.randomBytes(4).toString('hex')}`;
      username = createUsername();
      while (db.users.some((entry) => entry.username.toLowerCase() === username.toLowerCase())) {
        username = createUsername();
      }
    }

    user = {
      _id: 'user_phone_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      username,
      email: `phone_${crypto.randomBytes(16).toString('hex')}@phone.vibestream.invalid`,
      phoneNumber,
      authProvider: 'phone',
      password: null,
      profilePicture: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.users.push(user);
    writeDB(db);
    return user;
  },

  async findOrCreateGoogleUser({ googleId, email, name, picture }) {
    const db = readDB();
    let user = db.users.find((u) => u.googleId === googleId);
    if (!user) user = db.users.find((u) => u.email.toLowerCase() === email.toLowerCase());

    if (user) {
      if (user.googleId && user.googleId !== googleId) {
        const error = new Error('This email is linked to another Google account.');
        error.statusCode = 409;
        throw error;
      }
      if (!user.googleId) user.googleId = googleId;
      if (picture && (!user.profilePicture || user.profilePicture !== picture)) user.profilePicture = picture;
      user.authProvider = 'google';
      user.updatedAt = new Date().toISOString();
      writeDB(db);
      return user;
    }

    let baseUsername = (name || email.split('@')[0] || 'User').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
    if (baseUsername.length < 3) baseUsername = 'User_' + Math.floor(1000 + Math.random() * 9000);
    let username = baseUsername;
    let counter = 1;
    while (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      username = `${baseUsername}_${counter++}`;
    }

    user = {
      _id: 'user_google_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      username,
      email: email.toLowerCase(),
      googleId,
      authProvider: 'google',
      password: null,
      profilePicture: picture || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.users.push(user);
    writeDB(db);
    return user;
  },

  async findUserById(id) {
    const db = readDB();
    return db.users.find((u) => u._id === id) || null;
  },

  async restoreSessionUser(claims) {
    if (!claims?.id || !claims?.username) return null;
    const db = readDB();
    const existing = db.users.find((u) => u._id === claims.id);
    if (existing) return existing;

    const now = new Date().toISOString();
    const isPhone = claims.authProvider === 'phone';
    const restored = {
      _id: claims.id,
      username: claims.username,
      email: isPhone
        ? `phone_${String(claims.id).replace(/[^a-zA-Z0-9_-]/g, '')}@phone.vibestream.invalid`
        : (claims.email || `user_${String(claims.id)}@restored.vibestream.invalid`),
      phoneNumber: claims.phoneNumber || null,
      authProvider: claims.authProvider || 'local',
      password: null,
      profilePicture: claims.profilePicture || null,
      createdAt: now,
      updatedAt: now,
    };
    db.users.push(restored);
    writeDB(db);
    return restored;
  },

  async updateUser(id, updates) {
    const db = readDB();
    const user = db.users.find((u) => u._id === id);
    if (!user) throw new Error('User not found');
    if (updates.username) user.username = updates.username;
    if (updates.profilePicture !== undefined) user.profilePicture = updates.profilePicture;
    user.updatedAt = new Date().toISOString();
    writeDB(db);
    return user;
  },

  async changePassword(id, currentPassword, newPassword) {
    const db = readDB();
    const user = db.users.find((u) => u._id === id);
    if (!user) throw new Error('User not found');
    const isMatch = user.password ? await bcrypt.compare(currentPassword, user.password) : false;
    if (!isMatch) {
      const err = new Error('Current password is incorrect.');
      err.status = 401;
      throw err;
    }
    user.password = await bcrypt.hash(newPassword, 12);
    user.updatedAt = new Date().toISOString();
    writeDB(db);
    return user;
  },

  // ─── Favorites ─────────────────────────────────────────────────────
  getFavorites(userId) {
    const db = readDB();
    return db.favorites.filter((f) => f.user === userId).reverse();
  },

  addFavorite(userId, track) {
    const db = readDB();
    const exists = db.favorites.find((f) => f.user === userId && String(f.trackId) === String(track.trackId));
    if (exists) return exists;
    const favorite = {
      _id: 'fav_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      user: userId,
      trackId: String(track.trackId),
      title: track.title,
      artist: track.artist,
      album: track.album || null,
      duration: track.duration || 0,
      artworkUrl: track.artworkUrl || null,
      streamUrl: track.streamUrl || null,
      createdAt: new Date().toISOString(),
    };
    db.favorites.push(favorite);
    writeDB(db);
    return favorite;
  },

  removeFavorite(userId, trackId) {
    const db = readDB();
    const idx = db.favorites.findIndex((f) => f.user === userId && String(f.trackId) === String(trackId));
    if (idx === -1) return false;
    db.favorites.splice(idx, 1);
    writeDB(db);
    return true;
  },

  checkFavorite(userId, trackId) {
    const db = readDB();
    return db.favorites.some((f) => f.user === userId && String(f.trackId) === String(trackId));
  },

  // ─── Listening History ─────────────────────────────────────────────
  getHistory(userId, limit = 50) {
    const db = readDB();
    return db.history.filter((h) => h.user === userId).reverse().slice(0, limit);
  },

  addToHistory(userId, track) {
    const db = readDB();
    const trackId = String(track.trackId || track.id);
    // Remove previous entry of the same track to prevent repeated songs in history
    db.history = db.history.filter(
      (h) => !(h.user === userId && (String(h.trackId) === trackId || (h.title?.toLowerCase() === track.title?.toLowerCase() && h.artist?.toLowerCase() === track.artist?.toLowerCase())))
    );
    const entry = {
      _id: 'hist_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      user: userId,
      trackId,
      title: track.title,
      artist: track.artist,
      album: track.album || null,
      duration: track.duration || 0,
      artworkUrl: track.artworkUrl || null,
      streamUrl: track.streamUrl || null,
      playedAt: new Date().toISOString(),
    };
    db.history.push(entry);
    writeDB(db);
    return entry;
  },

  clearHistory(userId) {
    const db = readDB();
    db.history = db.history.filter((h) => h.user !== userId);
    writeDB(db);
  },

  // ─── Playlists ─────────────────────────────────────────────────────
  getPlaylists(userId) {
    const db = readDB();
    return db.playlists.filter((p) => p.user === userId).reverse();
  },

  createPlaylist(userId, { name, description = '', isPublic = false, sourceType = 'manual', sourceQuery = null, autoUpdate = false, coverImage = null, tracks = [] }) {
    const db = readDB();
    const now = new Date().toISOString();
    const initialTracks = [];
    const incoming = Array.isArray(tracks) ? tracks : [];
    for (const track of incoming) {
      if (!track || (!track.trackId && !track.id)) continue;
      const trackId = String(track.trackId || track.id);
      const exists = initialTracks.find(
        (t) => String(t.trackId) === trackId || (t.title?.toLowerCase() === track.title?.toLowerCase() && t.artist?.toLowerCase() === track.artist?.toLowerCase())
      );
      if (!exists) {
        initialTracks.push({
          trackId,
          title: track.title || 'Unknown Title',
          artist: track.artist || '',
          album: track.album || null,
          duration: track.duration || 0,
          artworkUrl: track.artworkUrl || null,
          streamUrl: track.streamUrl || null,
          addedAt: now,
          position: initialTracks.length,
        });
      }
    }
    const playlist = {
      _id: 'pl_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      user: userId,
      name,
      description,
      isPublic,
      sourceType,
      sourceQuery,
      autoUpdate: Boolean(autoUpdate),
      lastSyncedAt: sourceQuery ? now : null,
      coverImage,
      tracks: initialTracks,
      createdAt: now,
      updatedAt: now,
    };
    db.playlists.push(playlist);
    writeDB(db);
    return playlist;
  },

  getPlaylist(userId, playlistId) {
    const db = readDB();
    return db.playlists.find((p) => p._id === playlistId && p.user === userId) || null;
  },

  updatePlaylist(userId, playlistId, updates) {
    const db = readDB();
    const pl = db.playlists.find((p) => p._id === playlistId && p.user === userId);
    if (!pl) return null;
    if (updates.name) pl.name = updates.name;
    if (updates.description !== undefined) pl.description = updates.description;
    if (updates.isPublic !== undefined) pl.isPublic = updates.isPublic;
    if (updates.coverImage !== undefined) pl.coverImage = updates.coverImage;
    if (updates.sourceType !== undefined) pl.sourceType = updates.sourceType;
    if (updates.sourceQuery !== undefined) pl.sourceQuery = updates.sourceQuery;
    if (updates.autoUpdate !== undefined) pl.autoUpdate = Boolean(updates.autoUpdate);
    if (updates.lastSyncedAt !== undefined) pl.lastSyncedAt = updates.lastSyncedAt;
    pl.updatedAt = new Date().toISOString();
    writeDB(db);
    return pl;
  },

  deletePlaylist(userId, playlistId) {
    const db = readDB();
    const idx = db.playlists.findIndex((p) => p._id === playlistId && p.user === userId);
    if (idx === -1) return false;
    db.playlists.splice(idx, 1);
    writeDB(db);
    return true;
  },

  addTrackToPlaylist(userId, playlistId, track) {
    const db = readDB();
    const pl = db.playlists.find((p) => p._id === playlistId && p.user === userId);
    if (!pl) throw new Error('Playlist not found');
    const trackId = String(track.trackId || track.id);
    const exists = pl.tracks.find(
      (t) => String(t.trackId) === trackId || (t.title?.toLowerCase() === track.title?.toLowerCase() && t.artist?.toLowerCase() === track.artist?.toLowerCase())
    );
    if (exists) throw new Error('Track already in playlist');
    pl.tracks.push({
      trackId,
      title: track.title,
      artist: track.artist,
      album: track.album || null,
      duration: track.duration || 0,
      artworkUrl: track.artworkUrl || null,
      streamUrl: track.streamUrl || null,
      addedAt: new Date().toISOString(),
      position: pl.tracks.length,
    });
    pl.updatedAt = new Date().toISOString();
    writeDB(db);
    return pl;
  },

  addTracksToPlaylist(userId, playlistId, tracks) {
    const db = readDB();
    const uId = String(userId?._id || userId?.id || userId);
    const pId = String(playlistId?._id || playlistId?.id || playlistId);
    const pl = db.playlists.find((p) => String(p._id || p.id) === pId && String(p.user) === uId);
    if (!pl) throw new Error('Playlist not found');
    const trackList = Array.isArray(tracks) ? tracks : [tracks];
    let count = 0;
    for (const track of trackList) {
      if (!track) continue;
      const trackId = String(track.trackId || track.id);
      const exists = pl.tracks.find(
        (t) => String(t.trackId) === trackId || (t.title?.toLowerCase() === track.title?.toLowerCase() && t.artist?.toLowerCase() === track.artist?.toLowerCase())
      );
      if (!exists) {
        pl.tracks.push({
          trackId,
          title: track.title,
          artist: track.artist,
          album: track.album || null,
          duration: track.duration || 0,
          artworkUrl: track.artworkUrl || null,
          streamUrl: track.streamUrl || null,
          addedAt: new Date().toISOString(),
          position: pl.tracks.length,
        });
        count++;
      }
    }
    pl.updatedAt = new Date().toISOString();
    writeDB(db);
    return pl;
  },

  deduplicateTracksList(tracks = []) {
    const kept = [];
    const seenIds = new Set();
    const seenKeys = new Set();
    for (const track of Array.isArray(tracks) ? tracks : []) {
      if (!track) continue;
      const tid = track.trackId || track.id ? String(track.trackId || track.id) : '';
      const normTitle = String(track.title || '')
        .toLowerCase()
        .replace(/&amp;/g, '&')
        .replace(/\s*[\(\[][^()\[\]]*(from|feat|ft\.|remix|version|audio|video|lyric|remaster|soundtrack|ost|original|bonus|edit|mix)[^()\[\]]*[\)\]]/gi, '')
        .replace(/[-–—_]/g, ' ')
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
      const normArtist = String(track.artist || '')
        .toLowerCase()
        .split(/,|&|feat|\/|;|with/i)[0]
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
        .split(' ')[0] || '';
      const metaKey = normTitle ? `${normTitle}:::${normArtist}` : '';

      if ((tid && seenIds.has(tid)) || (metaKey && seenKeys.has(metaKey))) {
        continue;
      }
      if (tid) seenIds.add(tid);
      if (metaKey) seenKeys.add(metaKey);
      track.position = kept.length;
      kept.push(track);
    }
    return {
      tracks: kept,
      removedCount: Math.max(0, (Array.isArray(tracks) ? tracks.length : 0) - kept.length),
    };
  },

  deduplicatePlaylist(userId, playlistId) {
    const db = readDB();
    const pl = db.playlists.find((p) => p._id === playlistId && p.user === userId);
    if (!pl) throw new Error('Playlist not found');
    const { tracks, removedCount } = this.deduplicateTracksList(pl.tracks);
    if (removedCount > 0) {
      pl.tracks = tracks;
      pl.updatedAt = new Date().toISOString();
      writeDB(db);
    }
    return { playlist: pl, removedCount };
  },

  removeTrackFromPlaylist(userId, playlistId, trackId, options = {}) {
    const db = readDB();
    const pl = db.playlists.find((p) => p._id === playlistId && p.user === userId);
    if (!pl) throw new Error('Playlist not found');
    const idxParam = Number.isInteger(options.index) ? options.index : -1;
    if (options.entryId) {
      pl.tracks = pl.tracks.filter((t) => String(t._id || t.id) !== String(options.entryId));
    } else if (idxParam >= 0 && idxParam < pl.tracks.length && String(pl.tracks[idxParam]?.trackId) === String(trackId)) {
      pl.tracks.splice(idxParam, 1);
    } else {
      pl.tracks = pl.tracks.filter((t) => String(t.trackId) !== String(trackId));
    }
    pl.tracks.forEach((t, i) => { t.position = i; });
    pl.updatedAt = new Date().toISOString();
    writeDB(db);
    return pl;
  },
};

module.exports = store;
