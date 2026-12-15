/**
 * Music Aggregator — Worldwide Music Streaming Engine
 *
 * Integrates:
 * 1. JioSaavn (Tamil, Hindi, English, and all Indian & Global Music)
 * 2. YouTube Music (All songs, videos, and links)
 * 3. Spotify (Search, playlists & links)
 * 4. Jamendo (Open genres)
 * 5. Musopen (Classical)
 */

const SaavnProvider = require('./saavnProvider');
const YouTubeProvider = require('./youtubeProvider');
const SpotifyProvider = require('./spotifyProvider');
const JamendoProvider = require('./jamendoProvider');
const MusopenProvider = require('./musicProvider');

function dedup(tracks) {
  const seenIds = new Set();
  const seenTracks = new Set();
  return (tracks || []).filter((t) => {
    if (!t || !t.title || !t.id || seenIds.has(t.id)) return false;
    const title = normalizeForDedupe(t.title);
    const artist = normalizeForDedupe(t.artist || '');
    const key = artist ? `${title}::${artist}` : title;
    if (!key || seenTracks.has(key)) return false;
    seenTracks.add(key);
    seenIds.add(t.id);
    return true;
  });
}

function normalizeForDedupe(value) {
  return String(value)
    .toLowerCase()
    .replace(/\s*[\[(][^)\]]*(?:from|feat|ft\.|remix|version|audio|video|lyric|remaster|soundtrack|ost|original|bonus|edit|mix)[^)\]]*[\])]/gi, '')
    .replace(/[-–—_|:]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function interleaveTrackLists(trackLists) {
  const interleaved = [];
  const maxLength = Math.max(0, ...trackLists.map((tracks) => tracks.length));
  for (let index = 0; index < maxLength; index++) {
    for (const tracks of trackLists) {
      if (tracks[index]) interleaved.push(tracks[index]);
    }
  }
  return interleaved;
}

function withTimeout(promise, ms, fallbackValue = []) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallbackValue), ms)),
  ]);
}

// In-memory TTL cache for lightning fast responses and low latency
const memoryCache = new Map();
function getCache(key) {
  const item = memoryCache.get(key);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return item.data;
}

