const Playlist = require('../models/Playlist');
const { isDbConnected } = require('../config/database');
const store = require('../data/store');
const MusicAggregator = require('../services/musicAggregator');

// GET /api/playlists
exports.getPlaylists = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      const playlists = await Playlist.find({ user: req.user._id }).sort({ updatedAt: -1 });
      return res.json({ success: true, playlists });
    }
    const playlists = store.getPlaylists(req.user._id);
    res.json({ success: true, playlists });
  } catch (err) { next(err); }
};

function appendTracksDeduped(existingTracks, incomingTracks) {
  let addedCount = 0;
  for (const t of incomingTracks || []) {
    if (!t || (!t.trackId && !t.id)) continue;
    const tid = String(t.trackId || t.id);
    const exists = existingTracks.find(
      (item) => String(item.trackId) === tid || (item.title?.toLowerCase() === t.title?.toLowerCase() && item.artist?.toLowerCase() === t.artist?.toLowerCase())
    );
    if (!exists) {
      existingTracks.push({
        trackId: tid,
        title: t.title || 'Unknown Title',
        artist: t.artist || '',
        album: t.album || '',
        duration: t.duration || 0,
        artworkUrl: t.artworkUrl || '',
        streamUrl: t.streamUrl || '',
        position: existingTracks.length,
      });
      addedCount++;
    }
  }
  return addedCount;
}

// POST /api/playlists
exports.createPlaylist = async (req, res, next) => {
  try {
    const { name, description = '', isPublic = false, sourceType = 'manual', sourceQuery = null, autoUpdate = false, coverImage = null, tracks = [] } = req.body || {};
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName || trimmedName.length > 100) {
      return res.status(400).json({
        success: false,
        message: 'Playlist name must be between 1 and 100 characters.',
      });
    }
    const cleanDescription = typeof description === 'string' ? description.trim().slice(0, 500) : '';
    const cleanSourceQuery = typeof sourceQuery === 'string' && sourceQuery.trim() ? sourceQuery.trim().slice(0, 500) : null;
    const initialTracks = [];
    if (Array.isArray(tracks) && tracks.length > 0) {
      appendTracksDeduped(initialTracks, tracks.slice(0, 100));
    }
    const payload = {
      name: trimmedName,
      description: cleanDescription,
      isPublic: Boolean(isPublic),
      sourceType: typeof sourceType === 'string' ? sourceType : 'manual',
      sourceQuery: cleanSourceQuery,
      autoUpdate: Boolean(autoUpdate && cleanSourceQuery),
      coverImage: typeof coverImage === 'string' ? coverImage : null,
      tracks: initialTracks,
    };
    if (isDbConnected()) {
      const playlist = await Playlist.create({
        user: req.user._id,
        ...payload,
        lastSyncedAt: cleanSourceQuery ? new Date() : null,
      });
      return res.status(201).json({ success: true, playlist });
    }
    const playlist = store.createPlaylist(req.user._id, payload);
    res.status(201).json({ success: true, playlist });
  } catch (err) { next(err); }
};

// GET /api/playlists/:id
exports.getPlaylist = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      const playlist = await Playlist.findOne({ _id: req.params.id, user: req.user._id });
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
      return res.json({ success: true, playlist });
    }
    const playlist = store.getPlaylist(req.user._id, req.params.id);
    if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
    res.json({ success: true, playlist });
  } catch (err) { next(err); }
};

// PUT /api/playlists/:id
exports.updatePlaylist = async (req, res, next) => {
  try {
    const { name, description, isPublic, coverImage, sourceType, sourceQuery, autoUpdate } = req.body || {};
    const updates = {};
    if (name !== undefined) {
      const trimmedName = typeof name === 'string' ? name.trim() : '';
      if (!trimmedName || trimmedName.length > 100) {
        return res.status(400).json({
          success: false,
          message: 'Playlist name must be between 1 and 100 characters.',
        });
      }
      updates.name = trimmedName;
    }
    if (description !== undefined) {
      updates.description = typeof description === 'string' ? description.trim().slice(0, 500) : '';
    }
    if (isPublic !== undefined) updates.isPublic = Boolean(isPublic);
    if (coverImage !== undefined) updates.coverImage = coverImage;
    if (sourceType !== undefined) updates.sourceType = sourceType;
    if (sourceQuery !== undefined) updates.sourceQuery = typeof sourceQuery === 'string' ? sourceQuery.trim().slice(0, 500) : null;
    if (autoUpdate !== undefined) updates.autoUpdate = Boolean(autoUpdate);

    if (isDbConnected()) {
      const playlist = await Playlist.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id },
        updates,
        { new: true, runValidators: true }
      );
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
      return res.json({ success: true, playlist });
    }
    const playlist = store.updatePlaylist(req.user._id, req.params.id, updates);
    if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
    res.json({ success: true, playlist });
  } catch (err) { next(err); }
};

// DELETE /api/playlists/:id
exports.deletePlaylist = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      const playlist = await Playlist.findOneAndDelete({ _id: req.params.id, user: req.user._id });
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
      return res.json({ success: true, message: 'Playlist deleted.' });
    }
    const deleted = store.deletePlaylist(req.user._id, req.params.id);
    if (!deleted) return res.status(404).json({ success: false, message: 'Playlist not found.' });
    res.json({ success: true, message: 'Playlist deleted.' });
  } catch (err) { next(err); }
};

