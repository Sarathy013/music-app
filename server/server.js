require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { connectDB, isDbConnected } = require('./config/database');
const errorHandler = require('./middleware/errorHandler');

const appRoutes = require('./routes/app');
const authRoutes = require('./routes/auth');
const musicRoutes = require('./routes/music');
const playlistRoutes = require('./routes/playlists');
const favoriteRoutes = require('./routes/favorites');
const historyRoutes = require('./routes/history');
const assistantRoutes = require('./routes/assistant');

// Connect to MongoDB
connectDB();

const app = express();

// Trust reverse proxy (Render, Railway, Heroku, NGINX) for rate limiting & IP detection
app.set('trust proxy', 1);

// Root health check for deployment platforms (e.g. Render, Railway, AWS, Fly.io)
app.get('/', (req, res) => res.json({ success: true, message: 'VibeStream API is running 🎵', status: 'healthy' }));

// ─── Security ────────────────────────────────────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

app.use(
  cors({
    origin: (origin, callback) => callback(null, true),
    credentials: true,
  })
);

// Rate limiting: 2000 requests per 15 minutes per IP (stream endpoint exempt)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 500 : 2000,
  message: { success: false, message: 'Too many requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const streamLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 120 : 1000,
  message: { success: false, message: 'Too many audio requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/music/stream', streamLimiter);
app.use('/api', limiter);

// ─── Body Parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '512kb' }));
app.use(express.urlencoded({ extended: true }));

// ─── Logging ──────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

// ─── Routes ───────────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({
  success: true,
  message: 'VibeStream API is running 🎵',
  storage: isDbConnected() ? 'mongodb' : 'local-json-fallback',
}));

app.use('/api/app', appRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/music', musicRoutes);
app.use('/api/playlists', playlistRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/history', historyRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

// Central error handler
app.use(errorHandler);

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`🎵 VibeStream server running on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });
}

module.exports = app;
