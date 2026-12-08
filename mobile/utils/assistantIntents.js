const WAKE_PHRASE = /^(?:hey\s+bro\b|hey\s+vibe(?:stream)?\b|vibestream\s+assistant\b)[,\s.!-]*/i;

const LANGUAGES = [
  'tamil',
  'telugu',
  'hindi',
  'english',
  'malayalam',
  'punjabi',
  'kannada',
];

const MOODS = [
  { id: 'sad', pattern: /\b(sad|heartbreak|heartbroken|emotional|melancholy)\b/ },
  { id: 'love', pattern: /\b(love|romantic|romance)\b/ },
  { id: 'happy', pattern: /\b(happy|upbeat|joyful|cheerful)\b/ },
  { id: 'party', pattern: /\b(party|dance|club|energetic)\b/ },
  { id: 'chill', pattern: /\b(chill|relax|relaxing|calm|lofi|focus)\b/ },
  { id: 'workout', pattern: /\b(workout|gym|exercise|training)\b/ },
  { id: 'rain', pattern: /\b(rain|rainy|monsoon)\b/ },
  { id: 'devotional', pattern: /\b(devotional|spiritual|bhakti)\b/ },
];

function makeMusicIntent(action, query) {
  const cleanedQuery = query
    .replace(/^(?:(?:me|some|any|a|an|the)\s+)+/i, '')
    .trim();
  const lowerQuery = cleanedQuery.toLowerCase();
  const mood = MOODS.find(({ pattern }) => pattern.test(lowerQuery))?.id || null;
  const language = LANGUAGES.find((item) => new RegExp(`\\b${item}\\b`, 'i').test(lowerQuery)) || 'all';
  const genericQuery = lowerQuery
    .replace(/\b(sad|heartbreak|heartbroken|emotional|melancholy|love|romantic|romance|happy|upbeat|joyful|cheerful|party|dance|club|energetic|chill|relax|relaxing|calm|lofi|focus|workout|gym|exercise|training|rain|rainy|monsoon|devotional|spiritual|bhakti)\b/g, ' ')
    .replace(new RegExp(`\\b(${LANGUAGES.join('|')})\\b`, 'g'), ' ')
    .replace(/\b(songs?|music|tracks?|playlist|mix|hits|melodies|something|anything|please|for me)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    type: 'music',
    action,
    query: cleanedQuery,
    mood,
    language,
    useMoodRecommendations: Boolean(mood && !genericQuery),
  };
}

export function extractAssistantWakeCommand(rawText) {
  const text = String(rawText || '').trim();
  const match = text.match(WAKE_PHRASE);
  return match ? text.slice(match[0].length).trim() : null;
}

