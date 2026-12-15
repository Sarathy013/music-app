const axios = require('axios');
const ytSearch = require('yt-search');
const SaavnProvider = require('./saavnProvider');

function parseYouTubeId(input) {
  if (!input) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
  const match = input.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/);
  return match ? match[1] : null;
}

function parseYouTubePlaylistId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/[?&]list=([a-zA-Z0-9_-]{10,})/);
  if (urlMatch) return urlMatch[1];
  if (/^(PL|OLAK|RDCLAK|UU|LL|FL)[a-zA-Z0-9_-]{8,}$/.test(trimmed)) return trimmed;
  return null;
}

function parseDurationText(durationText) {
  if (!durationText || typeof durationText !== 'string') return 0;
  const parts = durationText.trim().split(':').map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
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

function extractVideosFromInitialData(data) {
  const rawVideos = [];
  const seenIds = new Set();

  function walk(node) {
    if (!node || typeof node !== 'object') return;

    if (node.lockupViewModel) {
      const l = node.lockupViewModel;
      const videoId = l.contentId;
      if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) && !seenIds.has(videoId)) {
        seenIds.add(videoId);
        const rawTitle = l.metadata?.lockupMetadataViewModel?.title?.content || '';
        const author = l.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts
          ?.map((p) => p?.text?.content)
          .filter(Boolean)
          .join(', ') || 'YouTube Artist';
        const badgeText = l.contentImage?.thumbnailViewModel?.overlays
          ?.find((o) => o.thumbnailBottomOverlayViewModel)
          ?.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text;
        const thumbSources = l.contentImage?.thumbnailViewModel?.image?.sources || [];
        const thumb = thumbSources[thumbSources.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        if (rawTitle) {
          rawVideos.push({
            videoId,
            title: rawTitle,
            author,
            duration: parseDurationText(badgeText),
            thumb,
          });
        }
      }
      return;
    }

    if (node.playlistVideoRenderer) {
      const p = node.playlistVideoRenderer;
      const videoId = p.videoId;
      if (videoId && !seenIds.has(videoId)) {
        seenIds.add(videoId);
        const rawTitle = p.title?.runs?.map((r) => r.text).join('') || p.title?.simpleText || '';
        const author = p.shortBylineText?.runs?.[0]?.text || 'YouTube Artist';
        const thumbSources = p.thumbnail?.thumbnails || [];
        const thumb = thumbSources[thumbSources.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        if (rawTitle) {
          rawVideos.push({
            videoId,
            title: rawTitle,
            author,
            duration: Number(p.lengthSeconds || 0),
            thumb,
          });
        }
      }
      return;
    }

    if (node.playlistPanelVideoRenderer) {
      const p = node.playlistPanelVideoRenderer;
      const videoId = p.videoId;
      if (videoId && !seenIds.has(videoId)) {
        seenIds.add(videoId);
        const rawTitle = p.title?.runs?.map((r) => r.text).join('') || p.title?.simpleText || '';
        const author = p.shortBylineText?.runs?.[0]?.text || p.longBylineText?.runs?.[0]?.text || 'YouTube Artist';
        const durText = p.lengthText?.simpleText || p.lengthText?.runs?.[0]?.text || '';
        const thumbSources = p.thumbnail?.thumbnails || [];
        const thumb = thumbSources[thumbSources.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        if (rawTitle) {
          rawVideos.push({
            videoId,
            title: rawTitle,
            author,
            duration: parseDurationText(durText),
            thumb,
          });
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else {
      for (const val of Object.values(node)) walk(val);
    }
  }

  walk(data);
  return rawVideos;
}

function cleanTitle(title) {
  if (!title) return '';
  return title
    .replace(/\s*\(Official Video\)/gi, '')
    .replace(/\s*\[Official Video\]/gi, '')
    .replace(/\s*\(Official Music Video\)/gi, '')
    .replace(/\s*\[Official Music Video\]/gi, '')
    .replace(/\s*\(Audio\)/gi, '')
    .replace(/\s*\[Audio\]/gi, '')
    .replace(/\s*\(Lyric Video\)/gi, '')
    .replace(/\s*\[Lyric Video\]/gi, '')
    .replace(/\s*\(Full Video\)/gi, '')
    .replace(/\s*\[Full Video\]/gi, '')
    .replace(/\s*\(Lyrical Video\)/gi, '')
    .replace(/\s*\|.*$/g, '')
    .replace(/ft\..*$/gi, '')
    .trim();
}

async function matchStreamForYouTube(title, artist) {
  const queries = [
    `${title} ${artist}`,
    title,
  ];

  for (const q of queries) {
    try {
      const matches = await SaavnProvider.searchTracks(q.trim(), 4);
      const found = matches.find((m) => m && m.streamUrl);
      if (found) {
        return {
          streamUrl: found.streamUrl,
          duration: found.duration,
          artworkUrl: found.artworkUrl,
        };
      }
    } catch {}
  }
  return null;
}

const YouTubeProvider = {
  async searchTracks(query, limit = 15) {
    try {
      const ytId = parseYouTubeId(query);
      if (ytId) {
        const directTrack = await this.getTrack(`yt-${ytId}`);
        if (directTrack) return [directTrack];
      }

      const res = await ytSearch(query);
      const videos = (res.videos || []).slice(0, limit);

      // Match tracks in parallel so YouTube songs have valid 320k streamUrls immediately
      const tracks = await Promise.all(
        videos.map(async (v) => {
          const cleaned = cleanTitle(v.title);
          const authorName = v.author?.name || 'YouTube Artist';
          const match = await matchStreamForYouTube(cleaned, authorName);

          return {
            id: `yt-${v.videoId}`,
            rawId: v.videoId,
            title: cleaned,
            artist: authorName,
            album: 'YouTube Music',
            duration: match?.duration || v.seconds || 0,
            artworkUrl: match?.artworkUrl || v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
            streamUrl: match?.streamUrl || null,
            source: 'youtube',
            youtubeUrl: v.url,
            views: v.views,
            uploadedAt: v.ago,
          };
        })
      );

      // Only return playable tracks with valid streamUrls
      const playable = tracks.filter((t) => t.streamUrl);
      return playable.length > 0 ? playable : tracks;
    } catch (err) {
      console.warn('YouTube searchTracks error:', err.message);
      return [];
    }
  },

  async getTrack(id) {
    const videoId = String(id || '').replace('yt-', '');
    if (!videoId) return null;

    // Fast path: official YouTube oEmbed never gets blocked on cloud IPs
    try {
      const oembedRes = await axios.get('https://www.youtube.com/oembed', {
        params: {
          url: `https://www.youtube.com/watch?v=${videoId}`,
          format: 'json',
        },
        timeout: 5000,
      });
      if (oembedRes.data?.title) {
        const title = cleanTitle(oembedRes.data.title);
        const artist = oembedRes.data.author_name || 'YouTube Artist';
        const artworkUrl = oembedRes.data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        const match = await matchStreamForYouTube(title, artist);
        return {
          id: `yt-${videoId}`,
          rawId: videoId,
          title,
          artist,
          album: 'YouTube Music',
          duration: match?.duration || 0,
          artworkUrl: match?.artworkUrl || artworkUrl,
          streamUrl: match?.streamUrl || null,
          source: 'youtube',
          youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
        };
      }
    } catch {
      // Fallback to yt-search below
    }

    try {
      const res = await ytSearch({ videoId });
      if (!res) return null;

      const title = cleanTitle(res.title);
      const artist = res.author?.name || 'YouTube Artist';
      const artworkUrl = res.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      const duration = res.seconds || 0;

      const match = await matchStreamForYouTube(title, artist);

      return {
        id: `yt-${videoId}`,
        rawId: videoId,
        title,
        artist,
        album: 'YouTube Music',
        duration: match?.duration || duration,
        artworkUrl: match?.artworkUrl || artworkUrl,
        streamUrl: match?.streamUrl || null,
        source: 'youtube',
        youtubeUrl: res.url,
      };
    } catch (err) {
      console.warn('YouTube getTrack error:', err.message);
      return null;
    }
  },

  async getPlaylistTracks(urlOrListId, limit = 35) {
    const listId = parseYouTubePlaylistId(urlOrListId);
    if (!listId) return null;

    try {
      const response = await axios.get(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 12000,
      });

      const match = String(response.data || '').match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
      if (!match) return null;

      const data = JSON.parse(match[1]);
      const playlistTitle = data?.metadata?.playlistMetadataRenderer?.title
        || data?.header?.playlistHeaderRenderer?.title?.simpleText
        || 'YouTube Playlist';
      const rawVideos = extractVideosFromInitialData(data).slice(0, Math.min(limit, 50));

      const resolved = await mapInBatches(rawVideos, 6, async (v) => {
        const cleaned = cleanTitle(v.title);
        const matchAudio = await matchStreamForYouTube(cleaned, v.author);
        return {
          id: `yt-${v.videoId}`,
          rawId: v.videoId,
          title: cleaned || v.title,
          artist: v.author || 'YouTube Artist',
          album: playlistTitle,
          duration: matchAudio?.duration || v.duration || 0,
          artworkUrl: matchAudio?.artworkUrl || v.thumb,
          streamUrl: matchAudio?.streamUrl || null,
          source: 'youtube',
          youtubeUrl: `https://www.youtube.com/watch?v=${v.videoId}`,
        };
      });

      const playable = resolved.filter((t) => t.streamUrl);
      return {
        title: playlistTitle,
        description: `Imported from YouTube (${playable.length} playable tracks)`,
        coverImage: playable[0]?.artworkUrl || resolved[0]?.artworkUrl || null,
        source: 'youtube',
        tracks: playable.length > 0 ? playable : resolved,
      };
    } catch (err) {
      console.warn('YouTube getPlaylistTracks error:', err.message);
      return null;
    }
  },

  async resolveStream(track) {
    if (track.streamUrl) return track.streamUrl;
    const match = await matchStreamForYouTube(track.title, track.artist);
    return match?.streamUrl || null;
  },

  parseYouTubeId,
  parseYouTubePlaylistId,
};

module.exports = YouTubeProvider;