function setCache(key, data, ttlMs = 15 * 60 * 1000) {
  if (memoryCache.size > 800) {
    const firstKeys = Array.from(memoryCache.keys()).slice(0, 150);
    firstKeys.forEach((k) => memoryCache.delete(k));
  }
  memoryCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function filterByLanguage(tracks, language) {
  if (language === 'all') return tracks;
  return tracks.filter((track) => track.language?.toLowerCase() === language);
}

const SUPPORTED_LANGUAGES = ['tamil', 'telugu', 'hindi', 'english', 'malayalam', 'punjabi', 'kannada'];

const SAAVN_GENRE_QUERIES = {
  pop: 'top pop hits',
  hiphop: 'hip hop rap hits',
  'hip-hop': 'hip hop rap hits',
  rock: 'rock indie hits',
  electronic: 'edm electronic dance hits',
  acoustic: 'acoustic unplugged songs',
};

const MusicAggregator = {
  /**
   * Search across all providers with language and source filtering
   */
  async searchTracks(query, options = {}) {
    const limit = options.limit ?? 20;
    const page = options.page ?? 1;
    const language = (options.language || 'all').toLowerCase();
    const source = (options.source || 'all').toLowerCase();
    const normalizedQuery = query.trim();

    const cacheKey = `search_${normalizedQuery.toLowerCase()}_${limit}_${page}_${language}_${source}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    // Check if query is a direct link (YouTube or Spotify)
    if ((source === 'youtube' || (source === 'all' && language === 'all')) &&
        (normalizedQuery.includes('youtube.com') || normalizedQuery.includes('youtu.be'))) {
      const ytTracks = await YouTubeProvider.searchTracks(normalizedQuery, 5);
      if (ytTracks.length > 0) {
        setCache(cacheKey, ytTracks, 30 * 60 * 1000);
        return ytTracks;
      }
    }
    if ((source === 'spotify' || (source === 'all' && language === 'all')) &&
        normalizedQuery.includes('spotify.com')) {
      const spTrack = await SpotifyProvider.resolveSpotifyUrl(normalizedQuery);
      if (spTrack) {
        setCache(cacheKey, [spTrack], 30 * 60 * 1000);
        return [spTrack];
      }
    }

    let results = [];
    if (source === 'saavn') {
      results = filterByLanguage(
        await SaavnProvider.searchTracks(normalizedQuery, limit, page, language),
        language
      );
    } else if (source === 'all' && language !== 'all') {
      results = filterByLanguage(
        await SaavnProvider.searchTracks(normalizedQuery, limit, page, language),
        language
      );
    } else if (source === 'youtube') {
      const q = language !== 'all' && !normalizedQuery.toLowerCase().includes(language) ? `${normalizedQuery} ${language}` : normalizedQuery;
      results = await YouTubeProvider.searchTracks(q, limit);
    } else if (source === 'spotify') {
      results = await SpotifyProvider.searchTracks(normalizedQuery, limit);
    } else if (source === 'jamendo') {
      results = await JamendoProvider.searchTracks(normalizedQuery, limit, page);
    } else if (source === 'musopen') {
      results = await MusopenProvider.searchTracks(normalizedQuery, limit, page);
    } else {
      const saavnQuery = language !== 'all' && !normalizedQuery.toLowerCase().includes(language)
        ? `${normalizedQuery} ${language}`
        : normalizedQuery;
      // Avoid yt-search HTML/HTTP CPU contention during interactive typing when Saavn finds tracks; cap open-catalog scrapers under 900ms
      const [saavnRes, jamendoRes, musopenRes] = await Promise.allSettled([
        SaavnProvider.searchTracks(saavnQuery, limit, page, language),
        withTimeout(JamendoProvider.searchTracks(normalizedQuery, Math.min(6, limit), page), 900, []),
        withTimeout(MusopenProvider.searchTracks(normalizedQuery, Math.min(6, limit), page), 900, []),
      ]);

      const saavnTracks = saavnRes.status === 'fulfilled' ? saavnRes.value : [];
      const jamendoTracks = jamendoRes.status === 'fulfilled' ? jamendoRes.value : [];
      const musopenTracks = musopenRes.status === 'fulfilled' ? musopenRes.value : [];
      let ytTracks = [];
      if (saavnTracks.length < 5) {
        ytTracks = await withTimeout(
          YouTubeProvider.searchTracks(normalizedQuery, Math.min(4, Math.ceil(limit * 0.2))),
          1800,
          []
        );
      }

      const combined = interleaveTrackLists([saavnTracks, jamendoTracks, musopenTracks, ytTracks]);
      results = dedup(combined).slice(0, limit);
    }

    if (results.length > 0) {
      setCache(cacheKey, results, 8 * 60 * 1000); // 8 minutes cache for searches
    }
    return results;
  },

  /**
   * Search composers / artists
   */
  async searchComposers(query, limit = 10) {
    const cacheKey = `search_composers_${query.toLowerCase()}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const [saavnArtists, jamendoArtists, musopenArtists] = await Promise.allSettled([
      SaavnProvider.searchArtists(query, limit),
      withTimeout(JamendoProvider.searchArtists(query, 5), 1800, []),
      withTimeout(MusopenProvider.searchComposers(query, 5), 1800, []),
    ]);

    const results = [
      ...(saavnArtists.status === 'fulfilled' ? saavnArtists.value : []),
      ...(jamendoArtists.status === 'fulfilled' ? jamendoArtists.value : []),
      ...(musopenArtists.status === 'fulfilled' ? musopenArtists.value : []),
    ].slice(0, limit);

    if (results.length > 0) setCache(cacheKey, results, 30 * 60 * 1000);
    return results;
  },

  /**
   * Search albums
   */
  async searchAlbums(query, limit = 10) {
    const cacheKey = `search_albums_${query.toLowerCase()}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const [saavnAlbums, jamendoAlbums, musopenAlbums] = await Promise.allSettled([
      SaavnProvider.searchAlbums(query, limit),
      withTimeout(JamendoProvider.searchAlbums(query, 5), 1800, []),
      withTimeout(MusopenProvider.searchAlbums(query, 5), 1800, []),
    ]);

    const results = [
      ...(saavnAlbums.status === 'fulfilled' ? saavnAlbums.value : []),
      ...(jamendoAlbums.status === 'fulfilled' ? jamendoAlbums.value : []),
      ...(musopenAlbums.status === 'fulfilled' ? musopenAlbums.value : []),
    ].slice(0, limit);

    if (results.length > 0) setCache(cacheKey, results, 30 * 60 * 1000);
    return results;
  },

  /**
   * Trending tracks with language support (Tamil, Hindi, English, All)
   */
  async getTrending(limit = 20, language = 'all') {
    const normalizedLanguage = language.toLowerCase();
    const cacheKey = `trending_${normalizedLanguage}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let tracks;
    if (normalizedLanguage !== 'all') {
      tracks = filterByLanguage(
        await SaavnProvider.getTrending(limit, normalizedLanguage),
        normalizedLanguage
      );
    } else {
      const [saavnResult, jamendoResult, musopenResult] = await Promise.allSettled([
        SaavnProvider.getTrending(limit, normalizedLanguage),
        JamendoProvider.getTrending(Math.min(limit, 10)),
        MusopenProvider.getTrending(Math.min(limit, 10)),
      ]);
      tracks = dedup(interleaveTrackLists([
        saavnResult.status === 'fulfilled' ? saavnResult.value : [],
        jamendoResult.status === 'fulfilled' ? jamendoResult.value : [],
        musopenResult.status === 'fulfilled' ? musopenResult.value : [],
      ])).slice(0, limit);
    }
    if (tracks.length > 0) setCache(cacheKey, tracks, 10 * 60 * 1000);
    return tracks;
  },

  /**
   * New releases with language support
   */
  async getNewReleases(limit = 20, language = 'all') {
    const normalizedLanguage = language.toLowerCase();
    const cacheKey = `new_releases_${normalizedLanguage}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let tracks;
    if (normalizedLanguage !== 'all') {
      tracks = filterByLanguage(
        await SaavnProvider.getNewReleases(limit, normalizedLanguage),
        normalizedLanguage
      );
    } else {
      const [saavnResult, jamendoResult, musopenResult] = await Promise.allSettled([
        SaavnProvider.getNewReleases(limit, normalizedLanguage),
        JamendoProvider.getNewReleases(Math.min(limit, 10)),
        MusopenProvider.getNewReleases(Math.min(limit, 10)),
      ]);
      tracks = dedup(interleaveTrackLists([
        saavnResult.status === 'fulfilled' ? saavnResult.value : [],
        jamendoResult.status === 'fulfilled' ? jamendoResult.value : [],
        musopenResult.status === 'fulfilled' ? musopenResult.value : [],
      ])).slice(0, limit);
    }
    if (tracks.length > 0) setCache(cacheKey, tracks, 10 * 60 * 1000);
    return tracks;
  },

  /**
   * Curated language charts (Tamil Top 50, Hindi Top 50, English Global Top 50)
   */
  async getCharts(language = 'all') {
    const cacheKey = `charts_${language}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;
    const res = await SaavnProvider.getCharts(language);
    if (res?.length) setCache(cacheKey, res, 30 * 60 * 1000);
    return res;
  },

  /**
   * Popular artists (Tamil, Telugu, Hindi, English & global)
   */
  async getPopularArtists(limit = 12) {
    const cacheKey = `popular_artists_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const defaultPopularNames = [
      'Anirudh Ravichander',
      'A.R. Rahman',
      'Devi Sri Prasad',
      'Arijit Singh',
      'Taylor Swift',
      'Thaman S',
      'The Weeknd',
      'Sid Sriram',
      'Shreya Ghoshal',
      'S.P. Balasubrahmanyam',
      'Yuvan Shankar Raja',
      'Pritam',
      'Ed Sheeran',
      'Ilaiyaraaja',
      'Badshah',
    ];

    try {
      const artists = await Promise.all(
        defaultPopularNames.slice(0, limit).map(async (name) => {
          const res = await SaavnProvider.searchArtists(name, 1);
          return res?.[0] || null;
        })
      );
      const filtered = artists.filter(Boolean);
      if (filtered.length > 0) {
        setCache(cacheKey, filtered, 60 * 60 * 1000);
        return filtered;
      }
    } catch {}

    const jam = await JamendoProvider.getPopularArtists(limit);
    return jam;
  },

  /**
   * Popular & trending blockbuster albums
   */
  async getPopularAlbums(limit = 12, language = 'all') {
    const normalizedLanguage = language.toLowerCase();
    const cacheKey = `popular_albums_${normalizedLanguage}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const albumSeeds = {
      all: ['Amaran', 'Pushpa 2', 'Devara', 'Stree 2', 'Kalki 2898 AD', 'GOAT Vijay', 'Aavesham', '1989 Taylors Version', 'Starboy', 'KGF Chapter 2', 'Jailer', 'Leo'],
      tamil: ['Amaran', 'Vettaiyan', 'GOAT Vijay', 'Raayan', 'Leo', 'Jailer', 'Ponniyin Selvan', 'Vikram', 'Master', 'Thiruchitrambalam'],
      telugu: ['Pushpa 2 The Rule', 'Devara', 'Kalki 2898 AD', 'Saripodhaa Sanivaaram', 'Guntur Kaaram', 'HanuMan', 'Tillu Square', 'Salaar', 'RRR'],
      hindi: ['Stree 2', 'Animal', 'Bhool Bhulaiyaa 3', 'Dunki', 'Fighter', 'Jawan', 'Pathaan', 'Brahmastra', 'Kabir Singh'],
      english: ['The Tortured Poets Department', 'Hit Me Hard and Soft', 'Short n Sweet', 'Starboy', 'After Hours', 'Divide', '1989 Taylors Version', 'Future Nostalgia'],
      malayalam: ['Aavesham', 'Premalu', 'Manjummel Boys', 'Bramayugam', 'RDX', 'Hridayam', 'Minnal Murali'],
      punjabi: ['Ghost Diljit Dosanjh', 'Making Memories Karan Aujla', 'Moosetape Sidhu Moose Wala', 'Four Me Karan Aujla'],
      kannada: ['KGF Chapter 2', 'Kantara', 'Kabzaa', 'Vikrant Rona', '777 Charlie', 'Tagaru'],
    };

    const seeds = albumSeeds[normalizedLanguage] || albumSeeds.all;
    try {
      const promises = seeds.slice(0, limit).map(async (name) => {
        const res = await SaavnProvider.searchAlbums(name, normalizedLanguage === 'all' ? 1 : 10);
        return normalizedLanguage === 'all'
          ? res?.[0] || null
          : res?.find((album) => album.language?.toLowerCase() === normalizedLanguage) || null;
      });
      const albums = filterByLanguage((await Promise.all(promises)).filter(Boolean), normalizedLanguage);
      const seenIds = new Set();
      const unique = albums.filter((a) => {
        if (!a || !a.id || seenIds.has(a.id)) return false;
        seenIds.add(a.id);
        return true;
      });
      if (unique.length > 0) {
        setCache(cacheKey, unique, 45 * 60 * 1000);
        return unique;
      }
    } catch (err) {
      console.warn('Error fetching popular albums:', err.message);
    }
    return [];
  },

  /**
   * Retrieve a single track by unified ID
   */
  async getTrack(id) {
    if (!id) return null;
    const cacheKey = `track_${id}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let track = null;
    if (id.startsWith('saavn-')) {
      track = await SaavnProvider.getTrack(id);
    } else if (id.startsWith('yt-')) {
      track = await YouTubeProvider.getTrack(id);
    } else if (id.startsWith('spotify-')) {
      track = await SpotifyProvider.searchTracks(id, 1).then((res) => res[0] || null);
    } else if (id.startsWith('jamendo-')) {
      track = await JamendoProvider.getTrack(id);
    } else if (id.startsWith('musopen-')) {
      track = await MusopenProvider.getTrack(id);
    } else {
      track = await MusopenProvider.getTrack(id);
    }

    if (track) setCache(cacheKey, track, 60 * 60 * 1000);
    return track;
  },

  /**
   * Resolve any external YouTube or Spotify URL
   */
  async resolveLink(url) {
    if (url.includes('youtube.com') || url.includes('youtu.be')) {
      const ytId = YouTubeProvider.parseYouTubeId(url);
      if (ytId) {
        return YouTubeProvider.getTrack(`yt-${ytId}`);
      }
    }
    if (url.includes('spotify.com')) {
      return SpotifyProvider.resolveSpotifyUrl(url);
    }
    return null;
  },

  /**
   * Retrieve album by ID
   */
  async getAlbum(id) {
    const cacheKey = `album_${id}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let album = null;
    if (id.startsWith('saavn-album-') || id.startsWith('saavn-')) {
      album = await SaavnProvider.getAlbum(id);
    } else if (id.startsWith('jamendo-album-')) {
      album = await JamendoProvider.getAlbum(id);
    } else if (id.startsWith('musopen-album-')) {
      album = await MusopenProvider.getAlbum(id);
    } else {
      album = await MusopenProvider.getAlbum(id);
    }

    if (album) setCache(cacheKey, album, 60 * 60 * 1000);
    return album;
  },

  /**
   * Retrieve artist details by ID
   */
  async getArtist(id) {
    const cacheKey = `artist_${id}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let artist = null;
    if (id.startsWith('saavn-artist-') || id.startsWith('saavn-')) {
      artist = await SaavnProvider.getArtist(id);
    } else if (id.startsWith('musopen-artist-')) {
      artist = await MusopenProvider.getArtist(id);
    } else {
      artist = await JamendoProvider.getArtist(id);
    }

    if (artist) setCache(cacheKey, artist, 60 * 60 * 1000);
    return artist;
  },

  /**
   * Retrieve tracks by artist ID
   */
  async getTracksByArtist(artistId, limit = 30) {
    const cacheKey = `artist_tracks_${artistId}_${limit}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    let tracks = [];
    if (artistId.startsWith('saavn-artist-') || artistId.startsWith('saavn-')) {
      tracks = await SaavnProvider.getTracksByArtist(artistId, limit);
    } else if (artistId.startsWith('musopen-artist-')) {
      tracks = await MusopenProvider.getTracksByArtist(artistId, limit);
    } else {
      tracks = await JamendoProvider.getTracksByArtist(artistId, limit);
    }

    if (tracks?.length) setCache(cacheKey, tracks, 60 * 60 * 1000);
    return tracks;
  },

  /**
   * Retrieve tracks by genre
   */
  async getTracksByGenre(genre, limit = 20) {
    const normalizedGenre = String(genre || '').trim().toLowerCase();
    if (!normalizedGenre) return [];
    if (['tamil', 'hindi', 'english', 'telugu', 'malayalam', 'punjabi', 'kannada', 'bollywood', 'kollywood', 'tollywood', 'mollywood', 'sandalwood'].includes(normalizedGenre)) {
      return SaavnProvider.searchTracks(genre, limit, 1, genre);
    }
    if (SAAVN_GENRE_QUERIES[normalizedGenre]) {
      const tracks = await SaavnProvider.searchTracks(SAAVN_GENRE_QUERIES[normalizedGenre], limit, 1);
      if (Array.isArray(tracks) && tracks.length > 0) {
        return tracks;
      }
      return JamendoProvider.getTracksByGenre(normalizedGenre, limit);
    }
    if (['classical', 'baroque', 'classical-era', 'romantic', 'modern', 'renaissance', 'chamber', 'symphony', 'opera', 'piano', 'choral'].includes(normalizedGenre)) {
      return MusopenProvider.searchTracks(normalizedGenre.replace('-', ' '), limit);
    }
    return JamendoProvider.getTracksByGenre(genre, limit);
  },

  /**
   * Genre definitions with language support
   */
  getGenres() {
    return [
      { id: 'tamil', name: '🦁 Tamil Hits', color: '#F97316', language: 'tamil' },
      { id: 'telugu', name: '⚡ Telugu Hits', color: '#10B981', language: 'telugu' },
      { id: 'hindi', name: '🇮🇳 Bollywood & Hindi', color: '#EAB308', language: 'hindi' },
      { id: 'english', name: '🌍 Global English', color: '#38BDF8', language: 'english' },
      { id: 'malayalam', name: '🌴 Malayalam Hits', color: '#14B8A6', language: 'malayalam' },
      { id: 'punjabi', name: '🪕 Punjabi Hits', color: '#EC4899', language: 'punjabi' },
      { id: 'kannada', name: '👑 Kannada Hits', color: '#8B5CF6', language: 'kannada' },
      { id: 'pop', name: 'Pop Hits', color: '#F472B6', source: 'saavn' },
      { id: 'hiphop', name: 'Hip-Hop & Rap', color: '#8B5CF6', source: 'saavn' },
      { id: 'rock', name: 'Rock & Indie', color: '#EC4899', source: 'saavn' },
      { id: 'electronic', name: 'EDM & Electronic', color: '#06B6D4', source: 'saavn' },
      { id: 'acoustic', name: 'Acoustic & Unplugged', color: '#84CC16', source: 'saavn' },
      { id: 'classical', name: 'Classical & Carnatic', color: '#10B981', source: 'musopen' },
      { id: 'ambient', name: 'Ambient & Lo-Fi', color: '#6366F1', source: 'jamendo' },
    ];
  },

  /**
   * Get music categorized across Tamil, English, Hindi, and Telugu (old & new)
   */
  async getAllLanguages(era = 'all') {
    return SaavnProvider.getAllLanguagesMusic(era);
  },

  /**
   * Curated artist catalog featuring Sid Sriram and Tamil / Telugu legends
   */
  getCuratedArtists() {
    return SaavnProvider.CURATED_ARTISTS_CATALOG || [];
  },

  /**
   * Live auto-updating trending playlists from YouTube, Spotify & JioSaavn charts
   */
  async getLivePlaylists(language = 'all', refresh = false) {
    const normalizedLang = String(language || 'all').trim().toLowerCase() || 'all';
    const cacheKey = `live_playlists_${normalizedLang}`;
    if (!refresh) {
      const cached = getCache(cacheKey);
      if (cached) return cached;
    }

    const year = new Date().getFullYear();
    const updatedAt = new Date().toISOString();

    const [
      saavnChartRes,
      spotifyIndiaRes,
      spotifyGlobalRes,
      ytTopRes,
      tamilTrendRes,
      teluguTrendRes,
      sidSriramRes,
    ] = await Promise.allSettled([
      SaavnProvider.getPlaylistDetails('110858205', 30),
      SpotifyProvider.resolveSpotifyPlaylist('https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg', 25),
      SpotifyProvider.resolveSpotifyPlaylist('https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF', 25),
      YouTubeProvider.getPlaylistTracks('https://www.youtube.com/playlist?list=PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM', 25),
      SaavnProvider.getTrending(25, 'tamil'),
      SaavnProvider.getTrending(25, 'telugu'),
      this.importPlaylist('Sid Sriram Tamil Telugu Hits', { limit: 30 }),
    ]);

    let ytTracks = ytTopRes.status === 'fulfilled' && ytTopRes.value?.tracks?.length
      ? dedup(ytTopRes.value.tracks)
      : [];
    if (!ytTracks.length) {
      ytTracks = dedup(await YouTubeProvider.searchTracks(`Top Trending Music Videos ${year}`, 20));
    }

    const playlists = [];

    if (saavnChartRes.status === 'fulfilled' && saavnChartRes.value?.tracks?.length) {
      const tracks = dedup(saavnChartRes.value.tracks);
      playlists.push({
        id: 'live-saavn-trending',
        title: saavnChartRes.value.title || 'Trending Today',
        subtitle: `Auto-updated live daily charts • ${tracks.length} songs`,
        badge: 'LIVE CHARTS',
        source: 'saavn',
        sourceQuery: 'live:saavn-trending',
        autoUpdate: true,
        language: 'all',
        color: '#F97316',
        coverImage: saavnChartRes.value.artworkUrl || tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    if (spotifyIndiaRes.status === 'fulfilled' && spotifyIndiaRes.value?.tracks?.length) {
      const tracks = dedup(spotifyIndiaRes.value.tracks);
      playlists.push({
        id: 'live-spotify-india',
        title: spotifyIndiaRes.value.title || 'Spotify Top 50 - India',
        subtitle: `Live Spotify India Viral & Top Charts • ${tracks.length} songs`,
        badge: 'SPOTIFY LIVE',
        source: 'spotify',
        sourceQuery: 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg',
        autoUpdate: true,
        language: 'all',
        color: '#10B981',
        coverImage: spotifyIndiaRes.value.coverImage || tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    if (ytTracks.length) {
      playlists.push({
        id: 'live-youtube-trending',
        title: `YouTube Trending Music ${year}`,
        subtitle: `Live from YouTube Top Charts • ${ytTracks.length} songs`,
        badge: 'YOUTUBE LIVE',
        source: 'youtube',
        sourceQuery: 'https://www.youtube.com/playlist?list=PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM',
        autoUpdate: true,
        language: 'all',
        color: '#EF4444',
        coverImage: ytTracks[0]?.artworkUrl || null,
        updatedAt,
        tracks: ytTracks,
      });
    }

    if (tamilTrendRes.status === 'fulfilled' && tamilTrendRes.value?.length) {
      const tracks = dedup(tamilTrendRes.value);
      playlists.push({
        id: 'live-tamil-trending',
        title: `Tamil Trending ${year}`,
        subtitle: `Kollywood Top 50 Live • ${tracks.length} songs`,
        badge: 'TAMIL LIVE',
        source: 'saavn',
        sourceQuery: `Top Tamil Songs ${year}`,
        autoUpdate: true,
        language: 'tamil',
        color: '#F97316',
        coverImage: tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    if (teluguTrendRes.status === 'fulfilled' && teluguTrendRes.value?.length) {
      const tracks = dedup(teluguTrendRes.value);
      playlists.push({
        id: 'live-telugu-trending',
        title: `Telugu Trending ${year}`,
        subtitle: `Tollywood Top 50 Live • ${tracks.length} songs`,
        badge: 'TELUGU LIVE',
        source: 'saavn',
        sourceQuery: `Top Telugu Songs ${year}`,
        autoUpdate: true,
        language: 'telugu',
        color: '#06B6D4',
        coverImage: tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    if (sidSriramRes.status === 'fulfilled' && sidSriramRes.value?.tracks?.length) {
      const tracks = dedup(sidSriramRes.value.tracks);
      playlists.push({
        id: 'live-sid-sriram',
        title: 'Sid Sriram • Tamil & Telugu',
        subtitle: `Soulful Tamil & Telugu Mix • ${tracks.length} songs`,
        badge: 'ARTIST MIX',
        source: 'saavn',
        sourceQuery: 'Sid Sriram Tamil Telugu Hits',
        autoUpdate: true,
        language: 'all',
        color: '#8B5CF6',
        coverImage: tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    if (spotifyGlobalRes.status === 'fulfilled' && spotifyGlobalRes.value?.tracks?.length) {
      const tracks = dedup(spotifyGlobalRes.value.tracks);
      playlists.push({
        id: 'live-spotify-global',
        title: spotifyGlobalRes.value.title || 'Spotify Top 50 - Global',
        subtitle: `Live Global Billboard & Viral Hits • ${tracks.length} songs`,
        badge: 'GLOBAL LIVE',
        source: 'spotify',
        sourceQuery: 'https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF',
        autoUpdate: true,
        language: 'english',
        color: '#38BDF8',
        coverImage: spotifyGlobalRes.value.coverImage || tracks[0]?.artworkUrl || null,
        updatedAt,
        tracks,
      });
    }

    const ordered = normalizedLang === 'all'
      ? playlists
      : [
          ...playlists.filter((p) => p.language === normalizedLang),
          ...playlists.filter((p) => p.language !== normalizedLang),
        ];

    if (ordered.length > 0) {
      setCache(cacheKey, ordered, 15 * 60 * 1000);
    }
    return ordered;
  },

  /**
   * Import any playlist from YouTube URL, Spotify URL, JioSaavn URL, or Query / Artist string
   */
  async importPlaylist(queryOrUrl, options = {}) {
    const rawInput = typeof queryOrUrl === 'string' ? queryOrUrl.trim() : '';
    if (!rawInput) return null;

    const limit = Math.min(Math.max(Number(options.limit) || 35, 1), 60);
    const preferredLanguage = typeof options.language === 'string' ? options.language.toLowerCase() : 'all';
    const updatedAt = new Date().toISOString();

    // 1. Live preset identifier
    if (rawInput === 'live:saavn-trending') {
      const pl = await SaavnProvider.getPlaylistDetails('110858205', limit);
      if (pl?.tracks?.length) {
        return {
          title: pl.title || 'Trending Today',
          description: 'Live Trending Today Chart',
          coverImage: pl.artworkUrl || pl.tracks[0]?.artworkUrl || null,
          source: 'saavn',
          sourceQuery: rawInput,
          updatedAt,
          tracks: dedup(pl.tracks).slice(0, limit),
        };
      }
    }

    // 2. YouTube playlist URL or playlist ID
    const ytListId = YouTubeProvider.parseYouTubePlaylistId(rawInput);
    if (ytListId) {
      const ytPl = await YouTubeProvider.getPlaylistTracks(rawInput, limit);
      if (ytPl?.tracks?.length) {
        return {
          title: options.title || ytPl.title,
          description: ytPl.description,
          coverImage: ytPl.coverImage,
          source: 'youtube',
          sourceQuery: rawInput,
          updatedAt,
          tracks: dedup(ytPl.tracks).slice(0, limit),
        };
      }
    }

    // 3. Single YouTube video URL -> resolve video + build related mix rapidly
    if (rawInput.includes('youtube.com') || rawInput.includes('youtu.be')) {
      const ytId = YouTubeProvider.parseYouTubeId(rawInput);
      if (ytId) {
        const direct = await YouTubeProvider.getTrack(`yt-${ytId}`);
        if (direct) {
          const mixQuery = `${direct.title} ${direct.artist !== 'YouTube Artist' ? direct.artist : ''}`.trim();
          const related = await SaavnProvider.searchTracks(mixQuery, Math.min(limit - 1, 20));
          const tracks = dedup([direct, ...(related || [])]).slice(0, limit);
          return {
            title: options.title || `${direct.title} Mix`,
            description: `Imported from YouTube (${direct.artist})`,
            coverImage: direct.artworkUrl || tracks[0]?.artworkUrl || null,
            source: 'youtube',
            sourceQuery: rawInput,
            updatedAt,
            tracks,
          };
        }
      }
    }

    // 4. Spotify playlist, album, or track URL
    const spParsed = SpotifyProvider.parseSpotifyId(rawInput);
    if (spParsed?.type === 'playlist' || spParsed?.type === 'album') {
      const spPl = await SpotifyProvider.resolveSpotifyPlaylist(rawInput, limit, spParsed.type);
      if (spPl?.tracks?.length) {
        return {
          title: options.title || spPl.title,
          description: spPl.description,
          coverImage: spPl.coverImage,
          source: 'spotify',
          sourceQuery: rawInput,
          updatedAt,
          tracks: dedup(spPl.tracks).slice(0, limit),
        };
      }
    }
    if (spParsed?.type === 'track' || rawInput.includes('spotify.com')) {
      const spTrack = await SpotifyProvider.resolveSpotifyUrl(rawInput);
      if (spTrack) {
        const related = await SaavnProvider.searchTracks(`${spTrack.title} ${spTrack.artist}`.trim(), Math.min(limit - 1, 15));
        const tracks = dedup([spTrack, ...(related || [])]).slice(0, limit);
        return {
          title: options.title || `${spTrack.title} Mix`,
          description: `Imported from Spotify (${spTrack.artist})`,
          coverImage: spTrack.artworkUrl || tracks[0]?.artworkUrl || null,
          source: 'spotify',
          sourceQuery: rawInput,
          updatedAt,
          tracks,
        };
      }
    }

    // 5. JioSaavn playlist / album URL
    if (/jiosaavn\.com|saavn\.com/i.test(rawInput)) {
      const saavnPl = await SaavnProvider.resolveSaavnUrl(rawInput, limit);
      if (saavnPl?.tracks?.length) {
        return {
          title: options.title || saavnPl.title,
          description: saavnPl.description,
          coverImage: saavnPl.coverImage,
          source: 'saavn',
          sourceQuery: rawInput,
          updatedAt,
          tracks: dedup(saavnPl.tracks).slice(0, limit),
        };
      }
    }

    // 6. Query / Artist / Multi-language playlist query (Sid Sriram, Tamil, Telugu, etc.)
    const lowerQ = rawInput.toLowerCase();
    const detectedLangs = SUPPORTED_LANGUAGES.filter((l) => new RegExp(`\\b${l}\\b`, 'i').test(lowerQ));
    const isMultiLang = detectedLangs.length > 1 || (/\bsid\s*sriram\b/i.test(lowerQ) && detectedLangs.length === 0);
    const activeLangs = isMultiLang
      ? (detectedLangs.length > 1 ? detectedLangs : ['tamil', 'telugu'])
      : (detectedLangs.length === 1 ? detectedLangs : (preferredLanguage !== 'all' ? [preferredLanguage] : ['all']));

    const searchTasks = [
      SaavnProvider.searchPlaylists(rawInput, 3),
      YouTubeProvider.searchTracks(rawInput, Math.min(10, Math.ceil(limit * 0.3))),
    ];
    for (const lang of activeLangs) {
      const queryTerm = lang === 'all' ? rawInput : (lowerQ.includes(lang) ? rawInput : `${rawInput} ${lang}`);
      searchTasks.push(SaavnProvider.searchTracks(queryTerm, Math.ceil(limit / activeLangs.length) + 8, 1, lang === 'all' ? null : lang));
    }

    const settled = await Promise.allSettled(searchTasks);
    const foundPlaylists = settled[0].status === 'fulfilled' ? settled[0].value : [];
    const ytResults = settled[1].status === 'fulfilled' ? settled[1].value : [];
    const saavnLists = settled.slice(2).map((r) => (r.status === 'fulfilled' ? r.value : []));

    let curatedPlaylistTracks = [];
    if (foundPlaylists?.[0]?.id) {
      const details = await SaavnProvider.getPlaylistDetails(foundPlaylists[0].id, limit);
      if (details?.tracks?.length) {
        curatedPlaylistTracks = details.tracks;
      }
    }

    const combined = interleaveTrackLists([
      ...saavnLists,
      curatedPlaylistTracks,
      ytResults,
    ]);

    const tracks = dedup(combined).slice(0, limit);
    return {
      title: options.title || rawInput,
      description: `Imported playlist (${tracks.length} songs from Saavn & YouTube)`,
      coverImage: foundPlaylists?.[0]?.artworkUrl || tracks[0]?.artworkUrl || null,
      source: 'query',
      sourceQuery: rawInput,
      updatedAt,
      tracks,
    };
  },
};

module.exports = MusicAggregator;
