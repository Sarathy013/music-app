import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../utils/assistantIntents.js', import.meta.url), 'utf8');
const { parseAssistantCommand: parse } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const cases = [
  ['pause', [{ type: 'pause' }]],
  ['Hey bro, next song', [{ type: 'next' }]],
  ['previous', [{ type: 'previous' }]],
  ['resume', [{ type: 'resume' }]],
  ['play music', [{ type: 'resume' }]],
  ['play Tamil love songs', [{ type: 'play', mood: 'love', language: 'tamil' }]],
  ['play Stop Stop by Anirudh', [{ type: 'play' }]],
  ['play Next To Me', [{ type: 'play' }]],
  ['create a playlist called Road Trip with tamil kuthu songs and play it', [{ type: 'create_playlist', name: 'Road Trip', query: 'tamil kuthu songs', play: true }]],
  ['create a tamil love songs playlist', [{ type: 'create_playlist', name: 'Tamil Love', query: 'tamil love songs' }]],
  ['make me a playlist of 30 anirudh songs', [{ type: 'create_playlist', name: 'Anirudh', query: 'anirudh songs', count: 30 }]],
  ['create playlist Gym', [{ type: 'create_playlist', name: 'Gym', query: null }]],
  ['download all songs', [{ type: 'download', source: 'all' }]],
  ['download this song', [{ type: 'download', source: 'current' }]],
  ['download the queue', [{ type: 'download', source: 'queue' }]],
  ['download my favorites', [{ type: 'download', source: 'favorites' }]],
  ['download playlist Road Trip', [{ type: 'download', source: 'playlist', name: 'Road Trip' }]],
  ['download 10 tamil songs', [{ type: 'download', source: 'search', language: 'tamil', count: 10 }]],
  ['add this song to my playlist Gym', [{ type: 'add_to_playlist', name: 'Gym', query: null }]],
  ['add 5 anirudh songs to Gym playlist', [{ type: 'add_to_playlist', name: 'Gym', query: 'anirudh songs', count: 5 }]],
  ['play my playlist Gym', [{ type: 'play_playlist', name: 'Gym' }]],
  ['play my favorites', [{ type: 'play_library', source: 'favorites' }]],
  ['shuffle my downloads', [{ type: 'play_library', source: 'downloads', shuffle: true }]],
  ['skip forward 30 seconds', [{ type: 'seek', seconds: 30, relative: true }]],
  ['rewind 10 seconds', [{ type: 'seek', seconds: -10, relative: true }]],
  ['go to 1:30', [{ type: 'seek', seconds: 90, relative: false }]],
  ['restart this song', [{ type: 'seek', seconds: 0, relative: false }]],
  ['volume 40%', [{ type: 'volume', level: 40 }]],
  ['shuffle on', [{ type: 'shuffle', enabled: true }]],
  ['repeat this song', [{ type: 'repeat', mode: 'one' }]],
  ['turn off repeat', [{ type: 'repeat', mode: 'off' }]],
  ['shuffle on and volume 80', [{ type: 'shuffle' }, { type: 'volume', level: 80 }]],
  ['play tamil songs and set volume 50', [{ type: 'play' }, { type: 'volume', level: 50 }]],
  ['like this song', [{ type: 'favorite', remove: false }]],
  ['open downloads', [{ type: 'navigate', destination: 'library', libraryTab: 'downloads' }]],
  ['anirudh paattu podu', [{ type: 'play' }]],
  ['paatu niruthu', [{ type: 'pause' }]],
  ['adutha paatu', [{ type: 'next' }]],
  ['sound athigam pannu', [{ type: 'volume_step', delta: 10 }]],
  ['ella songs um download pannu', [{ type: 'download', source: 'all' }]],
];

for (const [input, expected] of cases) {
  test(input, () => {
    const actual = parse(input);
    assert.equal(actual.length, expected.length, JSON.stringify(actual));
    expected.forEach((want, i) => {
      for (const [key, value] of Object.entries(want)) {
        assert.equal(actual[i][key], value, `${key}: ${JSON.stringify(actual[i])}`);
      }
    });
  });
}
