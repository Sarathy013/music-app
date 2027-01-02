// Pure command parser (no imports, so it can be unit tested with node).
// Turns one sentence (English, Tanglish or basic Tamil) into a list of actions.

const WAKE_PHRASE = /^(?:hey\s+bro\b|hey\s+vibe(?:stream)?\b|vibestream\s+assistant\b)[,\s.!-]*/i;

const LANGUAGES = ['tamil', 'telugu', 'hindi', 'english', 'malayalam', 'punjabi', 'kannada'];

const MOODS = [
  { id: 'sad', pattern: /\b(sad|heartbreak|heartbroken|emotional|melancholy|sogam)\b/ },
  { id: 'love', pattern: /\b(love|romantic|romance|kadhal)\b/ },
  { id: 'happy', pattern: /\b(happy|upbeat|joyful|cheerful)\b/ },
  { id: 'party', pattern: /\b(party|dance|club|energetic|kuthu)\b/ },
  { id: 'chill', pattern: /\b(chill|relax|relaxing|calm|lofi|focus)\b/ },
  { id: 'workout', pattern: /\b(workout|gym|exercise|training)\b/ },
  { id: 'rain', pattern: /\b(rain|rainy|monsoon|mazhai)\b/ },
  { id: 'devotional', pattern: /\b(devotional|spiritual|bhakti|bakthi)\b/ },
];

const MOOD_WORDS = /\b(sad|heartbreak|heartbroken|emotional|melancholy|sogam|love|romantic|romance|kadhal|happy|upbeat|joyful|cheerful|party|dance|club|energetic|kuthu|chill|relax|relaxing|calm|lofi|focus|workout|gym|exercise|training|rain|rainy|monsoon|mazhai|devotional|spiritual|bhakti|bakthi)\b/g;

export const DEFAULT_PLAYLIST_SIZE = 20;
export const MAX_BATCH = 100;

export function describeQuery(raw) {
  const query = String(raw || '')
    .replace(/^(?:(?:me|some|any|a|an|the|all)\s+)+/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  const lower = query.toLowerCase();
  const mood = MOODS.find(({ pattern }) => pattern.test(lower))?.id || null;
  const language = LANGUAGES.find((item) => new RegExp(`\\b${item}\\b`).test(lower)) || 'all';
  const specific = lower
    .replace(MOOD_WORDS, ' ')
    .replace(new RegExp(`\\b(${LANGUAGES.join('|')})\\b`, 'g'), ' ')
    .replace(/\b(songs?|music|tracks?|playlist|mix|hits|melodies|something|anything|new|latest|please|for me)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    query,
    mood,
    language,
    latest: /\b(new|latest)\b/.test(lower) && !specific,
    useMoodRecommendations: Boolean(mood && !specific),
    generic: !specific && !mood,
  };
}

function titleCase(text) {
  return text.replace(/\b\w/g, (c) => c.toUpperCase());
}

// Rewrite common Tanglish / Tamil phrasing into the English forms below.
export function normalizeCommand(rawText) {
  let text = String(rawText || '').trim().replace(WAKE_PHRASE, '');
  text = text
    .replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey|ok|okay)\s+)?(?:bro|da|machan)[,\s]+/i, '')
    .replace(/^(?:please|can you|could you|i need you to|i need to|i want you to|i want to)\s+/i, '')
    .replace(/\s+(?:please|bro|da|machan|pannu bro)$/i, '')
    .trim();

  const table = [
    [/^(?:paattu?|paatu|song)\s+(?:niruthu|nirutthu|stop pannu)$|^(?:niruthu|nirutthu|stop pannu|pause pannu|நிறுத்து|பாட்டு நிறுத்து)$/i, 'pause'],
    [/^(?:adutha|aduthu|next)\s+(?:paattu?|paatu|song)(?:\s+(?:podu|poodu|play pannu))?$|^(?:அடுத்த|அடுத்த பாட்டு(?: போடு)?)$/i, 'next song'],
    [/^(?:munnadi|pazhaya|previous)\s+(?:paattu?|paatu|song)(?:\s+(?:podu|poodu|play pannu))?$|^(?:முந்தைய பாட்டு(?: போடு)?)$/i, 'previous song'],
    [/^(?:sound|volume)\s+(?:athigam|jaasthi|yethu)(?:\s+(?:pannu|vai))?$/i, 'volume up'],
    [/^(?:sound|volume)\s+(?:kammi|kuraichu|kora)(?:\s+(?:pannu|vai))?$/i, 'volume down'],
    [/^(?:paattu?|paatu)\s+(?:podu|poodu)$|^பாட்டு போடு$/i, 'play music'],
    [/^(?:idha |intha |indha )?(?:song |paatu |paattu )?download pannu$/i, 'download this song'],
    [/^(?:ella|all)\s+(?:songs?|paatu|paattu)(?:\s*um)?\s+download pannu$/i, 'download all songs'],
  ];
  for (const [pattern, replacement] of table) {
    if (pattern.test(text)) return replacement;
  }
  const tamil = text.match(/^(.+?)\s+(?:paattu?|paatu|songs?|பாட்டு)?\s*(?:podu|poodu|play pannu|போடு)$/i);
  if (tamil) return `play ${tamil[1]} songs`;
  return text;
}