export function parseAssistantIntent(rawText) {
  const command = String(rawText || '')
    .trim()
    .replace(WAKE_PHRASE, '')
    .replace(/^(?:please|can you|could you)\s+/i, '')
    .trim();
  const lower = command.toLowerCase();

  if (!command) return { type: 'empty' };
  if (/^(help|commands|what can you do|what do you do)\b/.test(lower)) {
    return { type: 'help' };
  }
  if (/^(?:stop|turn off|disable)\s+(?:the\s+)?(?:assistant|voice|listening)(?:\s+mode)?$/.test(lower)) {
    return { type: 'stop_listening' };
  }

  const sleepMatch = lower.match(/(?:sleep timer|stop (?:music|playing) after|turn off after)\s+(\d{1,3})\s*(?:minutes?|mins?)?/);
  if (sleepMatch) return { type: 'sleep_timer', minutes: Number(sleepMatch[1]) };
  if (/\b(?:sleep timer|stop music after|turn off after)\b/.test(lower)) {
    return { type: 'sleep_timer_help' };
  }

  if (/^(?:what(?:'s| is) (?:currently )?playing|(?:what(?:'s| is) )?(?:the )?current song|now playing)\??$/.test(lower)) {
    return { type: 'now_playing' };
  }

  const destinationMatch = lower.match(/^(?:open|go to|show|take me to|visit)\s+(?:my\s+)?(home|search|library|downloads|favorites|favourites|history|profile|settings|player|assistant|queue)\b/);
  if (destinationMatch) {
    const destination = destinationMatch[1];
    return {
      type: 'navigate',
      destination: ['downloads', 'favorites', 'favourites', 'history'].includes(destination) ? 'library' : destination,
      libraryTab: destination === 'favourites' ? 'favorites' : destination,
    };
  }

  if (/\b(unmute)\b/.test(lower)) return { type: 'volume', value: 0.7 };
  if (/\b(mute)\b/.test(lower)) return { type: 'volume', value: 0 };
  const volumeMatch = lower.match(/\b(?:volume|sound)(?:\s+(?:to|at))?\s+(\d{1,3})(?:\s*%|\s+percent)?\b/);
  if (volumeMatch) return { type: 'volume', value: Math.min(100, Number(volumeMatch[1])) / 100 };
  if (/\b(volume|sound)\s+(up|higher|louder)\b/.test(lower)) return { type: 'volume_step', step: 0.1 };
  if (/\b(volume|sound)\s+(down|lower|quieter)\b/.test(lower)) return { type: 'volume_step', step: -0.1 };

  if (/\bshuffle\b/.test(lower)) {
    const enabled = /\b(off|disable|stop)\b/.test(lower) ? false : /\b(on|enable|start)\b/.test(lower) ? true : null;
    return { type: 'shuffle', enabled };
  }
  if (/\brepeat\b/.test(lower)) return { type: 'repeat' };

  if (/^(?:show|open)\s+(?:my\s+)?(?:queue|up next)\b/.test(lower)) {
    return { type: 'navigate', destination: 'queue' };
  }

  if (/\b(download|save offline)\b/.test(lower)) return { type: 'download_current' };

  const createPlaylistMatch = command.match(/^(?:create|make)(?: me)?(?: a)? playlist(?:\s+(?:called|named))?\s*(.*)$/i);
  if (createPlaylistMatch) {
    return { type: 'create_playlist', name: createPlaylistMatch[1].trim() };
  }

  const addPlaylistMatch = command.match(/\badd\s+(?:the\s+)?(?:current|this|now playing)\s+(?:song|track)\s+to\s+(?:my\s+)?playlist\s+(.+)$/i);
  if (addPlaylistMatch) return { type: 'add_current_to_playlist', name: addPlaylistMatch[1].trim() };

  if (/\b(?:unlike|unfavorite|unfavourite|remove from favorites|remove from favourites)\b/.test(lower)) {
    return { type: 'favorite_current', remove: true };
  }
  if (/\b(?:favorite|favourite|like|save)\b/.test(lower) && /\b(?:current|this|now playing|song|track)\b/.test(lower)) {
    return { type: 'favorite_current', remove: false };
  }

  if (/\b(add|queue)\b/.test(lower) && /\b(queue|up next)\b/.test(lower)) {
    if (/\b(current|this|now playing)\b/.test(lower)) {
      return { type: 'queue_current' };
    }
    const queueMatch = command.match(/^(?:add|queue up)\s+(.+?)\s+(?:to|in)\s+(?:my\s+)?(?:queue|up next)$/i);
    if (queueMatch) return makeMusicIntent('queue', queueMatch[1]);
  }

  if (/\b(pause|stop|hold)\b/.test(lower)) return { type: 'pause' };
  if (/\b(next|skip forward)\b/.test(lower)) return { type: 'next' };
  if (/\b(previous|previous song|go back)\b/.test(lower)) return { type: 'previous' };
  if (/^(?:resume|continue)(?:\s+playing)?$/.test(lower) || /^(?:play|start)(?:\s+the)?\s+music$/.test(lower)) {
    return { type: 'resume' };
  }

  const musicPrefix = command.match(/^(play|put on|listen to|search for|find|look up|recommend(?: me)?|i want(?: to hear)?|give me|i feel like)\s*/i);
  if (musicPrefix) {
    const searchMode = /^(search for|find|look up|recommend)/i.test(musicPrefix[1]);
    const query = command.slice(musicPrefix[0].length);
    if (!query.trim() && !searchMode) return { type: 'resume' };
    return makeMusicIntent(searchMode ? 'search' : 'play', query);
  }

  return { type: 'unknown' };
}
