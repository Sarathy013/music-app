/**
 * Spotify Music Provider & Resolver
 * Enables searching and importing Spotify tracks and playlists into the app.
 * Resolves songs to high-fidelity audio streams for playback and playlist storage.
 */

const axios = require('axios');
const SaavnProvider = require('./saavnProvider');

function parseSpotifyId(input) {
  if (!input) return null;
  // Match spotify track URL
  const trackMatch = input.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([a-zA-Z0-9]+)/);
  if (trackMatch) return { type: 'track', id: trackMatch[1] };

  // Match spotify playlist URL
  const playlistMatch = input.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([a-zA-Z0-9]+)/);
  if (playlistMatch) return { type: 'playlist', id: playlistMatch[1] };

  // Match spotify album URL
  const albumMatch = input.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?album\/([a-zA-Z0-9]+)/);
  if (albumMatch) return { type: 'album', id: albumMatch[1] };

  // Match spotify URI
  if (input.startsWith('spotify:track:')) return { type: 'track', id: input.replace('spotify:track:', '') };
  if (input.startsWith('spotify:playlist:')) return { type: 'playlist', id: input.replace('spotify:playlist:', '') };
  if (input.startsWith('spotify:album:')) return { type: 'album', id: input.replace('spotify:album:', '') };

  return null;
}

async function mapInBatches(items, batchSize, mapper) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const chunk = await Promise.all(slice.map(mapper));
    results.push(...chunk);
  }
  return results;
}

const SpotifyProvider = {
  /**
   * Resolve a Spotify playlist URL via public embed JSON and match high-quality streams
   */
  async resolveSpotifyPlaylist(urlOrId, limit = 40, forcedKind = null) {
    try {
      const parsed = parseSpotifyId(urlOrId);
      const kind = forcedKind || (parsed?.type === 'album' ? 'album' : 'playlist');
      const entityId = (parsed?.type === 'playlist' || parsed?.type === 'album')
        ? parsed.id
        : (/^[a-zA-Z0-9]{15,}$/.test(String(urlOrId || '').trim()) ? String(urlOrId).trim() : null);
      if (!entityId) return null;

      const embedRes = await axios.get(`https://open.spotify.com/embed/${kind}/${entityId}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        timeout: 10000,
      });

      const match = String(embedRes.data || '').match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!match) return null;

      const nextData = JSON.parse(match[1]);
      const entity = nextData?.props?.pageProps?.state?.data?.entity;
      const trackList = Array.isArray(entity?.trackList) ? entity.trackList.slice(0, Math.min(limit, 50)) : [];
      if (!trackList.length) return null;

      const coverArt = entity?.coverArt?.sources?.slice(-1)?.[0]?.url || null;
      const playlistTitle = entity?.name || entity?.title || (kind === 'album' ? 'Spotify Album' : 'Spotify Playlist');

      const tracks = await mapInBatches(trackList, 6, async (item, idx) => {
        const songTitle = item.title || 'Unknown Track';
        const artistName = item.subtitle || 'Spotify Artist';
        const uriId = item.uri?.split(':')?.pop() || item.uid || `${entityId}_${idx}`;

        let matched = null;
        try {
          const hits = await SaavnProvider.searchTracks(`${songTitle} ${artistName.split(',')[0]}`, 2);
          matched = hits?.find((m) => m && m.streamUrl) || null;
        } catch {}

        return {
          id: matched?.id || `spotify-${uriId}`,
          rawId: uriId,
          title: matched?.title || songTitle,
          artist: matched?.artist || artistName,
          album: matched?.album || playlistTitle,
          duration: matched?.duration || Math.round((item.duration || 180000) / 1000),
          artworkUrl: matched?.artworkUrl || coverArt,
          streamUrl: matched?.streamUrl || item.audioPreview?.url || null,
          language: matched?.language || 'english',
          source: matched ? 'spotify' : 'spotify-preview',
          spotifyUrl: `https://open.spotify.com/${kind}/${entityId}`,
        };
      });

      const playable = tracks.filter((t) => t.streamUrl);
      return {
        title: playlistTitle,
        description: entity?.subtitle ? `Spotify • ${entity.subtitle}` : 'Imported from Spotify',
        coverImage: coverArt || playable[0]?.artworkUrl || null,
        source: 'spotify',
        tracks: playable.length > 0 ? playable : tracks,
      };
    } catch (err) {
      console.warn('Spotify resolveSpotifyPlaylist error:', err.message);
      return null;
    }
  },

  /**
   * Resolve a Spotify URL using oEmbed and match high-quality audio
   */
  async resolveSpotifyUrl(url) {
    try {
      const oembedRes = await axios.get('https://open.spotify.com/oembed', {
        params: { url },
        timeout: 6000,
      });

      const data = oembedRes.data;
      if (!data) return null;

      const title = data.title || 'Unknown Track';
      const artworkUrl = data.thumbnail_url || null;

      // Extract artist from title if possible (often format: "Title by Artist")
      let songTitle = title;
      let artist = 'Spotify Artist';
      if (title.includes(' by ')) {
        const parts = title.split(' by ');
        songTitle = parts[0].trim();
        artist = parts[1].trim();
      }

      // Match high quality audio stream
      let streamUrl = null;
      let matchedDuration = 0;
      try {
        const matches = await SaavnProvider.searchTracks(`${songTitle} ${artist}`, 2);
        if (matches?.length && matches[0].streamUrl) {
          streamUrl = matches[0].streamUrl;
          matchedDuration = matches[0].duration;
        }
      } catch {}

      const parsed = parseSpotifyId(url);
      const trackId = parsed?.id || Math.random().toString(36).substring(2, 9);

      return {
        id: `spotify-${trackId}`,
        rawId: trackId,
        title: songTitle,
        artist,
        album: 'Spotify Track',
        duration: matchedDuration || 180,
        artworkUrl,
        streamUrl,
        source: 'spotify',
        spotifyUrl: url,
      };
    } catch (err) {
      console.warn('Spotify oEmbed resolve error:', err.message);
      return null;
    }
  },

  /**
   * Search Spotify (queries Saavn and tags with Spotify source matching)
   */
  async searchTracks(query, limit = 15) {
    try {
      // Check if it's a Spotify link
      const parsed = parseSpotifyId(query);
      if (parsed) {
        const direct = await this.resolveSpotifyUrl(query);
        if (direct) return [direct];
      }

      // Search matching songs and tag them
      const results = await SaavnProvider.searchTracks(query, limit);
      return results.map((t) => ({
        ...t,
        id: t.id.replace('saavn-', 'spotify-'),
        source: 'spotify',
      }));
    } catch (err) {
      console.warn('Spotify search error:', err.message);
      return [];
    }
  },

  parseSpotifyId,
};

module.exports = SpotifyProvider;
