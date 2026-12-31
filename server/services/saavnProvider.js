/**
 * JioSaavn Music Provider
 * Powers Tamil, Hindi, English, and worldwide music search and streaming.
 * Provides direct 320kbps / 160kbps MP4/AAC streams and 500x500 HD album art.
 */

const axios = require('axios');
const CryptoJS = require('crypto-js');

const SAAVN_API_BASE = 'https://www.jiosaavn.com/api.php';
const DES_KEY = '38346591';

// Decode HTML entities commonly found in song titles
function cleanText(text) {
  if (!text) return '';
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

// Upgrade thumbnail to crisp 500x500 resolution
function upgradeArtwork(imageUrl) {
  if (!imageUrl) return null;
  return imageUrl
    .replace('50x50', '500x500')
    .replace('150x150', '500x500');
}

// Decrypt DES-ECB encrypted media stream URL
function decryptMediaUrl(encryptedUrl) {
  if (!encryptedUrl) return null;
  try {
    const key = CryptoJS.enc.Utf8.parse(DES_KEY);
    const decrypted = CryptoJS.DES.decrypt(
      { ciphertext: CryptoJS.enc.Base64.parse(encryptedUrl) },
      key,
      { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
    );
    const raw = decrypted.toString(CryptoJS.enc.Utf8);
    if (!raw) return null;
    // Replace 96kbps with pristine 320kbps audio stream
    return raw.replace('_96.mp4', '_320.mp4');
  } catch (err) {
    console.warn('Saavn DES decryption error:', err.message);
    return null;
  }
}

// Format raw Saavn track object into standard VibeStream track structure
function formatTrack(raw) {
  if (!raw) return null;

  const id = raw.id || raw.songid;
  const moreInfo = raw.more_info || {};
  const encMedia = moreInfo.encrypted_media_url || raw.encrypted_media_url;
  const streamUrl = decryptMediaUrl(encMedia);

  const title = cleanText(raw.title || raw.song);
  
  // Extract primary artists / singers
  let artist = '';
  if (moreInfo.artistMap?.primary_artists?.length) {
    artist = moreInfo.artistMap.primary_artists.map((a) => cleanText(a.name)).join(', ');
  } else if (moreInfo.music) {
    artist = cleanText(moreInfo.music);
  } else if (raw.singers) {
    artist = cleanText(raw.singers);
  } else if (raw.subtitle) {
    // raw.subtitle often format: "Artist1, Artist2 - Movie"
    const parts = raw.subtitle.split('-');
    artist = cleanText(parts[0]);
  } else {
    artist = 'Unknown Artist';
  }

  const album = cleanText(moreInfo.album || raw.album || '');
  const duration = Number(moreInfo.duration || raw.duration || 0);
  const artworkUrl = upgradeArtwork(raw.image);
  const language = (raw.language || 'hindi').toLowerCase();
  const year = raw.year || moreInfo.release_date?.slice(0, 4) || null;

  return {
    id: `saavn-${id}`,
    rawId: id,
    title,
    artist,
    album,
    duration,
    artworkUrl,
    streamUrl,
    previewUrl: streamUrl,
    genre: language ? `${language.charAt(0).toUpperCase() + language.slice(1)} Music` : 'Popular',
    language,
    year,
    source: 'saavn',
    license: 'Streaming License',
  };
}

function normalizeTrackTitle(title) {
  if (!title) return '';
  return String(title)
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/\s*[\(\[][^()\[\]]*(from|feat|ft\.|remix|version|audio|video|lyric|remaster|soundtrack|ost|original|bonus|edit|mix)[^()\[\]]*[\)\]]/gi, '')
    .replace(/[-–—_]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeArtist(artist) {
  if (!artist) return '';
  return String(artist)
    .toLowerCase()
    .split(/,|&|feat|\/|;|with/i)[0]
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')[0] || '';
}

// Generate normalized tokens for track deduplication across various releases and IDs
function getTrackDedupeTokens(track) {
  if (!track || !track.title) return [];
  const raw = String(track.title).toLowerCase();
  const tokens = new Set();

  const s = normalizeTrackTitle(track.title);
  if (s) tokens.add(s);

  const parts = raw.split(/\s*[-–—:|]\s*/).map(normalizeTrackTitle).filter(Boolean);
  for (const part of parts) {
    if (part && part.length >= 3) {
      tokens.add(part);
      const partWords = part.split(' ').filter(Boolean);
      if (partWords.length > 0 && partWords[0].length >= 6) {
        tokens.add(`single_${partWords[0]}`);
      }
      if (partWords.length >= 2) {
        tokens.add(`pair_${partWords[0]}_${partWords[1]}`);
      }
    }
  }

  const words = (s || '').split(' ').filter(Boolean);
  if (words.length > 0 && words[0].length >= 6) {
    tokens.add(`single_${words[0]}`);
  }
  if (words.length >= 2) {
    tokens.add(`pair_${words[0]}_${words[1]}`);
  }

  const art = normalizeArtist(track.artist);
  if (art) {
    if (s) tokens.add(`art_${s}_${art}`);
    for (const part of parts) {
      if (part && part.length >= 3) tokens.add(`art_${part}_${art}`);
    }
    if (words.length >= 1 && words[0].length >= 4) {
      tokens.add(`leadart_${words[0]}_${art}`);
    }
  }

  return Array.from(tokens);
}

const SaavnProvider = {
  getTrackDedupeTokens,
  /**
   * Search single page from JioSaavn
   */
  async searchSinglePage(query, limit = 40, page = 1, language = null) {
    try {
      let searchQuery = query;
      if (language && language !== 'all') {
        if (!query.toLowerCase().includes(language.toLowerCase())) {
          searchQuery = `${query} ${language}`;
        }
      }

      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'search.getResults',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          n: Math.min(50, limit),
          p: page,
          q: searchQuery,
        },
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        timeout: 9000,
      });

      const items = response.data?.results || [];
      let formatted = items.map(formatTrack).filter((t) => t && t.streamUrl);

      if (language && language !== 'all') {
        const langLower = language.toLowerCase();
        formatted = formatted.filter((track) => track.language === langLower);
      }

      return formatted;
    } catch (err) {
      console.warn('Saavn searchSinglePage error:', err.message);
      return [];
    }
  },

  /**
   * Search songs with auto-pagination for large limits
   */
  async searchTracks(query, limit = 20, page = 1, language = null) {
    if (limit <= 40) {
      return this.searchSinglePage(query, limit, page, language);
    }

    // Auto-paginate in parallel to fulfill requests up to hundreds or 1000 songs
    const pagesToFetch = Math.min(25, Math.ceil(limit / 40));
    const startPage = (page - 1) * pagesToFetch + 1;
    const promises = [];
    for (let i = 0; i < pagesToFetch; i++) {
      promises.push(this.searchSinglePage(query, 40, startPage + i, language));
    }

    const pages = await Promise.all(promises);
    const seenIds = new Set();
    const seenKeys = new Set();
    const result = [];
    for (const list of pages) {
      for (const t of list) {
        if (!t || !t.id || seenIds.has(t.id)) continue;
        const tokens = getTrackDedupeTokens(t);
        const isDup = tokens.some((tok) => seenKeys.has(tok));
        if (isDup) continue;

        tokens.forEach((tok) => seenKeys.add(tok));
        seenIds.add(t.id);
        result.push(t);
      }
    }
    return result.slice(0, limit);
  },

  /**
   * Search artists / singers
   */
  async searchArtists(query, limit = 10) {
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'search.getArtistResults',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          n: limit,
          p: 1,
          q: query,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });

      const results = response.data?.results || [];
      return results.map((a) => ({
        id: `saavn-artist-${a.artistid || a.id}`,
        rawId: a.artistid || a.id,
        name: cleanText(a.name),
        role: a.role || 'Artist',
        artworkUrl: upgradeArtwork(a.image),
        source: 'saavn',
      }));
    } catch (err) {
      console.warn('Saavn searchArtists error:', err.message);
      return [];
    }
  },

  /**
   * Search albums
   */
  async searchAlbums(query, limit = 10) {
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'search.getAlbumResults',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          n: limit,
          p: 1,
          q: query,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });

      const results = response.data?.results || [];
      return results.map((a) => ({
        id: `saavn-album-${a.id}`,
        rawId: a.id,
        name: cleanText(a.title),
        artist: cleanText(a.artist || a.music || 'Various Artists'),
        year: a.year || null,
        artworkUrl: upgradeArtwork(a.image),
        language: (a.language || '').toLowerCase(),
        source: 'saavn',
      }));
    } catch (err) {
      console.warn('Saavn searchAlbums error:', err.message);
      return [];
    }
  },

  /**
   * Get track details by ID
   */
  async getTrack(id) {
    const rawId = id.replace('saavn-', '');
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'song.getDetails',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          pids: rawId,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });

      const songData = response.data?.songs?.[0] || response.data?.[rawId];
      if (songData) {
        return formatTrack(songData);
      }
      return null;
    } catch (err) {
      console.warn('Saavn getTrack error:', err.message);
      return null;
    }
  },

  /**
   * Get album details and tracklist
   */
  async getAlbum(id) {
    const rawId = id.replace('saavn-album-', '').replace('saavn-', '');
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'content.getAlbumDetails',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          albumid: rawId,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });

      const data = response.data;
      if (!data) return null;

      const tracks = (data.list || []).map(formatTrack).filter((t) => t && t.streamUrl);

      return {
        id: `saavn-album-${rawId}`,
        name: cleanText(data.title),
        artist: cleanText(data.primary_artists || data.artist || 'Various Artists'),
        year: data.year,
        artworkUrl: upgradeArtwork(data.image),
        source: 'saavn',
        tracks,
      };
    } catch (err) {
      console.warn('Saavn getAlbum error:', err.message);
      return null;
    }
  },

  /**
   * Get artist details and top songs
   */
  async getArtist(id) {
    const rawId = id.replace('saavn-artist-', '').replace('saavn-', '');
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'artist.getArtistPageDetails',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          artistId: rawId,
          n_song: 30,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });

      const data = response.data;
      if (!data) return null;

      const tracks = (data.topSongs || []).map(formatTrack).filter((t) => t && t.streamUrl);

      return {
        id: `saavn-artist-${rawId}`,
        name: cleanText(data.name),
        bio: cleanText(data.bio || ''),
        artworkUrl: upgradeArtwork(data.image),
        source: 'saavn',
        tracks,
      };
    } catch (err) {
      console.warn('Saavn getArtist error:', err.message);
      return null;
    }
  },

  /**
   * Get top tracks by artist
   */
  async getTracksByArtist(artistId, limit = 30) {
    const artist = await this.getArtist(artistId);
    return artist?.tracks ? artist.tracks.slice(0, limit) : [];
  },

  /**
   * Trending songs with optional language filter (live JioSaavn Trending Today chart + language top charts)
   */
  async getTrending(limit = 20, language = 'all') {
    const lang = (language || 'all').toLowerCase();
    const year = new Date().getFullYear();

    if (lang === 'all') {
      try {
        const trendingChart = await this.getPlaylistDetails('110858205', limit);
        if (trendingChart?.tracks?.length) {
          return trendingChart.tracks.slice(0, limit);
        }
      } catch {}
    } else {
      try {
        const playlists = await this.searchPlaylists(`${lang} top 50 trending`, 3);
        const picked = playlists.find((p) => p?.id);
        if (picked) {
          const details = await this.getPlaylistDetails(picked.id, limit * 2);
          const filtered = (details?.tracks || []).filter((t) => !t.language || t.language === lang);
          if (filtered.length >= Math.min(8, limit)) {
            return filtered.slice(0, limit);
          }
        }
      } catch {}
    }

    let query = `Trending Songs ${year}`;
    if (lang === 'tamil') query = `Top Tamil Songs ${year}`;
    else if (lang === 'hindi') query = `Top Hindi Songs ${year}`;
    else if (lang === 'english') query = `Top Global English Hits ${year}`;
    else if (lang === 'telugu') query = `Top Telugu Songs ${year}`;
    else if (lang === 'malayalam') query = `Top Malayalam Songs ${year}`;
    else if (lang === 'punjabi') query = `Top Punjabi Songs ${year}`;
    else if (lang === 'kannada') query = `Top Kannada Songs ${year}`;

    return this.searchTracks(query, limit, 1, lang);
  },

  /**
   * New releases with optional language filter (uses current calendar year)
   */
  // JioSaavn's own new-release feed: a mix of single songs and albums, newest first
  async getReleaseFeed(limit, language) {
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'content.getAlbums',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          n: Math.min(30, limit),
          p: 1,
        },
        headers: { 'User-Agent': 'Mozilla/5.0', Cookie: `L=${language}` },
        timeout: 9000,
      });
      const items = (response.data?.data || (Array.isArray(response.data) ? response.data : []))
        .filter((item) => item?.id && item.language === language);

      const songIds = items.filter((item) => item.type === 'song').map((item) => item.id);
      const songs = new Map();
      if (songIds.length) {
        const details = await axios.get(SAAVN_API_BASE, {
          params: {
            __call: 'song.getDetails',
            _format: 'json',
            _marker: '0',
            api_version: '4',
            ctx: 'web6dot0',
            pids: songIds.join(','),
          },
          headers: { 'User-Agent': 'Mozilla/5.0' },
          timeout: 9000,
        });
        (details.data?.songs || []).forEach((raw) => songs.set(String(raw.id), formatTrack(raw)));
      }

      const lists = await Promise.all(items.map(async (item) => {
        if (item.type === 'song') return [songs.get(String(item.id))];
        if (item.type !== 'album') return [];
        const album = await this.getAlbum(String(item.id));
        return (album?.tracks || []).slice(0, 2);
      }));

      const seen = new Set();
      return lists
        .flat()
        .filter((t) => t?.streamUrl && t.language === language && !seen.has(t.id) && seen.add(t.id))
        .slice(0, limit);
    } catch (err) {
      console.warn('Saavn getReleaseFeed error:', err.message);
      return [];
    }
  },

  async getNewReleases(limit = 20, language = 'all') {
    if (language !== 'all') {
      const fresh = await this.getReleaseFeed(limit, language);
      if (fresh.length >= Math.min(8, limit)) return fresh;
    }

    // Fallback: search by year when the feed is unavailable
    const names = {
      tamil: 'Latest Tamil Songs', hindi: 'Latest Hindi Songs', english: 'Latest English Pop',
      telugu: 'Latest Telugu Songs', malayalam: 'Latest Malayalam Songs',
      punjabi: 'Latest Punjabi Songs', kannada: 'Latest Kannada Songs',
    };
    const base = names[language] || 'Latest Releases';
    const year = new Date().getFullYear();

    // Include last year as well, so the list is not almost empty in early January.
    const lists = await Promise.all(
      [year, year - 1].map((y) => this.searchTracks(`${base} ${y}`, limit, 1, language))
    );
    const seen = new Set();
    return lists
      .flat()
      .filter((t) => t?.id && Number(t.year) >= year - 1 && !seen.has(t.id) && seen.add(t.id))
      .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0))
      .slice(0, limit);
  },

  async getChartsList() {
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'content.getCharts',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });
      return Array.isArray(response.data) ? response.data : [];
    } catch (err) {
      console.warn('Saavn getChartsList error:', err.message);
      return [];
    }
  },

  async searchPlaylists(query, limit = 10) {
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'search.getPlaylistResults',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          n: Math.min(20, limit),
          p: 1,
          q: query,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });
      const results = response.data?.results || [];
      return results.map((pl) => ({
        id: String(pl.id),
        title: cleanText(pl.title || pl.listname),
        subtitle: cleanText(pl.subtitle || ''),
        songCount: Number(pl.more_info?.song_count || pl.count || 0),
        artworkUrl: upgradeArtwork(pl.image),
        language: (pl.language || pl.more_info?.language || '').toLowerCase(),
        source: 'saavn',
      }));
    } catch (err) {
      console.warn('Saavn searchPlaylists error:', err.message);
      return [];
    }
  },

  async getPlaylistDetails(listId, limit = 50) {
    const cleanId = String(listId || '').replace('saavn-pl-', '').trim();
    if (!cleanId) return null;
    try {
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'playlist.getDetails',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          listid: cleanId,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });
      const data = response.data;
      if (!data) return null;
      const tracks = (data.list || []).map(formatTrack).filter((t) => t && t.streamUrl).slice(0, limit);
      return {
        id: `saavn-pl-${cleanId}`,
        title: cleanText(data.title || data.listname || 'Saavn Playlist'),
        description: cleanText(data.header_desc || data.subtitle || 'Imported playlist'),
        artworkUrl: upgradeArtwork(data.image),
        language: (data.language || '').toLowerCase(),
        source: 'saavn',
        tracks,
      };
    } catch (err) {
      console.warn('Saavn getPlaylistDetails error:', err.message);
      return null;
    }
  },

  async resolveSaavnUrl(url, limit = 50) {
    if (!url || !/jiosaavn\.com|saavn\.com/i.test(url)) return null;
    try {
      const tokenMatch = url.match(/\/(?:playlist|featured|album|song)\/[^/]+\/([a-zA-Z0-9_-]+)/);
      if (!tokenMatch) return null;
      const token = tokenMatch[1];
      const type = url.includes('/album/') ? 'album' : url.includes('/song/') ? 'song' : 'playlist';
      const response = await axios.get(SAAVN_API_BASE, {
        params: {
          __call: 'webapi.get',
          _format: 'json',
          _marker: '0',
          api_version: '4',
          ctx: 'web6dot0',
          token,
          type,
        },
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 9000,
      });
      const data = response.data;
      if (!data) return null;
      const rawTracks = Array.isArray(data.list) ? data.list : Array.isArray(data.songs) ? data.songs : [];
      const tracks = rawTracks.map(formatTrack).filter((t) => t && t.streamUrl).slice(0, limit);
      if (!tracks.length) return null;
      return {
        title: cleanText(data.title || data.listname || 'JioSaavn Playlist'),
        description: cleanText(data.header_desc || data.subtitle || 'Imported from JioSaavn'),
        coverImage: upgradeArtwork(data.image),
        source: 'saavn',
        tracks,
      };
    } catch (err) {
      console.warn('Saavn resolveSaavnUrl error:', err.message);
      return null;
    }
  },

  /**
   * Curated language charts (Top Tamil, Top English, Top Hindi, Top Telugu, Top Malayalam, Top Punjabi, Top Kannada)
   */
  async getCharts(language = 'all') {
    const queries = {
      tamil: ['Tamil Top 50', 'Anirudh Hits', 'AR Rahman Tamil Hits', 'Latest Kollywood Hits'],
      english: ['Global Top 50', 'Today Top Hits English', 'Billboard Hot 100', 'Taylor Swift Hits'],
      hindi: ['Hindi Top 50', 'Arijit Singh Hits', 'Bollywood Romance Hits', 'Latest Hindi Hits'],
      telugu: ['Telugu Top 50', 'Tollywood Hits', 'Devi Sri Prasad Hits', 'Thaman S Hits', 'Latest Telugu Hits'],
      malayalam: ['Malayalam Top 50', 'Sushin Shyam Hits', 'Aavesham Premalu Songs', 'Top Mollywood Hits'],
      punjabi: ['Punjabi Top 50', 'Diljit Dosanjh Hits', 'Karan Aujla Hits', 'AP Dhillon Superhits'],
      kannada: ['Kannada Top 50', 'KGF Kantara Songs', 'Ravi Basrur Hits', 'Sandalwood Hits'],
    };

    const targetLangs = language === 'all'
      ? ['tamil', 'english', 'hindi', 'telugu', 'malayalam', 'punjabi', 'kannada']
      : [language];
    const results = {};

    for (const lang of targetLangs) {
      const qList = queries[lang] || [`Top ${lang} Songs`];
      const tracks = await this.searchTracks(qList[0], 20, 1, lang);
      results[lang] = tracks;
    }

    return results;
  },

  /**
   * Retrieve categorized music across all languages (Tamil, English, Hindi, Telugu)
   * Supporting both New Hits and Golden Old Classics
   */
  async getAllLanguagesMusic(era = 'all') {
    const year = new Date().getFullYear();
    const configs = {
      tamil: {
        name: 'Tamil',
        label: '🦁 Tamil (தமிழ்)',
        newQueries: [
          `Latest Tamil Songs ${year} Anirudh`,
          'Amaran Tamil Songs Sai Abhyankaar GV Prakash',
          'Vettaiyan Manasilaayo Rajinikanth Anirudh',
          'GOAT Greatest Of All Time Thalapathy Vijay Yuvan',
          'Devara Tamil Chuttamalle Anirudh',
          'Pushpa 2 The Rule Tamil Devi Sri Prasad',
          'Aasa Kooda Sai Abhyankaar',
          'Katchi Sera Sai Abhyankaar',
          'Raayan Dhanush AR Rahman',
          'AR Rahman Tamil Superhits',
          'Top Kollywood Hits Vijay Ajith',
          'Tamil Dance Kuthu Hits',
          'Santhosh Narayanan Tamil Hits',
          'Tamil Love Melodies Yuvan Harris',
        ],
        oldQueries: [
          'Classic Tamil Old 80s 90s Ilaiyaraaja SPB',
          'Tamil Evergreen Love Melodies Janaki',
          'SP Balasubrahmanyam Tamil Classics',
          'Tamil 70s 80s Golden Hits TMS Susheela',
          'Tamil 2000s Hits Vidyasagar Deva',
          'K J Yesudas Tamil Hit Songs',
        ],
      },
      english: {
        name: 'English',
        label: '🌍 English (Global)',
        newQueries: [
          'Espresso Sabrina Carpenter',
          'Birds of a Feather Billie Eilish',
          'Die With A Smile Lady Gaga Bruno Mars',
          'Apt ROSE Bruno Mars',
          'Beautiful Things Benson Boone',
          'Good Luck Babe Chappell Roan',
          'Lose Control Teddy Swims',
          'Too Sweet Hozier',
          'Billboard Hot 100 Hits',
          'Today Top Hits Global Pop',
          'Taylor Swift The Weeknd Hits',
          'Global Dance Pop EDM Hits Dua Lipa',
          'Ed Sheeran Bruno Mars Acoustic Melodies',
          `Viral English Pop Hits ${year}`,
        ],
        oldQueries: [
          'Classic English 70s 80s 90s Rock Pop Queen',
          'Retro English Pop Hits Michael Jackson',
          'Classic Rock 80s 90s Hits',
          'Acoustic Classics 90s English',
          'Golden English Pop Evergreen Beatles',
          'Retro 80s Synthpop Hits',
        ],
      },
      hindi: {
        name: 'Hindi',
        label: '🇮🇳 Hindi (हिंदी)',
        newQueries: [
          'Stree 2 Aaj Ki Raat Aayi Nai Sachin Jigar',
          'Tauba Tauba Bad Newz Karan Aujla',
          'Bhool Bhulaiyaa 3 Pitbull Diljit Dosanjh',
          'Animal Arjan Vailly Satranga Ranbir Kapoor',
          'Fighter Hrithik Roshan Vishal Shekhar',
          'Dunki O Maahi Pritam Arijit',
          `Latest Bollywood Hits ${year}`,
          'Arijit Singh Romantic Hits',
          'Top Hindi Romantic Hits Pritam',
          'Bollywood Party Dance Hits',
          'Atif Aslam Shreya Ghoshal Hits',
          'Bollywood 2020s Melodies',
        ],
        oldQueries: [
          'Old Hindi Songs Kishore Kumar Lata 70s 80s',
          '90s Evergreen Bollywood Songs Alka Udit Kumar Sanu',
          'RD Burman Evergreen Hits',
          'Mohammad Rafi Classic Hits',
          'Sonu Nigam KK 2000s Hits',
          'Mukesh Asha Bhosle Retro Hindi',
        ],
      },
      telugu: {
        name: 'Telugu',
        label: '⚡ Telugu (తెలుగు)',
        newQueries: [
          'Pushpa 2 The Rule Telugu DSP Allu Arjun',
          'Devara Chuttamalle Fear Song Anirudh Jr NTR',
          'Saripodhaa Sanivaaram Nani Jakes Bejoy',
          'Kalki 2898 AD Santhosh Narayanan Prabhas',
          'Guntur Kaaram Kurchi Madathapetti Thaman',
          'HanuMan GowraHari',
          'Tillu Square Radhika Ram Miriyala',
          `Telugu Latest Songs Tollywood ${year}`,
          'Devi Sri Prasad DSP Telugu Hits',
          'Thaman S Telugu Superhits',
          'Sid Sriram Telugu Melodies',
          'Allu Arjun Mahesh Babu Telugu Hits',
          'Telugu Romantic Love Songs',
        ],
        oldQueries: [
          'SPB Telugu Golden Classics',
          'Classic Telugu Songs Ilaiyaraaja Old',
          '90s Tollywood Evergreen Songs',
          'Ghantasala Susheela Telugu Classics',
          'Telugu 80s Golden Hits',
          'Keeravani Telugu Classic Melodies',
        ],
      },
      malayalam: {
        name: 'Malayalam',
        label: '🌴 Malayalam (മലയാളം)',
        newQueries: [
          'Latest Malayalam Songs Aavesham Premalu',
          'Sushin Shyam Malayalam Hits',
          'Manjummel Boys Malayalam Hits',
          'Hesham Abdul Wahab Hits',
          `Top Mollywood Superhits ${year}`,
          'Malayalam Melody Hits Jakes Bejoy',
        ],
        oldQueries: [
          'Classic Malayalam Old 80s 90s Yesudas',
          'Johnson Master Malayalam Classics',
          'Evergreen Malayalam Hits Chithra',
          'Devarajan Master Malayalam Hits',
          'Old Malayalam Melodies MG Sreekumar',
        ],
      },
      punjabi: {
        name: 'Punjabi',
        label: '🔥 Punjabi (ਪੰਜਾਬੀ)',
        newQueries: [
          `Latest Punjabi Hits ${year} Karan Aujla`,
          'Diljit Dosanjh Punjabi Superhits',
          'AP Dhillon Shubh Punjabi Hits',
          'Sidhu Moose Wala Hits',
          'Punjabi Party Hits B Praak',
          `Trending Punjabi Songs ${year}`,
        ],
        oldQueries: [
          'Classic Punjabi Folk Hits Gurdas Maan',
          'Kuldeep Manak Evergreen Punjabi',
          'Old Punjabi Classics Surinder Kaur',
          '90s Punjabi Pop Daler Mehndi',
          'Bally Sagoo Punjabi Classics',
        ],
      },
      kannada: {
        name: 'Kannada',
        label: '👑 Kannada (ಕನ್ನಡ)',
        newQueries: [
          `Latest Kannada Songs Sandalwood ${year}`,
          'KGF Kantara Kannada Hits',
          'Ravi Basrur Kannada Superhits',
          'Sanjith Hegde Kannada Melodies',
          'Arjun Janya Kannada Hits',
          'Charan Raj Sandalwood Hits',
        ],
        oldQueries: [
          'Dr Rajkumar Golden Kannada Hits',
          'SPB Kannada Classics Ilaiyaraaja',
          'PB Sreenivas Classic Kannada',
          'Evergreen Kannada 80s 90s Hamsalekha',
          'C Ashwath Kannada Classics',
        ],
      },
    };

    const dedupList = (list) => {
      const seenIds = new Set();
      const seenKeys = new Set();
      return (list || []).filter((t) => {
        if (!t || !t.id || seenIds.has(t.id)) return false;
        const tokens = getTrackDedupeTokens(t);
        const isDup = tokens.some((tok) => seenKeys.has(tok));
        if (isDup) return false;

        tokens.forEach((tok) => seenKeys.add(tok));
        seenIds.add(t.id);
        return true;
      });
    };

    const result = {};

    await Promise.all(
      Object.keys(configs).map(async (langKey) => {
        const item = configs[langKey];
        try {
          if (era === 'new') {
            const promises = item.newQueries.map((q) => this.searchSinglePage(q, 40, 1, langKey));
            const responses = await Promise.allSettled(promises);
            const collected = responses
              .filter((r) => r.status === 'fulfilled')
              .flatMap((r) => r.value || []);
            result[langKey] = {
              title: item.label,
              language: langKey,
              tracks: dedupList(collected),
            };
          } else if (era === 'old') {
            const promises = item.oldQueries.map((q) => this.searchSinglePage(q, 40, 1, langKey));
            const responses = await Promise.allSettled(promises);
            const collected = responses
              .filter((r) => r.status === 'fulfilled')
              .flatMap((r) => r.value || []);
            result[langKey] = {
              title: item.label,
              language: langKey,
              tracks: dedupList(collected),
            };
          } else {
            // 'all' era - load rich 350-500+ songs catalog across new & old
            const newPromises = item.newQueries.map((q) => this.searchSinglePage(q, 40, 1, langKey));
            const oldPromises = item.oldQueries.map((q) => this.searchSinglePage(q, 40, 1, langKey));

            const [newRes, oldRes] = await Promise.all([
              Promise.allSettled(newPromises),
              Promise.allSettled(oldPromises),
            ]);

            const newTracks = dedupList(
              newRes.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value || [])
            );
            const oldTracks = dedupList(
              oldRes.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value || [])
            );
            const combined = dedupList([...newTracks, ...oldTracks]);

            result[langKey] = {
              title: item.label,
              language: langKey,
              newTracks,
              oldTracks,
              tracks: combined,
            };
          }
        } catch (err) {
          console.warn(`Error fetching ${langKey} music:`, err.message);
          result[langKey] = {
            title: item.label,
            language: langKey,
            newTracks: [],
            oldTracks: [],
            tracks: [],
          };
        }
      })
    );

    return result;
  },
};