const COUNT = /\b(\d{1,3})\b(?=.*\b(?:songs?|tracks?)\b)/;

function takeCount(text) {
  const match = text.match(COUNT);
  if (!match) return { count: null, rest: text };
  return {
    count: Math.max(1, Math.min(MAX_BATCH, Number(match[1]))),
    rest: text.replace(match[0], ' ').replace(/\s+/g, ' ').trim(),
  };
}

function parsePlaylistCreate(command) {
  const match = command.match(/^(?:create|make|build|generate)\s+(?:me\s+)?(?:(?:a|an|the|new)\s+)*(.*?)\s*\bplaylist\b\s*(.*)$/i);
  if (!match) return null;
  let before = match[1].trim();
  let after = match[2].trim();

  let play = false;
  const playTail = /\s*(?:,?\s*(?:and|then)\s+)+play(?:\s+(?:it|that|them))?$/i;
  if (playTail.test(after)) {
    play = true;
    after = after.replace(playTail, '').trim();
  }

  let name = '';
  let query = '';
  const named = after.match(/^(?:called|named)\s+(.+?)(?:\s+(?:with|of|from|having|containing)\s+(.+))?$/i);
  if (named) {
    name = named[1].trim();
    query = (named[2] || '').trim();
  } else {
    const filled = after.match(/^(.*?)\s*\b(?:with|of|from|having|containing|for)\s+(.+)$/i);
    if (filled) {
      name = filled[1].trim();
      query = filled[2].trim();
    } else {
      name = after;
    }
  }
  const counted = takeCount(`${before} ${query}`.trim());
  if (query) query = takeCount(query).rest;
  before = takeCount(`${before} songs`).rest.replace(/(?:\s*\b(?:songs?|tracks?))+$/i, '').trim();
  if (!query && before) query = `${before} songs`;
  if (!name && query) name = titleCase(describeQuery(query).query.replace(/\b(songs?|tracks?)\b/gi, '').trim() || 'My Mix');

  return {
    type: 'create_playlist',
    name,
    query: query || null,
    count: counted.count || DEFAULT_PLAYLIST_SIZE,
    play,
  };
}