// POST /api/playlists/:id/tracks
exports.addTrack = async (req, res, next) => {
  try {
    const isBatch = Array.isArray(req.body?.tracks);
    const tracksToAdd = isBatch ? req.body.tracks : [req.body];

    if (!isBatch && (!req.body || (!req.body.trackId && !req.body.id))) {
      return res.status(400).json({ success: false, message: 'Track id is required.' });
    }

    if (isDbConnected()) {
      const playlist = await Playlist.findOne({ _id: req.params.id, user: req.user._id });
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });

      const addedCount = appendTracksDeduped(playlist.tracks, tracksToAdd);

      if (!isBatch && addedCount === 0) {
        return res.status(400).json({ success: false, message: 'Track already in playlist.' });
      }

      await playlist.save();
      return res.json({ success: true, playlist, addedCount });
    }

    if (isBatch) {
      const playlist = store.addTracksToPlaylist(req.user._id, req.params.id, tracksToAdd);
      return res.json({ success: true, playlist });
    }

    const playlist = store.addTrackToPlaylist(req.user._id, req.params.id, req.body);
    res.json({ success: true, playlist });
  } catch (err) {
    if (err.message === 'Track already in playlist') {
      return res.status(400).json({ success: false, message: err.message });
    }
    if (err.message === 'Playlist not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// DELETE /api/playlists/:id/tracks/:trackId
exports.removeTrack = async (req, res, next) => {
  try {
    const rawIdx = req.query?.index;
    const parsedIndex = rawIdx !== undefined ? Number.parseInt(String(rawIdx), 10) : -1;
    const index = Number.isInteger(parsedIndex) && parsedIndex >= 0 ? parsedIndex : -1;
    const entryId = typeof req.query?.entryId === 'string' && req.query.entryId.trim()
      ? req.query.entryId.trim()
      : null;

    if (isDbConnected()) {
      const playlist = await Playlist.findOne({ _id: req.params.id, user: req.user._id });
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
      if (entryId) {
        playlist.tracks = playlist.tracks.filter((t) => String(t._id) !== entryId);
      } else if (index >= 0 && index < playlist.tracks.length && String(playlist.tracks[index]?.trackId) === String(req.params.trackId)) {
        playlist.tracks.splice(index, 1);
      } else {
        playlist.tracks = playlist.tracks.filter((t) => String(t.trackId) !== String(req.params.trackId));
      }
      playlist.tracks.forEach((t, i) => { t.position = i; });
      await playlist.save();
      return res.json({ success: true, playlist });
    }

    const playlist = store.removeTrackFromPlaylist(req.user._id, req.params.id, req.params.trackId, { index, entryId });
    res.json({ success: true, playlist });
  } catch (err) {
    if (err.message === 'Playlist not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// POST /api/playlists/:id/deduplicate
exports.deduplicatePlaylist = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      const playlist = await Playlist.findOne({ _id: req.params.id, user: req.user._id });
      if (!playlist) return res.status(404).json({ success: false, message: 'Playlist not found.' });
      const { tracks, removedCount } = store.deduplicateTracksList(playlist.tracks);
      if (removedCount > 0) {
        playlist.tracks = tracks;
        await playlist.save();
      }
      return res.json({ success: true, playlist, removedCount });
    }

    const { playlist, removedCount } = store.deduplicatePlaylist(req.user._id, req.params.id);
    res.json({ success: true, playlist, removedCount });
  } catch (err) {
    if (err.message === 'Playlist not found') {
      return res.status(404).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// POST /api/playlists/:id/sync
exports.syncPlaylist = async (req, res, next) => {
  try {
    const playlist = isDbConnected()
      ? await Playlist.findOne({ _id: req.params.id, user: req.user._id })
      : store.getPlaylist(req.user._id, req.params.id);

    if (!playlist) {
      return res.status(404).json({ success: false, message: 'Playlist not found.' });
    }

    const syncSource = (typeof req.body?.queryOrUrl === 'string' && req.body.queryOrUrl.trim())
      || playlist.sourceQuery
      || playlist.name;

    const imported = await MusicAggregator.importPlaylist(syncSource, { limit: 40 });
    const incomingTracks = imported?.tracks || [];
    let addedCount = 0;

    if (isDbConnected()) {
      const addedCount = appendTracksDeduped(playlist.tracks, incomingTracks);
      playlist.lastSyncedAt = new Date();
      await playlist.save();
      return res.json({ success: true, playlist, addedCount });
    }

    const beforeLen = playlist.tracks?.length || 0;
    const updated = store.addTracksToPlaylist(req.user._id, req.params.id, incomingTracks);
    const afterLen = updated.tracks?.length || 0;
    addedCount = Math.max(0, afterLen - beforeLen);
    const syncedPlaylist = store.updatePlaylist(req.user._id, req.params.id, {
      lastSyncedAt: new Date().toISOString(),
    });
    res.json({ success: true, playlist: syncedPlaylist || updated, addedCount });
  } catch (err) {
    next(err);
  }
};
