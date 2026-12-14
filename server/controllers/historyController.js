const ListeningHistory = require('../models/ListeningHistory');
const { isDbConnected } = require('../config/database');
const store = require('../data/store');

// GET /api/history
exports.getHistory = async (req, res, next) => {
  try {
    const parsedLimit = Math.min(Math.max(Number.parseInt(req.query?.limit, 10) || 50, 1), 200);
    if (isDbConnected()) {
      const history = await ListeningHistory.find({ user: req.user._id })
        .sort({ playedAt: -1 })
        .limit(parsedLimit);
      return res.json({ success: true, history });
    }
    const history = store.getHistory(req.user._id, parsedLimit);
    res.json({ success: true, history });
  } catch (err) { next(err); }
};

// POST /api/history
exports.addToHistory = async (req, res, next) => {
  try {
    const { trackId, id, title, artist, album, duration, artworkUrl, streamUrl } = req.body;
    const resolvedTrackId = trackId || id ? String(trackId || id) : '';
    if (!resolvedTrackId || !title) {
      return res.status(400).json({ success: false, message: 'Track id and title are required.' });
    }
    if (isDbConnected()) {
      const entry = await ListeningHistory.create({
        user: req.user._id, trackId: resolvedTrackId, title, artist, album, duration, artworkUrl, streamUrl,
      });
      return res.status(201).json({ success: true, entry });
    }
    const entry = store.addToHistory(req.user._id, {
      trackId: resolvedTrackId, title, artist, album, duration, artworkUrl, streamUrl,
    });
    res.status(201).json({ success: true, entry });
  } catch (err) { next(err); }
};

// DELETE /api/history  (clear all)
exports.clearHistory = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      await ListeningHistory.deleteMany({ user: req.user._id });
      return res.json({ success: true, message: 'History cleared.' });
    }
    store.clearHistory(req.user._id);
    res.json({ success: true, message: 'History cleared.' });
  } catch (err) { next(err); }
};