function parseDownload(lower, command) {
  if (!/\b(download|save offline|save for offline)\b/.test(lower)) return null;
  const rest = command
    .replace(/^.*?\b(?:download|save offline|save for offline)\b/i, '')
    .replace(/\b(?:for )?offline\b/i, '')
    .trim()
    .replace(/^(?:me|the)\s+/i, '');
  const r = rest.toLowerCase();

  if (!r || /^(this|it|current|now playing)( song| track)?$/.test(r) || /^(song|track)$/.test(r)) {
    return { type: 'download', source: 'current' };
  }
  if (/^(all( of)?( my| the)?( songs?| tracks?| music)?|everything)$/.test(r)) return { type: 'download', source: 'all' };
  if (/\b(queue|up next|these|those)\b/.test(r)) return { type: 'download', source: 'queue' };
  if (/\b(favou?rites?|liked)\b/.test(r)) return { type: 'download', source: 'favorites' };
  if (/\bplaylists?\b/.test(r)) {
    const name = rest
      .replace(/\b(all|songs?|tracks?|from|in|of|my|the|this)\b/gi, ' ')
      .replace(/\bplaylists?\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return name ? { type: 'download', source: 'playlist', name } : { type: 'download', source: 'all_playlists' };
  }
  const counted = takeCount(rest);
  return {
    type: 'download',
    source: 'search',
    ...describeQuery(counted.rest),
    count: counted.count || DEFAULT_PLAYLIST_SIZE,
  };
}

function parseSeek(lower) {
  if (/^(?:restart|replay)(?:\s+(?:this|the))?(?:\s+(?:song|track))?$|^(?:play (?:it )?again|start over|from the (?:start|beginning))$/.test(lower)) {
    return { type: 'seek', seconds: 0, relative: false };
  }
  const relative = lower.match(/^(?:(?:skip|seek|go|jump|move)\s+)?(forward|ahead|back|backward|backwards|rewind)\s+(?:by\s+)?(\d{1,3})\s*(seconds?|secs?|s|minutes?|mins?)\b/)
    || lower.match(/^(?:skip|seek|go|jump|move)\s+()(\d{1,3})\s*(seconds?|secs?|minutes?|mins?)(?:\s+(?:forward|ahead))?$/)
    || lower.match(/^(rewind)\s+()(?:)$/);
  if (relative) {
    const direction = /back|rewind/.test(relative[1] || '') ? -1 : 1;
    const amount = Number(relative[2] || 10) * (/^m/.test(relative[3] || '') ? 60 : 1);
    return { type: 'seek', seconds: direction * amount, relative: true };
  }
  const absolute = lower.match(/^(?:seek|go|jump|skip)\s+to\s+(\d{1,2}):(\d{2})$/);
  if (absolute) return { type: 'seek', seconds: Number(absolute[1]) * 60 + Number(absolute[2]), relative: false };
  return null;
}

function parseSingle(command) {
  const lower = command.toLowerCase();
  if (!command) return { type: 'empty' };
  if (/^(help|commands|what can you do|what do you do)\b/.test(lower)) return { type: 'help' };
  if (/^(?:stop|turn off|disable)\s+(?:the\s+)?(?:assistant|voice|listening)(?:\s+mode)?$/.test(lower)) {
    return { type: 'stop_listening' };
  }

  const sleep = lower.match(/(?:sleep timer|stop (?:music|playing) after|turn off after)\D{0,10}?(\d{1,3})/);
  if (sleep) return { type: 'sleep_timer', minutes: Number(sleep[1]) };
  if (/\b(?:sleep timer|stop music after|turn off after)\b/.test(lower)) return { type: 'sleep_timer', minutes: null };

  if (/^(?:what(?:'s| is) (?:currently )?playing|(?:what(?:'s| is) )?(?:the )?current song|now playing|what song is this|which song is this)$/.test(lower)) {
    return { type: 'now_playing' };
  }

  const playlistCreate = parsePlaylistCreate(command);
  if (playlistCreate) return playlistCreate;

  const addTo = command.match(/^add\s+(.+?)\s+(?:to|into|in)\s+(?:my\s+|the\s+)?(?:playlist\s+(.+)|(.+?)\s+playlist)$/i);
  if (addTo) {
    const what = addTo[1].trim();
    const name = (addTo[2] || addTo[3]).trim();
    const current = /^(?:(?:the\s+)?(?:current|this|now playing)(?:\s+(?:song|track))?|it)$/i.test(what);
    const counted = takeCount(what);
    return {
      type: 'add_to_playlist',
      name,
      query: current ? null : counted.rest,
      count: counted.count || 10,
    };
  }

  const download = parseDownload(lower, command);
  if (download) return download;

  const seek = parseSeek(lower);
  if (seek) return seek;

  const destination = lower.match(/^(?:open|go to|show|take me to|visit)\s+(?:the\s+|my\s+)?(home|search|library|downloads|favorites|favourites|history|profile|settings|player|assistant|queue|up next)(?:\s+(?:page|screen|tab))?$/);
  if (destination) {
    const where = destination[1];
    if (where === 'up next') return { type: 'navigate', destination: 'queue' };
    if (['downloads', 'favorites', 'favourites', 'history'].includes(where)) {
      return { type: 'navigate', destination: 'library', libraryTab: where === 'favourites' ? 'favorites' : where };
    }
    return { type: 'navigate', destination: where };
  }

  const library = lower.match(/^(?:play|shuffle)\s+(?:all\s+)?(?:of\s+)?(?:my\s+)?(favou?rites?|liked songs?|downloads?|downloaded songs?|offline songs?|history|recently played)(?:\s+songs?)?$/);
  if (library) {
    const source = /fav|liked/.test(library[1]) ? 'favorites' : /down|offline/.test(library[1]) ? 'downloads' : 'history';
    return { type: 'play_library', source, shuffle: lower.startsWith('shuffle') };
  }
  const playPlaylist = command.match(/^(play|shuffle)\s+(?:my\s+|the\s+)?(?:playlist\s+(.+)|(.+?)\s+playlist)$/i);
  if (playPlaylist) {
    return { type: 'play_playlist', name: (playPlaylist[2] || playPlaylist[3]).trim(), shuffle: playPlaylist[1].toLowerCase() === 'shuffle' };
  }

  if (/\bunmute\b/.test(lower)) return { type: 'volume', level: 70 };
  if (/^mute(?:\s+(?:the\s+)?(?:sound|music|volume|it))?$/.test(lower)) return { type: 'volume', level: 0 };
  const volume = lower.match(/\b(?:volume|sound)(?:\s+(?:to|at))?\s+(\d{1,3})(?:\s*%|\s+percent)?\b/);
  if (volume) return { type: 'volume', level: Math.min(100, Number(volume[1])) };
  if (/\b(?:volume|sound)\s+(?:up|higher|louder)\b|^(?:louder|increase (?:the )?volume|turn it up)$/.test(lower)) return { type: 'volume_step', delta: 10 };
  if (/\b(?:volume|sound)\s+(?:down|lower|quieter)\b|^(?:quieter|(?:decrease|reduce|lower) (?:the )?volume|turn it down)$/.test(lower)) return { type: 'volume_step', delta: -10 };

  if (/^(?:(?:turn|switch)\s+(?:on|off)\s+shuffle|shuffle(?:\s+(?:on|off|mode|the queue|it))?(?:\s+(?:on|off))?|(?:enable|disable|start|stop)\s+shuffle)$/.test(lower)) {
    const enabled = /\b(off|disable|stop)\b/.test(lower) ? false : /\b(on|enable|start)\b/.test(lower) ? true : null;
    return { type: 'shuffle', enabled };
  }
  const repeat = lower.match(/^(?:(?:turn on|turn off|enable|disable|set)\s+)?(?:repeat|loop)(?:\s+(off|all|one|this|this song|the song|on|queue))?(?:\s+(off|on))?$/);
  if (repeat) {
    const word = `${lower}`;
    const mode = /\b(off|disable)\b/.test(word) ? 'off' : /\b(one|this|song)\b/.test(word) ? 'one' : /\b(all|queue)\b/.test(word) ? 'all' : null;
    return { type: 'repeat', mode };
  }

  if (/\b(?:unlike|unfavorite|unfavourite|remove from (?:my )?favou?rites)\b/.test(lower)) return { type: 'favorite', remove: true };
  if (/^(?:favou?rite|like|save|love)\s+(?:this|it|the current|current|now playing)(?:\s+(?:song|track))?$|^add (?:this|it|the current song)(?: song| track)? to (?:my )?favou?rites$/.test(lower)) {
    return { type: 'favorite', remove: false };
  }

  const queueAdd = command.match(/^(?:add|queue up|queue)\s+(.+?)(?:\s+(?:to|in)\s+(?:the\s+|my\s+)?(?:queue|up next))?$/i);
  if (queueAdd && (/\b(queue|up next)\b/.test(lower) || lower.startsWith('queue'))) {
    const what = queueAdd[1].trim();
    if (/^(?:(?:the\s+)?(?:current|this|now playing)(?:\s+(?:song|track))?|it)$/i.test(what)) return { type: 'queue_current' };
    return { type: 'queue_add', ...describeQuery(what) };
  }

  if (/^(?:pause|stop|hold)(?:\s+(?:the\s+)?(?:music|song|playing|playback|it))?$/.test(lower)) return { type: 'pause' };
  if (/^(?:(?:play\s+)?(?:the\s+)?next(?:\s+(?:song|track|one))?|skip(?:\s+(?:this|the))?(?:\s+(?:song|track|one|it))?|skip forward|change (?:the )?song)$/.test(lower)) return { type: 'next' };
  if (/^(?:(?:play\s+)?(?:the\s+)?previous(?:\s+(?:song|track|one))?|go back|last song)$/.test(lower)) return { type: 'previous' };
  if (/^(?:resume|continue|unpause)(?:\s+(?:playing|the\s+)?(?:music|song)?)?$|^(?:play|start)(?:\s+(?:the\s+)?(?:music|song|it))?$/.test(lower)) {
    return { type: 'resume' };
  }

  const music = command.match(/^(play|put on|listen to|search for|search|find|look up|recommend(?: me)?|i want(?: to hear)?|give me|i feel like)\s+(.+)$/i);
  if (music) {
    const searchOnly = /^(search|find|look up|recommend)/i.test(music[1]);
    return { type: searchOnly ? 'search' : 'play', ...describeQuery(music[2]) };
  }

  return { type: 'unknown' };
}