SaavnProvider.CURATED_ARTISTS_CATALOG = [
  { id: 'sid-sriram', name: 'Sid Sriram', role: 'Tamil & Telugu Soul King', language: 'all', query: 'Sid Sriram Tamil Telugu Hits', color: '#8B5CF6', featured: true },
  { id: 'anirudh', name: 'Anirudh Ravichander', role: 'Tamil & Telugu Rockstar', language: 'tamil', query: 'Anirudh Ravichander Hits', color: '#F97316', featured: true },
  { id: 'ar-rahman', name: 'A.R. Rahman', role: 'Maestro • Tamil & Telugu', language: 'tamil', query: 'AR Rahman Tamil Telugu Superhits', color: '#EAB308', featured: true },
  { id: 'ilaiyaraaja', name: 'Ilaiyaraaja', role: 'Golden Classics • Tamil & Telugu', language: 'tamil', query: 'Ilaiyaraaja Tamil Telugu Classics', color: '#F59E0B' },
  { id: 'dsp', name: 'Devi Sri Prasad (DSP)', role: 'Telugu & Tamil Mass Hits', language: 'telugu', query: 'Devi Sri Prasad Telugu Tamil Hits', color: '#10B981', featured: true },
  { id: 'thaman', name: 'Thaman S', role: 'Tollywood Blockbusters', language: 'telugu', query: 'Thaman S Telugu Hits', color: '#06B6D4' },
  { id: 'yuvan', name: 'Yuvan Shankar Raja', role: 'Tamil & Telugu Youth Anthems', language: 'tamil', query: 'Yuvan Shankar Raja Hits', color: '#EC4899' },
  { id: 'harris-jayaraj', name: 'Harris Jayaraj', role: 'Tamil & Telugu Melodies', language: 'tamil', query: 'Harris Jayaraj Tamil Telugu Hits', color: '#14B8A6' },
  { id: 'gv-prakash', name: 'G.V. Prakash Kumar', role: 'Tamil & Telugu Chartbusters', language: 'tamil', query: 'GV Prakash Kumar Hits', color: '#6366F1' },
  { id: 'spb', name: 'S.P. Balasubrahmanyam', role: 'Evergreen Legend • Tamil & Telugu', language: 'all', query: 'SP Balasubrahmanyam Tamil Telugu', color: '#D97706' },
  { id: 'santhosh-narayanan', name: 'Santhosh Narayanan', role: 'Kollywood & Tollywood Indie', language: 'tamil', query: 'Santhosh Narayanan Hits', color: '#EF4444' },
  { id: 'keeravani', name: 'M.M. Keeravani', role: 'Telugu & Pan-India Classics', language: 'telugu', query: 'MM Keeravani Telugu Hits', color: '#22C55E' },
  { id: 'sai-abhyankkar', name: 'Sai Abhyankkar', role: 'Viral Kollywood Hits', language: 'tamil', query: 'Sai Abhyankkar Songs', color: '#A855F7' },
  { id: 'karthik', name: 'Karthik', role: 'Tamil & Telugu Romantic Voice', language: 'all', query: 'Karthik Tamil Telugu Love Songs', color: '#38BDF8' },
  { id: 'arijit', name: 'Arijit Singh', role: 'Hindi Soul & Romance', language: 'hindi', query: 'Arijit Singh Superhits', color: '#F43F5E' },
];

module.exports = SaavnProvider;