const VERBS = '(?:play|pause|download|create|make|add|set|turn|shuffle|open|next|skip|like|volume|repeat|sleep|mute|resume)';

export function parseAssistantCommand(rawText) {
  const command = normalizeCommand(rawText);
  // "create a playlist ... and play it" is one action.
  const whole = parsePlaylistCreate(command);
  if (whole && !new RegExp(`\\b(?:and|then)\\s+(?!play(?:\\s+(?:it|that|them))?$)${VERBS}\\b`, 'i').test(command)) {
    return [whole];
  }
  const parts = command
    .split(new RegExp(`\\s*(?:,\\s*)?\\b(?:and then|and also|then|and)\\b\\s+(?=${VERBS}\\b)`, 'i'))
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    const actions = parts.map(parseSingle);
    if (actions.every((action) => action.type !== 'unknown')) return actions;
  }
  return [parseSingle(command)];
}

// Commands that are unambiguous and instant, so they never need the server.
const LOCAL_ONLY = new Set([
  'empty', 'help', 'stop_listening', 'pause', 'resume', 'next', 'previous', 'seek', 'volume',
  'volume_step', 'shuffle', 'repeat', 'sleep_timer', 'now_playing', 'navigate', 'favorite', 'queue_current',
]);

export function isSimpleCommand(actions) {
  return actions.every((action) => LOCAL_ONLY.has(action.type));
}

export function extractAssistantWakeCommand(rawText) {
  const text = String(rawText || '').trim();
  const match = text.match(WAKE_PHRASE);
  return match ? text.slice(match[0].length).trim() : null;
}
